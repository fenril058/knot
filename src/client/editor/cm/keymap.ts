import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange, type Text, type TransactionSpec } from '@codemirror/state';
import type { Command, KeyBinding } from '@codemirror/view';
import { indentLine, dedentLine } from '../indent.ts';
import {
  dedentBlock, dedentLines, indentBlock, indentLines, moveBlockDown, moveBlockUp, moveLinesDown, moveLinesUp,
  type LineRange, type OutlineEdit,
} from '../outline.ts';

function changeSelectedLines(
  transform: (text: string) => string,
): KeyBinding['run'] {
  return (view) => {
    const lineStarts = new Set<number>();
    for (const range of view.state.selection.ranges) {
      const first = view.state.doc.lineAt(range.from).number;
      const last = view.state.doc.lineAt(range.to).number;
      for (let number = first; number <= last; number += 1) {
        lineStarts.add(view.state.doc.line(number).from);
      }
    }

    const changes: ChangeSpec[] = [];
    for (const from of lineStarts) {
      const line = view.state.doc.lineAt(from);
      const transformed = transform(line.text);
      if (transformed.length === line.text.length + 1 && transformed.endsWith(line.text)) {
        changes.push({ from, insert: transformed[0] });
      } else if (transformed.length === line.text.length - 1 && line.text.endsWith(transformed)) {
        changes.push({ from, to: from + 1 });
      }
    }
    if (changes.length !== 0) view.dispatch({ changes });
    return true;
  };
}

function insertIcon(userName: string): KeyBinding['run'] {
  return (view) => {
    view.dispatch(view.state.replaceSelection(`[${userName}.icon]`));
    return true;
  };
}

const wrapStrong: KeyBinding['run'] = (view) => {
  const transaction = view.state.changeByRange((range) => {
    const selected = view.state.sliceDoc(range.from, range.to);
    const insert = `[* ${selected}]`;
    const anchor = range.from + 3;
    return {
      changes: { from: range.from, to: range.to, insert },
      range: selected.length === 0
        ? EditorSelection.cursor(anchor)
        : EditorSelection.range(anchor, anchor + selected.length),
    };
  });
  view.dispatch(transaction);
  return true;
};

// 選択が含む行の範囲（0 始まり）。複数行の選択が次の行の行頭で終わるときは、その行を含めない。
function selectedLineRange(doc: Text, from: number, to: number): LineRange {
  const first = doc.lineAt(from).number - 1;
  const endLine = doc.lineAt(to);
  const last = to > from && to === endLine.from && endLine.number - 1 > first ? endLine.number - 2 : endLine.number - 1;
  return { first, last };
}

function mapPosition(doc: Text, edit: OutlineEdit, starts: readonly number[], position: number): number {
  const line = doc.lineAt(position);
  const index = line.number - 1;
  const target = edit.lineMap[index] ?? index;
  const column = Math.min(
    Math.max(0, position - line.from + (edit.columnDelta[index] ?? 0)),
    edit.lines[target]?.length ?? 0,
  );
  return (starts[target] ?? 0) + column;
}

// 選択を、行の移動先へ同じ桁で写す。主選択が次の行の行頭で終わるとき（行全体を選んだとき）、その端は操作した
// 最後の行の次の行頭へ写す。次の行は操作の対象ではないので、その行の移動先へ写すと別の行を選んでしまう。
function mapRange(
  doc: Text, edit: OutlineEdit, starts: readonly number[], range: SelectionRange, lineRange: LineRange | undefined,
): SelectionRange {
  const map = (position: number): number => {
    if (lineRange !== undefined && position === range.to && range.to > range.from && doc.lineAt(position).number - 1 > lineRange.last) {
      const target = edit.lineMap[lineRange.last] ?? lineRange.last;
      return (starts[target] ?? 0) + (edit.lines[target]?.length ?? 0) + 1;
    }
    return mapPosition(doc, edit, starts, position);
  };
  return EditorSelection.range(map(range.anchor), map(range.head));
}

// outline.ts の行の操作を、変わった行だけを置き換える 1 つの transaction にする。操作するのは主選択の行で、
// ほかの選択は消さずに、それぞれの行の移動先へ写す。本文が変わらない操作（同じ字の行どうしの入れ替え）でも
// 選択は動かす。操作できないとき（タイトル行など）は null。
export function outlineTransaction(
  state: EditorState,
  operation: (lines: readonly string[], range: LineRange) => OutlineEdit | null,
  userEvent: string,
): TransactionSpec | null {
  const { doc, selection } = state;
  const main = selection.main;
  const lines = Array.from(doc.iterLines());
  const lineRange = selectedLineRange(doc, main.from, main.to);
  const edit = operation(lines, lineRange);
  if (edit === null) return null;
  const starts: number[] = [];
  let offset = 0;
  for (const text of edit.lines) {
    starts.push(offset);
    offset += text.length + 1;
  }
  const mapped = EditorSelection.create(
    selection.ranges.map((range, index) => mapRange(doc, edit, starts, range, index === selection.mainIndex ? lineRange : undefined)),
    selection.mainIndex,
  );
  let firstChanged = 0;
  while (firstChanged < lines.length && lines[firstChanged] === edit.lines[firstChanged]) firstChanged++;
  if (firstChanged === lines.length) return { selection: mapped, scrollIntoView: true, userEvent };
  let lastChanged = lines.length - 1;
  while (lastChanged > firstChanged && lines[lastChanged] === edit.lines[lastChanged]) lastChanged--;
  return {
    changes: {
      from: doc.line(firstChanged + 1).from,
      to: doc.line(lastChanged + 1).to,
      insert: edit.lines.slice(firstChanged, lastChanged + 1).join('\n'),
    },
    selection: mapped,
    scrollIntoView: true,
    userEvent,
  };
}

// どの場合もキーを消費する。操作できないとき（タイトル行など）に CodeMirror の既定の割り当て（行の入れ替えなど）へ
// 落ちると、タイトル行を動かしてしまう。
export function outlineCommand(
  operation: (lines: readonly string[], range: LineRange) => OutlineEdit | null,
  userEvent: string,
): Command {
  return (view) => {
    const transaction = outlineTransaction(view.state, operation, userEvent);
    if (transaction !== null) view.dispatch(transaction);
    return true;
  };
}

// Cosense のヘルプ「アウトライン編集」（#375）。Ctrl + 上下左右は行（範囲選択中は選んだ行）、Alt + 上下左右は
// ブロックを動かす。Windows の Cosense でも Ctrl + 左右でインデントが変わった（Zen ブラウザで観測）ので、
// Ctrl + 左右はどの OS でもアウトライン編集に使い、Windows / Linux の単語単位の移動より優先する。macOS の
// Alt + 左右（単語単位の移動）は、Cosense での挙動を観測していないので変えない。
const outlineKeymap: KeyBinding[] = [
  { key: 'Ctrl-ArrowUp', run: outlineCommand(moveLinesUp, 'move.line') },
  { key: 'Ctrl-ArrowDown', run: outlineCommand(moveLinesDown, 'move.line') },
  { key: 'Alt-ArrowUp', run: outlineCommand(moveBlockUp, 'move.line') },
  { key: 'Alt-ArrowDown', run: outlineCommand(moveBlockDown, 'move.line') },
  { key: 'Ctrl-ArrowRight', run: outlineCommand(indentLines, 'input.indent') },
  { key: 'Ctrl-ArrowLeft', run: outlineCommand(dedentLines, 'delete.dedent') },
  { win: 'Alt-ArrowRight', linux: 'Alt-ArrowRight', run: outlineCommand(indentBlock, 'input.indent') },
  { win: 'Alt-ArrowLeft', linux: 'Alt-ArrowLeft', run: outlineCommand(dedentBlock, 'delete.dedent') },
];

export function editorKeymap(userName: string): KeyBinding[] {
  return [
    { key: 'Mod-i', run: insertIcon(userName) },
    { key: 'Mod-b', run: wrapStrong },
    { key: 'Tab', run: changeSelectedLines(indentLine) },
    { key: 'Shift-Tab', run: changeSelectedLines(dedentLine) },
    ...outlineKeymap,
  ];
}
