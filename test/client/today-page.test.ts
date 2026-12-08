import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTodayPageShortcut, todayPageTitle } from '../../src/client/todayPage.ts';

void test('今日のページのタイトルは、設定の書式で書いたローカルの日付', () => {
  assert.equal(todayPageTitle('YYYY-MM-DD', new Date(2026, 11, 9, 23, 59)), '2026-12-09');
  assert.equal(todayPageTitle('YYYY/M/D', new Date(2026, 0, 2)), '2026/1/2');
  assert.equal(todayPageTitle(' YYYY ', new Date(2026, 0, 2)), '2026');
});

void test('Alt + Shift + D を物理的なキーで見る（macOS の Option + Shift + D は字を出す）', () => {
  const key = { code: 'KeyD', altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, isComposing: false };
  assert.equal(isTodayPageShortcut(key), true);
  for (const other of [
    { ...key, code: 'KeyT' },
    { ...key, shiftKey: false },
    { ...key, altKey: false },
    { ...key, ctrlKey: true },
    { ...key, metaKey: true },
    { ...key, isComposing: true },
  ]) {
    assert.equal(isTodayPageShortcut(other), false, JSON.stringify(other));
  }
});
