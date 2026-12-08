import { dedentLine, indentLine } from './indent.ts';

// アウトライン編集（#375）。Cosense のヘルプ「アウトライン編集」の
//   Ctrl + 上下左右: カーソルのある行（範囲選択中は選択した行）を上下左右に移動
//   Alt + 上下左右: カーソルを起点としたブロックを上下左右に移動
// を、行の配列の上の操作として定める。CodeMirror への写しは cm/keymap.ts が行う。
//
// ブロックは、選んだ行と、それより深くインデントされた後続の行。基準の深さは選んだ行の最も浅いインデント。
// 先頭行はタイトル行なので、どの操作もタイトル行を動かさず、タイトル行の上へも動かさない。

export type LineRange = { first: number; last: number };

// 操作の結果。lineMap[i] は元の i 行目の移動先、columnDelta[i] は元の i 行目の行頭に足した字数。
export type OutlineEdit = { lines: string[]; range: LineRange; lineMap: number[]; columnDelta: number[] };

// 字下げの深さ。パーサ（@progfay/scrapbox-parser）と同じく、行頭の空白（全角空白を含む \s）の字数で数える。
function indentWidth(text: string): number {
  return /^\s*/u.exec(text)?.[0].length ?? 0;
}

function baseIndent(lines: readonly string[], range: LineRange): number {
  let base = Infinity;
  for (let index = range.first; index <= range.last; index++) base = Math.min(base, indentWidth(lines[index] ?? ''));
  return base;
}

// range とその子孫の行の最後の行番号。
function blockEnd(lines: readonly string[], range: LineRange): number {
  const base = baseIndent(lines, range);
  let end = range.last;
  while (end + 1 < lines.length && indentWidth(lines[end + 1]!) > base) end++;
  return end;
}

// [first, last] と、その直前の [unitFirst, first - 1] を入れ替える。
function swapWithPrevious(lines: readonly string[], unitFirst: number, first: number, last: number): OutlineEdit {
  const moved = lines.slice(first, last + 1);
  const unit = lines.slice(unitFirst, first);
  const result = [...lines.slice(0, unitFirst), ...moved, ...unit, ...lines.slice(last + 1)];
  const lineMap = lines.map((_, index) => {
    if (index >= first && index <= last) return index - unit.length;
    if (index >= unitFirst && index < first) return index + moved.length;
    return index;
  });
  return { lines: result, range: { first: unitFirst, last: unitFirst + moved.length - 1 }, lineMap, columnDelta: lines.map(() => 0) };
}

function selectionWithin(lines: readonly string[], range: LineRange): boolean {
  return range.first >= 1 && range.first <= range.last && range.last < lines.length;
}

// Ctrl + 上: 選んだ行を 1 行上へ。
export function moveLinesUp(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range) || range.first <= 1) return null;
  return swapWithPrevious(lines, range.first - 1, range.first, range.last);
}

// Ctrl + 下: 選んだ行を 1 行下へ。
export function moveLinesDown(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range) || range.last + 1 >= lines.length) return null;
  const edit = swapWithPrevious(lines, range.first, range.last + 1, range.last + 1);
  return { ...edit, range: { first: range.first + 1, last: range.last + 1 } };
}

// Alt + 上: ブロックを、直前の同じ深さのブロックと入れ替える。直前が親（浅い行）なら、親との間の行、
// それも無ければ親の行と入れ替える。
export function moveBlockUp(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range) || range.first <= 1) return null;
  const base = baseIndent(lines, range);
  const end = blockEnd(lines, range);
  let head = range.first - 1;
  while (head >= 1 && indentWidth(lines[head]!) > base) head--;
  let unitFirst: number;
  if (head >= 1 && indentWidth(lines[head]!) === base) unitFirst = head;
  else unitFirst = head + 1 < range.first ? Math.max(head + 1, 1) : range.first - 1;
  if (unitFirst < 1) return null;
  const edit = swapWithPrevious(lines, unitFirst, range.first, end);
  return { ...edit, range: { first: unitFirst, last: unitFirst + (range.last - range.first) } };
}

// Alt + 下: ブロックを、直後の同じ深さのブロックと入れ替える。直後が浅い行なら、その 1 行と入れ替える
// （ブロックはその行の子になる）。
export function moveBlockDown(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range)) return null;
  const base = baseIndent(lines, range);
  const end = blockEnd(lines, range);
  const next = end + 1;
  if (next >= lines.length) return null;
  const unitLast = indentWidth(lines[next]!) === base ? blockEnd(lines, { first: next, last: next }) : next;
  const unitLength = unitLast - end;
  const edit = swapWithPrevious(lines, range.first, next, unitLast);
  return { ...edit, range: { first: range.first + unitLength, last: range.last + unitLength } };
}

function changeIndent(lines: readonly string[], range: LineRange, last: number, deeper: boolean): OutlineEdit | null {
  if (!selectionWithin(lines, range)) return null;
  // 浅くするときは、基準の行が浅くできなければ何もしない。子だけ浅くすると木の形が変わる。
  if (!deeper && baseIndent(lines, range) === 0) return null;
  const columnDelta = lines.map(() => 0);
  const result = lines.map((text, index) => {
    if (index < range.first || index > last) return text;
    const changed = deeper ? indentLine(text) : dedentLine(text);
    columnDelta[index] = changed.length - text.length;
    return changed;
  });
  return { lines: result, range, lineMap: lines.map((_, index) => index), columnDelta };
}

// Ctrl + 右 / 左: 選んだ行のインデントを変える。
export function indentLines(lines: readonly string[], range: LineRange): OutlineEdit | null {
  return changeIndent(lines, range, range.last, true);
}

export function dedentLines(lines: readonly string[], range: LineRange): OutlineEdit | null {
  return changeIndent(lines, range, range.last, false);
}

// Alt + 右 / 左: ブロックのインデントを変える。
export function indentBlock(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range)) return null;
  return changeIndent(lines, range, blockEnd(lines, range), true);
}

export function dedentBlock(lines: readonly string[], range: LineRange): OutlineEdit | null {
  if (!selectionWithin(lines, range)) return null;
  return changeIndent(lines, range, blockEnd(lines, range), false);
}
