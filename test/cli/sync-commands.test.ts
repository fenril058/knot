import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSync } from '../../src/cli/sync/commands.ts';
import { saveState } from '../../src/cli/sync/state.ts';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'knot-sync-'));
}

void test('sync init: config を書き、gitignore 案内を出す', async () => {
  const dir = tmp();
  try {
    const result = await runSync(['init', dir, '--url', 'http://127.0.0.1:3000/', '--project', 'notes']);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /\.knot/); // gitignore 案内
    const config = JSON.parse(readFileSync(join(dir, '.knot', 'config.json'), 'utf8'));
    assert.deepEqual(config, { url: 'http://127.0.0.1:3000', project: 'notes' }); // 末尾スラッシュ正規化
  } finally { rmSync(dir, { recursive: true }); }
});

void test('sync init: 不正 URL は exitCode 2', async () => {
  const dir = tmp();
  try {
    const result = await runSync(['init', dir, '--url', 'ftp://x/', '--project', 'notes']);
    assert.equal(result.exitCode, 2);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('sync status（ローカルのみ）: modified / new / missing を一覧する', async () => {
  const dir = tmp();
  try {
    await runSync(['init', dir, '--url', 'http://127.0.0.1:3000', '--project', 'notes']);
    saveState(dir, {
      pages: {
        p1: { title: 'Alpha', filename: 'Alpha.txt', version: 1, contentHash: 'sha256:other' },
        p2: { title: 'Gone', filename: 'Gone.txt', version: 1, contentHash: 'sha256:x' },
      },
    });
    writeFileSync(join(dir, 'Alpha.txt'), 'Alpha\nmodified body\n');
    writeFileSync(join(dir, 'New Page.txt'), 'New Page\nhello\n');
    const result = await runSync(['status', '--dir', dir]);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /modified:\s+Alpha\.txt/);
    assert.match(result.output, /new:\s+New Page\.txt/);
    assert.match(result.output, /missing:\s+Gone\.txt/);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('sync init: loopback でない host への http は exitCode 2 で、config を書かない', async () => {
  const dir = tmp();
  try {
    const result = await runSync(['init', dir, '--url', 'http://example.com', '--project', 'notes']);
    assert.equal(result.exitCode, 2);
    assert.equal(existsSync(join(dir, '.knot', 'config.json')), false);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('sync: 手で書き換えた config が loopback でない host への http なら、トークンを送る前に止める', async () => {
  const dir = tmp();
  try {
    mkdirSync(join(dir, '.knot'));
    writeFileSync(join(dir, '.knot', 'config.json'), JSON.stringify({ url: 'http://example.com', project: 'notes' }));
    let requests = 0;
    const fetchFn: typeof fetch = () => {
      requests += 1;
      return Promise.resolve(new Response('[]', { headers: { 'content-type': 'application/json' } }));
    };
    for (const argv of [['pull', '--dir', dir], ['push', '--dir', dir], ['status', '--dir', dir, '--remote']]) {
      const result = await runSync(argv, { fetchFn, env: { KNOT_TOKEN: 'knot_secret' } });
      assert.equal(result.exitCode, 2, argv.join(' '));
    }
    assert.equal(requests, 0);
  } finally { rmSync(dir, { recursive: true }); }
});

void test('sync: 未知サブコマンドと config 不在は exitCode 2', async () => {
  const dir = tmp();
  try {
    assert.equal((await runSync(['bogus'])).exitCode, 2);
    assert.equal((await runSync(['status', '--dir', dir])).exitCode, 2); // init していない
  } finally { rmSync(dir, { recursive: true }); }
});
