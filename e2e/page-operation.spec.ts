import { test, expect, type Page } from '@playwright/test';
import { createE2ePage, deferred, loginE2eAccount } from './helpers.ts';

// ページ操作のダイアログ（複製・リネーム・削除）で、どの操作の応答を表示と移動に使うか（#335）。
// 操作の応答が届くまでは、ダイアログを閉じて開き直しても同じフォームの次の操作を始めず、閉じた操作の応答は、
// 開き直したダイアログの表示にも画面の移動にも使わない。失敗したら、もう一度送れる。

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

// 送信のボタンを押せないときも、フォームの submit（Enter など）が操作を始めないことを確かめるために使う。
async function requestSubmit(page: Page, operation: PageOperation): Promise<void> {
  await page.locator(`#${operation}-form`).evaluate((form: HTMLFormElement) => form.requestSubmit());
}

async function waitLongerThanARoundTrip(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
}

// 操作の書き込みの request の method と path。
function writeRequest(operation: PageOperation, title: string): { method: string; path: string } {
  if (operation === 'duplicate') return { method: 'POST', path: `/api/knot/pages/e2e/${title}-copy/commits` };
  if (operation === 'rename') return { method: 'POST', path: `/api/knot/pages/e2e/${title}/rename` };
  return { method: 'DELETE', path: `/api/knot/pages/e2e/${title}` };
}

for (const operation of ['duplicate', 'rename', 'delete'] as const) {
  test(`${operation}: 応答を待つあいだは送信のボタンを押せず、フォームを送っても書き込みは 1 本だけ`, async ({ page }, testInfo) => {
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
    await expect(submit).toBeDisabled();
    await requestSubmit(page, operation);
    // 2 回目の submit が書き込みを送るなら、この間に route へ届く。
    await waitLongerThanARoundTrip();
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
  await waitLongerThanARoundTrip();
  await expect(page.locator('#duplicate-error')).toBeHidden();
  await expect(page.locator('#duplicate-dialog')).toBeVisible();
  // 閉じた操作が終われば、開き直したダイアログから送れる。
  await expect(page.locator('#duplicate-form button[type="submit"]')).toBeEnabled();
});

test('閉じたリネームの応答が届くまでは開き直しても送れず、届いた成功の応答では画面を移らない', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-closed-rename', testInfo);
  let writes = 0;
  const held = deferred();
  const release = deferred();
  await page.route(`**/api/knot/pages/e2e/${title}/rename`, async (route) => {
    writes += 1;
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
  await openDialog(page, 'rename');
  await expect(page.locator('#rename-form button[type="submit"]')).toBeDisabled();
  await requestSubmit(page, 'rename');
  await waitLongerThanARoundTrip();
  expect(writes).toBe(1);

  const renamed = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/knot/pages/e2e/${title}/rename`);
  release.resolve();
  await renamed;
  await expect(page.locator('#rename-form button[type="submit"]')).toBeEnabled();
  await waitLongerThanARoundTrip();
  await expect(page).toHaveURL(`/e2e/${title}`);
  await expect(page.locator('#rename-error')).toBeHidden();
});

// close イベントは閉じた後の task で届く。それより前に、閉じて開き直し、閉じた操作の応答（ここでは通信の失敗）
// まで届いても、閉じた操作の失敗を出さない。同じ task の中で起こすため、fetch を差し替えて失敗させる。
test('閉じて開き直した直後に閉じた操作の失敗が届いても、開き直したダイアログに出さない', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-same-task', testInfo);
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/rename')) return original(input, init);
      Reflect.set(window, 'renameCalls', Number(Reflect.get(window, 'renameCalls') ?? 0) + 1);
      return new Promise((_resolve, reject) => {
        Reflect.set(window, 'failRename', () => reject(new TypeError('network')));
      });
    };
  });

  await openDialog(page, 'rename');
  await page.locator('#rename-title').fill(`${title}-moved`);
  await page.locator('#rename-form button[type="submit"]').click();
  await expect.poll(() => page.evaluate(() => typeof Reflect.get(window, 'failRename'))).toBe('function');
  await page.evaluate(() => {
    document.querySelector<HTMLDialogElement>('#rename-dialog')!.close();
    document.querySelector<HTMLButtonElement>('#rename-button')!.click();
    Reflect.get(window, 'failRename')();
  });
  await expect(page.locator('#rename-dialog')).toBeVisible();
  await expect(page.locator('#rename-form button[type="submit"]')).toBeEnabled();
  await expect(page.locator('#rename-error')).toBeHidden();
  // 遅れて届いた古い close イベントで、開き直した回の操作を止めない。
  await waitLongerThanARoundTrip();
  await page.locator('#rename-form button[type="submit"]').click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'renameCalls'))).toBe(2);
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

// 画面の移動を始めた後は送信のボタンを押せないままにするが、移動が取りやめになったら、ダイアログを開き直せば
// また操作できる。
test('複製の後の画面の移動が取りやめになっても、ダイアログを開き直せばまた複製できる', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-cancelled-leave', testInfo);
  // 1 回目の複製の先の画面への移動を取りやめにする（net::ERR_ABORTED では、今の画面に留まる）。
  await page.route(`**/e2e/${title}-copy`, (route) => route.abort('aborted'));

  await openDialog(page, 'duplicate');
  await page.locator('#duplicate-title').fill(`${title}-copy`);
  const copied = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/knot/pages/e2e/${title}-copy/commits`);
  await page.locator('#duplicate-form button[type="submit"]').click();
  expect((await copied).ok()).toBe(true);
  await waitLongerThanARoundTrip();
  await expect(page).toHaveURL(`/e2e/${title}`);
  await expect(page.locator('#duplicate-form button[type="submit"]')).toBeDisabled();
  // 開き直すまでは、フォームを送っても複製しない。
  let laterWrites = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/commits')) laterWrites += 1;
  });
  await requestSubmit(page, 'duplicate');
  await waitLongerThanARoundTrip();
  expect(laterWrites).toBe(0);

  await page.locator('#duplicate-dialog [data-dialog-close]').click();
  await openDialog(page, 'duplicate');
  await expect(page.locator('#duplicate-form button[type="submit"]')).toBeEnabled();
  await page.locator('#duplicate-title').fill(`${title}-second`);
  await page.locator('#duplicate-form button[type="submit"]').click();
  await expect(page).toHaveURL(`/e2e/${title}-second`);
});

// 戻した後の画面の読み直しが取りやめになっても、履歴を開き直せばまた戻せる。開き直すまでは戻さない。
test('履歴を戻した後の読み直しが取りやめになっても、履歴を開き直せばまた戻せる', async ({ page }, testInfo) => {
  const title = await openPage(page, 'op-cancelled-reload', testInfo);
  const update = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { commitId: `${title}-v2`, baseVersion: 1, ops: [{ type: 'update', id: `${title}-line-1`, text: '書き換えた本文' }] },
  });
  expect(update.ok()).toBe(true);
  await page.route((url) => url.pathname === `/e2e/${title}`, (route) => route.abort('aborted'));
  let restores = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === `/api/knot/pages/e2e/${title}/commits`) restores += 1;
  });

  await page.locator('#page-actions > summary').click();
  await page.locator('#history-button').click();
  await expect(page.locator('#history-controls')).toBeVisible();
  await page.locator('#history-slider').focus();
  await page.keyboard.press('Home');
  const restored = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/knot/pages/e2e/${title}/commits`);
  await page.locator('#history-restore').click();
  expect((await restored).ok()).toBe(true);
  await waitLongerThanARoundTrip();
  await expect(page).toHaveURL(`/e2e/${title}`);
  await page.locator('#history-form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  // 読み込んだ履歴は戻す前のものなので、版を選び直しても戻せない。
  await page.locator('#history-slider').focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Home');
  await expect(page.locator('#history-meta')).toContainText('版 1 / 2');
  await expect(page.locator('#history-restore')).toBeDisabled();
  await waitLongerThanARoundTrip();
  expect(restores).toBe(1);

  await page.locator('#history-dialog [data-dialog-close]').click();
  await page.locator('#history-button').click();
  await expect(page.locator('#history-meta')).toContainText('版 3 / 3');
  await page.locator('#history-slider').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#history-restore')).toBeEnabled();
});
