import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { openDatabase } from '../../src/storage/db.ts';
import { SqliteStorage } from '../../src/storage/sqlite.ts';
import type { AddAccountResult, Storage } from '../../src/storage/types.ts';
import { createApp } from '../../src/server/app.ts';
import { defaultConfig } from '../../src/server/config.ts';
import type { ServerConfig } from '../../src/server/config.ts';
import type { ApiEnv } from '../../src/server/http.ts';
import { hashPassword } from '../../src/server/password.ts';
import { ulid } from '../../src/core/id.ts';

export type TestServer = {
  app: Hono<ApiEnv>;
  storage: Storage;
  // 保存済みのデータを API を通さずに用意するテストのため。
  db: DatabaseSync;
  clock: { t: number; now: () => number };
  addAccount(name: string, password: string, isAdmin?: boolean): Promise<AddAccountResult>;
  login(name: string, password: string): Promise<string>;
  request(path: string, init?: RequestInit, cookie?: string): Promise<Response>;
};

export async function makeServer(
  overrides?: Partial<ServerConfig>,
  deps?: { fetchFn?: typeof fetch },
): Promise<TestServer> {
  const db = openDatabase(':memory:');
  const storage: Storage = new SqliteStorage(db);
  const clock = { t: 1_700_000_000, now: (): number => clock.t };
  const config = { ...defaultConfig(overrides?.dataDir ?? '/nonexistent'), secureCookie: false, ...overrides };
  const app = createApp({ storage, config, now: clock.now, fetchFn: deps?.fetchFn });

  const addAccount = async (name: string, password: string, isAdmin = false): Promise<AddAccountResult> => {
    return storage.addAccount(
      {
        id: ulid(clock.t * 1000),
        actor: { id: ulid(clock.t * 1000), name, displayName: name },
        name,
        passwordHash: hashPassword(password),
        isAdmin,
      },
      clock.t,
    );
  };

  const request = (path: string, init: RequestInit = {}, cookie?: string): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set('X-Knot-Client', 'test');
    if (cookie !== undefined) headers.set('Cookie', cookie);
    return Promise.resolve(app.request(path, { ...init, headers }));
  };

  const login = async (name: string, password: string): Promise<string> => {
    const res = await request('/api/knot/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, password }),
    });
    if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
    const setCookie = res.headers.get('set-cookie')!;
    return setCookie.split(';')[0]!;
  };

  return { app, storage, db, clock, addAccount, login, request };
}

export async function loginAs(
  s: TestServer,
  name = 'alice',
  password = 'pw12345678',
): Promise<string> {
  await s.addAccount(name, password);
  return s.login(name, password);
}
