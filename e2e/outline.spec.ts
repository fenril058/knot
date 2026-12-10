import { test, expect, type Page } from '@playwright/test';
import { activateEditor, createE2ePage, loginE2eAccount } from './helpers.ts';

// アウトライン編集のキー（#375）。chromium の project は Linux で動くので、左右は Alt + 左右がブロックの
// インデント、Ctrl + 左右が行だけのインデント。

async function savedLines(page: Page, title: string): Promise<string[]> {
  await expect(page.locator('#save-status')).toHaveText('保存済み');
  const response = await page.request.get(`/api/pages/e2e/${title}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).lines.map((line: { text: string }) => line.text);
}

function editorLines(page: Page) {
  return page.locator('#editor-root .cm-line');
}

test('Alt + 上下でブロックを、Ctrl + 上下で行だけを入れ替え、保存する', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'outline-e2e');
  const title = `outline-move-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['A', ' a1', 'B', ' b1']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);

  await activateEditor(page, 3);
  await page.keyboard.press('Alt+ArrowUp');
  expect(await savedLines(page, title)).toEqual([title, 'B', ' b1', 'A', ' a1']);

  // caret は B の行に残る。Ctrl + 下は B の行だけを動かし、子の行は置いていく。
  await page.keyboard.press('Control+ArrowDown');
  expect(await savedLines(page, title)).toEqual([title, ' b1', 'B', 'A', ' a1']);

  // ブロックはタイトル行の上へは動かない。
  await page.keyboard.press('Control+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  await expect(editorLines(page).first()).toHaveText(title);
});

test('Alt + 左右でブロックの、Ctrl + 左右で行だけのインデントを変える', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'outline-e2e');
  const title = `outline-indent-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['A', 'B', ' b1 word']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);

  await activateEditor(page, 2);
  await page.keyboard.press('Alt+ArrowRight');
  expect(await savedLines(page, title)).toEqual([title, 'A', ' B', '  b1 word']);
  await page.keyboard.press('Alt+ArrowLeft');
  expect(await savedLines(page, title)).toEqual([title, 'A', 'B', ' b1 word']);

  // Ctrl + 左右は子の行を置いていく。
  await page.keyboard.press('Control+ArrowRight');
  expect(await savedLines(page, title)).toEqual([title, 'A', ' B', ' b1 word']);
  await page.keyboard.press('Control+ArrowLeft');
  expect(await savedLines(page, title)).toEqual([title, 'A', 'B', ' b1 word']);
});

test('Alt + 上下で動かした後の undo は、移動を 1 回で戻す', async ({ page }, testInfo) => {
  await loginE2eAccount(page, 'outline-e2e');
  const title = `outline-undo-${testInfo.workerIndex}-${testInfo.repeatEachIndex}`;
  await createE2ePage(page, title, ['A', ' a1', 'B']);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/e2e/${title}`);

  await activateEditor(page, 1);
  await page.keyboard.press('Alt+ArrowDown');
  expect(await savedLines(page, title)).toEqual([title, 'B', 'A', ' a1']);
  await page.keyboard.press('Control+z');
  expect(await savedLines(page, title)).toEqual([title, 'A', ' a1', 'B']);
});
