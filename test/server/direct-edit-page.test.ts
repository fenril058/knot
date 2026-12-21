import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginAs, makeServer } from '../helpers/server.ts';
import { seedPage } from '../helpers/pages.ts';

const BASE_CSP = "default-src 'self'; img-src 'self' i.gyazo.com gyazo.com scrapbox.io; media-src 'self'; frame-src 'none'; frame-ancestors 'none'";

function dataAttribute(body: string, name: string): string {
  const match = body.match(new RegExp(`data-${name}="([^"]*)"`));
  assert.ok(match, `data-${name} must exist`);
  return match[1]!;
}

void test('既存ページの正規 URL は SSR 本文と直接編集用の要素を返す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const project = await s.storage.ensureProject('proj', s.clock.t);
  await seedPage(s.storage, project.id, 'Alpha', ['line one'], s.clock.t);

  const res = await s.request('/proj/Alpha', {}, cookie);

  assert.equal(res.status, 200);
  const body = await res.text();
  assert.doesNotMatch(body, /id="edit-page-button"/);
  assert.match(body, /id="editor-root"[^>]*class="page-body"/);
  assert.match(body, /class="line-row"/);
  assert.match(body, /line one/);
  assert.equal(dataAttribute(body, 'project'), 'proj');
  assert.equal(dataAttribute(body, 'page-id').length, 26);
  assert.equal(dataAttribute(body, 'title'), 'Alpha');
  assert.equal(dataAttribute(body, 'user-name'), 'alice');
  assert.equal(dataAttribute(body, 'last-seen-version'), '0');
  const nonce = dataAttribute(body, 'csp-nonce');
  assert.match(nonce, /^[A-Za-z0-9+/]{22}==$/);
  assert.equal(res.headers.get('content-security-policy'), `${BASE_CSP}; style-src 'self' 'nonce-${nonce}'`);
  assert.match(body, /<nav class="page-nav with-page-menu">\n<div class="page-nav-start"><a href="\/proj">proj<\/a><\/div>/);
  assert.match(body, /<div id="save-status"/);
  assert.match(body, /<section id="edit-conflict"[^>]*hidden>/);
  assert.match(body, /id="edit-conflict-list"/);
  assert.match(body, /id="resolve-edit-conflict"[^>]*>現在の内容で保存する<\/button>/);
  assert.match(body, /<script type="module" src="\/assets\/build\/editor\.js"><\/script>/);
});

void test('既存ページの見出しはタイトル行そのもので、本文の外に重複しない', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const project = await s.storage.ensureProject('proj', s.clock.t);
  await seedPage(s.storage, project.id, 'Alpha', ['line one'], s.clock.t);

  const body = await (await s.request('/proj/Alpha', {}, cookie)).text();

  assert.equal(body.match(/<h1[\s>]/g)?.length, 1);
  assert.match(
    body,
    /<div class="line-row" id="L[^"]+">\s*<button type="button" class="telomere[^"]*"[^>]*><\/button>\s*<h1 class="line-title">Alpha<\/h1>/,
  );
});

void test('不在ページの正規 URL は同じ場所で作成を始める SSR 文書を返す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  await s.storage.ensureProject('proj', s.clock.t);

  const res = await s.request('/proj/New%20Page', {}, cookie);

  assert.equal(res.status, 404);
  const body = await res.text();
  // 作成ボタンではなく、ページのあるときと同じく、タイトルの行を押して編集を始める（#289）。
  assert.match(body, /<div class="line-row" id="Lnew-title">\s*<span class="telomere unread w-10" aria-hidden="true"><\/span>\s*<h1 class="line-title">New Page<\/h1>/);
  assert.doesNotMatch(body, /edit-page-button/);
  assert.equal(dataAttribute(body, 'title'), 'New Page');
  assert.equal(dataAttribute(body, 'last-seen-version'), '0');
  assert.doesNotMatch(body, /data-new-page/);
  assert.match(body, /<section id="edit-conflict"[^>]*hidden>/);
  assert.match(body, /<script type="module" src="\/assets\/build\/editor\.js"><\/script>/);
});

// Cosense の「+」と同じく、/:project/new はタイトルの無い新規ページの画面で、空のタイトル行から書き始める（#436）。
void test('/:project/new は空のタイトル行だけの新規ページの画面を返す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const project = await s.storage.ensureProject('proj', s.clock.t);
  // new へリンクしているページがあっても、関連ページは描かない。
  await s.storage.commit({
    projectId: project.id,
    pageId: 'linking',
    commitId: 'linking-commit',
    baseVersion: 0,
    ops: [
      { type: 'insert', id: 'linking-title', after: '_head', text: 'Linking' },
      { type: 'insert', id: 'linking-body', after: 'linking-title', text: '[new]' },
    ],
    actorId: 'u',
    now: s.clock.t,
  });

  const res = await s.request('/proj/new', {}, cookie);

  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /<title>new - proj<\/title>/);
  assert.match(body, /<div class="line-row" id="Lnew-title">\s*<span class="telomere unread w-10" aria-hidden="true"><\/span>\s*<h1 class="line-title"><\/h1>/);
  assert.equal(dataAttribute(body, 'title'), '');
  assert.equal(dataAttribute(body, 'new-page'), 'true');
  assert.doesNotMatch(body, /data-page-id/);
  assert.doesNotMatch(body, /class="related-pages"/);
  assert.match(body, /<script type="module" src="\/assets\/build\/editor\.js"><\/script>/);
});

void test('一覧・ログインの CSP には style-src を追加しない', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const project = await s.storage.ensureProject('proj', s.clock.t);
  await seedPage(s.storage, project.id, 'Alpha', ['line one'], s.clock.t);

  for (const [path, auth] of [['/proj', cookie], ['/login', undefined]] as const) {
    const res = await s.request(path, {}, auth);
    assert.equal(res.headers.get('content-security-policy'), BASE_CSP, path);
  }
});

void test('/edit はクエリを保って正規 URL へ 308 リダイレクトする', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  await s.storage.ensureProject('proj', s.clock.t);

  const plain = await s.request('/proj/Alpha/edit', {}, cookie);
  assert.equal(plain.status, 308);
  assert.equal(plain.headers.get('location'), '/proj/Alpha');

  const queried = await s.request('/proj/Alpha/edit?from=bookmark', {}, cookie);
  assert.equal(queried.status, 308);
  assert.equal(queried.headers.get('location'), '/proj/Alpha?from=bookmark');
});

void test('未ログインの正規 URL は本文を返さず next 付き login へリダイレクトする', async () => {
  const s = await makeServer();
  await s.storage.ensureProject('proj', s.clock.t);

  const res = await s.request('/proj/Alpha');

  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login?next=%2Fproj%2FAlpha');
});

void test('旧 edit URL も未ログインなら正規 URL へ転送する前に認証する', async () => {
  const s = await makeServer();
  const res = await s.request('/proj/Alpha/edit');
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login?next=%2Fproj%2FAlpha%2Fedit');
});

void test('正規 URL の本文はインライン script・style・イベントハンドラ属性を含まない', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  await s.storage.ensureProject('proj', s.clock.t);
  const res = await s.request('/proj/Alpha', {}, cookie);
  const body = await res.text();
  assert.doesNotMatch(body, /<script(?:\s[^>]*)?>\s*(?!<\/script>)/i);
  assert.doesNotMatch(body, /<style(?:\s[^>]*)?>/i);
  assert.doesNotMatch(body, /\son[a-z]+\s*=/i);
});

void test('既存ページの正規 URL は直前の visit を渡して訪問を記録する', async () => {
  const s = await makeServer();
  const account = await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const pageId = await seedPage(s.storage, project.id, 'Alpha', ['line one'], s.clock.t);
  await s.storage.recordVisit(account.accountId, pageId, s.clock.t - 10, 0);

  const res = await s.request('/proj/Alpha', {}, cookie);

  assert.equal(dataAttribute(await res.text(), 'last-seen-version'), '0');
  assert.equal((await s.storage.getVisit(account.accountId, pageId))?.lastSeenVersion, 1);
});

void test('存在しないプロジェクトの正規 URL は HTML 404', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const res = await s.request('/missing/Alpha', {}, cookie);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type') ?? '', /text\/html/);
  assert.match(await res.text(), /プロジェクトが見つかりません/);
});
