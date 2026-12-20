import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../helpers/server.ts';
import { ulid } from '../../src/core/id.ts';
import { seedPage } from '../helpers/pages.ts';
import { opsHash } from '../../src/storage/hash.ts';
import type { LineOp } from '../../src/core/ops.ts';

async function setup() {
  const s = await makeServer();
  const account = await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  await s.storage.ensureProject('proj', s.clock.t);
  const post = (title: string, body: unknown) =>
    s.request(`/api/knot/pages/proj/${encodeURIComponent(title)}/commits`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, cookie);
  return { s, cookie, account, post };
}

void test('新規作成 → 編集 → 冪等な再送', async () => {
  const { s, post, account } = await setup();
  const l1 = ulid();
  const create = await post('New Page', {
    commitId: ulid(), baseVersion: 0,
    ops: [{ type: 'insert', id: l1, after: '_head', text: 'New Page' }],
  });
  assert.equal(create.status, 200);
  const created = await create.json();
  assert.equal(created.version, 1);
  assert.equal(typeof created.pageId, 'string');

  const editId = ulid();
  const edit = { commitId: editId, baseVersion: 1, ops: [{ type: 'update', id: l1, text: 'New Page!' }] };
  const first = await post('New Page', edit);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { version: 2, pageId: created.pageId });
  const resend = await post('New Page!', edit); // タイトルが変わったので URL も新タイトル
  assert.equal(resend.status, 200);
  assert.deepEqual(await resend.json(), { version: 2, pageId: created.pageId }); // 冪等: 最初の version

  // 行の userId はセッション Account に関連づいた Actor
  const project = await s.storage.getProject('proj');
  const page = await s.storage.getPageByTitle(project!.id, 'new_page!');
  assert.equal(page!.lines[0]!.userId, account.actorId);
  assert.deepEqual(await s.storage.getPageAuthors(page!.id), {
    user: { id: account.actorId, name: 'alice', displayName: 'alice' },
    lastUpdateUser: { id: account.actorId, name: 'alice', displayName: 'alice' },
  });
});

void test('commit API の 409 応答が並べ替えられた line ID を返す', async () => {
  const { post } = await setup();
  const titleId = ulid();
  const firstId = ulid();
  const secondId = ulid();
  await post('P', {
    commitId: ulid(),
    baseVersion: 0,
    ops: [
      { type: 'insert', id: titleId, after: '_head', text: 'P' },
      { type: 'insert', id: firstId, after: titleId, text: 'first' },
      { type: 'insert', id: secondId, after: firstId, text: 'second' },
    ],
  });

  const reordered = await post('P', {
    commitId: ulid(),
    baseVersion: 1,
    ops: [
      { type: 'delete', id: firstId },
      { type: 'insert', id: firstId, after: secondId, text: 'first' },
    ],
  });
  assert.equal(reordered.status, 200);

  const stale = await post('P', {
    commitId: ulid(),
    baseVersion: 1,
    ops: [{ type: 'update', id: secondId, text: 'local' }],
  });
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.deepEqual(body.page.lines.map((line: { id: string }) => line.id), [titleId, secondId, firstId]);
});

void test('baseVersion 不一致は 409 reason version で最新状態を返す', async () => {
  const { post } = await setup();
  const l1 = ulid();
  await post('P', { commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: l1, after: '_head', text: 'P' }] });
  await post('P', { commitId: ulid(), baseVersion: 1, ops: [{ type: 'update', id: l1, text: 'P2' }] });
  const stale = await post('P2', { commitId: ulid(), baseVersion: 1, ops: [{ type: 'update', id: l1, text: 'P3' }] });
  assert.equal(stale.status, 409);
  const body = await stale.json();
  assert.equal(body.error, 'conflict');
  assert.equal(body.reason, 'version');
  assert.equal(body.page.version, 2);
  assert.equal(body.page.lines[0].text, 'P2'); // rebase の latestSnapshot に使える全行
});

void test('別クライアントがタイトルを変更しても pageId で元のページを特定して 409 を返す', async () => {
  const { s, post } = await setup();
  const titleId = ulid();
  const bodyId = ulid();
  await post('Old', {
    commitId: ulid(),
    baseVersion: 0,
    ops: [
      { type: 'insert', id: titleId, after: '_head', text: 'Old' },
      { type: 'insert', id: bodyId, after: titleId, text: 'base' },
    ],
  });
  const project = await s.storage.getProject('proj');
  const page = await s.storage.getPageByTitle(project!.id, 'old');
  await post('Old', {
    pageId: page!.id,
    commitId: ulid(),
    baseVersion: 1,
    ops: [{ type: 'update', id: titleId, text: 'Renamed' }],
  });

  const stale = await post('Old', {
    pageId: page!.id,
    commitId: ulid(),
    baseVersion: 1,
    ops: [{ type: 'update', id: bodyId, text: 'local' }],
  });

  assert.equal(stale.status, 409);
  const response = await stale.json();
  assert.equal(response.reason, 'version');
  assert.equal(response.page.id, page!.id);
  assert.equal(response.page.title, 'Renamed');
});

void test('pageId は URL のプロジェクト外にあるページを参照できない', async () => {
  const { s, post } = await setup();
  const otherProject = await s.storage.ensureProject('other', s.clock.t);
  const otherPageId = await seedPage(s.storage, otherProject.id, 'Other', ['body'], s.clock.t);

  const response = await post('Other', {
    pageId: otherPageId,
    commitId: ulid(),
    baseVersion: 1,
    ops: [{ type: 'update', id: ulid(), text: 'changed' }],
  });

  assert.equal(response.status, 404);
});

void test('全行削除済みでも同じ pageId と commitId の再送は冪等に成功する', async () => {
  const { s, post } = await setup();
  const titleId = ulid();
  await post('Delete me', {
    commitId: ulid(),
    baseVersion: 0,
    ops: [{ type: 'insert', id: titleId, after: '_head', text: 'Delete me' }],
  });
  const project = await s.storage.getProject('proj');
  const page = await s.storage.getPageByTitle(project!.id, 'delete_me');
  const deletion = {
    pageId: page!.id,
    commitId: ulid(),
    baseVersion: 1,
    ops: [{ type: 'delete', id: titleId }],
  };
  assert.equal((await post('Delete me', deletion)).status, 200);

  const resent = await post('Delete me', deletion);

  assert.equal(resent.status, 200);
  assert.deepEqual(await resent.json(), { version: 2, pageId: page!.id });
});

void test('タイトル衝突は 409 reason title で占有ページを返す', async () => {
  const { post } = await setup();
  await post('Taken', { commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: ulid(), after: '_head', text: 'Taken' }] });
  const l1 = ulid();
  await post('Other', { commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: l1, after: '_head', text: 'Other' }] });
  const clash = await post('Other', { commitId: ulid(), baseVersion: 1, ops: [{ type: 'update', id: l1, text: 'Taken' }] });
  assert.equal(clash.status, 409);
  const body = await clash.json();
  assert.equal(body.reason, 'title');
  assert.equal(body.page.title, 'Taken'); // 占有している別ページ
});

void test('クライアント不正は 400', async () => {
  const { post } = await setup();
  // 存在しない行への update
  await post('P', { commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: ulid(), after: '_head', text: 'P' }] });
  const bad = await post('P', { commitId: ulid(), baseVersion: 1, ops: [{ type: 'update', id: ulid(), text: 'x' }] });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, 'bad_commit');
  // 形式不正
  const malformed = await post('P', { commitId: '', baseVersion: 1, ops: [] });
  assert.equal(malformed.status, 400);
  const noJson = await post('P', undefined); // body なし
  assert.equal(noJson.status, 400);
});

// /proj/new は新規ページの画面なので、new というタイトルのページは作れない（#436）。
void test('タイトルが new のページを作るコミットは 400 で、ページを作らない', async () => {
  const { s, post } = await setup();
  const create = await post('new', {
    commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: ulid(), after: '_head', text: 'new' }],
  });
  assert.equal(create.status, 400);
  assert.deepEqual(await create.json(), { error: 'bad_commit', message: 'reserved title: new' });
  const project = await s.storage.getProject('proj');
  assert.equal(await s.storage.getPageByTitle(project!.id, 'new'), null);
});

// _head は先頭への挿入のアンカーなので、行の ID にすると、コミットを再生した本文が保存した本文と食い違う（#390）。
void test('_head を行の ID にする insert は 400 で、ページを作らない・変えない', async () => {
  const { s, post } = await setup();
  const create = await post('Reserved', {
    commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: '_head', after: '_head', text: 'Reserved' }],
  });
  assert.equal(create.status, 400);
  const project = await s.storage.getProject('proj');
  assert.equal(await s.storage.getPageByTitle(project!.id, 'reserved'), null);

  const titleId = ulid();
  await post('P', { commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: titleId, after: '_head', text: 'P' }] });
  const edit = await post('P', {
    commitId: ulid(), baseVersion: 1, ops: [{ type: 'insert', id: '_head', after: titleId, text: 'body' }],
  });
  assert.equal(edit.status, 400);
  const page = await s.storage.getPageByTitle(project!.id, 'p');
  assert.deepEqual(page!.lines.map((l) => l.text), ['P']);
});

void test('新規作成の制約: baseVersion != 0 は 404、URL とタイトル不一致は 400', async () => {
  const { post } = await setup();
  const notFound = await post('Ghost', { commitId: ulid(), baseVersion: 3, ops: [{ type: 'update', id: ulid(), text: 'x' }] });
  assert.equal(notFound.status, 404);
  const mismatch = await post('Expected Title', {
    commitId: ulid(), baseVersion: 0,
    ops: [{ type: 'insert', id: ulid(), after: '_head', text: 'Different Title' }],
  });
  assert.equal(mismatch.status, 400);
});

// 以前は parsePageSyntax が [name.icon*N] の 2 個目のアイコンの位置を見つけられず、500 になっていた（#227）。
void test('アイコンの繰り返し記法を含む本文を保存できる', async () => {
  const { s, post } = await setup();
  const titleId = ulid();
  const bodyId = ulid();
  const response = await post('Icons', {
    commitId: ulid(),
    baseVersion: 0,
    ops: [
      { type: 'insert', id: titleId, after: '_head', text: 'Icons' },
      { type: 'insert', id: bodyId, after: titleId, text: '[alice.icon*3] と [[bob.icon*2]]' },
    ],
  });
  assert.equal(response.status, 200);
  const project = await s.storage.getProject('proj');
  const page = await s.storage.getPageByTitle(project!.id, 'icons');
  assert.deepEqual(page!.lines.map((line) => line.text), ['Icons', '[alice.icon*3] と [[bob.icon*2]]']);
});

// 拒否するのは新しいコミットだけ。拒否する前に保存された _head のコミットの再送は、これまでどおり冪等に、
// 最初に適用した版を返す（#390）。
void test('保存済みの _head のコミットを再送すると、拒否せず最初に適用した版を返す', async () => {
  const { s, post, account } = await setup();
  const titleId = ulid();
  const created = await (await post('Legacy', {
    commitId: ulid(), baseVersion: 0, ops: [{ type: 'insert', id: titleId, after: '_head', text: 'Legacy' }],
  })).json();
  const legacyOps: LineOp[] = [{ type: 'insert', id: '_head', after: titleId, text: 'body' }];
  const legacyCommitId = ulid();
  s.db.prepare(
    `INSERT INTO commits (id, page_id, base_version, version, actor_id, created, ops, ops_hash)
     VALUES (?, ?, 1, 2, ?, ?, ?, ?)`,
  ).run(legacyCommitId, created.pageId, account.actorId, s.clock.t, JSON.stringify(legacyOps), opsHash(created.pageId, 1, legacyOps));

  const resend = await post('Legacy', { pageId: created.pageId, commitId: legacyCommitId, baseVersion: 1, ops: legacyOps });
  assert.equal(resend.status, 200);
  assert.deepEqual(await resend.json(), { version: 2, pageId: created.pageId });
});
