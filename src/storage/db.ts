import { DatabaseSync } from 'node:sqlite';
import { closeSync, openSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWNER_ONLY_FILE_MODE } from './ownerOnly.ts';

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

function migrate(db: DatabaseSync): void {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .toSorted();
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const current = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (const file of files) {
    const n = Number(file.slice(0, 4));
    if (n <= current) continue;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.exec(`PRAGMA user_version = ${n}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

// DB のファイルが無ければ、所有者だけが読める権限で先に作る（#131）。SQLite は WAL と共有メモリのファイルを DB と
// 同じ権限で作るので、DB の権限だけで足りる。既にあるファイルは、中身も権限も変えない。
// path は絶対パスにする。node:sqlite は file: で始まる文字列を URI として開くので、相対パスでは、ここで作った
// ファイルと SQLite が開くファイルが食い違うことがある。
export function createDatabaseFile(path: string): void {
  closeSync(openSync(path, 'a', OWNER_ONLY_FILE_MODE));
}

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  return db;
}
