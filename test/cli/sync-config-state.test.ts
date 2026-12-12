import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSyncConfig, normalizeBaseUrl, resolveToken, writeSyncConfig } from '../../src/cli/sync/config.ts';
import {
  clearPendingPullRename,
  loadPendingPullRename,
  loadState,
  savePendingPullRename,
  saveState,
} from '../../src/cli/sync/state.ts';
import { CliError } from '../../src/cli/commands.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'knot-sync-'));
}

void test('normalizeBaseUrl: 末尾スラッシュを除去し origin+path を返す', () => {
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');
  assert.equal(normalizeBaseUrl('https://wiki.example.com/knot/'), 'https://wiki.example.com/knot');
});

void test('normalizeBaseUrl: userinfo・非 http(s)・query を拒否する', () => {
  // https にして、平文の HTTP の検査より後の、それぞれの検査で拒否されることを確かめる。
  assert.throws(() => normalizeBaseUrl('https://user:pw@host/'), { name: 'CliError', message: /userinfo/ });
  assert.throws(() => normalizeBaseUrl('ftp://host/'), { name: 'CliError', message: /must be http\(s\)/ });
  assert.throws(() => normalizeBaseUrl('https://host/?q=1'), { name: 'CliError', message: /query or fragment/ });
  assert.throws(() => normalizeBaseUrl('https://host/#f'), { name: 'CliError', message: /query or fragment/ });
  assert.throws(() => normalizeBaseUrl('not a url'), { name: 'CliError', message: /invalid url/ });
});

// PAT は毎回の要求のヘッダに載るので、平文の HTTP で送るのは loopback の開発用の server だけにする（#123）。
void test('normalizeBaseUrl: http は loopback の host だけに許し、それ以外は https を要る', () => {
  assert.equal(normalizeBaseUrl('https://example.com'), 'https://example.com');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
  assert.equal(normalizeBaseUrl('http://localhost:3000'), 'http://localhost:3000');
  assert.equal(normalizeBaseUrl('http://[::1]:3000'), 'http://[::1]:3000');
  assert.throws(() => normalizeBaseUrl('http://example.com'), CliError);
  assert.throws(() => normalizeBaseUrl('http://192.168.0.10:3000'), CliError);
});

void test('loadSyncConfig: 手で書き換えた config の url も検査する', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.knot'));
    writeFileSync(join(dir, '.knot', 'config.json'), JSON.stringify({ url: 'http://example.com', project: 'notes' }));
    assert.throws(() => loadSyncConfig(dir), CliError);
  } finally { rmSync(dir, { recursive: true }); }
});

// ページ ID は任意の文字列なので、Object.prototype の名前と混同しない（#122）。
void test('state: Object.prototype の名前と同じページ ID も、保存と読み込みで失わず、無い ID は undefined', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.knot'));
    const empty = loadState(dir);
    for (const id of ['__proto__', 'constructor', 'toString']) assert.equal(empty.pages[id], undefined, id);

    const pageState = { title: 'P', filename: 'P.txt', version: 1, contentHash: 'sha256:x' };
    empty.pages['__proto__'] = pageState;
    saveState(dir, empty);
    const loaded = loadState(dir);
    assert.deepEqual(Object.keys(loaded.pages), ['__proto__']);
    assert.deepEqual(loaded.pages['__proto__'], pageState);
    assert.equal(loaded.pages['constructor'], undefined);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('config の round-trip', () => {
  const dir = tmp();
  try {
    writeSyncConfig(dir, { url: 'http://127.0.0.1:3000', project: 'notes' });
    assert.deepEqual(loadSyncConfig(dir), { url: 'http://127.0.0.1:3000', project: 'notes' });
  } finally { rmSync(dir, { recursive: true }); }
});

void test('loadSyncConfig: config が無ければ CliError', () => {
  const dir = tmp();
  try {
    assert.throws(() => loadSyncConfig(dir), CliError);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('resolveToken: KNOT_TOKEN 優先、なければ .knot/token、どちらも無ければ CliError', () => {
  const dir = tmp();
  try {
    assert.throws(() => resolveToken(dir, {}), CliError);
    mkdirSync(join(dir, '.knot'), { recursive: true });
    writeFileSync(join(dir, '.knot', 'token'), 'knot_filetoken\n');
    assert.equal(resolveToken(dir, {}), 'knot_filetoken');
    assert.equal(resolveToken(dir, { KNOT_TOKEN: 'knot_envtoken' }), 'knot_envtoken');
  } finally { rmSync(dir, { recursive: true }); }
});

void test('state: 無ければ空、保存後は読み戻せる、tmp ファイルが残らない', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.knot'), { recursive: true });
    // pages は Object.prototype を持たない辞書なので、中身を普通の object に写して比べる。
    assert.equal(Object.getPrototypeOf(loadState(dir).pages), null);
    assert.deepEqual({ ...loadState(dir).pages }, {});
    const state = {
      pages: { p1: { title: 'Alpha', filename: 'Alpha.txt', version: 3, contentHash: 'sha256:ab' } },
    };
    saveState(dir, state);
    assert.equal(Object.getPrototypeOf(loadState(dir).pages), null);
    assert.deepEqual({ ...loadState(dir).pages }, state.pages);
    assert.deepEqual(readdirSync(join(dir, '.knot')).toSorted(), ['state.json']);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('pull のリネーム中断記録をアトミックに保存し、完了後に削除する', () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.knot'), { recursive: true });
    const pending = {
      pageId: 'p1',
      from: { title: 'Alpha', filename: 'Alpha.txt', version: 1, contentHash: 'sha256:old' },
      to: { title: 'Alpha2', filename: 'Alpha2.txt', version: 2, contentHash: 'sha256:new' },
    };
    assert.equal(loadPendingPullRename(dir), undefined);
    savePendingPullRename(dir, pending);
    assert.deepEqual(loadPendingPullRename(dir), pending);
    assert.deepEqual(readdirSync(join(dir, '.knot')).toSorted(), ['pending-pull-rename.json']);
    clearPendingPullRename(dir);
    assert.equal(loadPendingPullRename(dir), undefined);
    assert.equal(existsSync(join(dir, '.knot', 'pending-pull-rename.json.tmp')), false);
  } finally { rmSync(dir, { recursive: true }); }
});
