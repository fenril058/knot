import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps } from '../../src/core/apply.ts';
import type { Line, LineOp } from '../../src/core/ops.ts';
import { makeServer } from '../helpers/server.ts';
import { seedPage } from '../helpers/pages.ts';

type HistoryCommit = { version: number; created: number; actor: { id: string; displayName: string } | null; ops: LineOp[] };

void test('history はすべてのコミットを版の昇順で返し、行操作を順に適用すると各版の本文になる', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const pageId = await seedPage(s.storage, project.id, 'Page', ['first'], s.clock.t);
  const v1 = await s.storage.getPageById(pageId);
  await s.storage.commit({
    projectId: project.id, pageId, commitId: 'c2', baseVersion: 1,
    ops: [{ type: 'update', id: v1!.lines[1]!.id, text: 'second' }, { type: 'insert', id: 'added', after: v1!.lines[1]!.id, text: 'added' }],
    actorId: 'someone', now: s.clock.t + 5,
  });
  const renamed = await s.storage.renamePage({
    projectId: project.id, pageId, baseVersion: 2, newTitle: 'Renamed', rewriteLinks: false, actorId: 'someone', now: s.clock.t + 9,
  });
  assert.equal(renamed.kind, 'applied');

  // 編集中にタイトル行を書き換えても指せるよう、URL のタイトルではなく pageId で識別する。
  const res = await s.request(`/api/knot/pages/proj/Page/history?pageId=${pageId}`, {}, cookie);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.pageId, pageId);
  assert.equal(body.title, 'Renamed');
  assert.equal(body.version, 3);
  assert.deepEqual(body.commits.map((commit: HistoryCommit) => [commit.version, commit.created]), [[1, s.clock.t], [2, s.clock.t + 5], [3, s.clock.t + 9]]);

  let lines: Line[] = [];
  const texts: string[][] = [];
  for (const commit of body.commits) {
    lines = applyOps(lines, commit.ops, { userId: 'x', now: commit.created, version: commit.version });
    texts.push(lines.map((line) => line.text));
  }
  assert.deepEqual(texts, [['Page', 'first'], ['Page', 'second', 'added'], ['Renamed', 'second', 'added']]);
});

void test('history は作者の Actor を表示名つきで返す', async () => {
  const s = await makeServer();
  const account = await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  await s.storage.ensureProject('proj', s.clock.t);
  const created = await s.request('/api/knot/pages/proj/Mine/commits', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commitId: 'mine-1', baseVersion: 0, ops: [{ type: 'insert', id: 't', after: '_head', text: 'Mine' }] }),
  }, cookie);
  assert.equal(created.status, 200);
  const page = await s.storage.getPageByTitle((await s.storage.getProject('proj'))!.id, 'mine');
  const res = await s.request(`/api/knot/pages/proj/Mine/history?pageId=${page!.id}`, {}, cookie);
  const body = await res.json();
  assert.equal(body.commits[0]?.actor?.id, account.actorId);
  assert.equal(body.commits[0]?.actor?.displayName, 'alice');
});

void test('history は別プロジェクト・削除済み・無いページを 404、pageId が無ければ 400 にする', async () => {
  const s = await makeServer();
  await s.addAccount('alice', 'pw12345678');
  const cookie = await s.login('alice', 'pw12345678');
  const project = await s.storage.ensureProject('proj', s.clock.t);
  const other = await s.storage.ensureProject('other', s.clock.t);
  const elsewhere = await seedPage(s.storage, other.id, 'Elsewhere', ['x'], s.clock.t);
  const doomed = await seedPage(s.storage, project.id, 'Doomed', ['x'], s.clock.t);
  await s.storage.deletePage({ projectId: project.id, pageId: doomed, baseVersion: 1, actorId: 'u', now: s.clock.t });
  for (const pageId of [elsewhere, doomed, 'missing']) {
    const res = await s.request(`/api/knot/pages/proj/Any/history?pageId=${pageId}`, {}, cookie);
    assert.equal(res.status, 404, pageId);
  }
  assert.equal((await s.request('/api/knot/pages/proj/Any/history', {}, cookie)).status, 400);
  assert.equal((await s.request(`/api/knot/pages/proj/Any/history?pageId=${doomed}`)).status, 401);
});
