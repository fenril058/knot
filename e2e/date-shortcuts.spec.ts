import { test, expect, type Page } from '@playwright/test';
import { activateEditor, createE2ePage, loginE2eAccount } from './helpers.ts';

// 今日のページと日時の挿入のショートカット（#393）。日時はブラウザのローカルのタイムゾーンで書く。
// chromium の project は Linux で動くので、日時の挿入は Alt + T。
test.use({ timezoneId: 'Asia/Tokyo' });

// UTC では 2026-12-08 22:05。Asia/Tokyo では 2026-12-09 07:05。
const fixedTime = new Date('2026-12-08T22:05:00Z');

async function savedLines(page: Page, title: string): Promise<string[]> {
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const response = await page.request.get(`/api/pages/e2e/${title}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).lines.map((line: { text: string }) => line.text);
}

test('Alt + T で日時を入れ、続けて押すと書式が変わる', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'date-e2e');
  const title = `date-stamp-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['memo: ']);
  await page.clock.setFixedTime(fixedTime);
  await page.goto(`/e2e/${title}`);

  await activateEditor(page, 1);
  await page.keyboard.press('End');
  await page.keyboard.press('Alt+t');
  expect(await savedLines(page, title)).toEqual([title, 'memo: 2026-12-09']);
  await page.keyboard.press('Alt+t');
  expect(await savedLines(page, title)).toEqual([title, 'memo: 2026-12-09 07:05']);
  await page.keyboard.press('Alt+t');
  expect(await savedLines(page, title)).toEqual([title, 'memo: 07:05']);
  // 入れた後に字を打てば、次は新しく入れる。
  await page.keyboard.type(' / ');
  await page.keyboard.press('Alt+t');
  expect(await savedLines(page, title)).toEqual([title, 'memo: 07:05 / 2026-12-09']);
});

test('Alt + Shift + D で、ローカルの日付のタイトルのページへ移る', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'date-e2e');
  const title = `date-today-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['body']);
  await page.clock.setFixedTime(fixedTime);
  await page.goto(`/e2e/${title}`);

  // 編集中の本文からも移る。
  await activateEditor(page, 1);
  await page.keyboard.press('Alt+Shift+KeyD');
  await expect(page).toHaveURL(/\/e2e\/2026-12-09$/u);
});
