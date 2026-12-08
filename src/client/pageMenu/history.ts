import { applyOps } from '../../core/apply.ts';
import { diffLines } from '../../core/diff.ts';
import type { Line, LineOp } from '../../core/ops.ts';

// ページの履歴（#383）。history API が返すコミットを版 0 から順に適用し、各版の本文を復元する。
// サーバではなくクライアントで復元するのは、Workers の CPU を使わないため。

export type HistoryCommit = {
  version: number;
  created: number;
  actor: { displayName: string } | null;
  ops: LineOp[];
};

export type HistoryVersion = {
  version: number;
  created: number;
  actorName: string | null;
  lines: Line[];
  // その版のコミットが挿入・更新・削除した行の数。
  inserted: number;
  updated: number;
  deleted: number;
};

function isHistoryCommit(value: unknown): value is HistoryCommit {
  if (typeof value !== 'object' || value === null) return false;
  if (!('version' in value) || !('created' in value) || !('actor' in value) || !('ops' in value)) return false;
  const { version, created, actor, ops } = value;
  if (typeof version !== 'number' || typeof created !== 'number' || !Array.isArray(ops)) return false;
  return actor === null || (typeof actor === 'object' && 'displayName' in actor && typeof actor.displayName === 'string');
}

export function parseHistoryCommits(body: unknown): HistoryCommit[] {
  if (typeof body !== 'object' || body === null || !('commits' in body) || !Array.isArray(body.commits)) {
    throw new Error('history response must have commits');
  }
  if (!body.commits.every(isHistoryCommit)) throw new Error('history response has an invalid commit');
  return body.commits;
}

// 行の作者は表示しないので、復元した行の userId は空にする。
export function replayHistory(commits: readonly HistoryCommit[]): HistoryVersion[] {
  let lines: Line[] = [];
  return commits.map((commit) => {
    lines = applyOps(lines, commit.ops, { userId: '', now: commit.created, version: commit.version });
    return {
      version: commit.version,
      created: commit.created,
      actorName: commit.actor?.displayName ?? null,
      lines,
      inserted: commit.ops.filter((op) => op.type === 'insert').length,
      updated: commit.ops.filter((op) => op.type === 'update').length,
      deleted: commit.ops.filter((op) => op.type === 'delete').length,
    };
  });
}

export type HistoryRow = { text: string; kind: 'kept' | 'changed' | 'removed' };

// 版の本文に、その版のコミットが削除した行を元の位置に差し込んだ表示用の行。行操作は行を移動しないので、
// 残った行どうしの順は前の版と同じで、削除した行は前の版での位置に戻せる。
export function historyRows(previous: readonly Line[], current: HistoryVersion): HistoryRow[] {
  const currentIds = new Set(current.lines.map((line) => line.id));
  const previousIndex = new Map(previous.map((line, index) => [line.id, index]));
  const rows: HistoryRow[] = [];
  let next = 0;
  const flushRemoved = (until: number): void => {
    for (; next < until; next++) {
      const line = previous[next]!;
      if (!currentIds.has(line.id)) rows.push({ text: line.text, kind: 'removed' });
    }
  };
  for (const line of current.lines) {
    const index = previousIndex.get(line.id);
    if (index !== undefined && index >= next) {
      flushRemoved(index);
      next = index + 1;
    }
    rows.push({ text: line.text, kind: line.updatedVersion === current.version ? 'changed' : 'kept' });
  }
  flushRemoved(previous.length);
  return rows;
}

function bodyTexts(version: HistoryVersion): string[] {
  return version.lines.slice(1).map((line) => line.text);
}

// 今の本文（最新の版の 2 行目以降）と同じ本文の版。戻しても何も変わらない。
export function sameBodyAsLatest(latest: HistoryVersion, version: HistoryVersion): boolean {
  const latestBody = bodyTexts(latest);
  const body = bodyTexts(version);
  return latestBody.length === body.length && latestBody.every((text, index) => text === body[index]);
}

// 「この版の本文に戻す」で送る行操作。最新の版（サーバ上の今のページ）を基準に、タイトル（1 行目）は今のまま、
// 本文（2 行目以降）だけを過去の版にする。過去の版のタイトルへ戻すとリネームになり、ほかのページのタイトルとの
// 衝突やリンクの扱いが要るため。全文置換の API ではなくエディタと同じ行操作のコミットにするのは、D1 のストレージが
// 全文置換を持たないため。
export function restoreOps(latest: HistoryVersion, version: HistoryVersion, makeId: () => string): LineOp[] {
  const title = latest.lines[0];
  if (title === undefined) return [];
  return diffLines(latest.lines, [title.text, ...bodyTexts(version)], makeId);
}
