import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { backup } from 'node:sqlite';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createDatabaseFile, openDatabase } from '../storage/db.ts';
import { OWNER_ONLY_DIR_MODE, OWNER_ONLY_FILE_MODE } from '../storage/ownerOnly.ts';
import { CliError } from './commands.ts';

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function validatePaths(dataDir: string, outDir: string): { realData: string; realOut: string } {
  let realData: string;
  let realOut: string;
  try {
    realData = realpathSync(resolve(dataDir));
    const resolvedOut = resolve(outDir);
    realOut = join(realpathSync(dirname(resolvedOut)), basename(resolvedOut));
  } catch (error) {
    throw new CliError(`backup path cannot be resolved: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (contains(realData, realOut) || contains(realOut, realData)) {
    throw new CliError('data directory and backup directory must not be the same or contain one another');
  }
  if (pathExists(realOut)) throw new CliError(`backup destination already exists: ${realOut}`);
  return { realData, realOut };
}

export async function runBackup(dataDir: string, outDir: string): Promise<string> {
  const { realData, realOut } = validatePaths(dataDir, outDir);
  // 元の DB が無いときに開くと、空の DB をデータディレクトリに作ってしまう。
  const sourcePath = join(realData, 'knot.db');
  if (!existsSync(sourcePath)) throw new CliError(`database not found in ${realData}`);
  const outParent = dirname(realOut);
  let tempDir: string | undefined;
  try {
    tempDir = mkdtempSync(join(outParent, '.knot-backup-'));

    // Files are copied before the database snapshot so every attachment visible
    // in the later snapshot should already have its file in the backup.
    // A concurrent upload can still make verification fail; rerunning is safe.
    // Symlinked attachments are dereferenced so the backup remains self-contained.
    // cpSync の dereference は入れ子の symlink をリンクのまま残すため使えない。
    // files/ は files/<attachment.id> のフラット構造なので copyFileSync（常に実体を開く）で写す。
    const filesSrc = join(realData, 'files');
    const filesDest = join(tempDir, 'files');
    // 復元するとこの中身がそのままデータディレクトリになるので、中身も所有者だけが読める権限にする（#131）。
    // copyFileSync は元の権限を写すので、以前の 0644 の添付も付け直す。
    mkdirSync(filesDest, { mode: OWNER_ONLY_DIR_MODE });
    for (const name of readdirSync(filesSrc)) {
      copyFileSync(join(filesSrc, name), join(filesDest, name));
      chmodSync(join(filesDest, name), OWNER_ONLY_FILE_MODE);
    }
    const configPath = join(realData, 'config.json');
    if (existsSync(configPath)) cpSync(configPath, join(tempDir, 'config.json'));

    const sourceDb = openDatabase(sourcePath);
    try {
      createDatabaseFile(join(tempDir, 'knot.db'));
      await backup(sourceDb, join(tempDir, 'knot.db'));
    } finally {
      sourceDb.close();
    }

    const snapshotDb = openDatabase(join(tempDir, 'knot.db'));
    let attachments: { id: string; size: number; sha256: string }[];
    try {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      attachments = snapshotDb.prepare('SELECT id, size, sha256 FROM attachments ORDER BY id').all() as {
        id: string; size: number; sha256: string;
      }[];
    } finally {
      snapshotDb.close();
    }
    const missing = attachments.filter(({ id }) => !existsSync(join(tempDir!, 'files', id))).map(({ id }) => id);
    if (missing.length > 0) throw new CliError(`backup missing attachment files: ${missing.join(', ')}`);
    // 存在だけでなく、backup に写した実体（元ではなく、復元される方）が snapshot の size と sha256 に合うことを
    // 確かめる。元の実体が壊れていたり、写した後に元で直されたりすると、古い bytes が残る（#125）。
    const mismatched: string[] = [];
    for (const { id, size, sha256 } of attachments) {
      // 大きさを先に比べ、記録より大きいファイルを丸ごと読まない。
      const path = join(tempDir, 'files', id);
      if (statSync(path).size !== size) {
        mismatched.push(id);
        continue;
      }
      if (createHash('sha256').update(await readFile(path)).digest('hex') !== sha256) mismatched.push(id);
    }
    if (mismatched.length > 0) {
      throw new CliError(`backup attachment files do not match the database: ${mismatched.join(', ')}`);
    }

    renameSync(tempDir, realOut);
    tempDir = undefined;
    return `backed up to ${realOut} (${attachments.length} attachments verified)`;
  } catch (error) {
    if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
    if (error instanceof CliError) throw error;
    throw new CliError(`backup failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
