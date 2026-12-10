import assert from 'node:assert/strict';
import type { Storage } from '../../src/storage/types.ts';
import { seedPage } from './pages.ts';

// アイコン記法（[name.icon]）だけの参照は、関連ページ（1-hop・2-hop）・被リンク数・ページの links に数えず、
// hasBackLinksOrIcons とリネームでのリンク元の書き換えには数える（#279）。SQLite と D1 の両方で確かめる。
export async function assertIconReferenceContract(storage: Storage, projectId: string): Promise<void> {
  const alice = await seedPage(storage, projectId, 'alice', ['profile'], 100);
  const note = await seedPage(storage, projectId, 'Note', ['[alice.icon] wrote [Topic]'], 101);
  await seedPage(storage, projectId, 'Other', ['[Topic]'], 102);
  // 同じページへのブラケットリンクとアイコン記法の両方があれば、リンクとして数える。
  await seedPage(storage, projectId, 'Both', ['[alice] and [alice.icon]'], 103);

  const aliceRelated = await storage.getRelatedPages(projectId, alice, 'alice');
  assert.deepEqual(aliceRelated.links1hop.map((page) => page.title), ['Both']);
  assert.deepEqual(aliceRelated.links2hop, []);
  assert.equal(aliceRelated.hasBackLinks, true);
  assert.equal(aliceRelated.linked, 1);

  const noteRelated = await storage.getRelatedPages(projectId, note, 'note');
  assert.deepEqual(noteRelated.links1hop, []);
  assert.deepEqual(noteRelated.links2hop.map((page) => [page.title, page.linksLc]), [['Other', ['topic']]]);

  const summaries = await storage.listPageSummaries(projectId, { skip: 0, limit: 10, sort: 'linked' });
  assert.equal(summaries.pages.find((page) => page.title === 'alice')?.linked, 1);

  const linksOf = async (title: string): Promise<string[] | undefined> =>
    (await storage.listPageTitles(projectId)).find((entry) => entry.title === title)?.links;
  assert.deepEqual(await linksOf('Note'), ['Topic']);
  assert.deepEqual(await linksOf('Both'), ['alice']);

  const renamed = await storage.renamePage({
    projectId, pageId: alice, baseVersion: 1, newTitle: 'Alicia', rewriteLinks: true, actorId: 'u', now: 200,
  });
  assert.equal(renamed.kind, 'applied');
  assert.deepEqual((await storage.getPageById(note))?.lines.map((line) => line.text), ['Note', '[Alicia.icon] wrote [Topic]']);

  // 作り直しでも、アイコン記法だけの参照を区別して記録する。
  await storage.reindex(projectId);
  assert.deepEqual(await linksOf('Note'), ['Topic']);
  assert.equal((await storage.getRelatedPages(projectId, alice, 'alicia')).hasBackLinks, true);
  assert.equal((await storage.getRelatedPages(projectId, alice, 'alicia')).linked, 1);
}
