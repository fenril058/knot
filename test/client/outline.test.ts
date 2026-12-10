import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dedentBlock, dedentLines, indentBlock, indentLines, moveBlockDown, moveBlockUp, moveLinesDown, moveLinesUp,
} from '../../src/client/editor/outline.ts';

const page = ['title', 'A', ' a1', '  a2', 'B', ' b1', 'C'];

void test('moveBlockUp はブロックを直前の同じ深さのブロックと入れ替え、選択をブロックの先頭へ移す', () => {
  const edit = moveBlockUp(page, { first: 4, last: 4 });
  assert.deepEqual(edit?.lines, ['title', 'B', ' b1', 'A', ' a1', '  a2', 'C']);
  assert.deepEqual(edit?.range, { first: 1, last: 1 });
  assert.deepEqual(edit?.lineMap, [0, 3, 4, 5, 1, 2, 6]);
});

void test('moveBlockDown はブロックを直後の同じ深さのブロックと入れ替える', () => {
  const edit = moveBlockDown(page, { first: 1, last: 1 });
  assert.deepEqual(edit?.lines, ['title', 'B', ' b1', 'A', ' a1', '  a2', 'C']);
  assert.deepEqual(edit?.range, { first: 3, last: 3 });
});

void test('moveBlockUp は直前が親の行なら、ブロックを親の行と入れ替える', () => {
  const edit = moveBlockUp(['title', 'A', ' X', '  x1', ' Y'], { first: 2, last: 2 });
  assert.deepEqual(edit?.lines, ['title', ' X', '  x1', 'A', ' Y']);
});

void test('moveBlockDown は直後が浅い行なら、その 1 行と入れ替えてその行の子にする', () => {
  const edit = moveBlockDown(['title', 'A', ' X', '  x1', 'B', ' b1'], { first: 2, last: 2 });
  assert.deepEqual(edit?.lines, ['title', 'A', 'B', ' X', '  x1', ' b1']);
  assert.deepEqual(edit?.range, { first: 3, last: 3 });
});

void test('ブロックの移動はタイトル行を動かさず、タイトル行の上へも動かさない', () => {
  assert.equal(moveBlockUp(page, { first: 1, last: 1 }), null);
  assert.equal(moveBlockUp(page, { first: 0, last: 0 }), null);
  assert.equal(moveBlockDown(page, { first: 0, last: 0 }), null);
  assert.equal(moveBlockDown(page, { first: 6, last: 6 }), null);
});

void test('moveLinesUp / moveLinesDown は子の行を連れずに選んだ行だけを動かす', () => {
  assert.deepEqual(moveLinesUp(page, { first: 4, last: 4 })?.lines, ['title', 'A', ' a1', 'B', '  a2', ' b1', 'C']);
  assert.deepEqual(moveLinesDown(page, { first: 2, last: 3 })?.lines, ['title', 'A', 'B', ' a1', '  a2', ' b1', 'C']);
  assert.deepEqual(moveLinesDown(page, { first: 2, last: 3 })?.range, { first: 3, last: 4 });
  assert.equal(moveLinesUp(page, { first: 1, last: 1 }), null);
  assert.equal(moveLinesDown(page, { first: 0, last: 0 }), null);
});

void test('indentBlock / dedentBlock は子の行も含めてインデントを変える', () => {
  assert.deepEqual(indentBlock(page, { first: 1, last: 1 })?.lines, ['title', ' A', '  a1', '   a2', 'B', ' b1', 'C']);
  assert.deepEqual(dedentBlock(page, { first: 2, last: 2 })?.lines, ['title', 'A', 'a1', ' a2', 'B', ' b1', 'C']);
  assert.deepEqual(dedentBlock(page, { first: 2, last: 2 })?.columnDelta, [0, 0, -1, -1, 0, 0, 0]);
});

void test('基準の行が浅くできないとき、dedentBlock / dedentLines は子だけを浅くしない', () => {
  assert.equal(dedentBlock(page, { first: 1, last: 1 }), null);
  assert.equal(dedentLines(page, { first: 1, last: 2 }), null);
});

void test('indentLines / dedentLines は選んだ行だけのインデントを変える', () => {
  assert.deepEqual(indentLines(page, { first: 2, last: 2 })?.lines, ['title', 'A', '  a1', '  a2', 'B', ' b1', 'C']);
  assert.deepEqual(dedentLines(page, { first: 2, last: 3 })?.lines, ['title', 'A', 'a1', ' a2', 'B', ' b1', 'C']);
  assert.equal(indentLines(page, { first: 0, last: 0 }), null);
});
