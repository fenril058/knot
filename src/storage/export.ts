import type { CosenseExport, CosenseLine, CosensePage } from '../core/cosense.ts';
import { StorageError, type Storage } from './types.ts';

export type ExportFormat = 'full' | 'import';

export async function exportCosense(
  storage: Storage,
  projectName: string,
  format: ExportFormat,
  now: number,
): Promise<CosenseExport> {
  const project = await storage.getProject(projectName);
  if (!project) throw new StorageError(`unknown project: ${projectName}`);

  // export 全体を 1 時点の snapshot には固定しない。各ページは、それを読んだ時点の完全なページとして入る。
  // 一覧を読んだ後に削除されたページは、行の無いページとして書かずに外す。行の無いページは、knot 自身の
  // parseExportFile が拒否するので、成功した export を import し直せなくなる（#129）。
  const pages: CosensePage[] = [];
  for (const meta of await storage.listPages(project.id)) {
    const page = await storage.getPageById(meta.id);
    if (!page || page.deleted) continue;
    const lines: CosenseLine[] =
      format === 'import'
        ? page.lines.map((l) => l.text)
        : page.lines.map((l) => ({ id: l.id, text: l.text, userId: l.userId, created: l.created, updated: l.updated }));
    pages.push({ id: page.id, title: page.title, created: page.created, updated: page.updated, lines });
  }

  // 現在の行だけでなく、履歴上のコミットから参照されるユーザーも含む。
  const users = await storage.listActorsForProject(project.id);
  return {
    name: project.name,
    displayName: project.displayName,
    exported: now,
    users: users.map((u) => ({ id: u.id, name: u.name, displayName: u.displayName })),
    pages,
  };
}
