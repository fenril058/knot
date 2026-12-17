import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { serve } from '@hono/node-server';
import { openDatabase } from '../../src/storage/db.ts';
import { SqliteStorage } from '../../src/storage/sqlite.ts';
import type { Storage } from '../../src/storage/types.ts';
import { createApp } from '../../src/server/app.ts';
import { defaultConfig } from '../../src/server/config.ts';
import { hashPassword } from '../../src/server/password.ts';
import { generateApiToken } from '../../src/server/apiToken.ts';
import { ulid } from '../../src/core/id.ts';
import { seedPage } from '../helpers/pages.ts';
import { contentHash } from '../../src/cli/sync/canonical.ts';
import { runSync } from '../../src/cli/sync/commands.ts';
import { loadState, savePendingPullRename, saveState } from '../../src/cli/sync/state.ts';
import { importCosense } from '../../src/application/importCosense.ts';

type Env = {
  storage: Storage;
  baseUrl: string;
  projectId: string;
  dir: string;
  close(): void;
  clock: { t: number };
  // listen: false のときだけ使う。ポートを開かずに app へ要求を渡す。
  fetchFn: typeof fetch | undefined;
};

async function makeEnv(options: { listen?: boolean } = {}): Promise<Env> {
  const clock = { t: 1_700_000_000 };
  const storage: Storage = new SqliteStorage(openDatabase(':memory:'));
  const config = { ...defaultConfig('/nonexistent'), secureCookie: false };
  const app = createApp({ storage, config, now: () => clock.t });
  const project = await storage.ensureProject('notes', clock.t);
  const accountId = ulid(clock.t * 1000);
  await storage.addAccount(
    {
      id: accountId,
      actor: { id: ulid(clock.t * 1000), name: 'alice', displayName: 'alice' },
      name: 'alice', passwordHash: hashPassword('pw12345678'), isAdmin: false,
    },
    clock.t,
  );
  const { token, tokenHash } = generateApiToken();
  await storage.createApiToken({ id: ulid(clock.t * 1000), accountId, label: 'sync', tokenHash, created: clock.t });
  const dir = mkdtempSync(join(tmpdir(), 'knot-sync-int-'));
  if (options.listen === false) {
    // URL は使われない（要求は fetchFn で app に直接渡す）。
    const baseUrl = 'http://127.0.0.1:3000';
    await runSync(['init', dir, '--url', baseUrl, '--project', 'notes']);
    writeFileSync(join(dir, '.knot', 'token'), token);
    return {
      storage, baseUrl, projectId: project.id, dir, clock,
      fetchFn: async (input, init) => app.fetch(new Request(input, init)),
      close: () => { rmSync(dir, { recursive: true }); },
    };
  }
  const listener = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => listener.on('listening', () => resolve()));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { port } = listener.address() as AddressInfo;
  await runSync(['init', dir, '--url', `http://127.0.0.1:${port}`, '--project', 'notes']);
  writeFileSync(join(dir, '.knot', 'token'), token);
  return {
    storage, baseUrl: `http://127.0.0.1:${port}`, projectId: project.id, dir, clock, fetchFn: undefined,
    close: () => { listener.close(); rmSync(dir, { recursive: true }); },
  };
}

void test('pull: 初回同期でリモートの全ページがファイルになる', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['first line'], env.clock.t);
    await seedPage(env.storage, env.projectId, 'Beta', ['see [Alpha]'], env.clock.t + 1);
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nfirst line\n');
    assert.equal(readFileSync(join(env.dir, 'Beta.txt'), 'utf8'), 'Beta\nsee [Alpha]\n');
    const state = loadState(env.dir);
    assert.equal(Object.keys(state.pages).length, 2);
    const alpha = Object.values(state.pages).find((p) => p.title === 'Alpha')!;
    assert.equal(alpha.filename, 'Alpha.txt');
    assert.equal(alpha.version, 1);
  } finally { env.close(); }
});

void test('pull: 2 回目は no-op、リモート更新は上書き、ローカル編集は温存', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // no-op
    const second = await runSync(['pull', '--dir', env.dir]);
    assert.equal(second.exitCode, 0);
    // ローカル編集のみ → pull は温存
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');
    await runSync(['pull', '--dir', env.dir]);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
  } finally { env.close(); }
});

void test('pull: 両方変更は conflicts に隔離し exitCode 1', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // ローカルとリモートを両方変更する
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');
    const state = loadState(env.dir);
    const pageId = Object.keys(state.pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    // リモート側を直接コミットで更新（行を追加）
    env.clock.t += 10;
    const lastLineId = page!.lines.at(-1)!.id;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: lastLineId, text: 'remote add' }],
      actorId: 'u', now: env.clock.t,
    });
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 1);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n'); // 触らない
    const remoteCopy = readFileSync(join(env.dir, '.knot', 'conflicts', pageId, 'remote.txt'), 'utf8');
    assert.equal(remoteCopy, 'Alpha\nv1 body\nremote add\n');
  } finally { env.close(); }
});

void test('pull: conflicts の祖先 symlink を辿って同期ディレクトリ外へ書き込まない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-conflicts-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    symlinkSync(outside, join(env.dir, '.knot', 'conflicts'), 'dir');
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');

    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: page!.lines.at(-1)!.id, text: 'remote add' }],
      actorId: 'u', now: env.clock.t,
    });

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to write through symlink\): Alpha\.txt/);
    assert.equal(existsSync(join(outside, pageId, 'remote.txt')), false);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

void test('pull: リモートのリネームは旧ファイルを消して新名で書く', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const pageId = Object.keys(loadState(env.dir).pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    assert.ok(!existsSync(join(env.dir, 'Alpha.txt')));
    assert.equal(readFileSync(join(env.dir, 'Alpha2.txt'), 'utf8'), 'Alpha2\nbody\n');
    assert.equal(loadState(env.dir).pages[pageId]!.title, 'Alpha2');
  } finally { env.close(); }
});

void test('pull: リネーム中断記録から新ファイルを追跡し直し、重複ファイルを作らない', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    const before = state.pages[pageId]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });
    const renamed = await env.storage.getPageById(pageId);
    const text = 'Alpha2\nbody';

    // 中断記録保存、新ファイル作成、旧ファイル削除の後、state 保存前に停止した状態。
    writeFileSync(join(env.dir, '.knot', 'pending-pull-rename.json'), `${JSON.stringify({
      pageId,
      from: before,
      to: { title: 'Alpha2', filename: 'Alpha2.txt', version: renamed!.version, contentHash: contentHash(text) },
    }, null, 2)}\n`);
    writeFileSync(join(env.dir, 'Alpha2.txt'), `${text}\n`);
    rmSync(join(env.dir, 'Alpha.txt'));

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 0);
    assert.match(result.output, /^reconciled: Alpha2\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Alpha2.txt'), 'utf8'), `${text}\n`);
    assert.equal(existsSync(join(env.dir, 'Alpha2~2.txt')), false);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
    assert.deepEqual(loadState(env.dir).pages[pageId], {
      title: 'Alpha2', filename: 'Alpha2.txt', version: renamed!.version, contentHash: contentHash(text),
    });
  } finally { env.close(); }
});

void test('pull: リネーム中断回復は旧ファイルの末端 symlink を拒否し state と記録を維持する', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-recovery-symlink-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const beforeState = loadState(env.dir);
    const before = beforeState.pages[pageId]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });
    const renamed = await env.storage.getPageById(pageId);
    const text = 'Alpha2\nbody';
    const pendingPath = join(env.dir, '.knot', 'pending-pull-rename.json');
    const pendingRecord = `${JSON.stringify({
      pageId,
      from: before,
      to: { title: 'Alpha2', filename: 'Alpha2.txt', version: renamed!.version, contentHash: contentHash(text) },
    }, null, 2)}\n`;
    writeFileSync(pendingPath, pendingRecord);
    writeFileSync(join(env.dir, 'Alpha2.txt'), `${text}\n`);
    const outsideFile = join(outside, 'Alpha.txt');
    writeFileSync(outsideFile, 'Alpha\nbody\n');
    rmSync(join(env.dir, 'Alpha.txt'));
    symlinkSync(outsideFile, join(env.dir, 'Alpha.txt'));

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(readFileSync(outsideFile, 'utf8'), 'Alpha\nbody\n');
    assert.equal(lstatSync(join(env.dir, 'Alpha.txt')).isSymbolicLink(), true);
    assert.equal(readFileSync(join(env.dir, 'Alpha2.txt'), 'utf8'), `${text}\n`);
    assert.deepEqual(loadState(env.dir), beforeState);
    assert.equal(readFileSync(pendingPath, 'utf8'), pendingRecord);
    assert.equal(result.exitCode, 1);
    assert.equal(result.output, 'skipped (refusing to delete through symlink): Alpha.txt');
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

void test('pull: 一覧取得失敗時はリネーム中断回復を確定しない', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const beforeState = loadState(env.dir);
    const before = beforeState.pages[pageId]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });
    const renamed = await env.storage.getPageById(pageId);
    const text = 'Alpha2\nbody';
    writeFileSync(join(env.dir, '.knot', 'pending-pull-rename.json'), `${JSON.stringify({
      pageId,
      from: before,
      to: { title: 'Alpha2', filename: 'Alpha2.txt', version: renamed!.version, contentHash: contentHash(text) },
    }, null, 2)}\n`);
    writeFileSync(join(env.dir, 'Alpha2.txt'), `${text}\n`);

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: async () => new Response('unavailable', { status: 503 }),
    });

    assert.equal(result.exitCode, 2);
    assert.deepEqual(loadState(env.dir), beforeState);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nbody\n');
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), true);
  } finally { env.close(); }
});

void test('pull: state 保存後に再作成された旧ファイルを中断回復で削除しない', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    const before = state.pages[pageId]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });
    const renamed = await env.storage.getPageById(pageId);
    const text = 'Alpha2\nbody';
    const after = {
      title: 'Alpha2', filename: 'Alpha2.txt', version: renamed!.version, contentHash: contentHash(text),
    };

    writeFileSync(join(env.dir, '.knot', 'pending-pull-rename.json'), `${JSON.stringify({
      pageId, from: before, to: after,
    }, null, 2)}\n`);
    writeFileSync(join(env.dir, 'Alpha2.txt'), `${text}\n`);
    rmSync(join(env.dir, 'Alpha.txt'));
    state.pages[pageId] = after;
    saveState(env.dir, state);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nbody\n');

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 0);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nbody\n');
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
  } finally { env.close(); }
});

void test('pull: リネーム先の書き込み失敗で部分的な最終ファイルを残さない', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const before = loadState(env.dir);
    const pageId = Object.keys(before.pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });

    await assert.rejects(runSync(['pull', '--dir', env.dir], {
      writePullRenameContents(fd, contents) {
        writeFileSync(fd, contents.slice(0, 6));
        throw new Error('simulated interrupted write');
      },
    }), /simulated interrupted write/);

    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nbody\n');
    assert.equal(existsSync(join(env.dir, 'Alpha2.txt')), false);
    assert.equal(readdirSync(join(env.dir, '.knot')).some((name) => name.startsWith('pull-rename-')), false);
    assert.deepEqual(loadState(env.dir), before);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), true);

    const retry = await runSync(['pull', '--dir', env.dir]);
    assert.equal(retry.exitCode, 0);
    assert.equal(readFileSync(join(env.dir, 'Alpha2.txt'), 'utf8'), 'Alpha2\nbody\n');
    assert.equal(existsSync(join(env.dir, 'Alpha2~2.txt')), false);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
  } finally { env.close(); }
});

void test('pull: 長いリネーム先でも短い一時ファイル名を使って完了する', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const page = await env.storage.getPageById(pageId);
    const title = 'a'.repeat(220);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: title }],
      actorId: 'u', now: env.clock.t,
    });

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 0);
    assert.equal(readFileSync(join(env.dir, `${title}.txt`), 'utf8'), `${title}\nbody\n`);
    assert.equal(existsSync(join(env.dir, 'Alpha.txt')), false);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
    assert.equal(readdirSync(join(env.dir, '.knot')).some((name) => name.startsWith('pull-rename-')), false);
  } finally { env.close(); }
});

void test('pull: 一時ファイル書き込み中に現れたリネーム先を上書きしない', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const before = loadState(env.dir);
    const pageId = Object.keys(before.pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });

    const result = await runSync(['pull', '--dir', env.dir], {
      writePullRenameContents(fd, contents) {
        writeFileSync(fd, contents);
        writeFileSync(join(env.dir, 'Alpha2.txt'), 'user-created\n');
      },
    });

    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(filename appeared during pull\): Alpha2\.txt/);
    assert.equal(readFileSync(join(env.dir, 'Alpha2.txt'), 'utf8'), 'user-created\n');
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nbody\n');
    assert.deepEqual(loadState(env.dir), before);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
  } finally { env.close(); }
});

void test('pull: 別ページが使用中のファイル名を古い中断記録から奪わない', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    const before = state.pages[pageId]!;
    let page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Beta' }],
      actorId: 'u', now: env.clock.t,
    });
    const beta = await env.storage.getPageById(pageId);
    const betaText = 'Beta\nbody';
    writeFileSync(join(env.dir, '.knot', 'pending-pull-rename.json'), `${JSON.stringify({
      pageId,
      from: before,
      to: { title: 'Beta', filename: 'Beta.txt', version: beta!.version, contentHash: contentHash(betaText) },
    }, null, 2)}\n`);
    writeFileSync(join(env.dir, 'Beta.txt'), `${betaText}\n`);

    page = beta;
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Gamma' }],
      actorId: 'u', now: env.clock.t,
    });
    const betaPageId = await seedPage(env.storage, env.projectId, 'Beta', ['body'], env.clock.t + 1);
    const betaPage = await env.storage.getPageById(betaPageId);
    state.pages[betaPageId] = {
      title: 'Beta', filename: 'Beta.txt', version: betaPage!.version, contentHash: contentHash(betaText),
    };
    saveState(env.dir, state);

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 0);
    assert.equal(readFileSync(join(env.dir, 'Beta.txt'), 'utf8'), `${betaText}\n`);
    assert.equal(readFileSync(join(env.dir, 'Gamma.txt'), 'utf8'), 'Gamma\nbody\n');
    const after = loadState(env.dir);
    assert.equal(after.pages[pageId]!.filename, 'Gamma.txt');
    assert.equal(after.pages[betaPageId]!.filename, 'Beta.txt');
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
  } finally { env.close(); }
});

void test('pull: リモート削除はローカル未変更なら削除、変更ありなら温存', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Gone', ['body'], env.clock.t);
    await seedPage(env.storage, env.projectId, 'Kept', ['body'], env.clock.t + 1);
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Kept.txt'), 'Kept\nlocal edit\n');
    const state = loadState(env.dir);
    for (const [pageId, pageState] of Object.entries(state.pages)) {
      env.clock.t += 10;
      await env.storage.deletePage({
        projectId: env.projectId,
        pageId,
        baseVersion: pageState.version,
        actorId: 'u',
        now: env.clock.t,
      });
    }
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 1); // Kept の温存を報告
    assert.ok(!existsSync(join(env.dir, 'Gone.txt')));
    assert.equal(readFileSync(join(env.dir, 'Kept.txt'), 'utf8'), 'Kept\nlocal edit\n');
  } finally { env.close(); }
});

void test('pull: リモート削除で追跡先の祖先 symlink を辿って同期ディレクトリ外を削除しない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-delete-ancestor-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    state.pages[pageId]!.filename = join('nested', 'Alpha.txt');
    saveState(env.dir, state);
    writeFileSync(join(outside, 'Alpha.txt'), 'OUTSIDE\n');
    symlinkSync(outside, join(env.dir, 'nested'), 'dir');
    env.clock.t += 10;
    await env.storage.deletePage({
      projectId: env.projectId,
      pageId,
      baseVersion: state.pages[pageId]!.version,
      actorId: 'u',
      now: env.clock.t,
    });

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(readFileSync(join(outside, 'Alpha.txt'), 'utf8'), 'OUTSIDE\n');
    assert.deepEqual(loadState(env.dir), state);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to delete through symlink\): nested[\\/]Alpha\.txt/);
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

for (const dangling of [false, true]) {
  void test(`pull: リモート削除で${dangling ? 'ダングリング' : '通常の'} symlink を削除せず state を維持する`, async () => {
    const env = await makeEnv();
    const outside = mkdtempSync(join(tmpdir(), 'knot-sync-delete-target-'));
    try {
      const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
      await runSync(['pull', '--dir', env.dir]);
      const state = loadState(env.dir);
      const target = join(outside, dangling ? 'missing.txt' : 'target.txt');
      if (!dangling) writeFileSync(target, 'OUTSIDE\n');
      rmSync(join(env.dir, 'Alpha.txt'));
      symlinkSync(target, join(env.dir, 'Alpha.txt'));
      env.clock.t += 10;
      await env.storage.deletePage({
        projectId: env.projectId,
        pageId,
        baseVersion: state.pages[pageId]!.version,
        actorId: 'u',
        now: env.clock.t,
      });

      const result = await runSync(['pull', '--dir', env.dir]);

      assert.equal(lstatSync(join(env.dir, 'Alpha.txt')).isSymbolicLink(), true);
      if (!dangling) assert.equal(readFileSync(target, 'utf8'), 'OUTSIDE\n');
      assert.deepEqual(loadState(env.dir), state);
      assert.equal(result.exitCode, 1);
      assert.match(result.output, /skipped \(refusing to delete through symlink\): Alpha\.txt/);
    } finally { rmSync(outside, { recursive: true }); env.close(); }
  });
}

void test('pull: リモート rename で旧追跡先の祖先 symlink を辿って同期ディレクトリ外を削除しない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-rename-ancestor-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    state.pages[pageId]!.filename = join('nested', 'Alpha.txt');
    saveState(env.dir, state);
    writeFileSync(join(outside, 'Alpha.txt'), 'OUTSIDE\n');
    symlinkSync(outside, join(env.dir, 'nested'), 'dir');
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[0]!.id, text: 'Alpha2' }],
      actorId: 'u', now: env.clock.t,
    });

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(readFileSync(join(outside, 'Alpha.txt'), 'utf8'), 'OUTSIDE\n');
    assert.equal(existsSync(join(env.dir, 'Alpha2.txt')), false);
    assert.equal(existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')), false);
    assert.deepEqual(loadState(env.dir), state);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to delete through symlink\): nested[\\/]Alpha\.txt/);
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

// 詳細取得（GET /api/pages/<project>/<title>）のパスを返す。一覧（?sort= 付き）は除く。
function detailPath(input: RequestInfo | URL): string | null {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const pathname = new URL(url).pathname;
  return pathname.startsWith('/api/pages/notes/') ? pathname : null;
}

void test('pull: サーバ由来の pageId で conflicts の外へ書き込まない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-page-id-'));
  try {
    const actualId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);

    // 以前の pull で不正な id が state に記録された状況を作り、ローカルも変更する。
    const state = loadState(env.dir);
    const tracked = state.pages[actualId]!;
    const maliciousId = relative(join(env.dir, '.knot', 'conflicts'), outside);
    delete state.pages[actualId];
    state.pages[maliciousId] = tracked;
    saveState(env.dir, state);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');

    // リモートも変更し、pull を conflict の隔離処理へ進める。
    const page = await env.storage.getPageById(actualId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId: actualId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: page!.lines.at(-1)!.id, text: 'remote add' }],
      actorId: 'u', now: env.clock.t,
    });

    // 一覧と詳細の pageId を、conflicts から outside への相対パスに差し替える。
    const patched: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      const body = (await res.text()).replaceAll(actualId, maliciousId);
      return new Response(body, { status: res.status, headers: res.headers });
    };
    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: patched });

    assert.equal(existsSync(join(outside, 'remote.txt')), false);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(invalid page id\): Alpha\.txt/);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

// PUT はサーバに届くが応答が失われる状況を再現する fetch ラッパ。
const putLosesResponse: typeof fetch = async (url, init) => {
  const res = await fetch(url, init);
  if (init?.method === 'PUT') throw new TypeError('network error after send');
  return res;
};

void test('pull: 一覧後の詳細が別 id を返したページはスキップし、ファイルも state も変えない', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    // 詳細レスポンスの id だけを一覧と食い違う値へ差し替える fetch ラッパ
    const patched: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (detailPath(input) !== null) {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const body = (await res.json()) as { id: string };
        return new Response(JSON.stringify({ ...body, id: 'different0000000000000000' }), {
          status: res.status, headers: { 'content-type': 'application/json' },
        });
      }
      return res;
    };
    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: patched });
    assert.equal(result.exitCode, 1);
    assert.ok(!existsSync(join(env.dir, 'Alpha.txt')));
    assert.equal(Object.keys(loadState(env.dir).pages).length, 0);
  } finally { env.close(); }
});

void test('pull: 詳細取得が transport 例外を投げたページはスキップし、他ページは継続する', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['a body'], env.clock.t);
    await seedPage(env.storage, env.projectId, 'Beta', ['b body'], env.clock.t + 1);
    // Alpha の詳細取得だけ SyncHttpError でない例外（TypeError）を投げる
    const patched: typeof fetch = async (input, init) => {
      const p = detailPath(input);
      if (p !== null && p.endsWith('/Alpha')) throw new TypeError('network error');
      return fetch(input, init);
    };
    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: patched });
    assert.equal(result.exitCode, 1);
    assert.ok(!existsSync(join(env.dir, 'Alpha.txt')));
    assert.equal(readFileSync(join(env.dir, 'Beta.txt'), 'utf8'), 'Beta\nb body\n');
    const state = loadState(env.dir);
    assert.equal(Object.keys(state.pages).length, 1);
    assert.equal(Object.values(state.pages)[0]!.filename, 'Beta.txt');
  } finally { env.close(); }
});

void test('push: ローカル編集を送信し version と hash を state に反映する', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nedited body\n');
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    const pageId = Object.keys(loadState(env.dir).pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    assert.deepEqual(page!.lines.map((l) => l.text), ['Alpha', 'edited body']);
    assert.equal(loadState(env.dir).pages[pageId]!.version, page!.version);
    // push 後は clean
    assert.equal((await runSync(['status', '--dir', env.dir])).output, 'clean');
  } finally { env.close(); }
});

void test('push: 新規ファイルはページを作成し pageId を state に記録する', async () => {
  const env = await makeEnv();
  try {
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Brand New.txt'), 'Brand New\nhello world\n');
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    const state = loadState(env.dir);
    const entry = Object.entries(state.pages).find(([, st]) => st.title === 'Brand New');
    assert.ok(entry);
    const page = await env.storage.getPageById(entry[0]);
    assert.deepEqual(page!.lines.map((l) => l.text), ['Brand New', 'hello world']);
  } finally { env.close(); }
});

void test('push: 409 は該当ページだけスキップし exitCode 1、--force で上書きできる', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await seedPage(env.storage, env.projectId, 'Beta', ['beta body'], env.clock.t + 1);
    await runSync(['pull', '--dir', env.dir]);
    // リモートの Alpha を先に進める
    const state = loadState(env.dir);
    const alphaId = Object.entries(state.pages).find(([, st]) => st.title === 'Alpha')![0];
    const page = await env.storage.getPageById(alphaId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId: alphaId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: page!.lines.at(-1)!.id, text: 'remote add' }],
      actorId: 'u', now: env.clock.t,
    });
    // ローカルも両方編集する
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal alpha\n');
    writeFileSync(join(env.dir, 'Beta.txt'), 'Beta\nlocal beta\n');
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 1); // Alpha は conflict、Beta は成功
    assert.match(result.output, /conflict/);
    const beta = await env.storage.getPageById(
      Object.entries(loadState(env.dir).pages).find(([, st]) => st.title === 'Beta')![0],
    );
    assert.deepEqual(beta!.lines.map((l) => l.text), ['Beta', 'local beta']);
    // --force は最新 version を取り直して 1 回だけ上書きする
    const forced = await runSync(['push', '--dir', env.dir, '--force']);
    assert.equal(forced.exitCode, 0);
    const alpha = await env.storage.getPageById(alphaId);
    assert.deepEqual(alpha!.lines.map((l) => l.text), ['Alpha', 'local alpha']);
  } finally { env.close(); }
});

void test('push: create 後の詳細取得が null なら pushed を報告せず exit1（state 未記録）', async () => {
  const env = await makeEnv();
  try {
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Brand New.txt'), 'Brand New\nhello world\n');
    // create の PUT は通すが、直後の詳細取得（GET /api/pages/notes/<title>）だけ 404 を返す
    const patched: typeof fetch = async (input, init) => {
      if (detailPath(input) !== null) return new Response('not found', { status: 404 });
      return fetch(input, init);
    };
    const result = await runSync(['push', '--dir', env.dir], { fetchFn: patched });
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /created but state not recorded/);
    assert.doesNotMatch(result.output, /^pushed:/m);
    // pageId は state に未記録
    assert.equal(Object.keys(loadState(env.dir).pages).length, 0);
  } finally { env.close(); }
});

void test('push: 1 行目を書き換えたファイル（リネーム企図）は送信しない', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Renamed Title\nbody\n');
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /rename/);
    const pageId = Object.keys(loadState(env.dir).pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    assert.equal(page!.lines[0]!.text, 'Alpha'); // リモートは不変
  } finally { env.close(); }
});

void test('push: PUT の応答が失われても再送せず、確認再取得で state が揃う', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nedited\n');
    const result = await runSync(['push', '--dir', env.dir], { fetchFn: putLosesResponse });
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /confirmed after error/);
    const pageId = Object.keys(loadState(env.dir).pages)[0]!;
    assert.equal(loadState(env.dir).pages[pageId]!.contentHash !== undefined, true);
    const page = await env.storage.getPageById(pageId);
    assert.deepEqual(page!.lines.map((l) => l.text), ['Alpha', 'edited']);
    assert.equal(loadState(env.dir).pages[pageId]!.version, page!.version);
  } finally { env.close(); }
});

void test('pull → push: CRLF で保存されたファイルも差分なしなら no-op', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body line'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // エディタが CRLF で保存し直した想定（内容は同一）
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\r\nbody line\r\n');
    assert.equal((await runSync(['status', '--dir', env.dir])).output, 'clean');
    assert.equal((await runSync(['push', '--dir', env.dir])).output, 'up to date');
  } finally { env.close(); }
});

void test('pull: 特殊文字タイトルのファイル名エスケープと round-trip push', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'a/b: c', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const filename = 'a%2Fb%3A c.txt';
    assert.equal(readFileSync(join(env.dir, filename), 'utf8'), 'a/b: c\nbody\n');
    writeFileSync(join(env.dir, filename), 'a/b: c\nedited\n');
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /^pushed:/m); // no-op（up to date）ではなく実際に送信されたこと
    const pageId = Object.keys(loadState(env.dir).pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    assert.deepEqual(page!.lines.map((l) => l.text), ['a/b: c', 'edited']); // リモートに反映された
  } finally { env.close(); }
});

void test('pull: 詳細取得が 401 を返したら exitCode 2 で中断し、ファイル/state は変更しない', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    // 一覧は通常どおり 200 を返し、詳細取得（GET /api/pages/notes/<title>）だけ 401 を返す
    const patched: typeof fetch = async (input, init) => {
      if (detailPath(input) !== null) return new Response('unauthorized', { status: 401 });
      return fetch(input, init);
    };
    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: patched });
    assert.equal(result.exitCode, 2);
    assert.ok(!existsSync(join(env.dir, 'Alpha.txt')));
    assert.equal(Object.keys(loadState(env.dir).pages).length, 0);
  } finally { env.close(); }
});

void test('status --remote: 認証エラーは例外を投げずに exitCode 2 を返す', async () => {
  const env = await makeEnv();
  try {
    const result = await runSync(
      ['status', '--dir', env.dir, '--remote'],
      { fetchFn: async () => new Response('unauthorized', { status: 401 }) },
    );
    assert.equal(result.exitCode, 2);
  } finally { env.close(); }
});

void test('pull: ローカルが既にリモートと同内容なら偽の競合として reconciled する（state 保存喪失の復旧）', async () => {
  const env = await makeEnv();
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // リモートを進める
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: page!.lines.at(-1)!.id, text: 'v2 line' }],
      actorId: 'u', now: env.clock.t,
    });
    // 直前の pull がファイル書き込み後・state 保存前にクラッシュしていた状況を模す：
    // ローカルファイルは既に新しいリモート内容と一致しているが、state はまだ古いまま。
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nv1 body\nv2 line\n');
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /^reconciled: Alpha\.txt$/m);
    assert.ok(!existsSync(join(env.dir, '.knot', 'conflicts', pageId)));
    const page2 = await env.storage.getPageById(pageId);
    assert.equal(loadState(env.dir).pages[pageId]!.version, page2!.version);
  } finally { env.close(); }
});

void test('push: リモートが既にローカルと同内容なら偽の競合として reconciled する（state 保存喪失の復旧）', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nedited body\n');
    const state = loadState(env.dir);
    const pageId = Object.keys(state.pages)[0]!;
    const page = await env.storage.getPageById(pageId);
    // push の PUT はサーバに届いて成功していたが、state 保存の直前でクラッシュした状況を
    // 直接コミットで模す（state はまだ旧 version/hash のまま）。
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[1]!.id, text: 'edited body' }],
      actorId: 'u', now: env.clock.t,
    });
    const result = await runSync(['push', '--dir', env.dir]);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /^reconciled: Alpha\.txt$/m);
    const finalPage = await env.storage.getPageById(pageId);
    assert.equal(loadState(env.dir).pages[pageId]!.version, finalPage!.version);
  } finally { env.close(); }
});

void test('pull: state 内の追跡先に祖先 symlink があれば同期ディレクトリ外へ書き込まない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-ancestor-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    const state = loadState(env.dir);
    state.pages[pageId]!.filename = join('nested', 'Alpha.txt');
    saveState(env.dir, state);
    symlinkSync(outside, join(env.dir, 'nested'), 'dir');

    const result = await runSync(['pull', '--dir', env.dir]);

    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to write through symlink\): nested[\\/]Alpha\.txt/);
    assert.equal(existsSync(join(outside, 'Alpha.txt')), false);
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

void test('pull: 追跡ファイル名の位置に通常の symlink があれば書き込みを拒否し、リンク先を変えない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-evil-'));
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // Alpha.txt を「同期ディレクトリ外」を指す通常の symlink に置き換える
    const target = join(outside, 'target.txt');
    writeFileSync(target, 'ORIGINAL\n');
    rmSync(join(env.dir, 'Alpha.txt'));
    symlinkSync(target, join(env.dir, 'Alpha.txt'));
    // リモートを進めて write を誘発する
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000),
      baseVersion: page!.version,
      ops: [{ type: 'insert', id: ulid(env.clock.t * 1000), after: page!.lines.at(-1)!.id, text: 'v2 line' }],
      actorId: 'u', now: env.clock.t,
    });
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to write through symlink\): Alpha\.txt/);
    assert.equal(readFileSync(target, 'utf8'), 'ORIGINAL\n'); // リンク先は書き換わらない
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

void test('pull: 追跡ファイル名の位置にダングリング symlink があっても書き込みを拒否しリンク先を作らない', async () => {
  const env = await makeEnv();
  const outside = mkdtempSync(join(tmpdir(), 'knot-sync-evil-'));
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['v1 body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    // リンク先が存在しない（ダングリング）symlink に置き換える。existsSync は symlink を辿るため
    // false を返すが、ガードは無条件 lstat なので symlink を検出して拒否しなければならない。
    const target = join(outside, 'does-not-exist.txt');
    rmSync(join(env.dir, 'Alpha.txt'));
    symlinkSync(target, join(env.dir, 'Alpha.txt'));
    assert.equal(existsSync(target), false); // 事前条件: リンク先はまだ無い
    const result = await runSync(['pull', '--dir', env.dir]);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /skipped \(refusing to write through symlink\): Alpha\.txt/);
    assert.equal(existsSync(target), false); // リンクを辿ってディレクトリ外に作成していない
  } finally { rmSync(outside, { recursive: true }); env.close(); }
});

void test('status --remote: リモート側の new / changed / deleted を表示する', async () => {
  const env = await makeEnv();
  try {
    await seedPage(env.storage, env.projectId, 'Alpha', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir]);
    await seedPage(env.storage, env.projectId, 'Fresh', ['new page'], env.clock.t + 10);
    const result = await runSync(['status', '--dir', env.dir, '--remote']);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /remote-new:\s+Fresh/);
  } finally { env.close(); }
});

// Cosense の import は外部のページ ID を文字列のまま受け入れるので、Object.prototype の名前と同じ ID も sync に届く（#122）。
void test('pull: Object.prototype の名前と同じページ ID も、別々のページとして追跡する', async () => {
  const env = await makeEnv({ listen: false });
  const deps = { fetchFn: env.fetchFn };
  try {
    const ids = ['__proto__', 'constructor', 'toString', '0123456789abcdef01234567'];
    await importCosense(env.storage, {
      pages: ids.map((id, index) => ({ id, title: `Page ${index}`, lines: [`Page ${index}`, `body of ${id}`] })),
    }, { projectName: 'notes', now: env.clock.t });

    const first = await runSync(['pull', '--dir', env.dir], deps);
    assert.equal(first.exitCode, 0, first.output);
    for (const [index, id] of ids.entries()) {
      assert.equal(readFileSync(join(env.dir, `Page ${index}.txt`), 'utf8'), `Page ${index}\nbody of ${id}\n`);
    }
    const state = loadState(env.dir);
    assert.deepEqual(Object.keys(state.pages).toSorted(), ids.toSorted());
    for (const [index, id] of ids.entries()) {
      assert.equal(Object.hasOwn(state.pages, id), true, id);
      assert.equal(state.pages[id]!.filename, `Page ${index}.txt`, id);
    }

    // 2 回目は何も変えず、status も差分なし。
    const second = await runSync(['pull', '--dir', env.dir], deps);
    assert.equal(second.exitCode, 0, second.output);
    assert.deepEqual(loadState(env.dir), state);
    assert.equal((await runSync(['status', '--dir', env.dir, '--remote'], deps)).output, 'clean');
  } finally { env.close(); }
});

// 一覧は offset で区切って読むので、読む間に別のページの追加・削除・rename があると、ページを 1 つ見落としても
// 件数が合うことがある。一覧に無かっただけでは消さず、pageId で server に無いことを確かめてから消す（#120）。
void test('pull: 一覧で見落としたページは、server にあればローカルのファイルを消さない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const missedId = await seedPage(env.storage, env.projectId, 'Missed', ['body'], env.clock.t);
    const goneId = await seedPage(env.storage, env.projectId, 'Gone', ['body'], env.clock.t + 1);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    // Missed は server で rename する。state のタイトルではもう見つからないので、pageId で確かめる必要がある。
    const missed = await env.storage.getPageById(missedId);
    env.clock.t += 10;
    const renamed = await env.storage.renamePage({
      projectId: env.projectId, pageId: missedId, baseVersion: missed!.version, newTitle: 'Missed renamed',
      rewriteLinks: false, actorId: 'u', now: env.clock.t,
    });
    assert.equal(renamed.kind, 'applied');
    // Gone は本当に削除する。
    const gone = await env.storage.getPageById(goneId);
    env.clock.t += 10;
    await env.storage.deletePage({
      projectId: env.projectId, pageId: goneId, baseVersion: gone!.version, actorId: 'u', now: env.clock.t,
    });
    // 一覧から Missed を落とし、件数もそれに合わせる（見落としても件数が合った状態）。
    const listMissingPage: typeof fetch = async (input, init) => {
      const response = await env.fetchFn!(input, init);
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(href).pathname !== '/api/pages/notes') return response;
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const body = await response.json() as { count: number; pages: Array<{ id: string }> };
      const pages = body.pages.filter((page) => page.id !== missedId);
      return Response.json({ ...body, count: body.count - (body.pages.length - pages.length), pages });
    };

    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: listMissingPage });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^kept \(missing from the page list but exists on remote; pull again\): Missed\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Missed.txt'), 'utf8'), 'Missed\nbody\n');
    assert.equal(Object.hasOwn(loadState(env.dir).pages, missedId), true);
    // 本当に削除されたページは、今までどおり消す。
    assert.match(result.output, /^deleted: Gone\.txt$/m);
    assert.ok(!existsSync(join(env.dir, 'Gone.txt')));
    assert.equal(Object.hasOwn(loadState(env.dir).pages, goneId), false);
  } finally { env.close(); }
});

void test('pull: server で削除されたことを確かめる間にローカルで編集されたファイルは消さない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const goneId = await seedPage(env.storage, env.projectId, 'Gone', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const gone = await env.storage.getPageById(goneId);
    env.clock.t += 10;
    await env.storage.deletePage({
      projectId: env.projectId, pageId: goneId, baseVersion: gone!.version, actorId: 'u', now: env.clock.t,
    });
    // 削除を確かめる要求（pageId つきのページの読み込み）の応答を待つ間に、ローカルで編集する。
    const editWhileConfirming: typeof fetch = async (input, init) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(href).searchParams.get('pageId') === goneId) writeFileSync(join(env.dir, 'Gone.txt'), 'Gone\nlocal edit\n');
      return env.fetchFn!(input, init);
    };

    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: editWhileConfirming });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^kept \(deleted on remote, locally modified\): Gone\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Gone.txt'), 'utf8'), 'Gone\nlocal edit\n');
  } finally { env.close(); }
});

// root は読めない権限のファイルも読めるので、読めない状態を作れない。
void test('pull: 削除を確かめた後にローカルのファイルを読めなければ、消さずに知らせて続ける', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async () => {
  const env = await makeEnv({ listen: false });
  try {
    const goneId = await seedPage(env.storage, env.projectId, 'Gone', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const gone = await env.storage.getPageById(goneId);
    env.clock.t += 10;
    await env.storage.deletePage({
      projectId: env.projectId, pageId: goneId, baseVersion: gone!.version, actorId: 'u', now: env.clock.t,
    });
    const unreadableWhileConfirming: typeof fetch = async (input, init) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(href).searchParams.get('pageId') === goneId) chmodSync(join(env.dir, 'Gone.txt'), 0o000);
      return env.fetchFn!(input, init);
    };

    try {
      const result = await runSync(['pull', '--dir', env.dir], { fetchFn: unreadableWhileConfirming });
      assert.equal(result.exitCode, 1, result.output);
      assert.match(result.output, /^skipped \(could not read local file\): Gone\.txt$/m);
      assert.ok(existsSync(join(env.dir, 'Gone.txt')));
      assert.equal(Object.hasOwn(loadState(env.dir).pages, goneId), true);
    } finally {
      chmodSync(join(env.dir, 'Gone.txt'), 0o644);
    }
  } finally { env.close(); }
});

// タイトルはファイルシステムの 1 つの名前の上限（多くは 255 バイト）を超えうる。そのページで pull 全体を止めず、
// 知らせて飛ばし、ほかのページは同期する（#124）。
void test('pull: ファイル名が長すぎるページは、pull を止めずに知らせて飛ばす', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const longTitle = 'あ'.repeat(100); // UTF-8 で 300 バイト
    const longId = await seedPage(env.storage, env.projectId, longTitle, ['body'], env.clock.t);
    const renamedId = await seedPage(env.storage, env.projectId, 'Renamed later', ['body'], env.clock.t + 1);
    await seedPage(env.storage, env.projectId, 'Short', ['body'], env.clock.t + 2);
    // 一覧はタイトル順なので、飛ばしたページの後に来るページも同期することを確かめる。
    await seedPage(env.storage, env.projectId, '漢字のページ', ['body'], env.clock.t + 3);

    const first = await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    assert.equal(first.exitCode, 1, first.output);
    assert.match(first.output, new RegExp(`^skipped \\(filename too long\\): ${longTitle}\\.txt$`, 'm'));
    assert.ok(first.output.indexOf('filename too long') < first.output.indexOf('漢字のページ.txt'), first.output);
    assert.equal(readFileSync(join(env.dir, '漢字のページ.txt'), 'utf8'), '漢字のページ\nbody\n');
    assert.equal(readFileSync(join(env.dir, 'Short.txt'), 'utf8'), 'Short\nbody\n');
    assert.equal(readFileSync(join(env.dir, 'Renamed later.txt'), 'utf8'), 'Renamed later\nbody\n');
    assert.equal(Object.hasOwn(loadState(env.dir).pages, longId), false);

    // 追跡しているページが長いタイトルへ rename されたときも、旧ファイルと state をそのまま残す。
    const renamed = await env.storage.getPageById(renamedId);
    env.clock.t += 10;
    const result = await env.storage.renamePage({
      projectId: env.projectId, pageId: renamedId, baseVersion: renamed!.version, newTitle: `${longTitle}2`,
      rewriteLinks: false, actorId: 'u', now: env.clock.t,
    });
    assert.equal(result.kind, 'applied');
    const before = loadState(env.dir).pages[renamedId];
    const second = await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    assert.equal(second.exitCode, 1, second.output);
    assert.match(second.output, new RegExp(`^skipped \\(filename too long\\): ${longTitle}2\\.txt$`, 'm'));
    assert.equal(readFileSync(join(env.dir, 'Renamed later.txt'), 'utf8'), 'Renamed later\nbody\n');
    assert.deepEqual(loadState(env.dir).pages[renamedId], before);
    assert.ok(!existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')));
  } finally { env.close(); }
});

// 修正前の CLI は、長いタイトルへの rename で中断記録を書いた後に例外で止まり、記録を残していた。その記録から
// 回復するときも、pull 全体を止めずに記録を捨て、旧ファイルと state を残す（#124）。
void test('pull: 長すぎるファイル名への rename の中断記録が残っていても、pull を止めない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Before', ['body'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const page = await env.storage.getPageById(pageId);
    const longTitle = 'あ'.repeat(100);
    env.clock.t += 10;
    const renamed = await env.storage.renamePage({
      projectId: env.projectId, pageId, baseVersion: page!.version, newTitle: longTitle,
      rewriteLinks: false, actorId: 'u', now: env.clock.t,
    });
    assert.equal(renamed.kind, 'applied');
    const from = loadState(env.dir).pages[pageId]!;
    savePendingPullRename(env.dir, {
      pageId, from,
      to: { title: longTitle, filename: `${longTitle}.txt`, version: from.version + 1, contentHash: from.contentHash },
    });

    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, new RegExp(`^skipped \\(filename too long\\): ${longTitle}\\.txt$`, 'm'));
    assert.ok(!existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')));
    assert.equal(readFileSync(join(env.dir, 'Before.txt'), 'utf8'), 'Before\nbody\n');
    assert.deepEqual(loadState(env.dir).pages[pageId], from);
  } finally { env.close(); }
});

// pull は計画の後にページの詳細を取りに行くので、その応答を待つ間にローカルのファイルが編集されうる。書く直前に
// 計画の前提（state のとおり、または無い）を確かめ、違えば上書きも削除もしない（#121）。
function onPageDetailFetch(env: Env, hook: () => void): typeof fetch {
  return async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (new URL(href).pathname.startsWith('/api/pages/notes/')) hook();
    return env.fetchFn!(input, init);
  };
}

void test('pull: 詳細を待つ間にローカルで編集したファイルを、リモートの更新で上書きしない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    await env.storage.commit({
      projectId: env.projectId, pageId, commitId: ulid(env.clock.t * 1000), baseVersion: page!.version,
      ops: [{ type: 'update', id: page!.lines[1]!.id, text: 'remote v2' }], actorId: 'u', now: env.clock.t,
    });
    const before = loadState(env.dir).pages[pageId];

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: onPageDetailFetch(env, () => writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n')),
    });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^skipped \(local changed during pull\): Alpha\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
    assert.deepEqual(loadState(env.dir).pages[pageId], before);
  } finally { env.close(); }
});

void test('pull: 詳細を待つ間にローカルで編集したファイルを、リモートの rename で消さない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const page = await env.storage.getPageById(pageId);
    env.clock.t += 10;
    const renamed = await env.storage.renamePage({
      projectId: env.projectId, pageId, baseVersion: page!.version, newTitle: 'Beta',
      rewriteLinks: false, actorId: 'u', now: env.clock.t,
    });
    assert.equal(renamed.kind, 'applied');
    const before = loadState(env.dir).pages[pageId];

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: onPageDetailFetch(env, () => writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n')),
    });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^skipped \(local changed during pull\): Alpha\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
    assert.ok(!existsSync(join(env.dir, 'Beta.txt')));
    assert.deepEqual(loadState(env.dir).pages[pageId], before);
    assert.ok(!existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')));
  } finally { env.close(); }
});

void test('pull: 計画の時に無かったファイルが詳細を待つ間に作られたら、復元で上書きしない', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    rmSync(join(env.dir, 'Alpha.txt'));
    const before = loadState(env.dir).pages[pageId];

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: onPageDetailFetch(env, () => writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nnew local file\n')),
    });
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^skipped \(local changed during pull\): Alpha\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nnew local file\n');
    assert.deepEqual(loadState(env.dir).pages[pageId], before);
  } finally { env.close(); }
});

// 書く直前の確かめ（#121）の後も、rename の新しいファイルを書く間に旧ファイルは編集されうる。旧ファイルは、消す直前に
// state のままかを確かめ、違えば消さずに残して知らせる。新しいファイルは書き終えているので、state はそちらへ進める（#428）。
async function renameOnRemote(env: Env, pageId: string, newTitle: string): Promise<number> {
  const page = await env.storage.getPageById(pageId);
  env.clock.t += 10;
  const renamed = await env.storage.renamePage({
    projectId: env.projectId, pageId, baseVersion: page!.version, newTitle,
    rewriteLinks: false, actorId: 'u', now: env.clock.t,
  });
  assert.equal(renamed.kind, 'applied');
  return (await env.storage.getPageById(pageId))!.version;
}

void test('pull: rename の新しいファイルを書く間に編集した旧ファイルを、消さずに残す', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const version = await renameOnRemote(env, pageId, 'Beta');

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: env.fetchFn,
      writePullRenameContents(fd, contents) {
        writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');
        writeFileSync(fd, contents);
      },
    });
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^kept \(renamed on remote to Beta\.txt, locally modified\): Alpha\.txt$/m);
    assert.equal(readFileSync(join(env.dir, 'Beta.txt'), 'utf8'), 'Beta\nv1\n');
    assert.deepEqual(loadState(env.dir).pages[pageId], {
      title: 'Beta', filename: 'Beta.txt', version, contentHash: contentHash('Beta\nv1'),
    });
    assert.ok(!existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')));
  } finally { env.close(); }
});

// root は読めない権限のファイルも読めるので、読めない状態を作れない。
void test('pull: rename の新しいファイルを書く間に旧ファイルを読めなくなったら、消さずに残す', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, async () => {
  const env = await makeEnv({ listen: false });
  const alphaPath = join(env.dir, 'Alpha.txt');
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const version = await renameOnRemote(env, pageId, 'Beta');

    const result = await runSync(['pull', '--dir', env.dir], {
      fetchFn: env.fetchFn,
      writePullRenameContents(fd, contents) {
        chmodSync(alphaPath, 0o000);
        writeFileSync(fd, contents);
      },
    });
    assert.ok(existsSync(alphaPath));
    assert.equal(result.exitCode, 1, result.output);
    assert.match(
      result.output,
      /^kept \(renamed on remote to Beta\.txt, could not read local file\): Alpha\.txt$/m,
    );
    assert.deepEqual(loadState(env.dir).pages[pageId], {
      title: 'Beta', filename: 'Beta.txt', version, contentHash: contentHash('Beta\nv1'),
    });
  } finally {
    if (existsSync(alphaPath)) chmodSync(alphaPath, 0o644);
    env.close();
  }
});

void test('pull: rename の中断回復でも、編集された旧ファイルを残して知らせる', async () => {
  const env = await makeEnv({ listen: false });
  try {
    const pageId = await seedPage(env.storage, env.projectId, 'Alpha', ['v1'], env.clock.t);
    await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    const from = loadState(env.dir).pages[pageId]!;
    const version = await renameOnRemote(env, pageId, 'Beta');
    const to = { title: 'Beta', filename: 'Beta.txt', version, contentHash: contentHash('Beta\nv1') };
    // 中断記録の保存と新しいファイルの書き込みの後、旧ファイルを消す前に止まり、その後で旧ファイルが編集された状態。
    savePendingPullRename(env.dir, { pageId, from, to });
    writeFileSync(join(env.dir, 'Beta.txt'), 'Beta\nv1\n');
    writeFileSync(join(env.dir, 'Alpha.txt'), 'Alpha\nlocal edit\n');

    const result = await runSync(['pull', '--dir', env.dir], { fetchFn: env.fetchFn });
    assert.equal(readFileSync(join(env.dir, 'Alpha.txt'), 'utf8'), 'Alpha\nlocal edit\n');
    assert.equal(result.exitCode, 1, result.output);
    assert.match(result.output, /^kept \(renamed on remote to Beta\.txt, locally modified\): Alpha\.txt$/m);
    assert.deepEqual(loadState(env.dir).pages[pageId], to);
    assert.ok(!existsSync(join(env.dir, '.knot', 'pending-pull-rename.json')));
  } finally { env.close(); }
});
