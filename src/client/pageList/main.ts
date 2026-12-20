import { closeSortMenuOnEscapeAndOutside } from '../sortMenu.ts';

// プロジェクトのトップ。新規作成は新規ページの画面（/:project/new、#436）へのリンクなので、ここでは扱わない。
const root = document.querySelector<HTMLElement>('#page-list-root');
if (root === null) throw new Error('page list root is missing');

// 並び替えの menu（#291）。項目はその並び替えで描き直すリンクなので、ここでは閉じ方だけを付ける。
const sortMenu = root.querySelector('.page-sort-menu');
const sortToggle = sortMenu?.querySelector('summary');
if (sortMenu instanceof HTMLDetailsElement && sortToggle instanceof HTMLElement) {
  closeSortMenuOnEscapeAndOutside(sortMenu, sortToggle);
}
