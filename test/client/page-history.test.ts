import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyOps } from '../../src/core/apply.ts';
import { historyRows, parseHistoryCommits, replayHistory, restoreOps, sameBodyAsLatest } from '../../src/client/pageMenu/history.ts';

const commits = [
  {
    version: 1, created: 100, actor: { displayName: 'Alice' },
    ops: [
      { type: 'insert' as const, id: 't', after: '_head', text: 'Old title' },
      { type: 'insert' as const, id: 'a', after: 't', text: 'first' },
    ],
  },
  {
    version: 2, created: 200, actor: null,
    ops: [
      { type: 'update' as const, id: 'a', text: 'first edited' },
      { type: 'insert' as const, id: 'b', after: 'a', text: ' child' },
    ],
  },
  { version: 3, created: 300, actor: { displayName: 'Alice' }, ops: [{ type: 'delete' as const, id: 'a' }] },
];

void test('replayHistory は版 0 から順に行操作を適用し、各版の本文と、その版で変わった行の数を返す', () => {
  const versions = replayHistory(commits);
  assert.deepEqual(versions.map((version) => version.lines.map((line) => line.text)), [
    ['Old title', 'first'],
    ['Old title', 'first edited', ' child'],
    ['Old title', ' child'],
  ]);
  assert.deepEqual(versions.map(({ inserted, updated, deleted }) => [inserted, updated, deleted]), [[2, 0, 0], [1, 1, 0], [0, 0, 1]]);
  assert.deepEqual(versions.map((version) => version.actorName), ['Alice', null, 'Alice']);
  // その版で挿入・更新した行は、updatedVersion がその版になる。
  assert.deepEqual(versions[1]?.lines.map((line) => line.updatedVersion), [1, 2, 2]);
});

void test('restoreOps は最新の版に適用すると、タイトルは最新のまま、本文だけが過去の版になる行操作を返す', () => {
  const renamed = replayHistory([
    ...commits,
    { version: 4, created: 400, actor: null, ops: [{ type: 'update' as const, id: 't', text: 'New title' }] },
  ]);
  const latest = renamed.at(-1)!;
  let next = 0;
  const ops = restoreOps(latest, renamed[1]!, () => `new-${next++}`);
  const restored = applyOps(latest.lines, ops, { userId: '', now: 500, version: 5 });
  assert.deepEqual(restored.map((line) => line.text), ['New title', 'first edited', ' child']);
  // タイトルの行は書き換えない。
  assert.equal(ops.some((op) => op.type !== 'insert' && op.id === 't'), false);
});

void test('sameBodyAsLatest は、本文が最新の版と同じ版（最新の版自身とタイトルだけを変えた版）を見分ける', () => {
  const renamed = replayHistory([
    ...commits,
    { version: 4, created: 400, actor: null, ops: [{ type: 'update' as const, id: 't', text: 'New title' }] },
  ]);
  const latest = renamed.at(-1)!;
  assert.deepEqual(renamed.map((version) => sameBodyAsLatest(latest, version)), [false, false, true, true]);
});

void test('parseHistoryCommits は形の違う応答を受け付けない', () => {
  assert.deepEqual(parseHistoryCommits({ commits }), commits);
  assert.throws(() => parseHistoryCommits({}));
  assert.throws(() => parseHistoryCommits({ commits: [{ version: 1, created: 1, actor: null }] }));
  assert.throws(() => parseHistoryCommits({ commits: [{ version: '1', created: 1, actor: null, ops: [] }] }));
});

void test('historyRows は、その版で削除した行を前の版での位置に差し込み、挿入・更新した行に印を付ける', () => {
  const versions = replayHistory(commits);
  assert.deepEqual(historyRows([], versions[0]!), [
    { text: 'Old title', kind: 'changed' }, { text: 'first', kind: 'changed' },
  ]);
  assert.deepEqual(historyRows(versions[0]!.lines, versions[1]!), [
    { text: 'Old title', kind: 'kept' }, { text: 'first edited', kind: 'changed' }, { text: ' child', kind: 'changed' },
  ]);
  assert.deepEqual(historyRows(versions[1]!.lines, versions[2]!), [
    { text: 'Old title', kind: 'kept' }, { text: 'first edited', kind: 'removed' }, { text: ' child', kind: 'kept' },
  ]);
});

void test('historyRows は末尾で削除した行も残す', () => {
  const versions = replayHistory([
    ...commits.slice(0, 2),
    { version: 3, created: 300, actor: null, ops: [{ type: 'delete' as const, id: 'b' }] },
  ]);
  assert.deepEqual(historyRows(versions[1]!.lines, versions[2]!).map((row) => row.kind), ['kept', 'kept', 'removed']);
});
