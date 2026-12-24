import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginAs, makeServer } from '../helpers/server.ts';

void test('GET /: 認証済みユーザーにプロジェクト一覧とリンクを表示する', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  await s.storage.ensureProject('zeta', s.clock.t);
  await s.storage.ensureProject('alpha', s.clock.t);

  const res = await s.request('/', {}, cookie);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.match(body, /<h1>プロジェクト一覧<\/h1>/);
  assert.match(body, /<a href="\/settings">設定<\/a>/);
  assert.match(body, /href="\/alpha"/);
  assert.match(body, /href="\/zeta"/);
  assert.ok(body.indexOf('/alpha') < body.indexOf('/zeta'));
  // 作成は専用の画面で行い、一覧にはそこへのリンクだけを置く（#437）。
  assert.match(body, /<a href="\/projects\/new">新しいプロジェクト<\/a>/);
  assert.doesNotMatch(body, /<form/);
  assert.doesNotMatch(body, /<script/);
  assert.doesNotMatch(body, /<style|\son[a-z]+=/i);
});

void test('GET /projects/new: 作成の画面を表示する', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);

  const res = await s.request('/projects/new', {}, cookie);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.match(body, /<title>新しいプロジェクト<\/title>/);
  assert.match(body, /<h1>新しいプロジェクト<\/h1>/);
  assert.match(body, /<a href="\/">プロジェクト一覧へ<\/a>/);
  assert.match(body, /<form[^>]*id="create-project-form"/);
  // 49 文字目を打てなくする。規則は Cosense に揃えた（#437）。
  assert.match(body, /<input[^>]*id="create-project-name"[^>]*required[^>]*maxlength="48"/);
  assert.match(body, /<p id="create-project-help">2〜48文字の小文字の英数字とハイフンを使用できます。先頭と末尾は英数字にしてください。<\/p>/);
  assert.match(body, /<p[^>]*id="create-project-error"[^>]*role="alert"[^>]*hidden/);
  // script が動く前に送信させない。有効にするのは new-project.js。
  assert.match(body, /<button type="submit" disabled>プロジェクトを作成<\/button>/);
  assert.match(body, /<script type="module" src="\/assets\/build\/new-project\.js"><\/script>/);
  assert.doesNotMatch(body, /<script>|<style|\son[a-z]+=/i);
});

// projects は予約語なので、新しくは作れない。規則より前からある projects でも、/projects/new は作成の画面になる。
void test('GET /projects/new: projects というプロジェクトがあっても作成の画面を表示する', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  s.db.prepare('INSERT INTO projects (id, name, display_name, created, updated) VALUES (?, ?, ?, ?, ?)')
    .run('legacy-projects', 'projects', 'projects', 1, 1);

  const res = await s.request('/projects/new', {}, cookie);

  assert.equal(res.status, 200);
  assert.match(await res.text(), /<h1>新しいプロジェクト<\/h1>/);
});

void test('GET /projects/new: 未認証なら /login?next=%2Fprojects%2Fnew へリダイレクトする', async () => {
  const s = await makeServer();
  const res = await s.request('/projects/new');

  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login?next=%2Fprojects%2Fnew');
});

void test('GET /: プロジェクトが0件なら案内文を表示する', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const res = await s.request('/', {}, cookie);

  assert.equal(res.status, 200);
  assert.match(await res.text(), /プロジェクトがありません/);
});

void test('GET /: 未認証なら /login?next=%2F へリダイレクトする', async () => {
  const s = await makeServer();
  const res = await s.request('/');

  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login?next=%2F');
});
