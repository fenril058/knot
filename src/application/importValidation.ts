import { StorageError, type ImportLine } from '../storage/types.ts';

export function validateImportLines(pageTitle: string, lines: ImportLine[]): void {
  if (lines.length === 0) throw new StorageError(`page "${pageTitle}" has no lines`);
  const seen = new Set<string>();
  for (const line of lines) {
    // _head は先頭への挿入のアンカーなので、行の ID にするとコミットの再生が保存した本文と食い違う（#390）。
    // Cosense の行 ID は 24 桁の 16 進数なので、Cosense の export からは来ない。
    if (line.id === '_head') throw new StorageError(`reserved line id in page "${pageTitle}": _head`);
    if (seen.has(line.id)) throw new StorageError(`duplicate line id in page "${pageTitle}": ${line.id}`);
    seen.add(line.id);
  }
}
