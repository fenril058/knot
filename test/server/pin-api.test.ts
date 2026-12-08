import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../helpers/server.ts';
import { seedPage } from '../helpers/pages.ts';
import { pinValue } from '../../src/core/pin.ts';

async function pin(
  s: Awaited<ReturnType<typeof makeServer>>, cookie: string, path: string, body: unknown,
): Promise<Response> {
  return s.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, cookie);
}

void test('pin でページをピン留めし、一覧の先頭に並べ、解除すると戻す。本文と版は変えない', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const older = await seedPage(s.storage, project.id, 'Older', ['old'], s.clock.t);
  await seedPage(s.storage, project.id, 'Newer', ['new'], s.clock.t + 10);

  const pinned = await pin(s, cookie, '/api/knot/pages/proj/Older/pin', { pageId: older, pinned: true });
  assert.equal(pinned.status, 200);
  assert.deepEqual(await pinned.json(), { pinned: true });
  const page = await s.storage.getPageById(older);
  assert.equal(page?.pinned, pinValue(s.clock.t));
  assert.equal(page?.version, 1);
  // プロジェクトのページ一覧（web）は、ピン留めしたページを更新日時の順より前に置く。
  const html = await (await s.request('/proj', {}, cookie)).text();
  assert.ok(html.indexOf('Older') < html.indexOf('Newer'));
  assert.match(html, /class="card pinned"/);

  const unpinned = await pin(s, cookie, '/api/knot/pages/proj/Older/pin', { pageId: older, pinned: false });
  assert.equal(unpinned.status, 200);
  assert.equal((await s.storage.getPageById(older))?.pinned, 0);
});

void test('ピン留めしたページどうしは、ピン留めした順に並ぶ。ピン留め済みをもう一度ピン留めしても順は変えない', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const older = await seedPage(s.storage, project.id, 'Older', ['old'], s.clock.t);
  const newer = await seedPage(s.storage, project.id, 'Newer', ['new'], s.clock.t + 10);
  await seedPage(s.storage, project.id, 'Plain', ['plain'], s.clock.t + 20);

  // 更新の古い Older を先にピン留めする。更新順なら Newer が前に来る。
  s.clock.t += 100;
  const olderPinnedAt = s.clock.t;
  await pin(s, cookie, '/api/knot/pages/proj/Older/pin', { pageId: older, pinned: true });
  s.clock.t += 100;
  await pin(s, cookie, '/api/knot/pages/proj/Newer/pin', { pageId: newer, pinned: true });
  s.clock.t += 100;
  await pin(s, cookie, '/api/knot/pages/proj/Older/pin', { pageId: older, pinned: true });

  const html = await (await s.request('/proj', {}, cookie)).text();
  const order = ['Older', 'Newer', 'Plain'].map((title) => html.indexOf(`<h2>${title}</h2>`));
  assert.ok(order[0]! >= 0 && order[0]! < order[1]! && order[1]! < order[2]!, JSON.stringify(order));
  // 値は Cosense の API の pin と同じく、Number.MAX_SAFE_INTEGER からピン留めした時刻（秒）を引いたもの。
  assert.equal((await s.storage.getPageById(older))?.pinned, Number.MAX_SAFE_INTEGER - olderPinnedAt);
});

void test('pin は別プロジェクトのページ・削除済みのページ・無いページを 404 にし、ピン留めしない', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const other = await s.storage.ensureProject('other', s.clock.t);
  const elsewhere = await seedPage(s.storage, other.id, 'Elsewhere', ['x'], s.clock.t);
  const doomed = await seedPage(s.storage, project.id, 'Doomed', ['x'], s.clock.t);
  const deleted = await s.storage.deletePage({ projectId: project.id, pageId: doomed, baseVersion: 1, actorId: 'u', now: s.clock.t });
  assert.equal(deleted.kind, 'applied');

  for (const pageId of [elsewhere, doomed, 'missing']) {
    const res = await pin(s, cookie, '/api/knot/pages/proj/Any/pin', { pageId, pinned: true });
    assert.equal(res.status, 404, pageId);
  }
  assert.equal((await s.storage.getPageById(elsewhere))?.pinned, 0);
  assert.equal((await s.storage.getPageById(doomed))?.pinned, 0);
});

void test('pin は pageId と真偽値の pinned が無ければ 400', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const pageId = await seedPage(s.storage, project.id, 'Page', ['x'], s.clock.t);
  for (const body of [{ pinned: true }, { pageId, pinned: 1 }, { pageId: '', pinned: true }, null]) {
    const res = await pin(s, cookie, '/api/knot/pages/proj/Page/pin', body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
});
