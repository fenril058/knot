import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeStorage } from '../helpers/storage.ts';
import { seedPage } from '../helpers/pages.ts';
import { ulid } from '../../src/core/id.ts';
import { pinValue } from '../../src/core/pin.ts';

const now = 1700000000;

void test('listPageSummaries: descriptions は非空の先頭 5 行、linked は被リンク数', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  await seedPage(storage, project.id, 'Target', ['', 'one', 'two', '', 'three', 'four', 'five', 'six'], now);
  await seedPage(storage, project.id, 'Src1', ['links to [Target]'], now + 1);
  await seedPage(storage, project.id, 'Src2', ['also [Target]'], now + 2);
  const { count, pages } = await storage.listPageSummaries(project.id, { skip: 0, limit: 100, sort: 'updated' });
  assert.equal(count, 3);
  const target = pages.find((p) => p.title === 'Target')!;
  assert.deepEqual(target.descriptions, ['one', 'two', 'three', 'four', 'five']);
  assert.equal(target.linked, 2);
  assert.equal(pages.find((p) => p.title === 'Src1')!.linked, 0);
});

void test('listPageSummaries: sort と skip/limit', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  await seedPage(storage, project.id, 'B', ['[A]'], now + 1);
  await seedPage(storage, project.id, 'A', [''], now + 2);
  await seedPage(storage, project.id, 'C', ['[A]'], now + 3);
  const updated = await storage.listPageSummaries(project.id, { skip: 0, limit: 100, sort: 'updated' });
  assert.deepEqual(updated.pages.map((p) => p.title), ['C', 'A', 'B']);
  const title = await storage.listPageSummaries(project.id, { skip: 0, limit: 100, sort: 'title' });
  assert.deepEqual(title.pages.map((p) => p.title), ['A', 'B', 'C']);
  const linked = await storage.listPageSummaries(project.id, { skip: 0, limit: 100, sort: 'linked' });
  assert.equal(linked.pages[0]!.title, 'A'); // 被リンク 2
  const paged = await storage.listPageSummaries(project.id, { skip: 1, limit: 1, sort: 'title' });
  assert.equal(paged.count, 3); // count は全件数
  assert.deepEqual(paged.pages.map((p) => p.title), ['B']);
});

void test('listPageSummaries: 削除済みページは数えず返さない', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  const pageId = await seedPage(storage, project.id, 'Gone', [], now);
  const page = await storage.getPageById(pageId);
  await storage.commit({
    projectId: project.id, pageId, commitId: ulid(now * 1000), baseVersion: page!.version,
    ops: page!.lines.map((l) => ({ type: 'delete' as const, id: l.id })), actorId: 'u', now,
  });
  const { count, pages } = await storage.listPageSummaries(project.id, { skip: 0, limit: 10, sort: 'updated' });
  assert.equal(count, 0);
  assert.deepEqual(pages, []);
});

void test('pinnedFirst 未指定/false なら sort の順序をそのまま維持する（JSON API 互換）', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  await seedPage(storage, project.id, 'Old Pinned', ['x'], now);
  await seedPage(storage, project.id, 'New Unpinned', ['x'], now + 10);
  const pinnedId = (await storage.getPageByTitle(project.id, 'old_pinned'))!.id;
  await storage.setPinned(pinnedId, pinValue(now));
  const withoutFlag = await storage.listPageSummaries(project.id, { skip: 0, limit: 10, sort: 'updated' });
  assert.deepEqual(withoutFlag.pages.map((p) => p.title), ['New Unpinned', 'Old Pinned']);
  const withFalse = await storage.listPageSummaries(project.id, { skip: 0, limit: 10, sort: 'updated', pinnedFirst: false });
  assert.deepEqual(withFalse.pages.map((p) => p.title), ['New Unpinned', 'Old Pinned']);
});

void test('ピン留め済みのページに後の時刻のピンを書いても、最初の値を保つ。0 なら外す', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  await seedPage(storage, project.id, 'Page', ['x'], now);
  const id = (await storage.getPageByTitle(project.id, 'page'))!.id;
  await storage.setPinned(id, pinValue(now));
  // 同時に来た 2 つ目のピン留めの要求は、ピン留めしていない状態を読んだあとで、後の時刻の値を書く。
  await storage.setPinned(id, pinValue(now + 5));
  assert.equal((await storage.getPageById(id))!.pinned, pinValue(now));
  await storage.setPinned(id, 0);
  assert.equal((await storage.getPageById(id))!.pinned, 0);
  await storage.setPinned(id, pinValue(now + 5));
  assert.equal((await storage.getPageById(id))!.pinned, pinValue(now + 5));
});

void test('pinnedFirst: ピン留めページが sort に関わらず先頭に来る', async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', now);
  await seedPage(storage, project.id, 'Old Pinned', ['x'], now);
  await seedPage(storage, project.id, 'New Unpinned', ['x'], now + 10);
  const pinnedId = (await storage.getPageByTitle(project.id, 'old_pinned'))!.id;
  await storage.setPinned(pinnedId, pinValue(now));
  const { pages } = await storage.listPageSummaries(project.id, { skip: 0, limit: 10, sort: 'updated', pinnedFirst: true });
  assert.equal(pages[0]!.title, 'Old Pinned');
  assert.equal(pages[1]!.title, 'New Unpinned');
});
