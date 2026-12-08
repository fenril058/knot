import { test, expect, type Page } from '@playwright/test';
import { activateEditor, createE2ePage, loginE2eAccount } from './helpers.ts';

// 設定の画面で日付の書式を変える（#394）。設定はブラウザの localStorage に置く。
test.use({ timezoneId: 'Asia/Tokyo' });

// Asia/Tokyo では 2026-12-09 07:05。
const fixedTime = new Date('2026-12-08T22:05:00Z');

async function savedBody(page: Page, title: string): Promise<string | undefined> {
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const response = await page.request.get(`/api/pages/e2e/${title}`);
  return (await response.json()).lines[1]?.text;
}

test('設定の画面で変えた書式を、日時の挿入と今日のページに使い、既定に戻せる', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'settings-e2e');
  const title = `settings-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['']);
  await page.clock.setFixedTime(fixedTime);

  await page.goto('/');
  await page.getByRole('link', { name: '設定' }).click();
  await expect(page).toHaveURL(/\/settings$/u);
  const titleFormat = page.getByLabel('今日のページのタイトル');
  const stampFormats = page.getByLabel('日時の挿入（1 行に 1 つ）');
  await expect(titleFormat).toHaveValue('YYYY-MM-DD');
  await expect(stampFormats).toHaveValue('YYYY-MM-DD\nYYYY-MM-DD HH:mm\nHH:mm');
  await expect(page.locator('#daily-page-title-preview')).toHaveText('2026-12-09');

  await titleFormat.fill('YYYY/M/D');
  await stampFormats.fill('HH:mm\n\n[YYYY-MM-DD]');
  await expect(page.locator('#daily-page-title-preview')).toHaveText('2026/12/9');
  await expect(page.locator('#timestamp-formats-preview li')).toHaveText(['07:05', '[2026-12-09]']);
  await page.getByRole('button', { name: '保存' }).click();
  await expect(page.getByRole('status')).toHaveText('保存しました。');

  await page.goto(`/e2e/${title}`);
  await activateEditor(page, 1);
  await page.keyboard.press('Alt+t');
  expect(await savedBody(page, title)).toBe('07:05');
  await page.keyboard.press('Alt+t');
  expect(await savedBody(page, title)).toBe('[2026-12-09]');
  await page.keyboard.press('Alt+Shift+KeyD');
  await expect(page).toHaveURL(/\/e2e\/2026%2F12%2F9$/u);

  await page.goto('/settings');
  await expect(titleFormat).toHaveValue('YYYY/M/D');
  await page.getByRole('button', { name: '既定に戻す' }).click();
  await expect(page.getByRole('status')).toHaveText('既定に戻しました。');
  await expect(titleFormat).toHaveValue('YYYY-MM-DD');
  await page.reload();
  await expect(stampFormats).toHaveValue('YYYY-MM-DD\nYYYY-MM-DD HH:mm\nHH:mm');
});
