import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DATE_SETTINGS, formatsFromLines, parseDateSettings } from '../../src/client/dateSettings.ts';

void test('保存していない・壊れている設定は既定に戻す', () => {
  assert.deepEqual(DEFAULT_DATE_SETTINGS, {
    timestampFormats: ['YYYY-MM-DD', '[[]YYYY-MM[]]-DD', 'YYYY-MM-DD HH:mm'],
  });
  for (const raw of [null, '', '{', 'null', '"text"', '[]']) {
    assert.deepEqual(parseDateSettings(raw), DEFAULT_DATE_SETTINGS, String(raw));
  }
});

void test('保存した設定を読み、正しくない書式の並びは既定に戻す', () => {
  assert.deepEqual(
    parseDateSettings(JSON.stringify({ timestampFormats: ['HH:mm', '[YYYY-MM-DD]'] })),
    { timestampFormats: ['HH:mm', '[YYYY-MM-DD]'] },
  );
  for (const timestampFormats of [[], ['HH:mm', ''], 'HH:mm', [1]]) {
    assert.deepEqual(
      parseDateSettings(JSON.stringify({ timestampFormats })).timestampFormats,
      DEFAULT_DATE_SETTINGS.timestampFormats,
      JSON.stringify(timestampFormats),
    );
  }
});

void test('設定の画面の書式の欄は 1 行に 1 つで、空の行を除き、行の前後の空白は残す', () => {
  assert.deepEqual(formatsFromLines('YYYY-MM-DD\n\n  \nHH:mm \n[YYYY-MM-DD]'), ['YYYY-MM-DD', 'HH:mm ', '[YYYY-MM-DD]']);
  assert.deepEqual(formatsFromLines(''), []);
});
