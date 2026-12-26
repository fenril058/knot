import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ulid } from '../../src/core/id.ts';
import { encodeTitleForUrl } from '../../src/core/title.ts';
import { seedPage } from '../helpers/pages.ts';
import { loginAs, makeServer } from '../helpers/server.ts';

// URL のタイトルをデコードするのは 1 回だけ（#443）。2 回デコードすると、100% は不正な字になり、%45 は E に、
// a%2Fb は a/b になる。
const cases = [
  { title: '100%', decodedTwice: undefined },
  { title: '%45', decodedTwice: 'E' },
  { title: 'a%2Fb', decodedTwice: 'a/b' },
  { title: '%25', decodedTwice: '%' },
];

for (const { title, decodedTwice } of cases) {
  void test(`タイトルが ${title} のページを、作成・読み出し・リネーム・削除できる`, async () => {
    const s = await makeServer();
    const cookie = await loginAs(s);
    const project = await s.storage.ensureProject('proj', s.clock.t);
    // 2 回デコードしたときのタイトルのページがあっても、取り違えない。
    if (decodedTwice !== undefined) await seedPage(s.storage, project.id, decodedTwice, ['other page'], s.clock.t);
    const segment = encodeTitleForUrl(title);
    const send = (method: string, path: string, body: unknown) => s.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }, cookie);

    const titleId = ulid();
    const created = await send('POST', `/api/knot/pages/proj/${segment}/commits`, {
      commitId: ulid(),
      baseVersion: 0,
      ops: [
        { type: 'insert', id: titleId, after: '_head', text: title },
        { type: 'insert', id: ulid(), after: titleId, text: 'own body' },
      ],
    });
    assert.equal(created.status, 200);
    const { pageId } = await created.json();

    for (const path of [`/api/pages/proj/${segment}`, `/api/pages/v2/proj/${segment}`]) {
      const res = await s.request(path, {}, cookie);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).id, pageId);
    }
    assert.equal(await (await s.request(`/api/pages/proj/${segment}/text`, {}, cookie)).text(), `${title}\nown body`);
    const view = await s.request(`/proj/${segment}`, {}, cookie);
    assert.equal(view.status, 200);
    assert.match(await view.text(), /own body/);
    const history = await s.request(`/api/knot/pages/proj/${segment}/history?pageId=${pageId}`, {}, cookie);
    assert.equal(history.status, 200);
    assert.equal((await history.json()).title, title);

    const pinned = await send('POST', `/api/knot/pages/proj/${segment}/pin`, { pageId, pinned: true });
    assert.equal(pinned.status, 200);
    const replaced = await send('PUT', `/api/knot/pages/proj/${segment}/text`, { pageId, baseVersion: 1, text: `${title}\nreplaced` });
    assert.equal(replaced.status, 200);
    const renamed = await send('POST', `/api/knot/pages/proj/${segment}/rename`, { pageId, baseVersion: 2, newTitle: `${title} 2` });
    assert.equal(renamed.status, 200);
    const { version } = await renamed.json();
    const newSegment = encodeTitleForUrl(`${title} 2`);
    assert.equal(await (await s.request(`/api/pages/proj/${newSegment}/text`, {}, cookie)).text(), `${title} 2\nreplaced`);
    const deleted = await send('DELETE', `/api/knot/pages/proj/${newSegment}`, { pageId, baseVersion: version });
    assert.equal(deleted.status, 200);
    assert.equal((await s.request(`/api/pages/proj/${newSegment}`, {}, cookie)).status, 404);
  });

  void test(`PUT text で、タイトルが ${title} のページを作れる`, async () => {
    const s = await makeServer();
    const cookie = await loginAs(s);
    await s.storage.ensureProject('proj', s.clock.t);
    const res = await s.request(`/api/knot/pages/proj/${encodeTitleForUrl(title)}/text`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseVersion: 0, text: `${title}\nbody` }),
    }, cookie);
    assert.equal(res.status, 200);
  });
}

void test('まだ無いページの画面は、% を含むタイトルをそのまま出す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  await s.storage.ensureProject('proj', s.clock.t);
  const res = await s.request(`/proj/${encodeTitleForUrl('%45')}`, {}, cookie);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /data-title="%45"/);
});

void test('/api/code は、% を含むファイル名のコードブロックを返す', async () => {
  const s = await makeServer();
  const cookie = await loginAs(s);
  const project = await s.storage.ensureProject('proj', s.clock.t);
  await seedPage(s.storage, project.id, 'Code Page', ['code:%45.txt', ' percent', 'code:E.txt', ' other'], s.clock.t);
  const res = await s.request(`/api/code/proj/Code_Page/${encodeURIComponent('%45.txt')}`, {}, cookie);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'percent');
});
