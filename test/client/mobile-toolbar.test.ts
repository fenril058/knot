import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EditorSelection, EditorState } from '@codemirror/state';
import { wrapBrackets } from '../../src/client/editor/cm/mobileToolbar.ts';

void test('wrapBrackets は選択を [ ] で囲み、囲んだ字を選んだままにする', () => {
  const state = EditorState.create({ doc: 'title\nsee page', selection: EditorSelection.range(10, 14) });
  const next = state.update(wrapBrackets(state)).state;
  assert.equal(next.doc.toString(), 'title\nsee [page]');
  assert.deepEqual([next.selection.main.from, next.selection.main.to], [11, 15]);
});

void test('wrapBrackets は選択が無ければ [] を入れて caret をその間に置く', () => {
  const state = EditorState.create({ doc: 'title\nsee ', selection: EditorSelection.cursor(10) });
  const next = state.update(wrapBrackets(state)).state;
  assert.equal(next.doc.toString(), 'title\nsee []');
  assert.equal(next.selection.main.head, 11);
});
