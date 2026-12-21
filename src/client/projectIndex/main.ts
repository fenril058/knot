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

function showMessage(message: string): void {
  errorMessage.textContent = message;
  errorMessage.hidden = false;
}

// 今の入力の誤りとして示す。
function showError(message: string): void {
  showMessage(message);
  projectName.setAttribute('aria-invalid', 'true');
  projectName.focus();
}

function clearError(): void {
  errorMessage.textContent = '';
  errorMessage.hidden = true;
  projectName.removeAttribute('aria-invalid');
}

createForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (submitting) return;
  submitting = true;
  clearError();
  createButton.disabled = true;
  const submittedInputVersion = inputVersion;
  const submittedName = projectName.value;

  // 送った後に名前を変えていれば、失敗は今の入力の誤りではないので示さない。
  const showFailure = (message: string): void => {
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
        showFailure('同じ名前のプロジェクトがすでに存在します。別の名前を入力してください。');
        return;
      }
      if (response.status === 400 || response.status === 404) {
        showFailure(
          'そのプロジェクト名は使用できません。2〜48文字の小文字の英数字とハイフンを使い、先頭と末尾を英数字にして、予約済みの名前を避けてください。',
        );
        return;
      }
      if (!response.ok) {
        showFailure('プロジェクトを作成できませんでした。再読み込みして、もう一度お試しください。');
        return;
      }
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const project = await response.json() as { name: string; created?: boolean };
      if (project.created === false) {
        showFailure('同じ名前のプロジェクトがすでに存在します。別の名前を入力してください。');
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
      if (submittedInputVersion === inputVersion) showError(message);
      else showMessage(message);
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
