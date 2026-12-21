import assert from 'node:assert/strict';
import { BadCommitError, type Storage } from '../../src/storage/types.ts';

export const isReservedTitleError = (error: unknown): boolean =>
  error instanceof BadCommitError && error.message.startsWith('reserved title');

// /:project/new は新規ページの画面なので、タイトルの new は予約する（#436）。URL のパスで区切りとして畳まれる
// . と .. も予約する。予約のタイトルへの書き込み（作成、タイトル行の書き換え、リネーム）は、どの経路でも
// BadCommitError で拒否する。本文の置き換え（replacePageText）は D1 に無いので、SQLite のテストで確かめる。
export async function assertReservedTitleContract(storage: Storage, projectId: string, actorId: string): Promise<void> {
  for (const title of ['new', 'New', '.', '..']) {
    await assert.rejects(storage.commit({
      projectId,
      pageId: `reserved-create-${title}`,
      commitId: `reserved-create-${title}-commit`,
      baseVersion: 0,
      ops: [{ type: 'insert', id: `reserved-create-${title}-title`, after: '_head', text: title }],
      actorId,
      now: 100,
    }), isReservedTitleError, `create ${title}`);
  }
  for (const titleLc of ['new', '.', '..']) assert.equal(await storage.getPageByTitle(projectId, titleLc), null, titleLc);

  assert.deepEqual(await storage.commit({
    projectId,
    pageId: 'reserved-existing',
    commitId: 'reserved-existing-commit',
    baseVersion: 0,
    ops: [
      { type: 'insert', id: 'reserved-existing-title', after: '_head', text: 'Old' },
      { type: 'insert', id: 'reserved-existing-body', after: 'reserved-existing-title', text: 'body' },
    ],
    actorId,
    now: 100,
  }), { kind: 'applied', version: 1 });
  await assert.rejects(storage.commit({
    projectId,
    pageId: 'reserved-existing',
    commitId: 'reserved-existing-update',
    baseVersion: 1,
    ops: [{ type: 'update', id: 'reserved-existing-title', text: 'NEW' }],
    actorId,
    now: 110,
  }), isReservedTitleError, 'update the title line to NEW');
  for (const newTitle of ['new', '..']) {
    await assert.rejects(storage.renamePage({
      projectId, pageId: 'reserved-existing', baseVersion: 1, newTitle, rewriteLinks: true, actorId, now: 110,
    }), isReservedTitleError, `rename to ${newTitle}`);
  }
  const unchanged = await storage.getPageById('reserved-existing');
  assert.equal(unchanged?.title, 'Old');
  assert.equal(unchanged?.version, 1);

  // new を含むだけのタイトルは予約しない。
  assert.deepEqual(await storage.commit({
    projectId,
    pageId: 'reserved-existing',
    commitId: 'reserved-existing-news',
    baseVersion: 1,
    ops: [{ type: 'update', id: 'reserved-existing-title', text: 'new page' }],
    actorId,
    now: 120,
  }), { kind: 'applied', version: 2 });
}
