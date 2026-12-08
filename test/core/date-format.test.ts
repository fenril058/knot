import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate } from '../../src/core/dateFormat.ts';

// ローカルのタイムゾーンの 2026-12-09 07:05:03。
const date = new Date(2026, 11, 9, 7, 5, 3);

void test('既定の書式を、ローカルの日時で書く', () => {
  assert.equal(formatDate(date, 'YYYY-MM-DD'), '2026-12-09');
  assert.equal(formatDate(date, 'YYYY-MM-DD HH:mm'), '2026-12-09 07:05');
  assert.equal(formatDate(date, 'HH:mm'), '07:05');
});

void test('0 で桁を揃えない記号と、Cosense の既定の書式', () => {
  assert.equal(formatDate(date, 'YYYY/M/D'), '2026/12/9');
  assert.equal(formatDate(date, 'YY.M.D H:mm:ss'), '26.12.9 7:05:03');
});

void test('記号でない字と [ ] はそのまま出す', () => {
  assert.equal(formatDate(date, '[YYYY-MM-DD] 日記'), '[2026-12-09] 日記');
  assert.equal(formatDate(date, ''), '');
});
