export function titleLc(title: string): string {
  return title.normalize('NFC').toLowerCase().replaceAll(' ', '_');
}

// 照合したタイトルがこれらになるページは作らない。
// - new: /:project/new は新規ページの画面（#436）。Cosense も new をタイトルにせず、/:project/new を常に新規ページの
//   画面に使う。
// - . と ..: URL のパスでは、ブラウザが区切りとして畳む（%2E と書いても同じ）。/:project/. は /:project/ になって
//   そのページを開けず、そのタイトルへのコミットも別の path へ届く（#438 のレビュー）。
const RESERVED_TITLE_LCS: ReadonlySet<string> = new Set(['new', '.', '..']);

export function isReservedTitle(title: string): boolean {
  return RESERVED_TITLE_LCS.has(titleLc(title));
}

// タイトルの長さの上限（UTF-16 の単位）。タイトルは URL に入り、1 文字が最大 9 バイトにエンコードされる。Node.js の
// ヘッダと Cloudflare Workers の URL の上限（どちらも既定で 16 KB）を超えると、保存できず、ページも開けない（#458）。
export const MAX_TITLE_LENGTH = 500;

// タイトルを newTitle にする書き込みを、予約のために拒むか。currentTitle は書き込む前のタイトルで、ページを作るときは
// undefined。予約する前からある予約のタイトルのページは、照合して同じタイトルのままの書き換え（大文字小文字など）だけ許す。
export function isReservedTitleChange(newTitle: string, currentTitle: string | undefined): boolean {
  if (!isReservedTitle(newTitle)) return false;
  return currentTitle === undefined || titleLc(currentTitle) !== titleLc(newTitle);
}

// タイトル行を newTitle にする書き込みを、長すぎるために拒むか。currentTitle は書き込む前のタイトル行。上限より前からある長いタイトルのページ（import したものを
// 含む）は、タイトルを変えない編集だけ許す。照合して同じタイトルでも長さは変わりうるので、titleLc では比べない。
export function isTooLongTitleChange(newTitle: string, currentTitle: string | undefined): boolean {
  return newTitle.length > MAX_TITLE_LENGTH && newTitle !== currentTitle;
}

export function encodeTitleForUrl(title: string): string {
  return encodeURIComponent(title.replaceAll(' ', '_'));
}

export function pageHref(projectName: string, title: string): string {
  return `/${encodeURIComponent(projectName)}/${encodeTitleForUrl(title)}`;
}

export function decodeTitleSegment(segment: string): string {
  return decodeURIComponent(segment);
}
