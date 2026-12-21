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

// タイトルを newTitle にする書き込みを、予約のために拒むか。currentTitle は書き込む前のタイトルで、ページを作るときは
// undefined。予約する前からある予約のタイトルのページは、照合して同じタイトルのままの書き換え（大文字小文字など）だけ許す。
export function isReservedTitleChange(newTitle: string, currentTitle: string | undefined): boolean {
  if (!isReservedTitle(newTitle)) return false;
  return currentTitle === undefined || titleLc(currentTitle) !== titleLc(newTitle);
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
