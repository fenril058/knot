import { extractRefs } from '../core/links.ts';

export type DerivedPageData = {
  // iconOnly はアイコン記法（[name.icon]）だけによる参照（#279）。リネームでのリンク元の書き換えと
  // hasBackLinksOrIcons には数え、関連ページ・被リンク数・ページの links には数えない。
  links: { title: string; titleLc: string; iconOnly: boolean }[];
  image: string | null;
  searchText: string | null;
};

export function derivePageData(lines: readonly { text: string }[], deleted: boolean): DerivedPageData {
  if (deleted) return { links: [], image: null, searchText: null };
  const searchText = lines.map((line) => line.text).join('\n');
  const refs = extractRefs(searchText);
  return {
    links: [
      ...refs.linkTargets.map((target) => ({ ...target, iconOnly: false })),
      ...refs.iconTargets.map((target) => ({ ...target, iconOnly: true })),
    ],
    image: refs.image,
    searchText,
  };
}
