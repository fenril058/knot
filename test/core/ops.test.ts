import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateOps, OpsError, type Line } from '../../src/core/ops.ts';

const line = (id: string, text = 'x'): Line =>
  ({ id, text, created: 1, updated: 1, updatedVersion: 1, userId: 'u1' });

void test('空の ops は OpsError', () => {
  assert.throws(() => validateOps([line('a')], []), OpsError);
});

void test('既存 ID と重複する insert は OpsError', () => {
  assert.throws(
    () => validateOps([line('a')], [{ type: 'insert', id: 'a', after: '_head', text: 't' }]),
    OpsError,
  );
});

// _head を行の ID にする insert は、新しいコミットの入口（commit API と import）で拒否する（#390）。
// validateOps は保存済みのコミットの再生（ページの履歴、エディタ）にも使うので、ここでは拒否しない。
// 拒否すると、そうしたコミットを含むページの履歴がまるごと読めなくなる。
void test('validateOps は _head を ID にする insert を拒否しない（保存済みのコミットを再生できる）', () => {
  assert.doesNotThrow(() => validateOps([line('a')], [{ type: 'insert', id: '_head', after: 'a', text: 't' }]));
});

void test('存在しない行への update は OpsError', () => {
  assert.throws(() => validateOps([line('a')], [{ type: 'update', id: 'zz', text: 't' }]), OpsError);
});

void test('存在しない行への delete は OpsError', () => {
  assert.throws(() => validateOps([line('a')], [{ type: 'delete', id: 'zz' }]), OpsError);
});

void test('同一コミット内で削除済みの行をアンカーにする insert は OpsError', () => {
  assert.throws(
    () =>
      validateOps([line('a'), line('b')], [
        { type: 'delete', id: 'b' },
        { type: 'insert', id: 'c', after: 'b', text: 't' },
      ]),
    OpsError,
  );
});

void test('新規 insert 同士の ID 重複も OpsError', () => {
  assert.throws(
    () =>
      validateOps([line('a')], [
        { type: 'insert', id: 'x', after: '_head', text: 't1' },
        { type: 'insert', id: 'x', after: '_head', text: 't2' },
      ]),
    OpsError,
  );
});

void test('正しい ops 列は例外を投げない', () => {
  validateOps([line('a')], [
    { type: 'insert', id: 'b', after: 'a', text: 't' },
    { type: 'insert', id: 'c', after: 'b', text: 't2' },
    { type: 'update', id: 'a', text: 'edited' },
    { type: 'delete', id: 'b' },
  ]);
});
