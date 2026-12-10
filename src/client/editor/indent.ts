export function indentLine(text: string): string {
  return ` ${text}`;
}

// 行頭の空白を 1 字消す。パーサは全角空白も字下げとして数えるので、全角空白も消す。
export function dedentLine(text: string): string {
  return /^\s/u.test(text) ? text.slice(1) : text;
}
