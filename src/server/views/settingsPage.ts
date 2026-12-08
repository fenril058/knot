import { html } from 'hono/html';
import { layout, type Html } from './layout.ts';

// 書式の記号（core/dateFormat.ts）。例は 2026-12-09 07:05:03。
const tokens: [string, string, string][] = [
  ['YYYY', '西暦（4 桁）', '2026'],
  ['YY', '西暦の下 2 桁', '26'],
  ['MM', '月（2 桁）', '12'],
  ['M', '月', '12'],
  ['DD', '日（2 桁）', '09'],
  ['D', '日', '9'],
  ['HH', '時（24 時間制、2 桁）', '07'],
  ['H', '時（24 時間制）', '7'],
  ['mm', '分（2 桁）', '05'],
  ['ss', '秒（2 桁）', '03'],
];

// 設定の画面（#394）。設定はこのブラウザの localStorage に保存するので、読み書きは settings.js が行う。
export function settingsPage(): Html {
  return layout('設定', html`
<main class="settings">
<h1>設定</h1>
<p>設定はこのブラウザに保存します。ほかの端末やブラウザには反映されません。</p>
<form id="date-settings-form" aria-labelledby="date-settings-heading">
<h2 id="date-settings-heading">日付の書式</h2>
<label for="daily-page-title">今日のページのタイトル</label>
<input id="daily-page-title" name="dailyPageTitle" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="daily-page-title-help">
<p id="daily-page-title-help">Alt + Shift + D（macOS は Option + Shift + D）で開くページのタイトルです。今なら <span id="daily-page-title-preview"></span></p>
<label for="timestamp-formats">日時の挿入（1 行に 1 つ）</label>
<textarea id="timestamp-formats" name="timestampFormats" rows="5" required autocapitalize="none" spellcheck="false" aria-describedby="timestamp-formats-help"></textarea>
<p id="timestamp-formats-help">Ctrl + T（macOS）、Alt + T（Windows・Linux）で入れる日時です。続けて押すと、上から順に次の書式に変わります。</p>
<ol id="timestamp-formats-preview" aria-label="日時の挿入の例"></ol>
<details>
<summary>書式の記号</summary>
<table>
<thead><tr><th scope="col">記号</th><th scope="col">意味</th><th scope="col">例</th></tr></thead>
<tbody>${tokens.map(([token, meaning, example]) => html`<tr><td><code>${token}</code></td><td>${meaning}</td><td>${example}</td></tr>`)}</tbody>
</table>
<p>ほかの字はそのまま出ます。<code>[YYYY-MM-DD]</code> は日付のページへのリンクになります。日時はこの端末のタイムゾーンで書きます。</p>
</details>
<p>設定を変えても、すでにあるページのタイトルや書いた本文は変わりません。</p>
<p id="date-settings-status" role="status"></p>
<div class="settings-actions">
<button type="submit">保存</button>
<button type="button" id="date-settings-reset">既定に戻す</button>
</div>
</form>
<p><a href="/">プロジェクト一覧へ</a></p>
</main>
<script type="module" src="/assets/build/settings.js"></script>`);
}
