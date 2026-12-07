import { test, expect, type Page } from '@playwright/test';
import { createE2ePage, loginE2eAccount } from './helpers.ts';

// ページの履歴（#383）。ページの操作のメニューから開き、スライダーで版をたどり、過去の版の本文に戻す。

async function pageTexts(page: Page, title: string): Promise<string[]> {
  const response = await page.request.get(`/api/pages/e2e/${encodeURIComponent(title)}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).lines.map((line: { text: string }) => line.text);
}

async function updateBody(page: Page, title: string, baseVersion: number, text: string): Promise<void> {
  const response = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { commitId: `${title}-v${baseVersion + 1}`, baseVersion, ops: [{ type: 'update', id: `${title}-line-1`, text }] },
  });
  expect(response.ok()).toBe(true);
}

async function openHistory(page: Page): Promise<void> {
  await page.locator('#page-actions > summary').click();
  await page.locator('#history-button').click();
  await expect(page.locator('#history-dialog')).toBeVisible();
  await expect(page.locator('#history-controls')).toBeVisible();
}

test('履歴で過去の版をたどり、その版の本文に戻すと、タイトルは今のまま本文だけが戻り、戻した変更も履歴に残る', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const title = `history-restore-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['最初の本文', '残る行']);
  await updateBody(page, title, 1, '書き換えた本文');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);

  await openHistory(page);
  const slider = page.locator('#history-slider');
  const lines = page.locator('#history-lines li');
  // 開いたときは最新の版。その版で変わった行に印を付け、最新の版には戻せない。
  await expect(slider).toHaveValue('2');
  await expect(page.locator('#history-meta')).toContainText('版 2 / 2');
  await expect(lines).toHaveText([title, '書き換えた本文', '残る行']);
  await expect(page.locator('#history-lines li.history-changed')).toHaveText(['書き換えた本文']);
  await expect(page.locator('#history-restore')).toBeDisabled();

  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#history-meta')).toContainText('版 1 / 2');
  await expect(lines).toHaveText([title, '最初の本文', '残る行']);
  await page.locator('#history-restore').click();

  await expect(page.locator('#history-dialog')).toBeHidden();
  await expect(page.locator('#editor-root .line-row').nth(1)).toHaveText('最初の本文');
  expect(await pageTexts(page, title)).toEqual([title, '最初の本文', '残る行']);
  await openHistory(page);
  await expect(page.locator('#history-meta')).toContainText('版 3 / 3');
});

test('リネームの後に古い版へ戻しても、タイトルは今のまま', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const suffix = `${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const title = `history-rename-${suffix}`;
  const renamed = `history-renamed-${suffix}`;
  await createE2ePage(page, title, ['リネーム前の本文']);
  const before = await page.request.get(`/api/pages/e2e/${title}`);
  const { id: pageId } = await before.json();
  const rename = await page.request.post(`/api/knot/pages/e2e/${title}/rename`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { pageId, baseVersion: 1, newTitle: renamed },
  });
  expect(rename.ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${renamed}`);

  await openHistory(page);
  await page.locator('#history-slider').focus();
  await page.keyboard.press('Home');
  await expect(page.locator('#history-lines li').first()).toHaveText(title);
  // 本文は同じなので、戻しても本文は変わらず、タイトルも変わらない。
  await page.locator('#history-restore').click();
  await expect(page.locator('#history-dialog')).toBeHidden();
  expect(await pageTexts(page, renamed)).toEqual([renamed, 'リネーム前の本文']);
});
