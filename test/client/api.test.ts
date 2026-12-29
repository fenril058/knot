import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { postCommit } from '../../src/client/editor/api.ts';

function answer(t: TestContext, status: number, body: string): void {
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status }));
}
const send = () => postCommit('wiki', 'Title', { commitId: 'c', baseVersion: 0, ops: [] });

void test('本文が JSON でない 4xx は、通信の失敗にせず、再送しない失敗として返す（#458）', async (t) => {
  for (const status of [400, 403, 414, 431]) {
    answer(t, status, '');
    assert.deepEqual(await send(), { kind: 'bad', message: `HTTP ${status}` });
    answer(t, status, 'null');
    assert.deepEqual(await send(), { kind: 'bad', message: `HTTP ${status}` });
  }
});

void test('時間をおくと成功しうる応答と、読めない 200 は、通信の失敗として再送する', async (t) => {
  for (const status of [200, 408, 429, 500, 503]) {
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
