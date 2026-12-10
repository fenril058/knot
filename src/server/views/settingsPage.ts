import { html } from 'hono/html';
import { layout, type Html } from './layout.ts';

// 書式の記号（core/dateFormat.ts）。例は 2026-12-09 19:05:03。
const tokens: [string, string, string][] = [
  ['YYYY', '西暦（4 桁）', '2026'],
  ['YY', '西暦の下 2 桁', '26'],
  ['MM', '月（2 桁）', '12'],
  ['M', '月', '12'],
  ['DD', '日（2 桁）', '09'],
  ['D', '日', '9'],
  ['HH', '時（24 時間制、2 桁）', '19'],
  ['H', '時（24 時間制）', '19'],
  ['hh', '時（12 時間制、2 桁）', '07'],
  ['h', '時（12 時間制）', '7'],
  ['mm', '分（2 桁）', '05'],
  ['m', '分', '5'],
  ['ss', '秒（2 桁）', '03'],
  ['s', '秒', '3'],
  // moment.js は時と分の続きを 1 つの記号として読む。
  ['Hmm', '時（24 時間制）と分（2 桁）', '1905'],
  ['Hmmss', '時（24 時間制）と分・秒（2 桁）', '190503'],
  ['hmm', '時（12 時間制）と分（2 桁）', '705'],
  ['hmmss', '時（12 時間制）と分・秒（2 桁）', '70503'],
];

// 設定の画面（#394）。設定はこのブラウザの localStorage に保存するので、読み書きは settings.js が行う。
export function settingsPage(): Html {
  return layout('設定', html`
<main class="settings">
<h1>設定</h1>
<p>設定はこのブラウザに保存します。ほかの端末やブラウザには反映されません。</p>
<form id="date-settings-form" aria-labelledby="date-settings-heading">
<h2 id="date-settings-heading">日時の挿入</h2>
<label for="timestamp-formats">書式（1 行に 1 つ）</label>
<textarea id="timestamp-formats" name="timestampFormats" rows="5" required autocapitalize="none" spellcheck="false" aria-describedby="timestamp-formats-help"></textarea>
<p id="timestamp-formats-help">Ctrl + T（macOS）、Alt + T（Windows・Linux）で入れる日時です。続けて押すと、上から順に次の書式に変わります。</p>
<ol id="timestamp-formats-preview" aria-label="日時の挿入の例"></ol>
<details>
<summary>書式の記号</summary>
<table>
<thead><tr><th scope="col">記号</th><th scope="col">意味</th><th scope="col">例</th></tr></thead>
<tbody>${tokens.map(([token, meaning, example]) => html`<tr><td><code>${token}</code></td><td>${meaning}</td><td>${example}</td></tr>`)}</tbody>
</table>
<p>書式は Cosense と同じく moment.js の書き方です。<code>[ ]</code> で囲んだ字は、記号として読まずにそのまま出ます。<code>[</code> と <code>]</code> そのものは <code>[[]</code> と <code>[]]</code> と書きます。たとえば <code>[[]YYYY-MM-DD[]]</code> で、日付のページへのリンクを書けます。</p>
<p>曜日や月の名前など、表にない moment.js の記号は使えず、そのまま出ます。英字は記号として読まれることがあるので、<code>[ ]</code> で囲んでください。日時はこの端末のタイムゾーンで書きます。</p>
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
