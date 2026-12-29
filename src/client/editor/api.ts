import type { Line, LineOp } from '../../core/ops.ts';
import { encodeTitleForUrl } from '../../core/title.ts';
import type { Snapshot } from './sync.ts';

type PageJson = {
  id: string;
  title: string;
  version: number;
  lines: Array<{
    id: string;
    text: string;
    userId: string;
    created: number;
    updated: number;
  }>;
};

function pagePath(project: string, title: string): string {
  return `/api/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(title)}`;
}

function commitPath(project: string, title: string): string {
  return `/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(title)}/commits`;
}

function toSnapshot(page: PageJson): Snapshot {
  return {
    version: page.version,
    lines: page.lines.map((line) => ({ ...line, updatedVersion: page.version })),
  };
}

export async function fetchPage(
  project: string,
  title: string,
  pageId?: string,
): Promise<{ id: string; title: string; snapshot: Snapshot } | null> {
  const path = pagePath(project, title);
  const response = await fetch(pageId === undefined ? path : `${path}?pageId=${encodeURIComponent(pageId)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`page fetch failed: ${response.status}`);

  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const page = await response.json() as PageJson;
  return { id: page.id, title: page.title, snapshot: toSnapshot(page) };
}

// 失敗の応答の本文。JSON でなければ空とする。読んでいる途中で通信が切れたときは例外のままにし、通信の失敗として扱う。
async function readFailure(response: Response): Promise<unknown> {
  try {
    return await response.json() ?? {};
  } catch (error) {
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}

export async function postCommit(
  project: string,
  title: string,
  commit: { pageId?: string; commitId: string; baseVersion: number; ops: LineOp[] },
  opts?: { keepalive?: boolean },
): Promise<
  | { kind: 'ok'; version: number; pageId?: string }
  | { kind: 'conflict'; page: { id: string; version: number; title: string; lines: Line[] } }
  | { kind: 'bad'; message: string }
  | { kind: 'network' }
> {
  try {
    const response = await fetch(commitPath(project, title), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'editor' },
      body: JSON.stringify(commit),
      keepalive: opts?.keepalive,
    });
    // 5xx はネットワーク断と同じく復帰可能扱い（同じ commitId で再送する）。408 と 429 も、時間をおくと成功しうる。
    if (response.status >= 500 || response.status === 408 || response.status === 429) return { kind: 'network' };
    // ほかの 4xx は、同じ要求を送り直しても成功しない。knot に届く前に返る 431 などは本文が JSON でないので、読めない
    // ことを通信の失敗と取り違えて再送し続けないようにする（#458）。
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = await (response.ok ? response.json() : readFailure(response)) as {
      version?: number;
      pageId?: string;
      message?: string;
      reason?: string;
      page?: PageJson;
    };

    if (response.ok && typeof body.version === 'number') {
      return {
        kind: 'ok',
        version: body.version,
        ...(typeof body.pageId === 'string' ? { pageId: body.pageId } : {}),
      };
    }
    if (response.status === 409 && body.page !== undefined) {
      // リベースと再送の対象は reason 'version' だけ（storage/types.ts の契約）。
      // reason 'title' の page はタイトルを占有している別ページなので、リベースに使ってはならない。
      if (body.reason !== 'version') {
        return { kind: 'bad', message: 'そのタイトルのページは既に存在します' };
      }
      const snapshot = toSnapshot(body.page);
      return {
        kind: 'conflict',
        page: { id: body.page.id, version: snapshot.version, title: body.page.title, lines: snapshot.lines },
      };
    }
    return { kind: 'bad', message: body.message ?? `HTTP ${response.status}` };
  } catch {
    return { kind: 'network' };
  }
}

export async function uploadFile(
  project: string,
  file: File,
): Promise<{ kind: 'ok'; url: string } | { kind: 'error'; message: string }> {
  const form = new FormData();
  form.append('file', file);
  form.append('project', project);
  try {
    const response = await fetch('/api/knot/files', {
      method: 'POST',
      headers: { 'X-Knot-Client': 'editor' },
      body: form,
    });
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = await response.json() as { url?: string; message?: string };
    if (response.ok && typeof body.url === 'string') return { kind: 'ok', url: body.url };
    return { kind: 'error', message: body.message ?? `HTTP ${response.status}` };
  } catch {
    return { kind: 'error', message: 'network error' };
  }
}
