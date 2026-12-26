import { isReservedTitle, titleLc } from '../../core/title.ts';

// 新規ページの画面で、タイトル行を空のまま本文を書いたときに、タイトル行へ写す字（#439）。

// 段落をまるごとタイトルにしない。長いタイトルは URL の長さの上限を超え、保存も開くこともできない。
const MAX_LENGTH = 100;

// 本文の最初の空でない行から作るタイトル。無ければ undefined。
export function bodyTitle(texts: readonly string[]): { lineNumber: number; text: string } | undefined {
  const index = texts.findIndex((text, position) => position > 0 && text.trim() !== '');
  if (index === -1) return undefined;
  return { lineNumber: index + 1, text: Array.from(texts[index]!.trim()).slice(0, MAX_LENGTH).join('').trim() };
}

// タイトル行が、本文から写したもの（番号を付けたものも含む）か。回復記録から戻したときに見分ける。
export function isTitleFromBody(texts: readonly string[]): boolean {
  const title = texts[0];
  const body = bodyTitle(texts);
  if (title === undefined || body === undefined || !title.startsWith(body.text)) return false;
  return /^(?:_\d+)?$/u.test(title.slice(body.text.length));
}

// Cosense と同じく、既にあるタイトルなら番号を付ける。タイトルに使えない字のときも同じ。
export function availableTitle(base: string, takenLcs: ReadonlySet<string>): string {
  const usable = (title: string): boolean => !isReservedTitle(title) && !takenLcs.has(titleLc(title));
  if (usable(base)) return base;
  let number = 2;
  while (!usable(`${base}_${number}`)) number += 1;
  return `${base}_${number}`;
}
