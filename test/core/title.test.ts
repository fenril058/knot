import { test } from 'node:test';
import assert from 'node:assert/strict';
import { titleLc, encodeTitleForUrl, decodeTitleSegment, isReservedTitle, isReservedTitleChange } from '../../src/core/title.ts';

void test('小文字化と空白のアンダースコア化', () => {
  assert.equal(titleLc('Foo Bar'), 'foo_bar');
  assert.equal(titleLc('foo_bar'), 'foo_bar');
});

void test('Unicode NFC 正規化（結合文字と合成済み文字を同一視）', () => {
  // 分解形 (カ U+30AB + 結合濁点 U+3099) と合成済み形 (ガ U+30AC)。
  // エディタ等の正規化で潰れないよう Unicode エスケープで記述する。
  assert.equal(titleLc('\u30AB\u3099'), titleLc('\u30AC'));
});

void test('特殊文字を含むタイトルの URL 往復', () => {
  for (const t of ['a/b', 'a?b', 'a#b', 'a%b', 'a b', 'a_b', '日本語 タイトル']) {
    const seg = encodeTitleForUrl(t);
    assert.ok(!seg.includes('/') && !seg.includes('?') && !seg.includes('#'));
    assert.equal(titleLc(decodeTitleSegment(seg)), titleLc(t));
  }
});

void test('URL 上は空白がアンダースコアで見える', () => {
  assert.equal(encodeTitleForUrl('Foo Bar'), 'Foo_Bar');
});

// /:project/new は新規ページの画面なので、照合して new になるタイトルは予約する（#436）。
// URL のパスの . と .. は、ブラウザが区切りとして畳む（%2E と書いても同じ）。/:project/. は /:project/ になり、
// そのタイトルへのコミットの送り先も別の path になるので、. と .. も予約する。
void test('照合して new になるタイトルと、. と .. を予約する', () => {
  for (const title of ['new', 'New', 'NEW', '.', '..']) assert.equal(isReservedTitle(title), true, title);
  for (const title of ['new_', 'new page', 'news', ' new', '', '...', 'a.', '.a', '. ']) {
    assert.equal(isReservedTitle(title), false, title);
  }
});

// 予約より前からある予約のタイトルのページは、照合して同じタイトルのままの書き換え（大文字小文字など）を止めない。
void test('予約のタイトルへの書き換えは、照合して同じタイトルからのときだけ許す', () => {
  assert.equal(isReservedTitleChange('new', undefined), true);
  assert.equal(isReservedTitleChange('.', undefined), true);
  assert.equal(isReservedTitleChange('New', 'Old'), true);
  assert.equal(isReservedTitleChange('New', 'new'), false);
  assert.equal(isReservedTitleChange('.', 'new'), true);
  assert.equal(isReservedTitleChange('news', undefined), false);
});
