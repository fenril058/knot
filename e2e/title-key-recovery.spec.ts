import { test, expect, type Page } from '@playwright/test';
import { loginE2eAccount, startEditing } from './helpers.ts';

// ページの無いタイトルの画面の回復記録はタイトルのキーに入る。そのページがほかで作られた後に開くと画面はページ ID を
// 持つが、同じタイトルの、ページを作る前の記録も見つけて戻す（#445）。

async function createProject(page: Page, testInfo: { workerIndex: number; repeatEachIndex: number }, name: string): Promise<string> {
  await loginE2eAccount(page, 'title-key-e2e');
  const project = `${name}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const response = await page.request.post(`/api/knot/projects/${project}`, { headers: { 'X-Knot-Client': 'e2e' } });
  expect(response.ok()).toBe(true);
  return project;
}

async function commit(page: Page, project: string, title: string, data: Record<string, unknown>): Promise<void> {
  const response = await page.request.post(`/api/knot/pages/${project}/${title}/commits`, { headers: { 'X-Knot-Client': 'e2e' }, data });
  expect(response.ok()).toBe(true);
}

async function createPageIn(page: Page, project: string, title: string, body: string): Promise<void> {
  const id = `${project}/${title}`;
  await commit(page, project, title, {
    commitId: `${id}-create`,
    baseVersion: 0,
    ops: [
      { type: 'insert', id: `${id}-0`, after: '_head', text: title },
      { type: 'insert', id: `${id}-1`, after: `${id}-0`, text: body },
    ],
  });
}

async function readPage(page: Page, project: string, title: string): Promise<{ id: string; version: number; lines: Array<{ id: string; text: string }> }> {
  const response = await page.request.get(`/api/pages/${project}/${title}`);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function pageTexts(page: Page, project: string, title: string): Promise<string[]> {
  return (await readPage(page, project, title)).lines.map(({ text }) => text);
}

// まだ無い Draft を開いて書き、保存の通信を失敗させて、記録を残す。
async function leaveUnsentDraft(page: Page, project: string): Promise<void> {
  await page.route('**/commits', (route) => route.abort());
  await page.goto(`/${project}/Draft`);
  await startEditing(page);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('mine');
  await expect(page.locator('#save-status')).toHaveText('エラー');
}

test('保存できなかった下書きを、同じタイトルのページがほかで作られた後の再読み込みで戻す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-reload');
  await leaveUnsentDraft(page, project);
  await createPageIn(page, project, 'Draft', 'remote');

  await page.reload();
  await page.unroute('**/commits');
  await startEditing(page);

  await expect(page.locator('#editor-root .cm-content')).toContainText('mine');
  await expect(page.locator('#recovery-dialog')).toBeHidden();
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect((await pageTexts(page, project, 'Draft')).toSorted()).toEqual(['Draft', 'mine', 'remote']);
  // 保存した後は、タイトルのキーにもページ ID のキーにも記録を残さない。
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('knot:pending:')))).toEqual([]);
});

test('保存できなかった下書きを、同じタイトルのページがほかで作られた後に開いたタブで候補に出す', async ({ page, context }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-choose');
  await leaveUnsentDraft(page, project);
  await createPageIn(page, project, 'Draft', 'remote');

  const other = await context.newPage();
  await other.goto(`/${project}/Draft`);
  await startEditing(other);
  await expect(other.locator('#recovery-dialog')).toBeVisible();
  await expect(other.locator('#recovery-records button')).toHaveText(['復元する: Draft / mine']);
  await other.locator('#recovery-records button').click();

  await expect(other.locator('#editor-root .cm-content')).toContainText('mine');
  await expect(other.locator('#save-status')).toHaveText('保存済み');
  expect((await pageTexts(page, project, 'Draft')).toSorted()).toEqual(['Draft', 'mine', 'remote']);
});

test('別のタイトルに書き換えた下書きを戻しても、開いたページに混ぜず、ページ操作の対象にもしない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-other');
  await createPageIn(page, project, 'Java', 'existing');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${project}/Draft`);
  await startEditing(page);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Java');
  await page.keyboard.press('Enter');
  await page.keyboard.type('mine');
  await expect(page.locator('#save-status')).toHaveText('「Java」というページは既にあります');
  await createPageIn(page, project, 'Draft', 'remote');

  await page.reload();
  await startEditing(page);
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['Java', 'mine']);
  await expect(page.locator('#save-status')).toHaveText('「Java」というページは既にあります');

  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('JavaScript');
  await page.keyboard.press('Enter');
  await page.keyboard.type('mine');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/JavaScript`);
  expect(await pageTexts(page, project, 'JavaScript')).toEqual(['JavaScript', 'mine']);

  // ページメニューは開いたページ（Draft）を対象にする。JavaScript の版で Draft を消させない。
  await page.locator('#page-actions > summary').click();
  await page.locator('#delete-button').click();
  await page.locator('#delete-form button[type="submit"]').click();
  await expect(page.locator('#delete-error')).toContainText('再読み込み');
  expect(await pageTexts(page, project, 'Draft')).toEqual(['Draft', 'remote']);
  expect(await pageTexts(page, project, 'Java')).toEqual(['Java', 'existing']);
});

test('届いていたページの作成を戻すときは、その後にほかで入った編集を表示する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-landed');
  // 作成はサーバに届き、応答だけが届かない。
  await page.route('**/commits', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.goto(`/${project}/Draft`);
  await startEditing(page);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('mine');
  await expect(page.locator('#save-status')).toHaveText('エラー');
  const created = await readPage(page, project, 'Draft');
  await commit(page, project, 'Draft', {
    pageId: created.id,
    commitId: `${project}/remote`,
    baseVersion: created.version,
    ops: [{ type: 'insert', id: `${project}/remote-line`, after: created.lines.at(-1)!.id, text: 'remote' }],
  });

  await page.reload();
  await page.unroute('**/commits');
  await startEditing(page);

  await expect(page.locator('#editor-root .cm-line')).toHaveText(['Draft', 'mine', 'remote']);
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect(await pageTexts(page, project, 'Draft')).toEqual(['Draft', 'mine', 'remote']);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('knot:pending:')))).toEqual([]);
});

test('ほかのページをリネームしてそのタイトルになったときも、そのページを前に編集したタブの下書きを戻す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-renamed');
  await createPageIn(page, project, 'Source', 'remote');
  // 同じタブで Source を編集して保存し終えると、Source のページ ID の参照だけが残る。
  await page.goto(`/${project}/Source`);
  await startEditing(page);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type(' edited');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await leaveUnsentDraft(page, project);
  const source = await readPage(page, project, 'Source');
  const renamed = await page.request.post(`/api/knot/pages/${project}/Source/rename`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { pageId: source.id, baseVersion: source.version, newTitle: 'Draft' },
  });
  expect(renamed.ok()).toBe(true);

  await page.reload();
  await page.unroute('**/commits');
  await startEditing(page);

  await expect(page.locator('#editor-root .cm-content')).toContainText('mine');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect((await pageTexts(page, project, 'Draft')).toSorted()).toEqual(['Draft', 'mine', 'remote edited']);
});

test('タイトルに /editor: を含むほかのページの記録は、候補に出さない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'title-key-prefix');
  await createPageIn(page, project, 'Draft', 'remote');
  await page.goto(`/${project}/Draft`);
  await page.evaluate((key) => localStorage.setItem(key, JSON.stringify({
    kind: 'unsaved-draft',
    confirmed: { version: 0, lines: [] },
    title: 'Draft/editor:x',
    texts: ['Draft/editor:x', 'other draft'],
  })), `knot:pending:${project}/title:draft/editor:x/editor:other`);

  await startEditing(page);

  await expect(page.locator('#editor-root .cm-line')).toHaveText(['Draft', 'remote']);
  await expect(page.locator('#recovery-dialog')).toBeHidden();
});
