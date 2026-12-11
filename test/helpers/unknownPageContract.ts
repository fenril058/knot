import assert from 'node:assert/strict';
import { BadCommitError, UnknownPageError, type Storage } from '../../src/storage/types.ts';

// BadCommitError とは別の型なので、BadCommitError の catch には掛からない。
const isUnknownPage = (error: unknown): boolean => error instanceof UnknownPageError && !(error instanceof BadCommitError);

// 呼び出し元が指定した pageId のページがそのプロジェクトに無いとき（存在しない、別のプロジェクトにある、削除済み）、
// rename と delete は同じ UnknownPageError を投げる（#147）。
export async function assertUnknownPageContract(storage: Storage, projectId: string, actorId: string): Promise<void> {
  const elsewhere = await storage.ensureProject('unknown-page-elsewhere', 100);
  for (const [project, pageId, title] of [
    [elsewhere.id, 'unknown-elsewhere', 'Elsewhere'],
    [projectId, 'unknown-deleted', 'Deleted'],
  ] as const) {
    assert.deepEqual(await storage.commit({
      projectId: project,
      pageId,
      commitId: `${pageId}-commit`,
      baseVersion: 0,
      ops: [{ type: 'insert', id: `${pageId}-title`, after: '_head', text: title }],
      actorId,
      now: 100,
    }), { kind: 'applied', version: 1 }, pageId);
  }
  const deleted = await storage.deletePage({ projectId, pageId: 'unknown-deleted', baseVersion: 1, actorId, now: 110 });
  assert.equal(deleted.kind, 'applied');

  // 削除済みのページは、版の照合を通る版（削除で進んだ版）で送る。
  for (const [pageId, baseVersion] of [
    ['unknown-missing', 1],
    ['unknown-elsewhere', 1],
    ['unknown-deleted', 2],
  ] as const) {
    await assert.rejects(storage.renamePage({
      projectId, pageId, baseVersion, newTitle: 'Renamed', rewriteLinks: false, actorId, now: 120,
    }), isUnknownPage, `rename ${pageId}`);
    await assert.rejects(storage.deletePage({
      projectId, pageId, baseVersion, actorId, now: 120,
    }), isUnknownPage, `delete ${pageId}`);
  }
}
