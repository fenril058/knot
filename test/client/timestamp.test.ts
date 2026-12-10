import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorSelection, EditorState } from '@codemirror/state';
import { timestamp, timestampTransaction } from '../../src/client/editor/cm/timestamp.ts';

const formats = ['YYYY-MM-DD', 'YYYY-MM-DD HH:mm', 'HH:mm'];
const date = new Date(2026, 11, 9, 7, 5);

// 編集画面と同じく複数の選択を許す（cm/lineWysiwyg.ts）。
function stateWith(doc: string, selection: EditorSelection): EditorState {
  return EditorState.create({
    doc, selection, extensions: [EditorState.allowMultipleSelections.of(true), timestamp({ formats: () => formats })],
  });
}

function press(state: EditorState, at = date): EditorState {
  const spec = timestampTransaction(state, formats, at);
  assert.ok(spec !== null);
  return state.update(spec).state;
}

void test('caret の位置に最初の書式の日時を入れ、caret をその後ろに置く', () => {
  const state = press(stateWith('Page\nmemo: ', EditorSelection.single(11)));
  assert.equal(state.doc.toString(), 'Page\nmemo: 2026-12-09');
  assert.equal(state.selection.main.head, state.doc.length);
});

void test('続けて押すと、入れた日時を次の書式に置き換え、最後の次は最初に戻る', () => {
  let state = press(stateWith('Page\n', EditorSelection.single(5)));
  state = press(state);
  assert.equal(state.doc.toString(), 'Page\n2026-12-09 07:05');
  state = press(state);
  assert.equal(state.doc.toString(), 'Page\n07:05');
  state = press(state);
  assert.equal(state.doc.toString(), 'Page\n2026-12-09');
});

void test('選択範囲は日時に置き換える', () => {
  const state = press(stateWith('Page\ndate: TODO', EditorSelection.single(11, 15)));
  assert.equal(state.doc.toString(), 'Page\ndate: 2026-12-09');
});

void test('入れた後に字を打つか caret を動かすと、次に押したときは新しく入れる', () => {
  let typed = press(stateWith('Page\n', EditorSelection.single(5)));
  typed = typed.update({ changes: { from: typed.doc.length, insert: ' ' }, selection: { anchor: typed.doc.length + 1 } }).state;
  assert.equal(press(typed).doc.toString(), 'Page\n2026-12-09 2026-12-09');

  let moved = press(stateWith('Page\n', EditorSelection.single(5)));
  moved = moved.update({ selection: { anchor: 5 } }).state;
  moved = moved.update({ selection: { anchor: moved.doc.length } }).state;
  assert.equal(press(moved).doc.toString(), 'Page\n2026-12-092026-12-09');
});

void test('書式が無ければ何もしない', () => {
  assert.equal(timestampTransaction(stateWith('Page', EditorSelection.single(4)), [], date), null);
});

void test('複数の選択のそれぞれに日時を入れ、続けて押すとそれぞれを入れ直す', () => {
  const selection = EditorSelection.create([EditorSelection.range(5, 8), EditorSelection.range(9, 12)], 1);
  let state = press(stateWith('Page\naaa bbb', selection));
  assert.equal(state.doc.toString(), 'Page\n2026-12-09 2026-12-09');
  assert.deepEqual(state.selection.ranges.map((range) => [range.from, range.to]), [[15, 15], [26, 26]]);
  assert.equal(state.selection.mainIndex, 1);
  state = press(state);
  assert.equal(state.doc.toString(), 'Page\n2026-12-09 07:05 2026-12-09 07:05');
  assert.equal(state.selection.ranges.length, 2);
});
