import { test, expect, type Page } from '@playwright/test';
import { createE2ePage, deferred, loginE2eAccount } from './helpers.ts';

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

// openHistory は版の操作部が見えるまで待つので、読み込み中に操作部が隠れていないと、その待ちが効かない（#401）。
test('履歴を読み込むあいだは「読み込み中」を出し、版の操作部は出さない', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const title = `history-loading-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['本文']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);
  const released = deferred();
  await page.route(`**/api/knot/pages/e2e/${title}/history*`, async (route) => {
    await released.promise;
    await route.continue();
  });

  await page.locator('#page-actions > summary').click();
  await page.locator('#history-button').click();
  await expect(page.locator('#history-loading')).toBeVisible();
  await expect(page.locator('#history-controls')).toBeHidden();
  released.resolve();
  await expect(page.locator('#history-controls')).toBeVisible();
  await expect(page.locator('#history-loading')).toBeHidden();
  await expect(page.locator('#history-meta')).toContainText('版 1 / 1');
});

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

test('リネームの後に古い版へ戻すと、タイトルは今のまま本文だけが戻る。本文が今と同じ版には戻せない', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const suffix = `${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const title = `history-rename-${suffix}`;
  const renamed = `history-renamed-${suffix}`;
  await createE2ePage(page, title, ['リネーム前の本文']);
  await updateBody(page, title, 1, 'リネーム前に書き換えた本文');
  const before = await page.request.get(`/api/pages/e2e/${title}`);
  const { id: pageId } = await before.json();
  const rename = await page.request.post(`/api/knot/pages/e2e/${title}/rename`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { pageId, baseVersion: 2, newTitle: renamed },
  });
  expect(rename.ok()).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${renamed}`);

  await openHistory(page);
  const slider = page.locator('#history-slider');
  // 版 2 はリネームの前の版だが、本文は今と同じなので戻せない。
  await slider.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#history-meta')).toContainText('版 2 / 3');
  await expect(page.locator('#history-restore')).toBeDisabled();
  await page.keyboard.press('Home');
  await expect(page.locator('#history-lines li')).toHaveText([title, 'リネーム前の本文']);
  await page.locator('#history-restore').click();
  await expect(page.locator('#history-dialog')).toBeHidden();
  expect(await pageTexts(page, renamed)).toEqual([renamed, 'リネーム前の本文']);
});

test('画面を開いた後にほかの編集が保存されていても、履歴を開けば過去の版に戻せる', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const title = `history-stale-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['最初の本文']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);
  // この画面は版 1 のまま。ほかの端末で版 2 にする。
  await updateBody(page, title, 1, 'ほかの端末で書き換えた本文');

  await openHistory(page);
  await expect(page.locator('#history-meta')).toContainText('版 2 / 2');
  await page.locator('#history-slider').focus();
  await page.keyboard.press('Home');
  await page.locator('#history-restore').click();
  await expect(page.locator('#history-dialog')).toBeHidden();
  expect(await pageTexts(page, title)).toEqual([title, '最初の本文']);
});

test('戻す操作の応答を待つ間は、版を選び直しても次の操作を受け付けない', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'history-e2e');
  const title = `history-pending-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['最初の本文']);
  await updateBody(page, title, 1, '2 番目の本文');
  await updateBody(page, title, 2, '3 番目の本文');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);
  let writes = 0;
  const released = deferred();
  // 戻す操作の書き込み（GET の履歴の読み込みは除く）を止めておく。
  await page.route(`**/api/knot/pages/e2e/${title}/*`, async (route) => {
    if (route.request().method() === 'GET') return route.continue();
    writes += 1;
    await released.promise;
    await route.continue();
  });

  await openHistory(page);
  const slider = page.locator('#history-slider');
  await slider.focus();
  await page.keyboard.press('Home');
  await page.locator('#history-restore').click();
  await expect.poll(() => writes).toBe(1);
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('#history-meta')).toContainText('版 2 / 3');
  await expect(page.locator('#history-restore')).toBeDisabled();
  released.resolve();
  await expect(page.locator('#history-dialog')).toBeHidden();
  expect(writes).toBe(1);
  expect(await pageTexts(page, title)).toEqual([title, '最初の本文']);
});
