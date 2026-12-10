// 日付の書式の設定（#393）。書式の記号は core/dateFormat.ts。設定はこのブラウザの localStorage に置き、
// 読めないとき（保存していない、壊れている、localStorage が使えない）は既定に戻す。
export type DateSettings = {
  // 日時の挿入の書式。続けて押すと、この順に変わる。
  timestampFormats: string[];
};

// Cosense の既定と同じ組み合わせ（日付、月へのリンクを付けた日付、日時）を、ISO 8601 の区切りで書く。
export const DEFAULT_DATE_SETTINGS: DateSettings = {
  timestampFormats: ['YYYY-MM-DD', '[[]YYYY-MM[]]-DD', 'YYYY-MM-DD HH:mm'],
};

const DATE_SETTINGS_KEY = 'knot:date-settings';

function isFormat(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function parseDateSettings(raw: string | null): DateSettings {
  let value: unknown;
  try {
    value = raw === null ? null : JSON.parse(raw);
  } catch {
    value = null;
  }
  if (typeof value !== 'object' || value === null) return DEFAULT_DATE_SETTINGS;
  const timestampFormats: unknown = 'timestampFormats' in value ? value.timestampFormats : undefined;
  return {
    timestampFormats: Array.isArray(timestampFormats) && timestampFormats.length > 0 && timestampFormats.every(isFormat)
      ? timestampFormats
      : DEFAULT_DATE_SETTINGS.timestampFormats,
  };
}

export function loadDateSettings(): DateSettings {
  try {
    return parseDateSettings(window.localStorage.getItem(DATE_SETTINGS_KEY));
  } catch {
    return DEFAULT_DATE_SETTINGS;
  }
}

// 設定の画面（#394）の書式の欄。1 行に 1 つで、空の行は除く。行の前後の空白は書式の一部として残す。
export function formatsFromLines(text: string): string[] {
  return text.split('\n').filter(isFormat);
}

// localStorage が使えないときは投げる。設定の画面がそれを伝える。
export function saveDateSettings(settings: DateSettings): void {
  window.localStorage.setItem(DATE_SETTINGS_KEY, JSON.stringify(settings));
}

export function resetDateSettings(): void {
  window.localStorage.removeItem(DATE_SETTINGS_KEY);
}
