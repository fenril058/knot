import {
  MAX_PROJECT_NAME_LENGTH,
  MIN_PROJECT_NAME_LENGTH,
  projectNameError,
  type ProjectNameError,
} from '../../core/projectName.ts';

// 規則に合わない名前は、Cosense と同じく「作成」を押したときに送らずに理由を示す（#437）。
// 規則は server と同じ module を使うので、server の検証とずれない。
const invalidNameMessages: Record<ProjectNameError, string> = {
  invalid: '使えるのは小文字の英数字とハイフンだけです。先頭と末尾は英数字にしてください。',
  'too-short': `プロジェクト名は${MIN_PROJECT_NAME_LENGTH}文字以上にしてください。`,
  'too-long': `プロジェクト名は${MAX_PROJECT_NAME_LENGTH}文字以内にしてください。`,
  reserved: 'その名前は予約済みの名前なので使えません。別の名前を入力してください。',
};

const form = document.querySelector<HTMLFormElement>('#create-project-form');
const nameInput = document.querySelector<HTMLInputElement>('#create-project-name');
const error = document.querySelector<HTMLElement>('#create-project-error');
const submitButton = form?.querySelector<HTMLButtonElement>('button[type="submit"]') ?? null;

if (form === null || nameInput === null || error === null || submitButton === null) {
  throw new Error('create project controls are missing');
}
const createForm = form;
const projectName = nameInput;
const errorMessage = error;
const createButton = submitButton;
let inputVersion = 0;
// 作成の要求は、client で中止しても server で作成が確定していることがある。応答が届くまで次の要求を送らない。
// 送った後に名前を変えて送り直せるようにすると、確定した作成と送り直した作成の 2 つが残る（#112）。
let submitting = false;

type Message = (string | Node)[];

function showMessage(message: Message): void {
  errorMessage.replaceChildren(...message);
  errorMessage.hidden = false;
}

// 今の入力の誤りとして示す。
function showError(message: Message): void {
  showMessage(message);
  projectName.setAttribute('aria-invalid', 'true');
  projectName.focus();
}

function clearError(): void {
  errorMessage.replaceChildren();
  errorMessage.hidden = true;
  projectName.removeAttribute('aria-invalid');
}

// 既にあるプロジェクトは、ログインした利用者なら誰でも読み書きできる（ADR 0005）。Cosense で自分の
// プロジェクトと重なったときと同じく、別の名前の候補は出さず、そのプロジェクトへのリンクを添える（#437）。
function duplicateMessage(name: string): Message {
  const link = document.createElement('a');
  link.href = `/${encodeURIComponent(name)}`;
  link.textContent = name;
  return ['同じ名前のプロジェクト「', link, '」がすでに存在します。別の名前を入力してください。'];
}

createForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (submitting) return;
  const invalidReason = projectNameError(projectName.value);
  if (invalidReason !== null) {
    showError([invalidNameMessages[invalidReason]]);
    return;
  }
  submitting = true;
  clearError();
  createButton.disabled = true;
  const submittedInputVersion = inputVersion;
  const submittedName = projectName.value;

  // 送った後に名前を変えていれば、失敗は今の入力の誤りではないので示さない。
  const showFailure = (message: Message): void => {
    if (submittedInputVersion === inputVersion) showError(message);
  };

  void (async () => {
    let navigating = false;
    try {
      const response = await fetch(`/api/knot/projects/${encodeURIComponent(submittedName)}`, {
        method: 'POST',
        headers: { 'X-Knot-Client': 'browser' },
      });
      if (response.status === 409) {
        showFailure(duplicateMessage(submittedName));
        return;
      }
      // 規則に合わない名前は送る前に止めるので、ここに来るのは server と client の版が違うときなど。
      if (response.status === 400 || response.status === 404) {
        showFailure([
          `そのプロジェクト名は使用できません。${MIN_PROJECT_NAME_LENGTH}〜${MAX_PROJECT_NAME_LENGTH}文字の小文字の英数字とハイフンを使い、先頭と末尾を英数字にして、予約済みの名前を避けてください。`,
        ]);
        return;
      }
      if (!response.ok) {
        showFailure(['プロジェクトを作成できませんでした。再読み込みして、もう一度お試しください。']);
        return;
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const project = await response.json() as { name: string; created?: boolean };
      if (project.created === false) {
        showFailure(duplicateMessage(project.name));
        return;
      }
      // 送った後に名前を変えていても、作成は確定しているので、作成したプロジェクトへ進む。
      navigating = true;
      window.location.assign(`/${encodeURIComponent(project.name)}`);
    } catch {
      // 応答が届かなくても、server で作成が確定していることがある。client からは見分けられないので、名前を
      // 変えていても示し、送った名前のプロジェクトが作られたかを確かめてもらう。名前を変えていれば、今の入力の
      // 誤りではないので、入力欄を不正とせず、focus も動かさない。
      const message = `「${submittedName}」を作成できたか確かめられませんでした。再読み込みして、プロジェクト一覧で確かめてください。`;
      if (submittedInputVersion === inputVersion) showError([message]);
      else showMessage([message]);
    } finally {
      // 作成したプロジェクトへの遷移が終わるまでは、次の要求を送らない。
      if (!navigating) {
        submitting = false;
        createButton.disabled = false;
      }
    }
  })();
});

// 作成したプロジェクトから戻ると、遷移を始めたときの状態（送信中）のまま back/forward cache から復元される
// ことがあるので、また作成できるようにする。
window.addEventListener('pageshow', (event) => {
  if (!event.persisted) return;
  submitting = false;
  createButton.disabled = false;
});

projectName.addEventListener('input', () => {
  inputVersion += 1;
  clearError();
});

// server は、送信を処理できるようになる前に送られないように、ボタンを disabled で出す。
createButton.disabled = false;
