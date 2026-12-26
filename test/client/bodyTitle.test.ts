import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableTitle, bodyTitle, isTitleFromBody } from '../../src/client/editor/bodyTitle.ts';

void test('本文の最初の空でない行を、字下げを除いて返す', () => {
  assert.deepEqual(bodyTitle(['', '', ' \tbody ', 'next']), { lineNumber: 3, text: 'body' });
  assert.equal(bodyTitle(['title', '', ' ']), undefined);
  assert.equal(bodyTitle(['title']), undefined);
});

void test('既にあるタイトルと予約のタイトルには、使われていない番号を付ける', () => {
  assert.equal(availableTitle('Java', new Set()), 'Java');
  assert.equal(availableTitle('Java', new Set(['java', 'java_2'])), 'Java_3');
  assert.equal(availableTitle('New', new Set()), 'New_2');
  assert.equal(availableTitle('..', new Set()), '.._2');
});

void test('長い行は、サロゲートペアを割らずに先頭の 100 文字だけを使う', () => {
  assert.equal(bodyTitle(['', '𠮷'.repeat(101)])?.text, '𠮷'.repeat(100));
  assert.equal(bodyTitle(['', `${'a'.repeat(99)} b`])?.text, 'a'.repeat(99));
});

void test('本文から写したタイトルを、番号を付けたものも含めて見分ける', () => {
  assert.equal(isTitleFromBody(['Java', 'Java']), true);
  assert.equal(isTitleFromBody(['Java_2', ' Java']), true);
  assert.equal(isTitleFromBody(['Java', 'mine']), false);
  assert.equal(isTitleFromBody(['JavaScript', 'Java']), false);
  assert.equal(isTitleFromBody(['Java']), false);
});
