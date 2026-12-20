export function titleLc(title: string): string {
  return title.normalize('NFC').toLowerCase().replaceAll(' ', '_');
}

// /:project/new は新規ページの画面（#436）なので、照合して new になるタイトルのページは作らない。Cosense も new を
// タイトルにせず、/:project/new を常に新規ページの画面に使う。
const RESERVED_TITLE_LC = 'new';

export function isReservedTitle(title: string): boolean {
  return titleLc(title) === RESERVED_TITLE_LC;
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
