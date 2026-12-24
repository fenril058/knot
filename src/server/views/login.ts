import { html } from 'hono/html';
import { layout, type Html } from './layout.ts';

// 送信は login.js が行う。動く前にブラウザの標準の動作で送られると、既定の GET ではパスワードが URL に載る（#450）。
// ボタンは disabled で出して login.js が有効にし、form.submit() のように disabled が効かない送信に備えて method を post にする。
export function loginPage(): Html {
  return layout(
    'ログイン',
    html`
<main>
<form id="login-form" method="post">
  <label>ユーザー名 <input type="text" name="name" required></label>
  <label>パスワード <input type="password" name="password" required></label>
  <button type="submit" disabled>ログイン</button>
</form>
</main>
<script src="/assets/login.js" defer></script>`,
  );
}
