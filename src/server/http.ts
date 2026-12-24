import type { Context } from 'hono';
import { titleLc } from '../core/title.ts';
import type { PageSnapshot, Project, Storage } from '../storage/types.ts';

export type ApiEnv = { Variables: { accountId: string; actorId: string; styleNonce?: string } };

export function jsonError(c: Context, status: number, error: string, extra?: Record<string, unknown>): Response {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return c.json({ error, ...extra }, status as 400);
}

export function pageToJson(page: PageSnapshot) {
  return {
    id: page.id,
    title: page.title,
    version: page.version,
    created: page.created,
    updated: page.updated,
    lines: page.lines.map((l) => ({
      id: l.id,
      text: l.text,
      userId: l.userId,
      created: l.created,
      updated: l.updated,
    })),
  };
}

export function clientIp(c: Context): string {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'local';
}

export async function resolveProject(storage: Storage, c: Context): Promise<Project | null> {
  const project = c.req.param('project');
  return project === undefined ? null : storage.getProject(project);
}

// c.req.param() はデコード済みの値を返すので、もう一度デコードしない（#443）。不正な percent-encoding（例:
// '%E0%A4%A'）は、例外にならず元の字のまま返る。
export async function resolvePage(storage: Storage, projectId: string, c: Context): Promise<PageSnapshot | null> {
  const title = c.req.param('title');
  if (title === undefined) return null;
  return storage.getPageByTitle(projectId, titleLc(title));
}
