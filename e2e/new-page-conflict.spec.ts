import { test, expect, type Page } from '@playwright/test';
import { loginE2eAccount, startEditing } from './helpers.ts';

// ページの無いタイトルを 2 つのタブで開いて両方で編集を始めると、後から保存した側は先に作られたページとの
// 競合になる。手元のタイトル行を先に作られたページのタイトル行として扱い、本文だけを合わせる（#381）。
// 編集を始める時点でページを読むので、両方のタブで、どちらかが保存するより前に編集を始める。

async function beginOnTitle(page: Page): Promise<void> {
  await startEditing(page, 0);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
}

async function writeBody(page: Page, text: string): Promise<void> {
  await page.locator('#editor-root .cm-content').focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText(text);
}

test('同じタイトルのページを 2 つのタブで作ると、タイトル行を重ねずに両方の本文を残す', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'new-page-conflict-e2e');
  const title = `new-page-conflict-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const other = await page.context().newPage();
  await Promise.all([page.goto(`/e2e/${title}`), other.goto(`/e2e/${title}`)]);
  await beginOnTitle(page);
  await beginOnTitle(other);

  await writeBody(page, 'first tab body');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await writeBody(other, 'second tab body');
  await expect(other.locator('#save-status')).toHaveText('保存済み');

  const response = await page.request.get(`/api/pages/e2e/${title}`);
  expect(response.ok()).toBe(true);
  const texts: string[] = (await response.json()).lines.map((line: { text: string }) => line.text);
  expect(texts[0]).toBe(title);
  expect(texts.filter((text) => text === title)).toHaveLength(1);
  expect(texts.toSorted()).toEqual([title, 'first tab body', 'second tab body'].toSorted());
  await expect(other.locator('#editor-root .cm-line')).toHaveText(texts);
  await other.close();
});
