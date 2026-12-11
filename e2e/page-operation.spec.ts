import { test, expect, type Page } from '@playwright/test';
import { createE2ePage, deferred, loginE2eAccount } from './helpers.ts';

// ページ操作のダイアログ（複製・リネーム・削除）で、どの操作の応答を表示と移動に使うか（#335）。
// 実行中は同じフォームの次の submit を受け付けず、閉じた操作の応答は、開き直したダイアログの表示にも
// 画面の移動にも使わない。失敗したら、もう一度送れる。

type PageOperation = 'duplicate' | 'rename' | 'delete';

async function openPage(page: Page, prefix: string, testInfo: { workerIndex: number; repeatEachIndex: number }): Promise<string> {
  await loginE2eAccount(page, 'page-operation-e2e');
  const title = `${prefix}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['本文の行']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);
  return title;
}

// ダイアログを閉じても、ページの操作のメニュー（details）は開いたままなので、閉じているときだけ開く。
async function openDialog(page: Page, operation: PageOperation): Promise<void> {
  if (!await page.locator('#page-actions').evaluate((details: HTMLDetailsElement) => details.open)) {
    await page.locator('#page-actions > summary').click();
  }
  await page.locator(`#${operation}-button`).click();
  await expect(page.locator(`#${operation}-dialog`)).toBeVisible();
}

// 操作の書き込みの request の method と path。
function writeRequest(operation: PageOperation, title: string): { method: string; path: string } {
  if (operation === 'duplicate') return { method: 'POST', path: `/api/knot/pages/e2e/${title}-copy/commits` };
  if (operation === 'rename') return { method: 'POST', path: `/api/knot/pages/e2e/${title}/rename` };
  return { method: 'DELETE', path: `/api/knot/pages/e2e/${title}` };
}

for (const operation of ['duplicate', 'rename', 'delete'] as const) {
  test(`${operation}: 応答を待つあいだに同じフォームをもう一度送っても、書き込みは 1 本だけ送る`, async ({ page }, testInfo) => {
    const title = await openPage(page, `op-twice-${operation}`, testInfo);
    const write = writeRequest(operation, title);
    let writes = 0;
    const held = deferred();
    const release = deferred();
    await page.route(`**${write.path}`, async (route) => {
      if (route.request().method() !== write.method) return route.continue();
      writes += 1;
      held.resolve();
      await release.promise;
      await route.continue();
    });

    await openDialog(page, operation);
    if (operation !== 'delete') await page.locator(`#${operation}-title`).fill(`${title}-copy`);
    const submit = page.locator(`#${operation}-form button[type="submit"]`);
    await submit.click();
    await held.promise;
    await submit.click();
    // 2 回目の submit が書き込みを送るなら、この間に route へ届く。
    await new Promise((resolve) => {
      setTimeout(resolve, 500);
    });
    expect(writes).toBe(1);
    release.resolve();
    await expect(page).not.toHaveURL(`/e2e/${title}`);
    expect(writes).toBe(1);
  });
}

test('閉じた複製の失敗の応答を、開き直したダイアログに出さない', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-closed-duplicate', testInfo);
  const held = deferred();
  const release = deferred();
  let first = true;
  await page.route(`**/api/pages/e2e/${title}`, async (route) => {
    if (!first) return route.continue();
    first = false;
    held.resolve();
    await release.promise;
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '閉じた操作の失敗' }) });
  });

  await openDialog(page, 'duplicate');
  await page.locator('#duplicate-title').fill(`${title}-copy`);
  await page.locator('#duplicate-form button[type="submit"]').click();
  await held.promise;
  await page.locator('#duplicate-dialog [data-dialog-close]').click();
  await expect(page.locator('#duplicate-dialog')).toBeHidden();
  await openDialog(page, 'duplicate');
  const sourceRead = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/pages/e2e/${title}`);
  release.resolve();
  await sourceRead;
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
  await expect(page.locator('#duplicate-error')).toBeHidden();
  await expect(page.locator('#duplicate-dialog')).toBeVisible();
});

test('閉じたリネームの応答が後から成功で届いても、画面を移らない', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-closed-rename', testInfo);
  const held = deferred();
  const release = deferred();
  await page.route(`**/api/knot/pages/e2e/${title}/rename`, async (route) => {
    const response = await route.fetch();
    held.resolve();
    await release.promise;
    await route.fulfill({ response });
  });

  await openDialog(page, 'rename');
  await page.locator('#rename-title').fill(`${title}-moved`);
  await page.locator('#rename-form button[type="submit"]').click();
  await held.promise;
  await page.keyboard.press('Escape');
  await expect(page.locator('#rename-dialog')).toBeHidden();
  const renamed = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/knot/pages/e2e/${title}/rename`);
  release.resolve();
  await renamed;
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
  await expect(page).toHaveURL(`/e2e/${title}`);
});

test('リネームが失敗したら理由を出し、もう一度送ればリネームできる', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-retry-rename', testInfo);
  let first = true;
  await page.route(`**/api/knot/pages/e2e/${title}/rename`, async (route) => {
    if (!first) return route.continue();
    first = false;
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '一時的な失敗' }) });
  });

  await openDialog(page, 'rename');
  await page.locator('#rename-title').fill(`${title}-moved`);
  await page.locator('#rename-form button[type="submit"]').click();
  await expect(page.locator('#rename-error')).toHaveText('一時的な失敗');
  await page.locator('#rename-form button[type="submit"]').click();
  await expect(page).toHaveURL(`/e2e/${title}-moved`);
});
