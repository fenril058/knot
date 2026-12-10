import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorSelection, EditorState } from '@codemirror/state';
import { outlineTransaction } from '../../src/client/editor/cm/keymap.ts';
import { dedentLines, moveBlockDown, moveLinesDown } from '../../src/client/editor/outline.ts';

function stateOf(doc: string, selection: EditorSelection): EditorState {
  return EditorState.create({ doc, selection, extensions: EditorState.allowMultipleSelections.of(true) });
}

void test('行全体を選んで動かすと、選択は動かした行のまま', () => {
  // 'A\n' を次の行の行頭まで選ぶ。
  const state = stateOf('title\nA\nB\nC', EditorSelection.single(6, 8));
  const next = state.update(outlineTransaction(state, moveLinesDown, 'move.line')!).state;
  assert.equal(next.doc.toString(), 'title\nB\nA\nC');
  assert.equal(next.sliceDoc(next.selection.main.from, next.selection.main.to), 'A\n');
});

void test('同じ字の行と入れ替えても、caret は動かした行の移動先へ移る', () => {
  const state = stateOf('title\nA\nA\nB', EditorSelection.single(7));
  const next = state.update(outlineTransaction(state, moveLinesDown, 'move.line')!).state;
  assert.equal(next.doc.toString(), 'title\nA\nA\nB');
  assert.equal(next.doc.lineAt(next.selection.main.head).number, 3);
  const again = next.update(outlineTransaction(next, moveLinesDown, 'move.line')!).state;
  assert.equal(again.doc.toString(), 'title\nA\nB\nA');
  assert.equal(again.doc.lineAt(again.selection.main.head).number, 4);
});

void test('複数の選択は消さず、それぞれの行の移動先へ写す', () => {
  // 主選択は A の行、もう 1 つは C の行。
  const state = stateOf('title\nA\nB\nC', EditorSelection.create([EditorSelection.cursor(7), EditorSelection.cursor(11)], 0));
  const next = state.update(outlineTransaction(state, moveLinesDown, 'move.line')!).state;
  assert.equal(next.doc.toString(), 'title\nB\nA\nC');
  assert.deepEqual(next.selection.ranges.map((range) => next.doc.lineAt(range.head).text), ['A', 'C']);
});

void test('全角空白で字下げした行も、ブロックの子として一緒に動き、浅くできる', () => {
  const state = stateOf('title\nA\n　child\nB', EditorSelection.single(7));
  const moved = state.update(outlineTransaction(state, moveBlockDown, 'move.line')!).state;
  assert.equal(moved.doc.toString(), 'title\nB\nA\n　child');
  const child = moved.doc.line(4);
  const atChild = moved.update({ selection: EditorSelection.single(child.to) }).state;
  const dedented = atChild.update(outlineTransaction(atChild, dedentLines, 'delete.dedent')!).state;
  assert.equal(dedented.doc.toString(), 'title\nB\nA\nchild');
});
