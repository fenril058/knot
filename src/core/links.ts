import { titleLc } from './title.ts';
import { classifyUrl, isAttachmentUrl } from './media.ts';
import { parsePageSyntax, type SyntaxNode } from './syntax.ts';

const LINE_ID_RE = /^([0-9a-f]{24}|[0-9A-HJKMNP-TV-Z]{26})$/;

type LinkTarget = { title: string; titleLc: string };
// linkTargets はブラケットリンクとハッシュタグのリンク先。iconTargets はアイコン記法（[name.icon]）だけで参照した
// ページで、linkTargets と重ならない。Cosense はアイコン記法の参照をページの links・関連ページ・被リンク数に
// 数えない（#279）。
export type PageRefs = { linkTargets: LinkTarget[]; iconTargets: LinkTarget[]; image: string | null };

const HASHTAG_UNSAFE_RE = /[\s[\]#`]/;

// リンク先と、末尾の行 ID（Cosense の 24 字の 16 進か、knot の 26 字の ULID）。行 ID でない # は、
// C# のようにタイトルの一部として残す。閲覧表示と編集表示の行へのリンク（#297）も、この 1 つの規則を使う。
export function splitLineId(href: string): { target: string; lineId: string | null } {
  const i = href.lastIndexOf('#');
  if (i > 0 && LINE_ID_RE.test(href.slice(i + 1))) return { target: href.slice(0, i), lineId: href.slice(i + 1) };
  return { target: href, lineId: null };
}

function stripLineId(href: string): string {
  return splitLineId(href).target;
}

// title_lc ごとに、最初に現れた原文タイトルを残す。
function addTarget(map: Map<string, string>, title: string): void {
  const lc = titleLc(title);
  if (!map.has(lc)) map.set(lc, title);
}

export function extractRefs(text: string): PageRefs {
  const targets = new Map<string, string>();
  const icons = new Map<string, string>();
  let image: string | null = null;

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'link' && node.pathType === 'relative') {
      addTarget(targets, stripLineId(node.href));
    } else if (node.type === 'hashTag') {
      addTarget(targets, node.href);
    } else if (node.type === 'link' && node.pathType === 'absolute') {
      if (image === null && classifyUrl(node.href) === 'image') image = node.href;
    } else if (node.type === 'link' && node.pathType === 'root') {
      if (image === null && isAttachmentUrl(node.href) && classifyUrl(node.href) === 'image') {
        image = node.href;
      }
    } else if (node.type === 'icon' && node.pathType === 'relative') {
      addTarget(icons, node.path);
    } else if (node.type === 'image' || node.type === 'strongImage') {
      if (image === null) image = node.src;
    }
    if ('nodes' in node) for (const child of node.nodes) visit(child);
  };

  for (const block of parsePageSyntax(text, { hasTitle: false })) {
    if (block.type === 'line') {
      for (const node of block.nodes) visit(node);
    } else if (block.type === 'table') {
      for (const row of block.cells) for (const cell of row) for (const node of cell) visit(node);
    }
  }
  return {
    linkTargets: [...targets].map(([lc, title]) => ({ title, titleLc: lc })),
    iconTargets: [...icons].filter(([lc]) => !targets.has(lc)).map(([lc, title]) => ({ title, titleLc: lc })),
    image,
  };
}

/**
 * ページ本文中の旧タイトルへのリンクを新タイトルに書き換える。
 * 返り値は lines と同じ長さで、変更のない行（タイトル行、コードブロック内を含む）は null。
 * 内部構文ノードのソース範囲を使うため、同じ文字列が先行していても別の箇所を書き換えない。
 */
export function rewritePageLinks(lines: string[], oldTitleLc: string, newTitle: string): (string | null)[] {
  const source = lines.join('\n');
  const blocks = parsePageSyntax(source, { hasTitle: true });
  const hashtagSafe = !HASHTAG_UNSAFE_RE.test(newTitle);
  const replacements: { from: number; to: number; text: string }[] = [];

  const visit = (node: SyntaxNode): void => {
    if (node.type === 'link' && node.pathType === 'relative') {
      const target = stripLineId(node.href);
      if (titleLc(target) === oldTitleLc) {
        const fragment = node.href.slice(target.length);
        replacements.push({ ...node.range, text: `[${newTitle}${fragment}]` });
      }
    } else if (node.type === 'hashTag' && titleLc(node.href) === oldTitleLc) {
      replacements.push({ ...node.range, text: hashtagSafe ? `#${newTitle}` : `[${newTitle}]` });
    } else if (node.type === 'icon' && node.pathType === 'relative' && titleLc(node.path) === oldTitleLc) {
      replacements.push({ ...node.range, text: `[${newTitle}.icon]` });
    }
    if ('nodes' in node) for (const child of node.nodes) visit(child);
  };

  for (const block of blocks) {
    if (block.type === 'line') for (const node of block.nodes) visit(node);
    if (block.type === 'table') for (const row of block.cells) for (const cell of row) for (const node of cell) visit(node);
  }

  let rewritten = source;
  for (const replacement of replacements.toSorted((left, right) => right.from - left.from)) {
    rewritten = rewritten.slice(0, replacement.from) + replacement.text + rewritten.slice(replacement.to);
  }
  const rewrittenLines = rewritten.split('\n');
  return lines.map((line, index) => rewrittenLines[index] === line ? null : rewrittenLines[index] ?? null);
}
