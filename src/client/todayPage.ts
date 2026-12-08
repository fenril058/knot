import { formatDate } from '../core/dateFormat.ts';
import { pageHref } from '../core/title.ts';
import { loadDateSettings } from './dateSettings.ts';

// 今日のページを開くショートカット（#393）。Alt + Shift + D（macOS は Option + Shift + D）で、今日の日付を
// 設定の書式で書いたタイトルのページへ移る。ページが無ければ、閲覧表示の空のページから書き始められる。
// macOS の Option + Shift + D は字（Î）を出すので、key ではなく物理的なキー（code）で見る。

export function todayPageTitle(format: string, date: Date): string {
  return formatDate(date, format).trim();
}

export function isTodayPageShortcut(event: Pick<KeyboardEvent, 'code' | 'altKey' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'isComposing'>): boolean {
  return event.code === 'KeyD' && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.isComposing;
}

export function installTodayPageShortcut(project: string): void {
  document.addEventListener('keydown', (event) => {
    if (!isTodayPageShortcut(event)) return;
    // ページ操作などの modal なダイアログを開いている間は移らない（ctrl + g と同じ）。
    if (document.querySelector('dialog[open]') !== null) return;
    const title = todayPageTitle(loadDateSettings().dailyPageTitle, new Date());
    if (title === '') return;
    event.preventDefault();
    window.location.assign(pageHref(project, title));
  });
}
