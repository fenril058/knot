import { test, expect } from '@playwright/test';
import {
  activateEditor,
  createE2ePage,
  deferred,
  loginE2eAccount,
  loginProjectE2e,
  loginRecoveryE2e,
  replaceEditorDocument,
  replaceEditorLine,
  startEditing,
} from './helpers.ts';

declare global {
  interface Window {
    cspViolationLog: string[];
  }
}

test('プロジェクト一覧から作成の画面へ移って keyboard で作成し、入力エラーと重複を理解できる', async ({ page }) => {
  await loginProjectE2e(page);
  await page.goto('/');

  // 作成は専用の画面で行い、一覧にはそこへのリンクを置く（#437）。
  await page.getByRole('link', { name: '新しいプロジェクト' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects\/new$/);

  const name = page.locator('#create-project-name');
  const error = page.locator('#create-project-error');
  // 送信は script が動いてボタンを有効にしてから効く。
  await expect(page.getByRole('button', { name: 'プロジェクトを作成' })).toBeEnabled();
  await name.focus();
  await page.keyboard.type('browser-created');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/browser-created$/);
  await expect(page.getByRole('heading', { name: 'browser-created' })).toBeVisible();

  // 規則に合わない名前は、送らずに理由を分けて示す（#437）。
  const createRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/knot/projects/')) createRequests.push(new URL(request.url()).pathname);
  });
  for (const [projectName, message] of [
    ['bad_NAME!', '使えるのは小文字の英数字とハイフンだけです'],
    ['wiki-', '先頭と末尾は英数字'],
    ['..', '使えるのは小文字の英数字とハイフンだけです'],
    ['a', '2文字以上'],
    ['api', '予約済みの名前'],
    ['projects', '予約済みの名前'],
  ] as const) {
    await page.goto('/projects/new');
    await name.fill(projectName);
    await name.press('Enter');
    await expect(error).toContainText(message);
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(page).toHaveURL(/\/projects\/new$/);
  }
  expect(createRequests).toEqual([]);

  // 49 文字目は打てない。
  await page.goto('/projects/new');
  await name.focus();
  await page.keyboard.type('a'.repeat(49));
  await expect(name).toHaveValue('a'.repeat(48));

  // 既にある名前は、そのプロジェクトへのリンクを添えて示す（#437）。
  await name.fill('browser-created');
  await name.press('Enter');
  await expect(error).toContainText('すでに存在します');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(page).toHaveURL(/\/projects\/new$/);
  const existing = error.getByRole('link', { name: 'browser-created' });
  await expect(existing).toHaveAttribute('href', '/browser-created');
  await page.keyboard.press('Tab');
  await expect(existing).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/browser-created$/);

  await page.goto('/projects/new');
  const staleInvalidHandled = deferred();
  await page.route('**/api/knot/projects/stale-invalid', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"bad_request"}' }).catch(() => undefined);
    staleInvalidHandled.resolve();
  });
  await name.fill('stale-invalid');
  const staleRequest = page.waitForRequest('**/api/knot/projects/stale-invalid');
  await name.press('Enter');
  await staleRequest;
  await name.fill('corrected-name');
  await staleInvalidHandled.promise;
  await expect(error).toBeHidden();
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');

  const staleNetworkGate = deferred();
  const staleNetworkStarted = deferred();
  await page.route('**/api/knot/projects/stale-network-error', async (route) => {
    staleNetworkStarted.resolve();
    await staleNetworkGate.promise;
    await route.abort('failed').catch(() => undefined);
  });
  await name.fill('stale-network-error');
  await name.press('Enter');
  await expect(page.getByRole('button', { name: 'プロジェクトを作成' })).toBeDisabled();
  await staleNetworkStarted.promise;
  try {
    await name.fill('corrected-after-network-error');
  } finally {
    staleNetworkGate.resolve();
  }
  // 応答が届かなかった要求は、server で作成が確定したかを client から見分けられないので、名前を変えた後でも
  // 送った名前を示して確かめてもらう。今の入力の誤りではないので、入力欄は不正としない（#112）。
  await expect(error).toBeVisible();
  await expect(error).toContainText('「stale-network-error」を作成できたか確かめられませんでした');
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: 'プロジェクトを作成' })).toBeEnabled();
});

// 作成の要求を中止しても、server で作成が確定していることがある。応答が届くまで次の要求を送らない（#112）。
test('作成の画面の script が動く前に Enter を押しても、入力した名前を失わず、動いた後に送信できる', async ({ page }) => {
  await loginE2eAccount(page, 'project-form-e2e');
  const scriptGate = deferred();
  await page.route('**/assets/build/new-project.js', async (route) => {
    await scriptGate.promise;
    await route.continue();
  });
  await page.goto('/projects/new', { waitUntil: 'commit' });
  const name = page.locator('#create-project-name');
  const button = page.getByRole('button', { name: 'プロジェクトを作成' });
  // 作成されない名前を使い、送信を script が処理したことを入力エラーで確かめる。
  await name.fill('a');
  await name.press('Enter');

  scriptGate.resolve();
  await expect(button).toBeEnabled();
  await expect(page).toHaveURL(/\/projects\/new$/);
  await expect(name).toHaveValue('a');
  await name.press('Enter');
  await expect(page.locator('#create-project-error')).toContainText('2文字以上');
});

test('作成中に名前を変えても、作成が確定した後に別のプロジェクトを作らない', async ({ page }) => {
  await loginProjectE2e(page);
  await page.goto('/projects/new');

  // 要求は server まで届けて作成を確定させ、応答だけを遅らせる。
  const responseGate = deferred();
  const committed = deferred();
  await page.route('**/api/knot/projects/committed-name', async (route) => {
    const response = await route.fetch();
    committed.resolve();
    await responseGate.promise;
    await route.fulfill({ response }).catch(() => undefined);
  });

  const createRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/knot/projects/')) createRequests.push(new URL(request.url()).pathname);
  });
  // 作成したプロジェクトへの遷移も遅らせる。
  const navigationGate = deferred();
  const navigationStarted = deferred();
  await page.route((url) => url.pathname === '/committed-name', async (route) => {
    navigationStarted.resolve();
    await navigationGate.promise;
    await route.continue().catch(() => undefined);
  });

  const name = page.locator('#create-project-name');
  const createButton = page.getByRole('button', { name: 'プロジェクトを作成' });
  await name.fill('committed-name');
  await name.press('Enter');
  await committed.promise;
  try {
    await name.fill('changed-name');
    await name.press('Enter');
    await expect(createButton).toBeDisabled();
    // 応答が届いて遷移を始めた後、遷移が終わるまでも送らない。Playwright の操作は遷移の終わりを待つので、
    // 遷移を始めたときに画面の中で名前を変えて送信する。
    await page.evaluate(() => {
      window.addEventListener('beforeunload', () => {
        setTimeout(() => {
          const input = document.querySelector<HTMLInputElement>('#create-project-name')!;
          input.value = 'changed-again';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const form = document.querySelector<HTMLFormElement>('#create-project-form')!;
          form.requestSubmit();
          console.log('resubmitted during navigation');
        }, 0);
      }, { once: true });
    });
    const resubmitted = page.waitForEvent('console', (message) => message.text() === 'resubmitted during navigation');
    responseGate.resolve();
    await navigationStarted.promise;
    await resubmitted;
  } finally {
    responseGate.resolve();
    navigationGate.resolve();
  }
  // 確定した作成の結果へ進み、変えた後の名前のプロジェクトは作らない。
  await expect(page).toHaveURL(/\/committed-name$/);
  await expect(page.getByRole('heading', { name: 'committed-name' })).toBeVisible();
  expect((await page.request.get('/api/pages/changed-name')).status()).toBe(404);
  expect((await page.request.get('/api/pages/changed-again')).status()).toBe(404);
  expect(createRequests).toEqual(['/api/knot/projects/committed-name']);
});

test('作成に失敗した要求の応答が届いた後は、変えた名前で作成できる', async ({ page }) => {
  await loginProjectE2e(page);
  await page.goto('/projects/new');

  const staleRequestGate = deferred();
  const staleRequestStarted = deferred();
  await page.route('**/api/knot/projects/pending-name', async (route) => {
    staleRequestStarted.resolve();
    await staleRequestGate.promise;
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"bad_request"}' }).catch(() => undefined);
  });

  const name = page.locator('#create-project-name');
  const error = page.locator('#create-project-error');
  const createButton = page.getByRole('button', { name: 'プロジェクトを作成' });
  await name.fill('pending-name');
  await name.press('Enter');
  await staleRequestStarted.promise;
  await expect(createButton).toBeDisabled();
  await name.fill('resubmitted-name');
  await expect(createButton).toBeDisabled();

  staleRequestGate.resolve();
  // 名前を変えた後に届いた失敗は、今の入力の誤りとしては示さない。
  await expect(createButton).toBeEnabled();
  await expect(error).toBeHidden();
  await name.press('Enter');
  await expect(page).toHaveURL(/\/resubmitted-name$/);
  await expect(page.getByRole('heading', { name: 'resubmitted-name' })).toBeVisible();
});

// 設計書「エディタのスモークテスト」: 開く、編集する、自動保存される、再読み込みで内容が残る。
// あわせて全画面で CSP violation が 0 件であることを監視する（style-src nonce 方式の回帰検知）。
test('エディタで書いて自動保存され、再読み込みで内容が残る', async ({ page }) => {
  const violations: string[] = [];
  await page.addInitScript(() => {
    window.cspViolationLog = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.cspViolationLog.push(`${event.violatedDirective}: ${event.blockedURI}`);
    });
  });
  const collectViolations = async (): Promise<void> => {
    violations.push(...await page.evaluate(() => window.cspViolationLog));
  };

  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);

  await page.goto('/e2e/hello');
  await activateEditor(page);
  const editor = page.locator('#editor-root .cm-content');
  await expect(page).toHaveURL(/\/e2e\/hello$/);
  await expect(editor).toBeFocused();
  await expect(editor).toContainText('hello');

  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('knot editor smoke body');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await collectViolations();

  await page.goto('/e2e/hello');
  await expect(page.locator('.page-body')).toContainText('knot editor smoke body');
  await collectViolations();

  await page.goto('/e2e/hello');
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-content')).toContainText('knot editor smoke body');
  await collectViolations();

  expect(violations).toEqual([]);
});

test('page menu は表示時の version を送り、stale delete の競合を表示する', async ({ page }) => {
  await loginProjectE2e(page);
  const title = 'stale-delete-page-menu';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-delete-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'stale-delete-title', after: '_head', text: title },
        { type: 'insert', id: 'stale-delete-body', after: 'stale-delete-title', text: 'version 1' },
      ],
    },
  });
  expect(created.ok()).toBe(true);

  await page.goto(`/e2e/${title}`);
  const pageId = await page.locator('#page-menu-root').getAttribute('data-page-id');
  if (pageId === null) throw new Error('page menu pageId is missing');
  const updated = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-delete-update',
      baseVersion: 1,
      ops: [{ type: 'update', id: 'stale-delete-body', text: 'version 2' }],
    },
  });
  expect(updated.ok()).toBe(true);

  const deleteResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/knot/pages/e2e/${title}`)
    && response.request().method() === 'DELETE'
  );
  await page.locator('#page-actions > summary').click();
  await page.locator('#delete-button').click();
  const dialog = page.locator('#delete-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '削除', exact: true }).click();

  const response = await deleteResponse;
  expect(response.status()).toBe(409);
  expect(response.request().postDataJSON()).toEqual({ pageId, baseVersion: 1 });
  await expect(page.locator('#delete-error')).toContainText('他の編集と競合しました');
  await expect(page.locator('#delete-error').getByRole('link', { name: 'ページを再読み込みする' }))
    .toHaveAttribute('href', `/e2e/${title}`);
  await expect(page).toHaveURL(`/e2e/${title}`);
  const current = await page.request.get(`/api/pages/e2e/${title}`);
  expect(current.ok()).toBe(true);
  expect((await current.json()).lines.map((line: { text: string }) => line.text)).toEqual([title, 'version 2']);

  await page.route(`**/api/knot/pages/e2e/${title}`, (route) => route.fulfill({
    status: 409, contentType: 'application/json', body: '{invalid',
  }));
  await dialog.getByRole('button', { name: '削除', exact: true }).click();
  await expect(page.locator('#delete-error'))
    .toHaveText('他の編集と競合しました。ダイアログを閉じて、ページ一覧で操作対象の状態を確認してください');
  await expect(page.locator('#delete-error').getByRole('link')).toHaveCount(0);
});

test('page menu は表示時の pageId を送り、旧タイトルが再利用された stale rename を拒否する', async ({ page }) => {
  await loginProjectE2e(page);
  const oldTitle = 'stale-rename-menu-old';
  const newTitle = 'stale-rename-menu-new';
  const created = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-rename-create',
      baseVersion: 0,
      ops: [{ type: 'insert', id: 'stale-rename-title', after: '_head', text: oldTitle }],
    },
  });
  expect(created.ok()).toBe(true);

  await page.goto(`/e2e/${oldTitle}`);
  const pageId = await page.locator('#page-menu-root').getAttribute('data-page-id');
  if (pageId === null) throw new Error('page menu pageId is missing');

  const renamed = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/rename`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { pageId, baseVersion: 1, newTitle, rewriteLinks: false },
  });
  expect(renamed.ok()).toBe(true);
  const reused = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-rename-reuse',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'stale-rename-reused-title', after: '_head', text: oldTitle },
        { type: 'insert', id: 'stale-rename-reused-body', after: 'stale-rename-reused-title', text: 'reused' },
      ],
    },
  });
  expect(reused.ok()).toBe(true);

  const renameResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/knot/pages/e2e/${oldTitle}/rename`)
    && response.request().method() === 'POST'
  );
  await page.locator('#page-actions > summary').click();
  await page.locator('#rename-button').click();
  const dialog = page.locator('#rename-dialog');
  await expect(dialog).toBeVisible();
  await page.locator('#rename-title').fill('stale-rename-menu-hijacked');
  await dialog.getByRole('button', { name: 'リネーム', exact: true }).click();

  const response = await renameResponse;
  expect(response.status()).toBe(409);
  expect(response.request().postDataJSON()).toEqual({
    pageId,
    newTitle: 'stale-rename-menu-hijacked',
    baseVersion: 1,
    rewriteLinks: false,
  });
  const currentPageLink = page.locator('#rename-error').getByRole('link', { name: '現在のページを開く' });
  await expect(currentPageLink).toHaveAttribute('href', `/e2e/${newTitle}`);
  await expect(page).toHaveURL(`/e2e/${oldTitle}`);
  await currentPageLink.click();
  await expect(page).toHaveURL(`/e2e/${newTitle}`);
  await expect(page.getByRole('heading', { name: newTitle })).toBeVisible();

  await page.locator('#page-actions > summary').click();
  await page.locator('#rename-button').click();
  await page.locator('#rename-title').fill(oldTitle);
  const occupiedResponse = page.waitForResponse((candidate) =>
    candidate.url().endsWith(`/api/knot/pages/e2e/${newTitle}/rename`)
    && candidate.request().method() === 'POST'
  );
  await page.locator('#rename-dialog').getByRole('button', { name: 'リネーム', exact: true }).click();
  expect((await occupiedResponse).status()).toBe(409);
  await expect(page.locator('#rename-error')).toHaveText('指定したタイトルはすでに使われています。別のタイトルを指定してください');
  await expect(page.locator('#rename-error').getByRole('link')).toHaveCount(0);

  const reusedPage = await page.request.get(`/api/pages/e2e/${oldTitle}`);
  expect(reusedPage.ok()).toBe(true);
  expect((await reusedPage.json()).lines.map((line: { text: string }) => line.text)).toEqual([oldTitle, 'reused']);
  const renamedPage = await page.request.get(`/api/pages/e2e/${newTitle}`);
  expect(renamedPage.ok()).toBe(true);
  expect((await renamedPage.json()).title).toBe(newTitle);
});

test('旧タイトルを再利用した後の stale delete は元ページへのリンクを示す', async ({ page }) => {
  await loginProjectE2e(page);
  const oldTitle = 'stale-delete-reused-old';
  const newTitle = 'stale-delete-reused-new';
  const created = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-delete-reused-create', baseVersion: 0,
      ops: [{ type: 'insert', id: 'stale-delete-reused-title', after: '_head', text: oldTitle }],
    },
  });
  expect(created.ok()).toBe(true);
  await page.goto(`/e2e/${oldTitle}`);
  const pageId = await page.locator('#page-menu-root').getAttribute('data-page-id');
  if (pageId === null) throw new Error('page menu pageId is missing');

  const renamed = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/rename`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { pageId, baseVersion: 1, newTitle, rewriteLinks: false },
  });
  expect(renamed.ok()).toBe(true);
  const reused = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-delete-reused-other', baseVersion: 0,
      ops: [{ type: 'insert', id: 'stale-delete-reused-other-title', after: '_head', text: oldTitle }],
    },
  });
  expect(reused.ok()).toBe(true);

  await page.locator('#page-actions > summary').click();
  await page.locator('#delete-button').click();
  const deleteResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/knot/pages/e2e/${oldTitle}`) && response.request().method() === 'DELETE'
  );
  await page.locator('#delete-dialog').getByRole('button', { name: '削除', exact: true }).click();
  expect((await deleteResponse).status()).toBe(409);
  const currentPageLink = page.locator('#delete-error').getByRole('link', { name: '現在のページを開く' });
  await expect(currentPageLink).toHaveAttribute('href', `/e2e/${newTitle}`);
  await currentPageLink.click();
  await expect(page).toHaveURL(`/e2e/${newTitle}`);
  await expect(page.locator('#page-menu-root')).toHaveAttribute('data-page-id', pageId);
});

test('別の client が先に削除したページの conflict は存在しないページへ誘導しない', async ({ page }) => {
  await loginProjectE2e(page);
  const title = 'stale-deleted-page-menu';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'stale-deleted-create', baseVersion: 0,
      ops: [{ type: 'insert', id: 'stale-deleted-title', after: '_head', text: title }],
    },
  });
  expect(created.ok()).toBe(true);
  await page.goto(`/e2e/${title}`);
  const pageId = await page.locator('#page-menu-root').getAttribute('data-page-id');
  if (pageId === null) throw new Error('page menu pageId is missing');
  const deleted = await page.request.delete(`/api/knot/pages/e2e/${title}`, {
    headers: { 'X-Knot-Client': 'e2e' }, data: { pageId, baseVersion: 1 },
  });
  expect(deleted.ok()).toBe(true);

  await page.locator('#page-actions > summary').click();
  await page.locator('#delete-button').click();
  const deleteResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/knot/pages/e2e/${title}`) && response.request().method() === 'DELETE'
  );
  await page.locator('#delete-dialog').getByRole('button', { name: '削除', exact: true }).click();
  const response = await deleteResponse;
  expect(response.status()).toBe(409);
  expect((await response.json()).page.lines).toEqual([]);
  await expect(page.locator('#delete-error')).toContainText('このページは削除されています');
  await expect(page.locator('#delete-error').getByRole('link')).toHaveCount(0);
});

test('400 で保存を拒否された後も追加入力して保存できる', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);

  let commitRequests = 0;
  await page.route('**/api/knot/pages/e2e/recover-after-400/commits', async (route) => {
    commitRequests += 1;
    if (commitRequests === 1) {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'bad_commit', message: 'simulated rejection' }),
      });
      return;
    }
    await route.continue();
  });

  await page.goto('/e2e/recover-after-400');
  await activateEditor(page);
  const editor = page.locator('#editor-root .cm-content');
  await expect(page).toHaveURL(/\/e2e\/recover-after-400$/);
  await expect(editor).toBeFocused();
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('rejected text');
  await expect(page.locator('#save-status')).toHaveText('エラー: simulated rejection');

  await page.reload();
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-content')).toContainText('rejected text');
  await page.locator('#editor-root .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' corrected');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect(commitRequests).toBe(2);

  await page.goto('/e2e/recover-after-400');
  await expect(page.locator('.page-body')).toContainText('rejected text corrected');
});

test('保存を拒否された後に本文を戻すと、再読み込みで拒否された本文を復元しない', async ({ page }) => {
  await loginRecoveryE2e(page);
  const title = 'revert-after-rejection';
  await createE2ePage(page, title, ['base']);
  await page.route(`**/api/knot/pages/e2e/${title}/commits`, (route) => route.fulfill({
    status: 400,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'bad_commit', message: 'simulated rejection' }),
  }));
  await page.goto(`/e2e/${title}`);
  await activateEditor(page);
  await replaceEditorLine(page, 1, 'rejected');
  await expect(page.locator('#save-status')).toHaveText('エラー: simulated rejection');

  await replaceEditorLine(page, 1, 'base');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const records = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('knot:pending:')));
  expect(records).toEqual([]);

  await page.reload();
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-line')).toHaveText([title, 'base']);
  await expect(page.locator('#save-status')).toHaveText('保存済み');
});

test('randomUUID が使えなくても編集を開始できる', async ({ page }) => {
  await loginRecoveryE2e(page);
  await page.addInitScript(() => {
    Object.defineProperty(crypto, 'randomUUID', { value: undefined });
  });
  await page.goto('/e2e/no-random-uuid');
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['no-random-uuid']);
});

test('不正な回復候補があっても編集を開始できる', async ({ page }) => {
  await loginRecoveryE2e(page);
  const title = 'invalid-recovery-candidate';
  await page.goto(`/e2e/${title}`);
  await page.evaluate((value) => {
    localStorage.setItem(`knot:pending:e2e/title:${value}/editor:invalid`, JSON.stringify({
      commitId: 'invalid-recovery',
      baseVersion: 0,
      ops: [{ type: 'update', id: 'missing-line', text: 'draft' }],
      baseLines: [],
      title: value,
    }));
  }, title);
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-line')).toHaveText([title]);
});

// 失敗した編集の開始を何度やり直しても、回復の記録の持ち主を覚えるキーは 1 つだけ（#177）。
test('編集の開始を何度やり直しても、回復の記録の持ち主を覚えるキーは増えない', async ({ page }, testInfo) => {
  await loginRecoveryE2e(page);
  const title = `recovery-retries-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['body']);
  let fetchCount = 0;
  await page.route(
    (url) => url.pathname === `/api/pages/e2e/${title}` && url.searchParams.has('pageId'),
    async (route) => {
      fetchCount += 1;
      if (fetchCount <= 2) {
        await route.fulfill({ status: 500, contentType: 'text/plain', body: 'simulated activation failure' });
        return;
      }
      await route.continue();
    },
  );

  await page.goto(`/e2e/${title}`);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await startEditing(page);
    await expect.poll(() => fetchCount).toBe(attempt);
    await expect(page.locator('#save-status')).toHaveText('エラー');
    await expect(page.locator('#editor-root .cm-editor')).toHaveCount(0);
  }
  await activateEditor(page);
  expect(fetchCount).toBe(3);

  const ownershipKeys = await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('knot:pending:')));
  expect(ownershipKeys).toHaveLength(1);
  expect(ownershipKeys[0]).not.toContain('/editor:');
});

test('sessionStorage が使えないときは保存状態を正しく示し、手動で草稿を復元できる', async ({ page }) => {
  await loginRecoveryE2e(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get: () => { throw new DOMException('blocked', 'SecurityError'); },
    });
  });
  const title = 'session-storage-blocked';
  await page.route(`**/api/knot/pages/e2e/${title}/commits`, (route) => route.fulfill({
    status: 400,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'bad_commit', message: 'simulated rejection' }),
  }));
  await page.goto(`/e2e/${title}`);
  await activateEditor(page);
  await replaceEditorDocument(page, [title, 'local draft']);
  await expect(page.locator('#save-status')).toContainText('エラー: simulated rejection');
  await expect(page.locator('#save-status')).toContainText('再読み込み後に未保存内容を自動復元できません');
  const saved = await page.evaluate((value) => Object.entries(localStorage)
    .filter(([key]) => key.startsWith(`knot:pending:e2e/title:${value}/editor:`))
    .map(([, record]) => JSON.parse(record) as unknown), title);
  expect(saved).toContainEqual(expect.objectContaining({ kind: 'unsaved-draft', texts: [title, 'local draft'] }));

  await page.reload();
  await startEditing(page);
  await expect(page.locator('#recovery-dialog')).toBeVisible();
  await page.locator('#recovery-records').getByRole('button', { name: /local draft/ }).click();
  await expect(page.locator('#editor-root .cm-line')).toHaveText([title, 'local draft']);
});

test('同一ページの別タブが保存しても未保存の回復記録を保持し、各タブ自身の記録だけを復元する', async ({ page }) => {
  await loginRecoveryE2e(page);
  const title = 'separate-tab-recovery';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'separate-tab-recovery-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'separate-title', after: '_head', text: title },
        { type: 'insert', id: 'separate-first', after: 'separate-title', text: 'first base' },
        { type: 'insert', id: 'separate-second', after: 'separate-first', text: 'second base' },
      ],
    },
  });
  expect(created.ok()).toBe(true);
  const { pageId } = await created.json();

  const other = await page.context().newPage();
  await Promise.all([page.goto(`/e2e/${title}`), other.goto(`/e2e/${title}`)]);
  await Promise.all([activateEditor(page), activateEditor(other)]);
  await other.route(`**/api/knot/pages/e2e/${title}/commits`, (route) => route.fulfill({
    status: 400,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'bad_commit', message: 'simulated rejection' }),
  }));
  await replaceEditorLine(other, 2, 'second draft');
  await expect(other.locator('#save-status')).toHaveText('エラー: simulated rejection');

  await replaceEditorLine(page, 1, 'first saved');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const records = await page.evaluate((id) => Object.entries(localStorage)
    .filter(([key]) => key.startsWith(`knot:pending:e2e/page:${id}`))
    .map(([, value]) => JSON.parse(value) as unknown), pageId);
  expect(records).toContainEqual(expect.objectContaining({ kind: 'unsaved-draft', texts: [title, 'first base', 'second draft'] }));

  const popupPromise = other.waitForEvent('popup');
  await other.evaluate((url) => window.open(url, '_blank'), `/e2e/${title}`);
  const popup = await popupPromise;
  await popup.waitForLoadState();
  const baseKey = `knot:pending:e2e/page:${pageId}`;
  const ownerReference = await other.evaluate((key) => sessionStorage.getItem(key), baseKey);
  expect(ownerReference).not.toBeNull();
  expect(await popup.evaluate((key) => sessionStorage.getItem(key), baseKey)).toBe(ownerReference);
  await startEditing(popup);
  await expect(popup.locator('#recovery-dialog')).toBeVisible();
  await popup.locator('#start-fresh-edit').click();
  await expect(popup.locator('#editor-root .cm-line')).toHaveText([title, 'first saved', 'second base']);
  await popup.close();

  const fresh = await page.context().newPage();
  await fresh.goto(`/e2e/${title}`);
  await startEditing(fresh);
  await expect(fresh.locator('#recovery-dialog')).toBeVisible();
  await fresh.locator('#start-fresh-edit').click();
  await expect(fresh.locator('#editor-root .cm-line')).toHaveText([title, 'first saved', 'second base']);
  await fresh.route(`**/api/knot/pages/e2e/${title}/commits`, (route) => route.fulfill({
    status: 400,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'bad_commit', message: 'simulated rejection' }),
  }));
  await replaceEditorLine(fresh, 1, 'first other draft');
  await expect(fresh.locator('#save-status')).toHaveText('エラー: simulated rejection');
  await fresh.close();

  await page.reload();
  await activateEditor(page);
  await expect(page.locator('#editor-root .cm-line')).toHaveText([title, 'first saved', 'second base']);

  await other.reload();
  await activateEditor(other);
  await expect(other.locator('#editor-root .cm-line')).toHaveText([title, 'first base', 'second draft']);
  await other.goto('/e2e/another-page');
  await other.goto(`/e2e/${title}`);
  await startEditing(other);
  await expect(other.locator('#recovery-dialog')).toBeVisible();
  await other.locator('#recovery-records').getByRole('button', { name: /second draft/ }).click();
  await expect(other.locator('#editor-root .cm-line')).toHaveText([title, 'first base', 'second draft']);
  await other.close();

  const reopened = await page.context().newPage();
  await reopened.goto(`/e2e/${title}`);
  await startEditing(reopened);
  await expect(reopened.locator('#recovery-dialog')).toBeVisible();
  await expect(reopened.locator('#recovery-records button')).toHaveCount(3);
  await reopened.locator('#recovery-records').getByRole('button', { name: /second draft/ }).first().click();
  await expect(reopened.locator('#editor-root .cm-line')).toHaveText([title, 'first base', 'second draft']);
  await reopened.close();
});

test('同一行の並行編集はリモート変更を undo せず、手元の内容を明示的に保存できる', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);

  const title = 'same-line-conflict';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'same-line-conflict-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'same-line-title', after: '_head', text: title },
        { type: 'insert', id: 'same-line-remote', after: 'same-line-title', text: 'remote base' },
        { type: 'insert', id: 'same-line-body', after: 'same-line-remote', text: 'base' },
      ],
    },
  });
  expect(created.ok()).toBe(true);

  const other = await page.context().newPage();
  await Promise.all([page.goto(`/e2e/${title}`), other.goto(`/e2e/${title}`)]);
  await Promise.all([activateEditor(page), activateEditor(other)]);

  await replaceEditorDocument(page, [title, 'remote updated', 'server change']);
  await expect(page.locator('#save-status')).toHaveText('保存済み');

  await replaceEditorLine(other, 2, 'local change');
  await expect(other.locator('#edit-conflict')).toBeVisible();
  await expect(other.locator('#save-status')).toContainText('自動保存を停止しました');
  await expect(other.locator('#edit-conflict')).toContainText('base');
  await expect(other.locator('#edit-conflict')).toContainText('local change');
  await expect(other.locator('#edit-conflict')).toContainText('server change');
  await expect(other.locator('#editor-root .cm-content')).toContainText('local change');

  await other.keyboard.press('Control+z');
  await expect(other.locator('#editor-root .cm-line')).toHaveText([title, 'remote updated', 'base']);

  const beforeResolution = await other.request.get(`/api/pages/e2e/${title}`);
  expect((await beforeResolution.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    title,
    'remote updated',
    'server change',
  ]);

  await replaceEditorLine(other, 2, 'edited during conflict');
  await other.reload();
  await activateEditor(other);
  await expect(other.locator('#edit-conflict')).toBeVisible();
  await expect(other.locator('#editor-root .cm-content')).toContainText('edited during conflict');

  await other.locator('#resolve-edit-conflict').click();
  await expect(other.locator('#save-status')).toHaveText('保存済み');
  await expect(other.locator('#edit-conflict')).toBeHidden();

  const resolved = await other.request.get(`/api/pages/e2e/${title}`);
  expect((await resolved.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    title,
    'remote updated',
    'edited during conflict',
  ]);
  await other.close();
});

// 競合は入力が止まって 500ms 後の自動保存で返るので、利用者は次の字を打ち始めていることがある。
// 競合を知らせるときに focus をエディタから奪うと、その後に打った字はどこにも入らない（#193）。
// 競合の解消で競合の表示を隠した後も、focus を <body> へ落とさずエディタへ戻す。
test('競合を表示しても focus はエディタに残り、続けて打った字は本文に入る。解消した後もエディタで打ち続けられる', async ({ page }) => {
  await loginE2eAccount(page, 'conflict-e2e');
  const title = 'conflict-keeps-focus';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'conflict-keeps-focus-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'conflict-focus-title', after: '_head', text: title },
        { type: 'insert', id: 'conflict-focus-body', after: 'conflict-focus-title', text: 'base' },
      ],
    },
  });
  expect(created.ok()).toBe(true);

  const other = await page.context().newPage();
  await Promise.all([page.goto(`/e2e/${title}`), other.goto(`/e2e/${title}`)]);
  await Promise.all([activateEditor(page), activateEditor(other)]);
  await replaceEditorLine(page, 1, 'server change');
  await expect(page.locator('#save-status')).toHaveText('保存済み');

  await replaceEditorLine(other, 1, 'local change');
  await expect(other.locator('#edit-conflict')).toBeVisible();
  await expect(other.locator('#editor-root .cm-content')).toBeFocused();
  await other.keyboard.type(' XYZ');
  await expect(other.locator('#editor-root .cm-line').nth(1)).toHaveText('local change XYZ');

  await other.locator('#resolve-edit-conflict').click();
  await expect(other.locator('#save-status')).toHaveText('保存済み');
  await expect(other.locator('#edit-conflict')).toBeHidden();
  await expect(other.locator('#editor-root .cm-content')).toBeFocused();
  await other.keyboard.type('!');
  await expect(other.locator('#editor-root .cm-line').nth(1)).toHaveText('local change XYZ!');
  await other.close();
});

// 競合を知らせるときに focus を奪うと、IME の変換も打ち切られる。変換中だった字は本文に残り、そのあとの確定で
// 確定した字がもう一度入っていた（#193）。OS の IME は再現できないので、Chromium の IME 入力（変換中の文字列と
// 確定）を CDP で送る。
test('IME の変換中に同じ行の競合が返っても、確定した字だけが本文に入る', async ({ page }) => {
  await loginE2eAccount(page, 'conflict-e2e');
  const title = 'conflict-during-ime';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'conflict-during-ime-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'conflict-ime-title', after: '_head', text: title },
        { type: 'insert', id: 'conflict-ime-body', after: 'conflict-ime-title', text: 'base' },
      ],
    },
  });
  expect(created.ok()).toBe(true);
  await page.goto(`/e2e/${title}`);
  await activateEditor(page);
  await page.locator('#editor-root .cm-line').nth(1).click();
  await page.keyboard.press('End');
  // 開いた後に、ほかの編集が同じ行を書き換える。この画面の次の保存は競合する。
  const remote = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'conflict-during-ime-remote',
      baseVersion: 1,
      ops: [{ type: 'update', id: 'conflict-ime-body', text: 'remote' }],
    },
  });
  expect(remote.ok()).toBe(true);

  const cdp = await page.context().newCDPSession(page);
  const conflict = page.waitForResponse((response) => response.url().includes(`/pages/e2e/${title}/commits`) && response.status() === 409);
  for (const text of ['に', 'にほ']) {
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  }
  // 変換を続けている間に、変換中の字を含む自動保存が競合して返る。
  await conflict;
  await expect(page.locator('#edit-conflict')).toBeVisible();
  await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: '日本' });
  await expect(page.locator('#editor-root .cm-line').nth(1)).toHaveText('base日本');
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
});

test('異なる行の並行編集はカーソルと undo 履歴を維持して最新版へリベースする', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);

  const title = 'different-line-rebase';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'different-line-rebase-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'different-title', after: '_head', text: title },
        { type: 'insert', id: 'different-first', after: 'different-title', text: 'first base' },
        { type: 'insert', id: 'different-second', after: 'different-first', text: 'second base' },
        { type: 'insert', id: 'different-tail', after: 'different-second', text: 'tail' },
      ],
    },
  });
  expect(created.ok()).toBe(true);

  const other = await page.context().newPage();
  await Promise.all([page.goto(`/e2e/${title}`), other.goto(`/e2e/${title}`)]);
  await Promise.all([activateEditor(page), activateEditor(other)]);

  await replaceEditorDocument(page, [title, 'first remote', 'remote inserted', 'second base', 'tail']);
  await expect(page.locator('#save-status')).toHaveText('保存済み');

  await other.locator('#editor-root .cm-line').nth(2).click();
  await other.keyboard.press('End');
  await other.keyboard.type(' local');
  await expect(other.locator('#save-status')).toHaveText('保存済み');
  await expect(other.locator('#editor-root .cm-content')).toContainText('first remote');
  await expect(other.locator('#editor-root .cm-content')).toContainText('remote inserted');
  await expect(other.locator('#editor-root .cm-content')).toContainText('second base local');

  await other.keyboard.type(' continued');
  await expect(other.locator('#save-status')).toHaveText('保存済み');
  const saved = await other.request.get(`/api/pages/e2e/${title}`);
  expect((await saved.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    title,
    'first remote',
    'remote inserted',
    'second base local continued',
    'tail',
  ]);

  await other.keyboard.press('Control+z');
  await expect(other.locator('#editor-root .cm-line')).toHaveText([
    title,
    'first remote',
    'remote inserted',
    'second base local',
    'tail',
  ]);
  await expect(other.locator('#save-status')).toHaveText('保存済み');

  await other.keyboard.press('Control+z');
  await expect(other.locator('#editor-root .cm-line')).toHaveText([
    title,
    'first remote',
    'remote inserted',
    'second base',
    'tail',
  ]);
  await expect(other.locator('#save-status')).toHaveText('保存済み');

  await other.keyboard.press('Control+z');
  await expect(other.locator('#editor-root .cm-line')).toHaveText([
    title,
    'first remote',
    'remote inserted',
    'second base',
    'tail',
  ]);

  await other.keyboard.press('Control+Shift+z');
  await expect(other.locator('#editor-root .cm-line')).toHaveText([
    title,
    'first remote',
    'remote inserted',
    'second base local',
    'tail',
  ]);
  await expect(other.locator('#save-status')).toHaveText('保存済み');

  const redone = await other.request.get(`/api/pages/e2e/${title}`);
  expect((await redone.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    title,
    'first remote',
    'remote inserted',
    'second base local',
    'tail',
  ]);
  await other.close();
});

test('編集開始前にリネームされても pageId から最新版を開く', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);
  const oldTitle = 'rename-before-edit';
  const newTitle = 'renamed-before-edit';
  const created = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'rename-before-edit-create',
      baseVersion: 0,
      ops: [{ type: 'insert', id: 'rename-before-edit-title', after: '_head', text: oldTitle }],
    },
  });
  const { pageId } = await created.json();
  await page.goto(`/e2e/${oldTitle}`);
  const renamed = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      pageId,
      commitId: 'rename-before-edit-rename',
      baseVersion: 1,
      ops: [{ type: 'update', id: 'rename-before-edit-title', text: newTitle }],
    },
  });
  expect(renamed.ok()).toBe(true);

  await activateEditor(page);

  await expect(page).toHaveURL(`/e2e/${newTitle}`);
  await expect(page.locator('#editor-root .cm-content')).toContainText(newTitle);
});

test('pageId とタイトルの回復キーから未保存草稿を復元する', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);
  {
  const oldTitle = 'rename-after-draft';
  const newTitle = 'renamed-after-draft';
  const created = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'rename-after-draft-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'rename-after-draft-title', after: '_head', text: oldTitle },
        { type: 'insert', id: 'rename-after-draft-body', after: 'rename-after-draft-title', text: 'base' },
      ],
    },
  });
  const { pageId } = await created.json();
  const beforeRename = await page.request.get(`/api/pages/e2e/${oldTitle}`);
  const snapshot = await beforeRename.json();

  await page.goto(`/e2e/${oldTitle}`);
  await page.evaluate(({ key, record }) => {
    localStorage.setItem(key, JSON.stringify(record));
  }, {
    key: `knot:pending:e2e/page:${pageId}`,
    record: {
      kind: 'unsaved-draft',
      confirmed: {
        version: snapshot.version,
        lines: snapshot.lines.map((line: object) => ({ ...line, updatedVersion: snapshot.version })),
      },
      title: oldTitle,
      texts: [oldTitle, 'local draft'],
      pageId,
    },
  });
  const renamed = await page.request.post(`/api/knot/pages/e2e/${oldTitle}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      pageId,
      commitId: 'rename-after-draft-rename',
      baseVersion: snapshot.version,
      ops: [{ type: 'update', id: 'rename-after-draft-title', text: newTitle }],
    },
  });
  expect(renamed.ok()).toBe(true);

  await page.goto(`/e2e/${newTitle}`);
  await activateEditor(page);
  const editor = page.locator('#editor-root .cm-content');
  await expect(page).toHaveURL(`/e2e/${newTitle}`);
  await expect(editor).toContainText('local draft');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' corrected');
  await expect(page.locator('#save-status')).toHaveText('保存済み');

  const saved = await page.request.get(`/api/pages/e2e/${newTitle}`);
  expect((await saved.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    newTitle,
    'local draft corrected',
  ]);
  }

  {
  const title = 'recover-applied-insert';
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'recover-applied-insert-create',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'recover-title', after: '_head', text: title },
        { type: 'insert', id: 'recover-body', after: 'recover-title', text: 'body' },
      ],
    },
  });
  const { pageId } = await created.json();
  const baseResponse = await page.request.get(`/api/pages/e2e/${title}`);
  const base = await baseResponse.json();
  const pendingOps = [{ type: 'insert', id: 'recover-insert', after: 'recover-body', text: 'inserted' }];
  const applied = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      pageId,
      commitId: 'recover-applied-insert-pending',
      baseVersion: base.version,
      ops: pendingOps,
    },
  });
  expect(applied.ok()).toBe(true);
  const remote = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      pageId,
      commitId: 'recover-applied-insert-remote',
      baseVersion: base.version + 1,
      ops: [{ type: 'update', id: 'recover-body', text: 'remote body' }],
    },
  });
  expect(remote.ok()).toBe(true);

  await page.goto(`/e2e/${title}`);
  await page.evaluate(({ key, record }) => {
    localStorage.setItem(key, JSON.stringify(record));
  }, {
    key: `knot:pending:e2e/page:${pageId}`,
    record: {
      commitId: 'recover-applied-insert-pending',
      baseVersion: base.version,
      ops: pendingOps,
      baseLines: base.lines.map((line: object) => ({ ...line, updatedVersion: base.version })),
      title,
      pageId,
      draftTexts: [title, 'body', 'inserted-then-edited'],
    },
  });
  await page.reload();
  await activateEditor(page);

  const editor = page.locator('#editor-root .cm-content');
  await expect(editor).toContainText('remote body');
  await expect(editor).toContainText('inserted-then-edited');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const saved = await page.request.get(`/api/pages/e2e/${title}`);
  expect((await saved.json()).lines.map((line: { text: string }) => line.text)).toEqual([
    title,
    'remote body',
    'inserted-then-edited',
  ]);
  }

  {
  const title = 'recover-created-page';
  const pendingOps = [{ type: 'insert', id: 'recover-created-title', after: '_head', text: title }];
  const created = await page.request.post(`/api/knot/pages/e2e/${title}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'recover-created-page-pending',
      baseVersion: 0,
      ops: pendingOps,
    },
  });
  expect(created.ok()).toBe(true);

  await page.goto(`/e2e/${title}`);
  await page.evaluate(({ key, record }) => {
    localStorage.setItem(key, JSON.stringify(record));
  }, {
    key: `knot:pending:e2e/title:${title}`,
    record: {
      commitId: 'recover-created-page-pending',
      baseVersion: 0,
      ops: pendingOps,
      baseLines: [],
      title,
      draftTexts: [title, 'draft after send'],
    },
  });
  await page.reload();
  await activateEditor(page);

  await expect(page.locator('#editor-root .cm-content')).toContainText('draft after send');
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  }
});

test('選択行だけ原文にし、それ以外の行を整形表示する', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);
  const created = await page.request.post('/api/knot/pages/e2e/line-wysiwyg/commits', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'line-wysiwyg-commit',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'line-wysiwyg-title', after: '_head', text: 'line-wysiwyg' },
        { type: 'insert', id: 'line-wysiwyg-body', after: 'line-wysiwyg-title', text: '[linked] [* bold]' },
        { type: 'insert', id: 'line-wysiwyg-indent', after: 'line-wysiwyg-body', text: '  nested' },
      ],
    },
  });
  expect(created.ok()).toBe(true);

  await page.goto('/e2e/line-wysiwyg');
  await expect(page.locator('.page-body .line-indent-prefix')).toHaveCount(1);
  // このページの本文 1 行目はリンクで始まる。リンクの click は navigation を優先する contract なので、
  // 編集開始にはリンクを含まないタイトル行を使う。
  await activateEditor(page, 0);

  const formatted = page.locator('.cm-wysiwyg-line[data-line-number="2"]');
  await expect(formatted.locator('a')).toHaveAttribute('href', '/e2e/linked');
  await expect(formatted.locator('strong')).toHaveText('bold');
  await expect(formatted).not.toContainText('[*');

  await formatted.locator('a').click();
  await expect(page).toHaveURL(/\/e2e\/linked$/);
  await page.goBack();
  await activateEditor(page, 0);

  await page.locator('.cm-wysiwyg-line[data-line-number="2"] strong').click();
  await expect(page.locator('#editor-root .cm-line').nth(1)).toContainText('[linked] [* bold]');
  await expect(page).toHaveURL(/\/e2e\/line-wysiwyg$/);

  // caret は押した bold の中に入る（#243）。行頭のリンクへ移ってから開く。
  await page.keyboard.press('Home');
  await page.keyboard.press('Control+Enter');
  await expect(page).toHaveURL(/\/e2e\/linked$/);

  await page.goBack();
  await activateEditor(page, 0);
  await page.locator('.cm-wysiwyg-line[data-line-number="2"] strong').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.cm-wysiwyg-line[data-line-number="3"]')).toHaveCount(0);
  await page.keyboard.press('Control+C');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('[linked] [* bold]');
});

test('編集表示はSSRと同じリンク解決とブロック再分類を行う', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);

  const target = await page.request.post('/api/knot/pages/e2e/Canonical_Target/commits', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'line-wysiwyg-parity-target',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'parity-target-title', after: '_head', text: 'Canonical Target' },
        {
          type: 'insert',
          id: 'parity-target-image',
          after: 'parity-target-title',
          text: 'https://i.gyazo.com/example.png',
        },
      ],
    },
  });
  expect(target.ok()).toBe(true);

  const source = await page.request.post('/api/knot/pages/e2e/line-wysiwyg-parity/commits', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: {
      commitId: 'line-wysiwyg-parity-source',
      baseVersion: 0,
      ops: [
        { type: 'insert', id: 'parity-title', after: '_head', text: 'line-wysiwyg-parity' },
        {
          type: 'insert',
          id: 'parity-links',
          after: 'parity-title',
          text: '[canonical_target] [Missing] [Canonical Target.icon]',
        },
        {
          type: 'insert',
          id: 'parity-quote',
          after: 'parity-links',
          text: '[" https://i.gyazo.com/quoted.png [relative.png]]',
        },
        { type: 'insert', id: 'parity-table', after: 'parity-quote', text: 'table:t' },
        { type: 'insert', id: 'parity-row', after: 'parity-table', text: ' a\tb' },
      ],
    },
  });
  expect(source.ok()).toBe(true);

  await page.goto('/e2e/line-wysiwyg-parity');
  await expect(page.locator('.page-body a[href="/e2e/Canonical_Target"]')).toHaveCount(2);
  await expect(page.locator('.page-body .empty-link')).toHaveText('Missing');
  await expect(page.locator('.page-body .icon-img')).toHaveAttribute('src', 'https://i.gyazo.com/example.png');
  await expect(page.locator('.page-body')).not.toContainText('relative.png');

  // このページの本文 1 行目はリンクで始まる。リンクの click は navigation を優先する contract なので、
  // 編集開始にはリンクを含まないタイトル行を使う。
  await activateEditor(page, 0);
  const links = page.locator('.cm-wysiwyg-line[data-line-number="2"]');
  await expect(links.locator('a[href="/e2e/Canonical_Target"]')).toHaveCount(2);
  await expect(links.locator('.empty-link')).toHaveText('Missing');
  await expect(links.locator('.icon-img')).toHaveAttribute('src', 'https://i.gyazo.com/example.png');
  await expect(page.locator('.cm-wysiwyg-line[data-line-number="3"]')).not.toContainText('relative.png');

  const tableRow = page.locator('.cm-wysiwyg-line[data-line-number="5"]');
  await expect(tableRow.locator('table')).toHaveCount(1);
  await expect(tableRow.locator('.line-indent-prefix')).toHaveCount(0);
  await page.locator('.cm-wysiwyg-line[data-line-number="4"] .table-header').click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.type('plainxx');
  await expect(tableRow.locator('table')).toHaveCount(0);
});

test('JavaScript 無効でもログイン済み利用者は SSR 本文とリンクを読める', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const login = await context.request.post('/api/knot/session', {
      headers: { 'X-Knot-Client': 'e2e' },
      data: { name: 'e2e', password: 'e2e-password' },
    });
    expect(login.ok()).toBe(true);
    const created = await context.request.post('/api/knot/pages/e2e/no-js/commits', {
      headers: { 'X-Knot-Client': 'e2e' },
      data: {
        commitId: 'no-js-commit',
        baseVersion: 0,
        ops: [
          { type: 'insert', id: 'no-js-title', after: '_head', text: 'no-js' },
          { type: 'insert', id: 'no-js-body', after: 'no-js-title', text: '[linked-page]' },
        ],
      },
    });
    expect(created.ok()).toBe(true);

    const page = await context.newPage();
    await page.goto('/e2e/no-js');

    await expect(page.locator('.page-body')).toContainText('linked-page');
    await expect(page.locator('.page-body a')).toHaveAttribute('href', '/e2e/linked-page');
    await expect(page.locator('.cm-editor')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('カードのリンク領域が同じ行の高さまで広がる', async ({ page }) => {
  const login = await page.request.post('/api/knot/session', {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { name: 'e2e', password: 'e2e-password' },
  });
  expect(login.ok()).toBe(true);
  const projectName = 'card-layout';
  const project = await page.request.post(`/api/knot/projects/${projectName}`, {
    headers: { 'X-Knot-Client': 'e2e' },
  });
  expect(project.ok()).toBe(true);

  for (const [title, lines] of [
    ['short-card', ['短い説明']],
    ['long-card', ['説明一', '説明二', '説明三', '説明四']],
  ] as const) {
    const ops = [title, ...lines].map((text, index) => ({
      type: 'insert' as const,
      id: `${title}-${index}`,
      after: index === 0 ? '_head' : `${title}-${index - 1}`,
      text,
    }));
    const created = await page.request.post(`/api/knot/pages/${projectName}/${title}/commits`, {
      headers: { 'X-Knot-Client': 'e2e' },
      data: { commitId: `${title}-commit`, baseVersion: 0, ops },
    });
    expect(created.ok()).toBe(true);
  }

  await page.goto(`/${projectName}`);

  const shortItem = page.locator(`.card[href="/${projectName}/short-card"]`).locator('..');
  const longItem = page.locator(`.card[href="/${projectName}/long-card"]`).locator('..');
  await expect(shortItem).toBeVisible();
  await expect(longItem).toBeVisible();
  expect((await shortItem.boundingBox())?.y).toBe((await longItem.boundingBox())?.y);

  for (const title of ['short-card', 'long-card']) {
    const card = page.locator(`.card[href="/${projectName}/${title}"]`);
    const item = card.locator('..');
    await expect(card).toBeVisible();
    await expect.poll(async () => (await card.boundingBox())?.height).toBe((await item.boundingBox())?.height);
  }
});
