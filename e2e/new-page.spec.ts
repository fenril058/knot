import { test, expect, type Page } from '@playwright/test';
import { loginE2eAccount, replaceEditorDocument, startEditing } from './helpers.ts';

// Cosense の「+」と同じく、新規作成はタイトルを聞かずに新規ページの画面（/:project/new）を開き、空のタイトル行から
// 書き始める。最初の保存で、その時点のタイトル行のタイトルのページを作り、URL をそのタイトルへ置き換える（#436）。

async function createProject(page: Page, testInfo: { workerIndex: number; repeatEachIndex: number }, name: string): Promise<string> {
  await loginE2eAccount(page, 'new-page-e2e');
  const project = `${name}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const response = await page.request.post(`/api/knot/projects/${project}`, { headers: { 'X-Knot-Client': 'e2e' } });
  expect(response.ok()).toBe(true);
  return project;
}

async function createPageIn(page: Page, project: string, title: string, body: string[]): Promise<void> {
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

async function pageTitles(page: Page, project: string): Promise<string[]> {
  const response = await page.request.get(`/api/pages/${project}?limit=100`);
  expect(response.ok()).toBe(true);
  return (await response.json()).pages.map((entry: { title: string }) => entry.title);
}

async function pageLines(page: Page, project: string, title: string): Promise<string[]> {
  const response = await page.request.get(`/api/pages/${project}/${encodeURIComponent(title)}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).lines.map((line: { text: string }) => line.text);
}

// 書き込みのコミットの request を数える。保存を止めている間に送っていないことを確かめる。
function countCommits(page: Page): { count: () => number } {
  let count = 0;
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/commits')) count += 1;
  });
  return { count: () => count };
}

// 自動保存は入力が止まって 500ms 後なので、それより長く待つ。
async function waitLongerThanAutosave(page: Page): Promise<void> {
  await page.waitForTimeout(1000);
}

test('プロジェクトのトップの新規作成は、タイトルを聞かずに新規ページの画面を開き、書いたタイトルでページを作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-top');
  await page.goto(`/${project}`);

  await page.locator('#create-page-button').click();

  await expect(page).toHaveURL(`/${project}/new`);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page).toHaveTitle(`new - ${project}`);
  // 読み込むとタイトル行で編集を始める。
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['']);

  await page.keyboard.type('First page');
  await page.keyboard.press('Enter');
  await page.keyboard.type('body');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/First_page`);
  expect(await pageLines(page, project, 'First page')).toEqual(['First page', 'body']);
  expect(await pageTitles(page, project)).toEqual(['First page']);
});

test('新規ページの画面で何も書かずに離れても、ページは作られない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-leave');
  const commits = countCommits(page);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.goto(`/${project}`);

  await expect(page.locator('.page-list-status')).toHaveText('0 pages');
  expect(commits.count()).toBe(0);
});

test('タイトル行が空の間は保存せず理由を出し、タイトルを書くとそのタイトルで作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-empty');
  const commits = countCommits(page);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.type('body first');
  await waitLongerThanAutosave(page);

  await expect(page.locator('#save-status')).toHaveText('タイトルを書くと保存します');
  expect(commits.count()).toBe(0);
  expect(await pageTitles(page, project)).toEqual([]);

  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('Late title');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Late_title`);
  expect(await pageLines(page, project, 'Late title')).toEqual(['Late title', 'body first']);
});

test('タイトル行が new の間は保存せず理由を出し、ほかのタイトルにすると作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-reserved');
  const commits = countCommits(page);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.keyboard.type('New');
  await page.keyboard.press('Enter');
  await page.keyboard.type('body');
  await waitLongerThanAutosave(page);

  await expect(page.locator('#save-status')).toHaveText('「new」はタイトルに使えません');
  expect(commits.count()).toBe(0);
  expect(await pageTitles(page, project)).toEqual([]);

  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.type('s');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/News`);
  expect(await pageLines(page, project, 'News')).toEqual(['News', 'body']);
});

// URL のパスの . はブラウザが畳むので、そのタイトルへのコミットは別の path へ届き、再送が止まらなかった（#438）。
test('タイトル行が . の間は保存せず理由を出し、ほかのタイトルにすると作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-dot');
  const commits = countCommits(page);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.keyboard.type('.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('body');
  await waitLongerThanAutosave(page);

  await expect(page.locator('#save-status')).toHaveText('「.」はタイトルに使えません');
  expect(commits.count()).toBe(0);

  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.type('dot');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/.dot`);
  expect(await pageLines(page, project, '.dot')).toEqual(['.dot', 'body']);
});

// 止めた編集の回復記録を戻した直後も、エラーではなく止めた理由を出す（#438）。
test('タイトル行が空のまま再読み込みすると、書いた本文を戻し、保存していない理由を出す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-reload');
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('kept body');
  await waitLongerThanAutosave(page);
  await expect(page.locator('#save-status')).toHaveText('タイトルを書くと保存します');

  await page.reload();

  await expect(page.locator('#editor-root .cm-line')).toHaveText(['', 'kept body']);
  await expect(page.locator('#save-status')).toHaveText('タイトルを書くと保存します');
  expect(await pageTitles(page, project)).toEqual([]);
});

test('ページの無いタイトルの画面で、最初の保存の前にタイトル行を書き換えると、書き換えたタイトルで作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-retitle');
  await page.goto(`/${project}/Draft_title`);
  await startEditing(page, 0);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await replaceEditorDocument(page, ['Final title', 'body']);

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Final_title`);
  expect(await pageTitles(page, project)).toEqual(['Final title']);
  expect(await pageLines(page, project, 'Final title')).toEqual(['Final title', 'body']);
});

// 既にあるタイトルを書くと、同じタイトルのページを並行して作ったとき（#381）と同じく、先にあるページのタイトル行を
// 手元のタイトル行として扱い、本文を合わせる。Cosense の `_2` にはしない（#436 の範囲外）。
test('新規ページの画面で既にあるタイトルを書くと、先にあるページに本文を合わせる', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-existing');
  await createPageIn(page, project, 'Existing', ['existing body']);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.keyboard.insertText('Existing\nnew body');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Existing`);
  const lines = await pageLines(page, project, 'Existing');
  expect(lines[0]).toBe('Existing');
  expect(lines.toSorted()).toEqual(['Existing', 'existing body', 'new body'].toSorted());
  expect(await pageTitles(page, project)).toEqual(['Existing']);
});

test('リネームと複製で予約のタイトルを指定すると、送らずに理由を出す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-operation');
  await createPageIn(page, project, 'Source', ['body']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${project}/Source`);
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith('/api/knot/pages/')) writes.push(path);
  });

  for (const operation of ['rename', 'duplicate'] as const) {
    for (const [title, shown] of [['New', 'new'], ['..', '..']] as const) {
      if (!await page.locator('#page-actions').evaluate((details: HTMLDetailsElement) => details.open)) {
        await page.locator('#page-actions > summary').click();
      }
      await page.locator(`#${operation}-button`).click();
      await expect(page.locator(`#${operation}-dialog`)).toBeVisible();
      await page.locator(`#${operation}-title`).fill(title);
      await page.locator(`#${operation}-form button[type="submit"]`).click();
      await expect(page.locator(`#${operation}-error`)).toHaveText(`「${shown}」はタイトルに使えません。別のタイトルを指定してください`);
      await page.keyboard.press('Escape');
      await expect(page.locator(`#${operation}-dialog`)).toBeHidden();
    }
  }
  expect(writes).toEqual([]);
  expect(await pageTitles(page, project)).toEqual(['Source']);
});
