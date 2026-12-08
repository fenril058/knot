import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginAs, makeServer } from '../helpers/server.ts';

void test('GET /settings: 日付の書式の欄と、設定を読み書きする script を出す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const res = await s.request('/settings', {}, cookie);
  const body = await res.text();

  assert.equal(res.status, 200);
  assert.match(body, /<h1>設定<\/h1>/);
  assert.match(body, /<input[^>]*id="daily-page-title"[^>]*required/);
  assert.match(body, /<textarea[^>]*id="timestamp-formats"[^>]*required/);
  assert.match(body, /<script type="module" src="\/assets\/build\/settings\.js"><\/script>/);
  assert.doesNotMatch(body, /<script>|<style|\son[a-z]+=/i);
});

void test('GET /settings: 未認証ならログインへ移す', async () => {
  const s = await makeServer();
  const res = await s.request('/settings');

  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login?next=%2Fsettings');
});
