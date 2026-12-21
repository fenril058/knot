import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectNameError } from '../../src/core/projectName.ts';

void test('小文字の英数字とハイフンで、先頭と末尾が英数字の2〜48文字の名前を受け付ける', () => {
  for (const name of ['ab', 'a1', '00', 'my-wiki', 'a--b', 'a'.repeat(48)]) {
    assert.equal(projectNameError(name), null, name);
  }
});

void test('使えない文字を含む名前と、先頭か末尾がハイフンの名前は invalid', () => {
  for (const name of ['Wiki', 'my_wiki', 'my wiki', 'my.wiki', 'テスト', '-wiki', 'wiki-', '--']) {
    assert.equal(projectNameError(name), 'invalid', name);
  }
});

void test('2文字未満は too-short、49文字以上は too-long', () => {
  for (const name of ['', 'a', '-']) assert.equal(projectNameError(name), 'too-short', JSON.stringify(name));
  for (const name of ['a'.repeat(49), 'a'.repeat(65)]) assert.equal(projectNameError(name), 'too-long', name);
});

void test('予約語は reserved', () => {
  for (const name of ['api', 'login', 'files', 'assets', 'settings', 'new', 'projects']) {
    assert.equal(projectNameError(name), 'reserved', name);
  }
});
