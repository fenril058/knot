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
  assert.equal(formatDate(date, 'm分s秒'), '5分3秒');
});

void test('12 時間制の時は 0 時と 12 時を 12 と書く', () => {
  assert.equal(formatDate(new Date(2026, 11, 9, 0, 5), 'h hh'), '12 12');
  assert.equal(formatDate(new Date(2026, 11, 9, 12, 5), 'h hh'), '12 12');
  assert.equal(formatDate(new Date(2026, 11, 9, 19, 5), 'h hh'), '7 07');
});

void test('Cosense のヘルプの書式の例と同じに書く', () => {
  // 「日付と時刻を入力する」の例。結果は [2017年9月]7日8時0分。
  assert.equal(formatDate(new Date(2017, 8, 7, 8, 0), '[[]YYYY年M月[]]D日h時m分'), '[2017年9月]7日8時0分');
  assert.equal(formatDate(new Date(2017, 8, 6), 'YYYY年M月D日'), '2017年9月6日');
});

void test('[ ] の中と \\ の後ろは記号として読まず、そのまま出す', () => {
  assert.equal(formatDate(date, '[YYYY-MM-DD] YYYY'), 'YYYY-MM-DD 2026');
  assert.equal(formatDate(date, '[[]YYYY-MM-DD[]]'), '[2026-12-09]');
  assert.equal(formatDate(date, '[[]YYYY-MM[]]-DD'), '[2026-12]-09');
  assert.equal(formatDate(date, '\\YYYY'), 'YYYY');
  assert.equal(formatDate(date, '[a\\b]'), 'a\\b');
  // 閉じていない [ と、対のない ] は字として出す。
  assert.equal(formatDate(date, '[YYYY'), '[2026');
  assert.equal(formatDate(date, 'YYYY]'), '2026]');
  assert.equal(formatDate(date, '[]YYYY'), '2026');
});

void test('時と分の続きは、moment.js と同じく 1 つの記号として読む', () => {
  assert.equal(formatDate(date, 'Hmm'), '705');
  assert.equal(formatDate(date, 'Hmmss'), '70503');
  assert.equal(formatDate(new Date(2026, 11, 9, 19, 5, 3), 'hmm hmmss'), '705 70503');
  assert.equal(formatDate(date, 'HHmm'), '0705');
});

void test('扱わない記号と記号でない字はそのまま出す', () => {
  assert.equal(formatDate(date, 'YYYY-MM-DD 日記'), '2026-12-09 日記');
  assert.equal(formatDate(date, 'ddd'), 'ddd');
  assert.equal(formatDate(date, ''), '');
});
