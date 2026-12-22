// プロジェクト名の規則（#437）。Cosense に揃え、storage とブラウザの両方がここを使う。
// 既にあるプロジェクトにも同じ規則を当てるので、規則から外れる名前のプロジェクトは作成も import もできない。
// 開く経路は名前を検証しない。

export const MIN_PROJECT_NAME_LENGTH = 2;
export const MAX_PROJECT_NAME_LENGTH = 48;
const ALLOWED_CHARACTERS = /^[a-z0-9-]*$/;
// api・login・files・assets・settings は knot の path。new と projects は Cosense の予約語で、
// projects は作成の画面（/projects/new）にも使う。
const RESERVED_NAMES = new Set(['api', 'login', 'files', 'assets', 'settings', 'new', 'projects']);

export type ProjectNameError = 'invalid' | 'too-short' | 'too-long' | 'reserved';

// 規則に合えば null、合わなければその理由を返す。
export function projectNameError(name: string): ProjectNameError | null {
  if (name.length > MAX_PROJECT_NAME_LENGTH) return 'too-long';
  if (!ALLOWED_CHARACTERS.test(name)) return 'invalid';
  if (name.length < MIN_PROJECT_NAME_LENGTH) return 'too-short';
  if (name.startsWith('-') || name.endsWith('-')) return 'invalid';
  if (RESERVED_NAMES.has(name)) return 'reserved';
  return null;
}
