import assert from 'node:assert/strict';
import { MAX_TITLE_LENGTH } from '../../src/core/title.ts';
import { BadCommitError, type Storage } from '../../src/storage/types.ts';

export const isLongTitleError = (error: unknown): boolean =>
  error instanceof BadCommitError && error.message.startsWith('title too long');

// 長すぎるタイトルのページは URL の上限を超えて開けなくなるので、どの書き込みでも作らない（#458）。
export async function assertLongTitleContract(storage: Storage, projectId: string, actorId: string): Promise<void> {
  const longest = 'あ'.repeat(MAX_TITLE_LENGTH);
  const create = (id: string, text: string) => storage.commit({
    projectId, pageId: id, commitId: `${id}-commit`, baseVersion: 0,
    ops: [{ type: 'insert', id: `${id}-title`, after: '_head', text }], actorId, now: 100,
  });
  await assert.rejects(create('long-create', `${longest}い`), isLongTitleError);
  assert.equal(await storage.getPageById('long-create'), null);
  assert.deepEqual(await create('long-limit', longest), { kind: 'applied', version: 1 });

  await create('long-existing', 'Short');
  await assert.rejects(storage.commit({
    projectId, pageId: 'long-existing', commitId: 'long-update', baseVersion: 1,
    ops: [{ type: 'update', id: 'long-existing-title', text: `${longest}う` }], actorId, now: 110,
  }), isLongTitleError);
  await assert.rejects(storage.renamePage({
    projectId, pageId: 'long-existing', baseVersion: 1, newTitle: `${longest}う`, rewriteLinks: true, actorId, now: 110,
  }), isLongTitleError);
  assert.equal((await storage.getPageById('long-existing'))?.title, 'Short');

  // 照合して同じタイトルでも、長さは変わりうる（NFC の 1 文字が NFD では 3 文字になる）。
  const composed = '각'.repeat(MAX_TITLE_LENGTH);
  await create('long-nfc', composed);
  await assert.rejects(storage.renamePage({
    projectId, pageId: 'long-nfc', baseVersion: 1, newTitle: composed.normalize('NFD'), rewriteLinks: false, actorId, now: 110,
  }), isLongTitleError);
}
