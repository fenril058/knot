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

// URL とヘッダの上限（Node.js の既定と Cloudflare Workers はどちらも 16 KB）。
const URL_LIMIT = 16 * 1024;

export async function postCommit(
  project: string,
  title: string,
  commit: { pageId?: string; commitId: string; baseVersion: number; ops: LineOp[] },
  opts?: { keepalive?: boolean },
): Promise<
  | { kind: 'ok'; version: number; pageId?: string }
  | { kind: 'conflict'; page: { id: string; version: number; title: string; lines: Line[] } }
  // neverApplied: このコミットは、前の送信も含めて適用されていないと言い切れる。
  | { kind: 'bad'; message: string; neverApplied: boolean }
  | { kind: 'network' }
> {
  try {
    const path = commitPath(project, title);
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'editor' },
      body: JSON.stringify(commit),
      keepalive: opts?.keepalive,
    });
    // 5xx はネットワーク断と同じく復帰可能扱い（同じ commitId で再送する）
    if (response.status >= 500) return { kind: 'network' };
    // URL が長すぎるときの失敗を通信の失敗と取り違えると、タイトルを直しても元のコミットを再送し続ける（#458）。
    // ページを作るコミットで、URL だけで上限を超えていれば、前の送信も届いていない。ほかの読めない 4xx（Cookie が
    // 増えたときの 431 など）は、前の送信が適用されていて応答だけを失ったのかもしれないので、同じ commitId で再送する。
    const creating = commit.pageId === undefined && commit.baseVersion === 0;
    if (creating && (response.status === 414 || response.status === 431) && path.length > URL_LIMIT) {
      return { kind: 'bad', message: `HTTP ${response.status}`, neverApplied: true };
    }
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = await response.json() as {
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
        return { kind: 'bad', message: 'そのタイトルのページは既に存在します', neverApplied: false };
      }
      const snapshot = toSnapshot(body.page);
      return {
        kind: 'conflict',
        page: { id: body.page.id, version: snapshot.version, title: body.page.title, lines: snapshot.lines },
      };
    }
    return { kind: 'bad', message: body.message ?? `HTTP ${response.status}`, neverApplied: false };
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
