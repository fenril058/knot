import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { postCommit } from '../../src/client/editor/api.ts';

function answer(t: TestContext, status: number, body: string): void {
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status }));
}
const send = (title = 'Title', page: { pageId?: string; baseVersion: number } = { baseVersion: 0 }) =>
  postCommit('wiki', title, { commitId: 'c', ops: [], ...page });

void test('URL だけで上限を超えるタイトルが断られたら、適用されていない、再送しない失敗として返す（#458）', async (t) => {
  for (const status of [414, 431]) {
    answer(t, status, '');
    assert.deepEqual(await send('あ'.repeat(2000)), { kind: 'bad', message: `HTTP ${status}`, neverApplied: true });
  }
});

// 上限を広げたサーバでは、長いタイトルのページへの前の送信が適用されているかもしれない。
void test('既にあるページへの送信は、URL が長くても、適用されていないとは言い切らず再送する', async (t) => {
  answer(t, 431, '');
  assert.deepEqual(await send('あ'.repeat(2000), { pageId: 'p', baseVersion: 1 }), { kind: 'network' });
});

void test('URL にできない字を含むタイトルでも、例外を投げない', async (t) => {
  answer(t, 200, '{}');
  assert.deepEqual(await send('\uD800'), { kind: 'network' });
});

void test('knot が返した 4xx は、適用されていないとは言い切らない', async (t) => {
  answer(t, 400, JSON.stringify({ message: 'first line must match the URL title' }));
  assert.deepEqual(await send(), { kind: 'bad', message: 'first line must match the URL title', neverApplied: false });
});

// 前の送信が適用されていて応答だけを失ったのかもしれないので、commitId を捨てずに送り直す。
void test('5xx と、読めない応答は、通信の失敗として再送する', async (t) => {
  for (const status of [200, 400, 401, 403, 404, 408, 413, 414, 429, 431, 500, 503]) {
    answer(t, status, '<html></html>');
    assert.deepEqual(await send(), { kind: 'network' }, String(status));
  }
});

void test('4xx の応答を読んでいる途中で通信が切れたら、通信の失敗として再送する', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    start(controller) { controller.error(new TypeError('network error')); },
  }), { status: 409 }));
  assert.deepEqual(await send(), { kind: 'network' });
});
