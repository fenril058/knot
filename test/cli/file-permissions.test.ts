import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storeAttachment } from '../../src/application/attachments.ts';
import { runBackup } from '../../src/cli/backup.ts';
import { CliError, runImport, runInit } from '../../src/cli/commands.ts';
import { runAutoExportOnce } from '../../src/server/autoExport.ts';
import { openDatabase } from '../../src/storage/db.ts';
import { makeStorage } from '../helpers/storage.ts';

// knot が新しく作るデータのディレクトリとファイルは、所有者だけが読める mode にする（#131、#132）。
// 一般的な umask 022 のもとでも、同じ host の他の利用者が、アプリの認証を通らずに本文・添付・DB を読めないようにする。
// Windows の mode は POSIX と意味が違うので確かめない。
const posix = process.platform !== 'win32';

function mode(path: string): number {
  return statSync(path).mode & 0o777;
}

async function withUmask022<T>(run: () => Promise<T>): Promise<T> {
  const previous = process.umask(0o022);
  try {
    return await run();
  } finally {
    process.umask(previous);
  }
}

const tmp = (): string => mkdtempSync(join(tmpdir(), 'knot-permissions-'));

void test('init は、新しく作るデータのディレクトリと files/ を 0700、knot.db を 0600 で作る', { skip: !posix }, async () => {
  const root = tmp();
  const dataDir = join(root, 'parent', 'data');
  await withUmask022(async () => {
    await runInit(dataDir);
    const exportFile = join(root, 'export.json');
    writeFileSync(exportFile, JSON.stringify({ pages: [{ title: 'p', lines: ['p'] }] }));
    await runImport(dataDir, 'proj', exportFile, 'skip');
  });
  assert.equal(mode(join(root, 'parent')), 0o700);
  assert.equal(mode(dataDir), 0o700);
  assert.equal(mode(join(dataDir, 'files')), 0o700);
  assert.equal(mode(join(dataDir, 'knot.db')), 0o600);
  // SQLite は WAL と共有メモリのファイルを DB と同じ mode で作る。最後の接続を閉じると消えるので、開いている間に見る。
  const db = await withUmask022(async () => {
    const opened = openDatabase(join(dataDir, 'knot.db'));
    opened.exec("UPDATE projects SET updated = updated + 1");
    return opened;
  });
  try {
    assert.equal(mode(join(dataDir, 'knot.db-wal')), 0o600);
    assert.equal(mode(join(dataDir, 'knot.db-shm')), 0o600);
  } finally {
    db.close();
  }
});

void test('init は、すでにあるデータのディレクトリの mode を変えない', { skip: !posix }, async () => {
  const dataDir = tmp();
  chmodSync(dataDir, 0o755);
  await withUmask022(() => runInit(dataDir));
  assert.equal(mode(dataDir), 0o755);
  assert.equal(mode(join(dataDir, 'files')), 0o700);
  assert.equal(mode(join(dataDir, 'knot.db')), 0o600);
});

void test('添付は、新しく作る files/ を 0700、ファイルを 0600 で書く', { skip: !posix }, async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', 100);
  const filesDir = join(tmp(), 'files');
  const { attachment } = await withUmask022(() => storeAttachment({
    storage,
    filesDir,
    projectId: project.id,
    filename: 'a.png',
    contentType: 'image/png',
    bytes: new Uint8Array([1, 2, 3]),
    actorId: 'u',
    now: 100,
  }));
  assert.equal(mode(filesDir), 0o700);
  assert.equal(mode(join(filesDir, attachment.id)), 0o600);
  await storage.close();
});

void test('自動 export は、新しく作るディレクトリを 0700、zip を 0600 で書く', { skip: !posix }, async () => {
  const { storage } = makeStorage();
  const project = await storage.ensureProject('proj', 100);
  await storage.commit({
    projectId: project.id,
    pageId: 'page',
    commitId: 'commit',
    baseVersion: 0,
    ops: [{ type: 'insert', id: 'title', after: '_head', text: 'p' }],
    actorId: 'u',
    now: 100,
  });
  const exportDir = join(tmp(), 'exports');
  // 前回の失敗で残った一時ファイル（0644）があっても、書き上がった zip は 0600 にする。
  mkdirSync(join(exportDir, 'proj'), { recursive: true, mode: 0o755 });
  chmodSync(exportDir, 0o755);
  const now = 1_760_000_000;
  const leftover = join(exportDir, 'proj', '20251009-085320.zip.tmp');
  writeFileSync(leftover, 'stale');
  chmodSync(leftover, 0o644);

  const freshDir = join(tmp(), 'fresh-exports');
  const { written } = await withUmask022(async () => {
    const first = await runAutoExportOnce(storage, '/nonexistent', { dir: exportDir, keep: 3 }, now);
    const second = await runAutoExportOnce(storage, '/nonexistent', { dir: freshDir, keep: 3 }, now);
    return { written: [...first.written, ...second.written] };
  });
  assert.equal(written.length, 2);
  for (const path of written) assert.equal(mode(path), 0o600, path);
  assert.deepEqual(readdirSync(join(exportDir, 'proj')), ['20251009-085320.zip']);
  // すでにあったディレクトリの mode は変えない。
  assert.equal(mode(exportDir), 0o755);
  assert.equal(mode(freshDir), 0o700);
  assert.equal(mode(join(freshDir, 'proj')), 0o700);
  await storage.close();
});

// 復元するとバックアップの中身がそのままデータディレクトリになるので、中身も所有者だけにする。
void test('backup は、出力のディレクトリ、files/、添付、DB を所有者だけの権限で作る', { skip: !posix }, async () => {
  const root = tmp();
  const dataDir = join(root, 'data');
  const outDir = join(root, 'backup');
  await withUmask022(async () => {
    await runInit(dataDir);
    // 権限を付ける前に保存された添付。
    writeFileSync(join(dataDir, 'files', 'legacy'), 'x');
    chmodSync(join(dataDir, 'files', 'legacy'), 0o644);
    await runBackup(dataDir, outDir);
  });
  assert.equal(mode(outDir), 0o700);
  assert.equal(mode(join(outDir, 'files')), 0o700);
  assert.equal(mode(join(outDir, 'files', 'legacy')), 0o600);
  assert.equal(mode(join(outDir, 'knot.db')), 0o600);
});

void test('backup は、元の DB が無ければ失敗し、データディレクトリに DB を作らない', async () => {
  const root = tmp();
  const dataDir = join(root, 'data');
  mkdirSync(join(dataDir, 'files'), { recursive: true });
  await assert.rejects(runBackup(dataDir, join(root, 'backup')), CliError);
  assert.equal(existsSync(join(dataDir, 'knot.db')), false);
});

// node:sqlite は file: で始まる文字列を URI として開く。先に作る DB のファイルと SQLite が開くファイルを揃える。
void test('file: で始まる名前のデータディレクトリでも、その中の knot.db を所有者だけの権限で使う', { skip: !posix }, async () => {
  const root = tmp();
  mkdirSync(join(root, 'wiki'));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    await withUmask022(() => runInit('file:wiki'));
  } finally {
    process.chdir(cwd);
  }
  assert.equal(mode(join(root, 'file:wiki', 'knot.db')), 0o600);
  assert.equal(statSync(join(root, 'file:wiki', 'knot.db')).size > 0, true);
  assert.equal(existsSync(join(root, 'wiki', 'knot.db')), false);
});
