import { test, expect, type Page } from '@playwright/test';
import { deferred, loginE2eAccount } from './helpers.ts';

// タイトル行を書き換えたときの、文書のタイトルと左下のページのタイトル（#318）。Cosense は、左下のタイトルを保存を
// 待たずに入力中のタイトル行に合わせ、文書のタイトルは保存して URL を新しいタイトルへ置き換えるときに、
// 「ページのタイトル - プロジェクトの表示名」へ書き換える。

// 表示名を名前と違えたプロジェクト（e2e/server.ts）。
const project = 'e2e-titled';
const displayName = 'タイトルの e2e';

async function createPage(page: Page, title: string, body: string[]): Promise<void> {
  const ops = [title, ...body].map((text, index) => ({
    type: 'insert' as const,
    id: `${title}-${index}`,
    after: index === 0 ? '_head' : `${title}-${index - 1}`,
    text,
  }));
  const response = await page.request.post(`/api/knot/pages/${project}/${encodeURIComponent(title)}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { commitId: `${title}-create`, baseVersion: 0, ops },
  });
  expect(response.ok()).toBe(true);
}

// 書き込みのコミットを、release するまでサーバへ送らない。保存の前と後の表示を比べる。
async function holdCommits(page: Page): Promise<{ release: () => void }> {
  const gate = deferred();
  await page.route('**/commits', async (route) => {
    if (route.request().method() === 'POST') await gate.promise;
    await route.continue();
  });
  return { release: gate.resolve };
}

// 自動保存のタイマー（入力が止まって 500ms 後）を止める。止めている間は保存を始めないので、そのあいだに変わった表示は
// 入力に合わせて変わったものと分かる。時計は読み込みの前に page.clock.install() で差し替えておく。
async function pauseTimers(page: Page): Promise<void> {
  await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1000);
}

test('タイトル行を書き換えると、左下のタイトルは入力に合わせ、文書のタイトルは保存して URL を置き換えるときに書き換える', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'title-change-e2e');
  const title = `rename-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const renamed = `${title}-renamed`;
  await createPage(page, title, ['body']);
  await page.clock.install();
  await page.goto(`/${project}/${title}`);
  const status = page.locator('.status-page-title');
  await expect(page).toHaveTitle(`${title} - ${displayName}`);
  await expect(status).toHaveText(title);

  const commits = await holdCommits(page);
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('End');
  await pauseTimers(page);
  await page.keyboard.insertText('-renamed');

  // 保存を始める前から、左下のタイトルは入力中のタイトル行に合わせる。
  await expect(status).toHaveText(renamed);
  await expect(page.locator('#save-status')).toHaveText('未保存');
  await expect(page).toHaveURL(`/${project}/${title}`);
  await expect(page).toHaveTitle(`${title} - ${displayName}`);

  // 保存を送っても、保存し終えるまでは、文書のタイトルも URL も元のタイトルのまま。
  await page.clock.resume();
  await expect(page.locator('#save-status')).toHaveText('保存中');
  await expect(page).toHaveURL(`/${project}/${title}`);
  await expect(page).toHaveTitle(`${title} - ${displayName}`);

  commits.release();
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/${renamed}`);
  await expect(page).toHaveTitle(`${renamed} - ${displayName}`);
  await expect(status).toHaveText(renamed);
});

test('新規ページの画面で書いたタイトルも、左下のタイトルは入力に合わせ、文書のタイトルは最初の保存で URL を置き換えるときに書き換える', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'title-change-e2e');
  const title = `created-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const commits = await holdCommits(page);
  await page.clock.install();
  await page.goto(`/${project}/new`);
  const status = page.locator('.status-page-title');
  await expect(page).toHaveTitle(`new - ${displayName}`);
  await expect(status).toHaveText('');
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await pauseTimers(page);
  await page.keyboard.insertText(title);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('body');

  // 保存を始める前から、左下のタイトルは入力中のタイトル行に合わせる。
  await expect(status).toHaveText(title);
  await expect(page.locator('#save-status')).toHaveText('未保存');
  await expect(page).toHaveURL(`/${project}/new`);
  await expect(page).toHaveTitle(`new - ${displayName}`);

  // 保存を送っても、保存し終えるまでは、文書のタイトルも URL も新規ページの画面のまま。
  await page.clock.resume();
  await expect(page.locator('#save-status')).toHaveText('保存中');
  await expect(page).toHaveURL(`/${project}/new`);
  await expect(page).toHaveTitle(`new - ${displayName}`);

  commits.release();
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/${title}`);
  await expect(page).toHaveTitle(`${title} - ${displayName}`);
  await expect(status).toHaveText(title);
});
