import { normalizeLines, type CosenseExport } from '../core/cosense.ts';
import { StorageError, type ImportLine } from '../storage/types.ts';

function validateLineIds(pageTitle: string, ids: Iterable<string>): void {
  const seen = new Set<string>();
  for (const id of ids) {
    // _head は先頭への挿入のアンカーなので、行の ID にするとコミットの再生が保存した本文と食い違う（#390）。
    // Cosense の行 ID は 24 桁の 16 進数なので、Cosense の export からは来ない。
    if (id === '_head') throw new StorageError(`reserved line id in page "${pageTitle}": _head`);
    if (seen.has(id)) throw new StorageError(`duplicate line id in page "${pageTitle}": ${id}`);
    seen.add(id);
  }
}

// 1 ページの行を保存する直前の検査。importPage がトランザクションの中で使う。
export function validateImportLines(pageTitle: string, lines: ImportLine[]): void {
  if (lines.length === 0) throw new StorageError(`page "${pageTitle}" has no lines`);
  validateLineIds(pageTitle, lines.map((line) => line.id));
}

// 入力だけで決まる不正を、永続化を始める前に、すべてのページについて確かめる（#130）。後ろのページが不正なとき、
// プロジェクト・表示名・Actor・前のページを書いてから失敗することはない。
// 行 ID の無い行には import が新しい ID を振るので、ここでは入力にある ID だけを見る。
export function validateImportPages(exp: CosenseExport): void {
  for (const page of exp.pages) {
    const lines = normalizeLines(page);
    if (lines.length === 0) throw new StorageError(`page "${page.title}" has no lines`);
    validateLineIds(page.title, lines.flatMap(({ id }) => id === null ? [] : [id]));
  }
}
