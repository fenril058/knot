import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSearchQuery } from '../../src/core/searchQuery.ts';
import { makeStorage } from '../helpers/storage.ts';
import { importCosense, IMPORTER_USER_NAME } from '../../src/application/importCosense.ts';
import { StorageError } from '../../src/storage/types.ts';
import type { CosenseExport, CosenseLine } from '../../src/core/cosense.ts';

// CosenseExport で注釈しておくと、lines 要素の書き換えが union 配列への代入エラーにならない
const fixture = (): CosenseExport => ({
  name: 'sandbox',
  displayName: 'Sandbox',
  exported: 1751000000,
  users: [{ id: '5f1a2b3c4d5e6f7a8b9c0d1e', name: 'alice', displayName: 'Alice' }],
  pages: [
    {
      id: '61f0c1d2e3a4b5c6d7e8f901',
      title: 'メタデータ付きページ',
      created: 1750000000,
      updated: 1750001000,
      lines: [
        {
          id: '61f0c1d2e3a4b5c6d7e8f902',
          text: 'メタデータ付きページ',
          userId: '5f1a2b3c4d5e6f7a8b9c0d1e',
          created: 1750000000,
          updated: 1750000000,
        },
        {
          id: '61f0c1d2e3a4b5c6d7e8f903',
          text: '[リンク先] を張る',
          userId: '5f1a2b3c4d5e6f7a8b9c0d1e',
          created: 1750000000,
          updated: 1750001000,
        },
      ],
    },
    {
      title: '簡易形式のページ',
      lines: ['簡易形式のページ', '文字列だけの行'],
    },
  ],
});

void test('メタデータ付きの行が ID・時刻・userId ごと保存される', async () => {
  const { storage } = makeStorage();
  const summary = await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  assert.deepEqual(summary, { created: 2, overwritten: 0, skipped: 0, users: 1 });
  const project = await storage.getProject('sandbox');
  assert.ok(project);
  const page = await storage.getPageByTitle(project.id, 'メタデータ付きページ');
  assert.ok(page);
  assert.equal(page.id, '61f0c1d2e3a4b5c6d7e8f901');
  assert.equal(page.created, 1750000000);
  assert.equal(page.version, 1);
  assert.deepEqual(
    page.lines.map((l) => ({ id: l.id, created: l.created, updated: l.updated, userId: l.userId })),
    [
      { id: '61f0c1d2e3a4b5c6d7e8f902', created: 1750000000, updated: 1750000000, userId: '5f1a2b3c4d5e6f7a8b9c0d1e' },
      { id: '61f0c1d2e3a4b5c6d7e8f903', created: 1750000000, updated: 1750001000, userId: '5f1a2b3c4d5e6f7a8b9c0d1e' },
    ],
  );
  await storage.close();
});

void test('文字列行はインポート時刻と knot-import ユーザーで埋まる', async () => {
  const { db, storage } = makeStorage();
  await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  const project = await storage.getProject('sandbox');
  assert.ok(project);
  const page = await storage.getPageByTitle(project.id, '簡易形式のページ');
  assert.ok(page);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const importer = db.prepare('SELECT id FROM actors WHERE name = ?').get(IMPORTER_USER_NAME) as { id: string };
  const importerAccount = db.prepare('SELECT id FROM accounts WHERE actor_id = ?').get(importer.id);
  assert.equal(importerAccount, undefined);
  for (const line of page.lines) {
    assert.equal(line.created, 1760000000);
    assert.equal(line.userId, importer.id);
    assert.match(line.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  }
  await storage.close();
});

void test('インポートはコミットとして残り、導出データも更新される', async () => {
  const { db, storage } = makeStorage();
  await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const commit = db
    .prepare('SELECT base_version, version, ops FROM commits WHERE page_id = ?')
    .get('61f0c1d2e3a4b5c6d7e8f901') as { base_version: number; version: number; ops: string };
  assert.equal(commit.base_version, 0);
  assert.equal(commit.version, 1);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const ops = JSON.parse(commit.ops) as { type: string; text?: string }[];
  assert.equal(ops.length, 2);
  assert.equal(ops[0]!.type, 'insert');
  assert.equal(ops[0]!.text, 'メタデータ付きページ');
  const links = (
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    db.prepare('SELECT target_title_lc FROM links WHERE source_page_id = ?').all('61f0c1d2e3a4b5c6d7e8f901') as {
      target_title_lc: string;
    }[]
  ).map((r) => r.target_title_lc);
  assert.deepEqual(links, ['リンク先']);
  const project = await storage.getProject('sandbox');
  assert.ok(project);
  const hits = await storage.search(project.id, parseSearchQuery('リンク先'));
  assert.equal(hits.length, 1);
  await storage.close();
});

void test('再インポートは既定でスキップされ、内容が変わらない', async () => {
  const { storage } = makeStorage();
  await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  const summary = await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1770000000 });
  assert.deepEqual(summary, { created: 0, overwritten: 0, skipped: 2, users: 1 });
  const project = await storage.getProject('sandbox');
  assert.ok(project);
  const page = await storage.getPageByTitle(project.id, 'メタデータ付きページ');
  assert.ok(page);
  assert.equal(page.version, 1);
  assert.equal(page.lines[0]!.created, 1750000000);
  await storage.close();
});

void test('overwrite は既存ページを新しいコミットとして置き換える', async () => {
  const { db, storage } = makeStorage();
  await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  const modified = fixture();
  modified.pages[0]!.lines[1] = {
    id: '61f0c1d2e3a4b5c6d7e8f903',
    text: '書き換えた行',
    userId: '5f1a2b3c4d5e6f7a8b9c0d1e',
    created: 1750000000,
    updated: 1755000000,
  };
  const summary = await importCosense(storage, modified, {
    projectName: 'sandbox', onConflict: 'overwrite', now: 1770000000,
  });
  assert.deepEqual(summary, { created: 0, overwritten: 2, skipped: 0, users: 1 });
  const project = await storage.getProject('sandbox');
  assert.ok(project);
  const page = await storage.getPageByTitle(project.id, 'メタデータ付きページ');
  assert.ok(page);
  assert.equal(page.version, 2);
  assert.equal(page.lines[1]!.text, '書き換えた行');
  assert.equal(page.lines[1]!.updated, 1755000000);
  // 上書きはインポート元のページメタデータを保持する（バックアップ復元の round-trip）
  assert.equal(page.created, 1750000000);
  assert.equal(page.updated, 1750001000);
  // 上書きも commits に残る（delete + insert の ops）
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const commits = db
    .prepare('SELECT ops FROM commits WHERE page_id = ? ORDER BY version')
    .all('61f0c1d2e3a4b5c6d7e8f901') as { ops: string }[];
  assert.equal(commits.length, 2);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const secondOps = JSON.parse(commits[1]!.ops) as { type: string }[];
  assert.equal(secondOps[0]!.type, 'delete');
  assert.equal(secondOps.at(-1)?.type, 'insert');
  await storage.close();
});

void test('page id が衝突したら新しい ULID で取り込む（別プロジェクトへの同一エクスポート）', async () => {
  const { storage } = makeStorage();
  await importCosense(storage, fixture(), { projectName: 'sandbox', now: 1760000000 });
  const summary = await importCosense(storage, fixture(), { projectName: 'mirror', now: 1770000000 });
  assert.deepEqual(summary, { created: 2, overwritten: 0, skipped: 0, users: 1 });
  const mirror = await storage.getProject('mirror');
  assert.ok(mirror);
  const page = await storage.getPageByTitle(mirror.id, 'メタデータ付きページ');
  assert.ok(page);
  assert.notEqual(page.id, '61f0c1d2e3a4b5c6d7e8f901');
  assert.match(page.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  await storage.close();
});

void test('不正な JSON と重複行 ID は拒否する', async () => {
  const { storage } = makeStorage();
  await assert.rejects(importCosense(storage, { nope: true }, { projectName: 'sandbox' }), /pages/);
  const dup = fixture();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const line1 = dup.pages[0]!.lines[1] as Exclude<CosenseLine, string>;
  dup.pages[0]!.lines[1] = { ...line1, id: '61f0c1d2e3a4b5c6d7e8f902' };
  await assert.rejects(importCosense(storage, dup, { projectName: 'sandbox' }), StorageError);
  // 入力の不正では何も書かないので、プロジェクトも作られていない（#130）
  assert.equal(await storage.getProject('sandbox'), null);
  await storage.close();
});

// 入力だけで決まる不正は、何かを書く前に、すべてのページについて拒否する（#130）。
const invalidLaterPage = (): CosenseExport => {
  const data = fixture();
  data.pages.push({
    title: '後ろの不正なページ',
    lines: [{ id: 'same-id', text: '後ろの不正なページ' }, { id: 'same-id', text: '本文' }],
  });
  return data;
};

const actorCount = (db: ReturnType<typeof makeStorage>['db']): unknown =>
  db.prepare('SELECT count(*) AS n FROM actors').get()?.n;

void test('後ろのページが入力の不正で拒否されたら、新しいプロジェクトも Actor も前のページも残さない', async () => {
  const { db, storage } = makeStorage();
  const actorsBefore = actorCount(db);
  await assert.rejects(importCosense(storage, invalidLaterPage(), { projectName: 'sandbox' }), StorageError);
  assert.equal(await storage.getProject('sandbox'), null);
  assert.equal(await storage.getActorById('5f1a2b3c4d5e6f7a8b9c0d1e'), null);
  assert.equal(actorCount(db), actorsBefore);
  await storage.close();
});

// JavaScript の文字列としては異なる行 ID でも、孤立したサロゲートは SQLite に保存すると同じ字になり、行の
// 一意性の制約で失敗する。書き始める前に拒否する。
void test('孤立したサロゲートを含む行 ID は、前のページを書く前に拒否する', async () => {
  const { storage } = makeStorage();
  const data = fixture();
  data.pages.push({ title: '後ろのページ', lines: [{ id: '\uD800', text: '後ろのページ' }, { id: '\uD801', text: '本文' }] });
  await assert.rejects(importCosense(storage, data, { projectName: 'sandbox' }), StorageError);
  assert.equal(await storage.getProject('sandbox'), null);
  await storage.close();
});

void test('利用者の一覧や表示名が null なら、無いものとして取り込む', async () => {
  const { storage } = makeStorage();
  const withNullDisplayName = fixture();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  withNullDisplayName.users![0] = { id: '5f1a2b3c4d5e6f7a8b9c0d1e', name: 'alice', displayName: null as unknown as string };
  await importCosense(storage, withNullDisplayName, { projectName: 'sandbox' });
  assert.equal((await storage.getActorById('5f1a2b3c4d5e6f7a8b9c0d1e'))?.displayName, 'alice');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const withNullUsers = { ...fixture(), users: null as unknown as undefined };
  const summary = await importCosense(storage, withNullUsers, { projectName: 'other' });
  assert.equal(summary.users, 0);
  await storage.close();
});

void test('利用者の表示名が文字列でなければ、Actor を書く前に拒否する', async () => {
  const { db, storage } = makeStorage();
  const actorsBefore = actorCount(db);
  const data = fixture();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  data.users!.push({ id: '6a2b3c4d5e6f7a8b9c0d1e2f', name: 'bob', displayName: {} as string });
  await assert.rejects(importCosense(storage, data, { projectName: 'sandbox' }), /users\[1\]\.displayName/);
  assert.equal(await storage.getProject('sandbox'), null);
  assert.equal(actorCount(db), actorsBefore);
  await storage.close();
});

void test('既存のプロジェクトへの import が入力の不正で拒否されたら、表示名もページも変えない', async () => {
  const { storage } = makeStorage();
  const existing = await storage.ensureProject('sandbox', 1);
  await storage.setProjectDisplayName(existing.id, '元の表示名', 1);
  const data = invalidLaterPage();
  data.displayName = '新しい表示名';
  await assert.rejects(importCosense(storage, data, { projectName: 'sandbox' }), StorageError);
  assert.equal((await storage.getProject('sandbox'))?.displayName, '元の表示名');
  assert.equal(await storage.getPageByTitle(existing.id, 'メタデータ付きページ'), null);
  assert.equal(await storage.getPageByTitle(existing.id, '簡易形式のページ'), null);
  await storage.close();
});

// _head は先頭への挿入のアンカーなので、行の ID にすると、コミットを再生した本文が保存した本文と食い違う（#390）。
void test('行 ID に _head を持つページは拒否する', async () => {
  const { storage } = makeStorage();
  const data = fixture();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const titleLine = data.pages[0]!.lines[0] as Exclude<CosenseLine, string>;
  data.pages[0]!.lines[0] = { ...titleLine, id: '_head' };
  await assert.rejects(importCosense(storage, data, { projectName: 'sandbox' }), StorageError);
  assert.equal(await storage.getProject('sandbox'), null);
  await storage.close();
});

void test('同名別 ID の imported Actor は統合せず、本文の userId を Actor ID として保つ', async () => {
  const { db, storage } = makeStorage();
  const now = 1700000000;
  await storage.upsertActor({ id: 'A1', name: 'alice', displayName: 'Alice' }, now);
  const data = {
    name: 'proj',
    displayName: 'Proj',
    exported: now,
    users: [{ id: 'A2', name: 'alice', displayName: 'Alice' }],
    pages: [{
      id: '0'.repeat(24),
      title: 'P',
      created: now,
      updated: now,
      lines: [{ id: '1'.repeat(24), text: 'P', userId: 'A2', created: now, updated: now }],
    }],
  };
  await importCosense(storage, data, { projectName: 'proj', now });
  const project = await storage.getProject('proj');
  assert.ok(project);
  const page = await storage.getPageByTitle(project.id, 'p');
  assert.ok(page);
  assert.equal(page.lines[0]!.userId, 'A2');
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const actors = db.prepare("SELECT id FROM actors WHERE name = 'alice' ORDER BY id").all() as { id: string }[];
  assert.deepEqual(actors.map((actor) => actor.id), ['A1', 'A2']);
  assert.equal(db.prepare("SELECT id FROM accounts WHERE actor_id IN ('A1', 'A2')").get(), undefined);
  await storage.close();
});

void test('imported Actor の ID が既存 Actor と衝突しても表示 identity を上書きしない', async () => {
  const { storage } = makeStorage();
  const now = 1_700_000_000;
  await storage.addAccount({
    id: 'local-account',
    actor: { id: 'local-actor', name: 'local-alice', displayName: 'Local Alice' },
    name: 'alice',
    passwordHash: 'hash',
    isAdmin: false,
  }, now);
  const data: CosenseExport = {
    name: 'proj',
    displayName: 'Proj',
    exported: now,
    users: [{ id: 'local-actor', name: 'imported-alice', displayName: 'Imported Alice' }],
    pages: [{
      id: '0'.repeat(24),
      title: 'P',
      created: now,
      updated: now,
      lines: [{ id: '1'.repeat(24), text: 'P', userId: 'local-actor', created: now, updated: now }],
    }],
  };

  await importCosense(storage, data, { projectName: 'proj', now });

  assert.deepEqual(await storage.getActorById('local-actor'), {
    id: 'local-actor', name: 'local-alice', displayName: 'Local Alice',
  });
  await storage.close();
});

void test('エクスポート元の displayName がプロジェクトに反映される', async () => {
  const { storage } = makeStorage();
  const now = 1700000000;
  const data = {
    name: 'proj',
    displayName: '素敵なプロジェクト',
    exported: now,
    pages: [{ title: 'P', lines: ['P'] }],
  };
  await importCosense(storage, data, { projectName: 'proj', now });
  const project = await storage.getProject('proj');
  assert.ok(project);
  assert.equal(project.displayName, '素敵なプロジェクト');
  await storage.close();
});
