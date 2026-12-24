import { test, expect, type Page } from '@playwright/test';
import { deferred } from './helpers.ts';

const account = 'login-form-e2e';
const password = `${account}-password`;

// login.js の応答を、返した関数を呼ぶまで止める。
async function openLoginBeforeScript(page: Page): Promise<() => void> {
  const scriptGate = deferred();
  await page.route('**/assets/login.js', async (route) => {
    await scriptGate.promise;
    await route.continue().catch(() => undefined);
  });
  await page.goto('/login?next=%2Fsettings', { waitUntil: 'commit' });
  await page.getByLabel('ユーザー名').fill(account);
  await page.getByLabel('パスワード').fill(password);
  return () => scriptGate.resolve();
}

function recordUrls(page: Page): string[] {
  const urls: string[] = [];
  page.on('request', (request) => urls.push(request.url()));
  return urls;
}

test('ログイン画面の script が動く前に Enter を押しても、パスワードを URL に載せず、動いた後にログインできる', async ({ page }) => {
  const urls = recordUrls(page);
  const releaseScript = await openLoginBeforeScript(page);
  await page.getByLabel('パスワード').press('Enter');

  releaseScript();
  await expect(page.getByRole('button', { name: 'ログイン' })).toBeEnabled();
  expect(urls.filter((url) => url.includes('password='))).toEqual([]);
  await expect(page).toHaveURL('/login?next=%2Fsettings');
  await expect(page.getByLabel('パスワード')).toHaveValue(password);

  await page.getByLabel('パスワード').press('Enter');
  await expect(page).toHaveURL('/settings');
});

// パスワード管理ソフトなどが form.submit() で送ると、ボタンの disabled も submit event も効かない。
test('script が動く前に form.submit() で送られても、パスワードを URL に載せない', async ({ page }) => {
  const urls = recordUrls(page);
  const releaseScript = await openLoginBeforeScript(page);
  const submitted = page.waitForRequest((request) => request.isNavigationRequest());
  await page.locator('#login-form').evaluate((form: HTMLFormElement) => form.submit());
  const request = await submitted;
  releaseScript();
  expect(request.method()).toBe('POST');
  expect(urls.filter((url) => url.includes('password='))).toEqual([]);
});
