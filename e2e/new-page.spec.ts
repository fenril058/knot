import { test, expect, type Page } from '@playwright/test';
import { deferred, loginE2eAccount, replaceEditorDocument, startEditing } from './helpers.ts';

// Cosense の「+」と同じく、新規作成はタイトルを聞かずに新規ページの画面（/:project/new）を開き、空のタイトル行から
// 書き始める。最初の保存で、その時点のタイトル行のタイトルのページを作り、URL をそのタイトルへ置き換える（#436）。

// login の回数制限（e2e/server.ts）にかからないよう、回復記録を扱うテストはアカウントを分ける。
async function createProject(
  page: Page,
  testInfo: { workerIndex: number; repeatEachIndex: number },
  name: string,
  account = 'new-page-e2e',
): Promise<string> {
  await loginE2eAccount(page, account);
  const project = `${name}-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  const response = await page.request.post(`/api/knot/projects/${project}`, { headers: { 'X-Knot-Client': 'e2e' } });
  expect(response.ok()).toBe(true);
  return project;
}

// コミットの ID と行の ID はプロジェクトをまたいで一意なので、プロジェクトの名前を含める。
async function createPageIn(page: Page, project: string, title: string, body: string[]): Promise<void> {
  const ops = [title, ...body].map((text, index) => ({
    type: 'insert' as const,
    id: `${project}/${title}-${index}`,
    after: index === 0 ? '_head' : `${project}/${title}-${index - 1}`,
    text,
  }));
  const response = await page.request.post(`/api/knot/pages/${project}/${encodeURIComponent(title)}/commits`, {
    headers: { 'X-Knot-Client': 'e2e' },
    data: { commitId: `${project}/${title}-create`, baseVersion: 0, ops },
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
test('予約のタイトルのまま再読み込みすると、書いた本文を戻し、保存していない理由を出す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-reload', 'new-page-recovery-e2e');
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
  await page.keyboard.type('New');
  await page.keyboard.press('Enter');
  await page.keyboard.type('kept body');
  await waitLongerThanAutosave(page);
  await expect(page.locator('#save-status')).toHaveText('「new」はタイトルに使えません');

  await page.reload();

  await expect(page.locator('#editor-root .cm-line')).toHaveText(['New', 'kept body']);
  await expect(page.locator('#save-status')).toHaveText('「new」はタイトルに使えません');
  expect(await pageTitles(page, project)).toEqual([]);
});

// 新規ページの画面で送ったページを作るコミットの回復記録を、応答の前に再読み込みして戻したとき。開いたタイトルは
// 送ったタイトルではなく画面のタイトル（空）なので、先にあるページに合わせない（#438 のレビュー）。
// 新規ページの画面は開くとすぐに編集を始めるので、回復記録は開く前に、同じ origin のほかの画面で置く。
async function restoreUnansweredCreation(page: Page, project: string, draftTexts?: string[]): Promise<void> {
  await page.goto(`/${project}`);
  await page.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), {
    key: `knot:pending:${project}/title:/editor:unanswered`,
    record: {
      commitId: `${project}/unanswered-create`,
      baseVersion: 0,
      ops: [
        { type: 'insert', id: `${project}/unanswered-title`, after: '_head', text: 'Java' },
        { type: 'insert', id: `${project}/unanswered-body`, after: `${project}/unanswered-title`, text: 'mine' },
      ],
      baseLines: [],
      title: 'Java',
      ...(draftTexts === undefined ? {} : { draftTexts }),
    },
  });
  await page.goto(`/${project}/new`);
  await expect(page.locator('#recovery-dialog')).toBeVisible();
  await page.locator('#recovery-records button').first().click();
}

test('ページを作る保存を、応答の前に再読み込みして戻しても、既にあるページに合わせず止める', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-restore-exists', 'new-page-recovery-e2e');
  await createPageIn(page, project, 'Java', ['remote']);

  await restoreUnansweredCreation(page, project);

  await expect(page.locator('#save-status')).toHaveText('「Java」というページは既にあります');
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['Java', 'mine']);
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'remote']);
});

test('ページを作る保存の送信中にタイトルを書き換えて再読み込みすると、書き換えたタイトルで作り、先にあるページの行を混ぜない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-restore-renamed', 'new-page-recovery-e2e');
  await createPageIn(page, project, 'Java', ['remote']);

  await restoreUnansweredCreation(page, project, ['JavaScript', 'mine']);

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['JavaScript', 'mine']);
  expect(await pageLines(page, project, 'JavaScript')).toEqual(['JavaScript', 'mine']);
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'remote']);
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
// 書いたタイトルのページが既にあっても、そのページに合わせない。打ちかけのタイトル（Java と打って止まり、Script と
// 続ける途中）で先にあるページへ乗り換えると、続きの入力でそのページをリネームしていた（#438 のレビュー）。
test('新規ページの画面で既にあるタイトルを書くと、保存せず理由を出し、続けて書いたタイトルで作る', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-existing');
  await createPageIn(page, project, 'Java', ['existing body']);
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();

  await page.keyboard.type('Java');
  await waitLongerThanAutosave(page);

  await expect(page.locator('#save-status')).toHaveText('「Java」というページは既にあります');
  await expect(page).toHaveURL(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['Java']);

  await page.keyboard.type('Script');
  await page.keyboard.press('Enter');
  await page.keyboard.type('new body');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/JavaScript`);
  expect(await pageLines(page, project, 'JavaScript')).toEqual(['JavaScript', 'new body']);
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'existing body']);
  expect((await pageTitles(page, project)).toSorted()).toEqual(['Java', 'JavaScript']);
});

// 送信中のコミットの回復記録を再読み込みで戻したとき、その後にほかの編集が入っていても、予約のタイトルのために
// 止めている手元の編集を捨てない（#438 のレビュー）。
test('予約のタイトルのために止めた編集は、再送の後にほかの編集が入っていても、戻したときに捨てない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-restore-held', 'new-page-recovery-e2e');
  await createPageIn(page, project, 'Held', ['body']);
  const created = await (await page.request.get(`/api/pages/${project}/Held`)).json();
  const baseLines = created.lines.map((line: Record<string, unknown>) => ({ ...line, updatedVersion: created.version }));
  // 手元から送ったコミット（応答は届かなかった）と、その後のほかの人の編集を、サーバに先に入れておく。
  const body = `${project}/Held-1`;
  const sent = { commitId: `${project}/held-sent`, baseVersion: created.version, ops: [{ type: 'update', id: body, text: 'sent' }] };
  for (const commit of [sent, { commitId: `${project}/held-remote`, baseVersion: created.version + 1, ops: [{ type: 'update', id: body, text: 'remote' }] }]) {
    const response = await page.request.post(`/api/knot/pages/${project}/Held/commits`, { headers: { 'X-Knot-Client': 'e2e' }, data: commit });
    expect(response.ok()).toBe(true);
  }

  await page.goto(`/${project}/Held`);
  await page.evaluate(({ key, record }) => localStorage.setItem(key, JSON.stringify(record)), {
    key: `knot:pending:${project}/page:${created.id}/editor:held`,
    record: { ...sent, baseLines, title: 'Held', pageId: created.id, draftTexts: ['new', 'draft'] },
  });
  await startEditing(page);
  await expect(page.locator('#recovery-dialog')).toBeVisible();
  await page.locator('#recovery-records button').first().click();

  await expect(page.locator('#editor-root .cm-line')).toHaveText(['new', 'draft']);
  await expect(page.locator('#save-status')).toHaveText('「new」はタイトルに使えません');
  expect(await pageLines(page, project, 'Held')).toEqual(['Held', 'remote']);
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

test('% を含むタイトルのページを作り、再読み込みしても同じページを開く', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'new-page-percent', 'percent-title-e2e');
  for (const [title, path] of [['100%', '100%25'], ['%45', '%2545']] as const) {
    await page.goto(`/${project}/new`);
    await expect(page.locator('#editor-root .cm-content')).toBeFocused();
    await page.keyboard.type(title);
    await page.keyboard.press('Enter');
    await page.keyboard.type(`body of ${title}`);
    await expect(page.locator('#save-status')).toHaveText('保存済み');
    await expect(page).toHaveURL(`/${project}/${path}`);
    await page.reload();
    await expect(page.locator('#editor-root')).toContainText(`body of ${title}`);
  }
  expect((await pageTitles(page, project)).toSorted()).toEqual(['%45', '100%']);
});

// タイトル行を空のまま本文を書いたら、その行を離れたときに、本文の最初の行をタイトルにして保存する（#439）。
async function openNewPage(page: Page, project: string): Promise<void> {
  await page.goto(`/${project}/new`);
  await expect(page.locator('#editor-root .cm-content')).toBeFocused();
}

test('タイトル行を空のまま本文を書いて行を離れると、本文の最初の行をタイトルにして保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title', 'body-title-e2e');
  const commits = countCommits(page);
  await openNewPage(page, project);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' first');
  await waitLongerThanAutosave(page);
  // 打っている行にいる間は、打ちかけの字をタイトルにしない。
  expect(commits.count()).toBe(0);
  await page.keyboard.type(' line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/first_line`);
  expect(await pageLines(page, project, 'first line')).toEqual(['first line', '', ' first line', ' second']);
  expect(await pageTitles(page, project)).toEqual(['first line']);

  // 写したタイトルは書き換えられ、本文の行とは連動しない。
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('End');
  await page.keyboard.type(' renamed');
  await expect(page).toHaveURL(`/${project}/first_line_renamed`);
  expect((await pageLines(page, project, 'first line renamed'))[2]).toBe(' first line');
});

test('写す字のページが既にあるときと、予約のタイトルのときは、番号を付けて保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-number', 'body-title-e2e');
  await createPageIn(page, project, 'Java', ['existing']);
  // Late は、画面を開いた後にほかで作られる。
  for (const [text, title] of [['Java', 'Java_2'], ['new', 'new_2'], ['Late', 'Late_2']] as const) {
    await openNewPage(page, project);
    if (text === 'Late') await createPageIn(page, project, 'Late', ['existing']);
    await page.keyboard.press('Enter');
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
    await page.keyboard.type('mine');
    await expect(page.locator('#save-status')).toHaveText('保存済み');
    await expect(page).toHaveURL(`/${project}/${title}`);
    expect(await pageLines(page, project, title)).toEqual([title, text, 'mine']);
  }
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'existing']);
  expect(await pageLines(page, project, 'Late')).toEqual(['Late', 'existing']);
});

test('タイトル行を空のまま画面を離れても保存し、次の新規ページで復元の候補に出さない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-leave', 'body-title-e2e');
  await openNewPage(page, project);
  await page.keyboard.press('Enter');
  await page.keyboard.type('left behind');

  await page.goto(`/${project}`);
  await expect.poll(() => pageTitles(page, project)).toEqual(['left behind']);
  expect(await pageLines(page, project, 'left behind')).toEqual(['left behind', 'left behind']);

  await openNewPage(page, project);
  await expect(page.locator('#recovery-dialog')).toBeHidden();
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['']);
});

test('タイトル行を空のまま再読み込みすると、作ったページの続きを編集できる', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-reload', 'body-title-e2e');
  await openNewPage(page, project);
  await page.keyboard.press('Enter');
  await page.keyboard.type('kept body');

  await page.reload();

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/kept_body`);
  await expect(page.locator('#editor-root .cm-line')).toHaveText(['kept body', 'kept body']);
  expect(await pageTitles(page, project)).toEqual(['kept body']);
});

test('届かなかった新規ページの下書きは、次の新規ページで候補に出す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-unsent', 'body-title-e2e');
  // 候補に出たことを確かめて選ぶ。
  await restoreUnansweredCreation(page, project);
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Java`);
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'mine']);
});

test('長い本文の行からは、先頭だけをタイトルにして保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-long', 'body-title-e2e');
  await openNewPage(page, project);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('あ'.repeat(3000));
  await page.keyboard.press('Enter');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect(await pageTitles(page, project)).toEqual(['あ'.repeat(100)]);
  expect((await pageLines(page, project, 'あ'.repeat(100)))[1]).toBe('あ'.repeat(3000));
});

// 画面を離れるときに送ったコミットの 409 は受け取れない。戻したときの再送の 409 でも番号を付ける。
test('本文から写したタイトルが既にあると、再読み込みで戻した後も番号を付けて保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-restore', 'body-title-e2e');
  await openNewPage(page, project);
  await createPageIn(page, project, 'Java', ['existing']);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Java');

  await page.reload();

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Java_2`);
  expect(await pageLines(page, project, 'Java_2')).toEqual(['Java_2', 'Java']);
  expect(await pageLines(page, project, 'Java')).toEqual(['Java', 'existing']);
});

test('番号を付け直しても、タイトル行のカーソルを動かさない', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'body-title-caret', 'body-title-e2e');
  await openNewPage(page, project);
  await createPageIn(page, project, 'Java', ['existing']);
  const gate = deferred();
  await page.route('**/commits', async (route) => {
    await gate.promise;
    await route.continue();
  });
  await page.keyboard.press('Enter');
  await page.keyboard.type('Java');
  const sent = page.waitForRequest('**/commits');
  await page.keyboard.press('Enter');
  await sent;
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  gate.resolve();
  await expect(page.locator('#editor-root .cm-line').first()).toHaveText('Java_2');
  await page.keyboard.type('-');
  await expect(page.locator('#editor-root .cm-line').first()).toHaveText('Ja-va_2');
});

// 長すぎるタイトルは URL の上限を超え、保存できず、保存できてもページを開けない（#458）。
test('長すぎるタイトルは保存せず理由を出し、短くすると保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'long-title', 'long-title-e2e');
  const commits = countCommits(page);
  await openNewPage(page, project);
  await page.keyboard.insertText('あ'.repeat(2000));
  await page.keyboard.press('Enter');
  await page.keyboard.type('body');
  await waitLongerThanAutosave(page);
  await expect(page.locator('#save-status')).toHaveText('タイトルが長すぎます（500 文字まで）');
  expect(commits.count()).toBe(0);

  // 長い行は折り返すので、End では行の終わりまで選べない。
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Short');
  await page.keyboard.press('Enter');
  await page.keyboard.type('body');

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  await expect(page).toHaveURL(`/${project}/Short`);
  expect(await pageLines(page, project, 'Short')).toEqual(['Short', 'body']);
});

test('ページ操作のリネームと複製でも、長すぎるタイトルは送らずに理由を出す', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'long-title-menu', 'long-title-e2e');
  await createPageIn(page, project, 'Source', ['body']);
  await page.goto(`/${project}/Source`);
  for (const operation of ['rename', 'duplicate']) {
    await page.locator('summary[aria-label="ページの操作"]').click();
    await page.locator(`#${operation}-button`).click();
    const dialog = page.locator(`#${operation}-dialog`);
    await page.locator(`#${operation}-title`).fill('あ'.repeat(501));
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toContainText('タイトルが長すぎます（500 文字まで）');
    await dialog.locator('[data-dialog-close]').click();
    await page.reload();
  }
  expect(await pageTitles(page, project)).toEqual(['Source']);
});

// 前の版で再送が止まらなくなった下書き。長いタイトルのコミットを送信中のまま、短く直したタイトルが残っている。
test('長いタイトルで再送が止まらなくなった下書きを戻すと、直したタイトルで保存する', async ({ page }, testInfo) => {
  const project = await createProject(page, testInfo, 'long-title-restore', 'long-title-e2e');
  await page.goto(`/${project}`);
  await page.evaluate(({ key, title }) => {
    localStorage.setItem(key, JSON.stringify({
      commitId: 'stuck-long-title',
      baseVersion: 0,
      ops: [{ type: 'insert', id: 'stuck-title', after: '_head', text: title }],
      baseLines: [],
      title,
      draftTexts: ['Fixed', 'body'],
    }));
  }, { key: `knot:pending:${project}/title:/editor:stuck`, title: 'あ'.repeat(2000) });
  await page.goto(`/${project}/new`);
  await page.locator('#recovery-records button').first().click();

  await expect(page.locator('#save-status')).toHaveText('保存済み');
  expect(await pageTitles(page, project)).toEqual(['Fixed']);
  expect(await pageLines(page, project, 'Fixed')).toEqual(['Fixed', 'body']);
});
