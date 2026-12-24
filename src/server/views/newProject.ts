import { html } from 'hono/html';
import { MAX_PROJECT_NAME_LENGTH, MIN_PROJECT_NAME_LENGTH } from '../../core/projectName.ts';
import { layout, type Html } from './layout.ts';

// プロジェクトの作成の画面（#437）。Cosense と同じく /projects/new に置く。
// 作成の要求は X-Knot-Client header が要るので、送信は new-project.js が行う。
// 動く前に送信すると、ブラウザが form を GET で送って入力が消える。ボタンは disabled で出し、new-project.js が有効にする
// （既定のボタンが disabled の間は、Enter でも送信されない）。
export function newProjectPage(): Html {
  return layout('新しいプロジェクト', html`
<main>
<h1>新しいプロジェクト</h1>
<p><a href="/">プロジェクト一覧へ</a></p>
<form id="create-project-form" class="create-project">
<label for="create-project-name">プロジェクト名</label>
<input
  id="create-project-name"
  name="name"
  required
  maxlength="${MAX_PROJECT_NAME_LENGTH}"
  autocomplete="off"
  autocapitalize="none"
  spellcheck="false"
  enterkeyhint="done"
  aria-describedby="create-project-help create-project-error"
>
<p id="create-project-help">${MIN_PROJECT_NAME_LENGTH}〜${MAX_PROJECT_NAME_LENGTH}文字の小文字の英数字とハイフンを使用できます。先頭と末尾は英数字にしてください。</p>
<p id="create-project-error" class="error" role="alert" hidden></p>
<button type="submit" disabled>プロジェクトを作成</button>
</form>
</main>
<script type="module" src="/assets/build/new-project.js"></script>`,
  );
}
