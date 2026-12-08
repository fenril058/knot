// 日付の書式の設定（#393）。書式の記号は core/dateFormat.ts。設定はこのブラウザの localStorage に置き、
// 読めないとき（保存していない、壊れている、localStorage が使えない）は既定に戻す。
export type DateSettings = {
  // 今日のページのタイトルの書式。
  dailyPageTitle: string;
  // 日時の挿入の書式。続けて押すと、この順に変わる。
  timestampFormats: string[];
};

export const DEFAULT_DATE_SETTINGS: DateSettings = {
  dailyPageTitle: 'YYYY-MM-DD',
  timestampFormats: ['YYYY-MM-DD', 'YYYY-MM-DD HH:mm', 'HH:mm'],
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
  const dailyPageTitle: unknown = 'dailyPageTitle' in value ? value.dailyPageTitle : undefined;
  const timestampFormats: unknown = 'timestampFormats' in value ? value.timestampFormats : undefined;
  return {
    dailyPageTitle: isFormat(dailyPageTitle) ? dailyPageTitle : DEFAULT_DATE_SETTINGS.dailyPageTitle,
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
