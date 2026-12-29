import { ulid } from '../../core/id.ts';
import {
  encodeTitleForUrl,
  isReservedTitle,
  isReservedTitleChange,
  isTooLongTitleChange,
  MAX_TITLE_LENGTH,
  pageHref,
  titleLc,
} from '../../core/title.ts';
import { requestSettledPage, type SettledPage } from '../editSession.ts';
import { historyRows, parseHistoryCommits, replayHistory, restoreOps, sameBodyAsLatest, type HistoryVersion } from './history.ts';
import { duplicateOps } from './ops.ts';

type DialogElements = { dialog: HTMLDialogElement; form: HTMLFormElement; error: HTMLElement };

// 予約のタイトル（new、.、..。core/title.ts）にはできない（#436）。サーバも拒否するが、送る前に理由を出す。
function reservedTitleMessage(title: string): string {
  return `「${titleLc(title)}」はタイトルに使えません。別のタイトルを指定してください`;
}

// サーバも拒否するが、複製は新しいタイトルを URL に入れて送るので、届く前に失敗しうる（#458）。
const LONG_TITLE_MESSAGE = `タイトルが長すぎます（${MAX_TITLE_LENGTH} 文字まで）`;

// 呼び出し側が指定した型へ無検査で化けないよう、コンストラクタを受け取って実際に検証する。
function requireElement<T extends Element>(selector: string, ctor: new () => T): T {
  const element = document.querySelector(selector);
  if (element === null) throw new Error(`${selector} is missing`);
  if (!(element instanceof ctor)) throw new Error(`${selector} is not a ${ctor.name}`);
  return element;
}

function dialogElements(name: string): DialogElements {
  return {
    dialog: requireElement(`#${name}-dialog`, HTMLDialogElement),
    form: requireElement(`#${name}-form`, HTMLFormElement),
    error: requireElement(`#${name}-error`, HTMLElement),
  };
}

async function errorMessage(response: Response): Promise<string> {
  const fallback = `操作に失敗しました（${response.status}）`;
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const body = await response.json() as { message?: unknown };
    return typeof body.message === 'string' ? body.message : fallback;
  } catch {
    return fallback;
  }
}

// やめた操作（signal）の失敗は出さない。ダイアログの要素は開き直しても同じなので、出すと開き直した
// ダイアログの表示に混ざる（#335）。
function showError(elements: DialogElements, signal: AbortSignal, message: string): void {
  if (abandoned(elements, signal)) return;
  elements.error.textContent = message;
  elements.error.hidden = false;
}

// 複製先のタイトルにページがあると、commit API は 409 reason: version と、そのタイトルのページを返す（#165）。
// 返ったページは複製元ではないので、rename / delete の競合の案内（showConflict）は使わない。
// 他の 409 は応答の message か既定の文にする。
async function showDuplicateError(
  elements: DialogElements, signal: AbortSignal, response: Response, project: string,
): Promise<void> {
  if (response.status !== 409) return showError(elements, signal, await errorMessage(response));
  let body: { reason?: unknown; page?: { title?: unknown } };
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    body = await response.json() as typeof body;
  } catch {
    return showError(elements, signal, `操作に失敗しました（${response.status}）`);
  }
  const existing = body?.page?.title;
  if (body?.reason !== 'version' || typeof existing !== 'string') {
    return showError(elements, signal, `操作に失敗しました（${response.status}）`);
  }
  if (abandoned(elements, signal)) return;
  const link = document.createElement('a');
  link.href = pageHref(project, existing);
  link.textContent = existing;
  elements.error.replaceChildren(
    document.createTextNode('「'), link, document.createTextNode('」というページはすでにあります。別のタイトルを指定してください'),
  );
  elements.error.hidden = false;
}

async function showConflict(
  elements: DialogElements, signal: AbortSignal, response: Response, project: string, pageId: string, displayedTitle: string,
): Promise<void> {
  const fallback = '他の編集と競合しました。ダイアログを閉じて、ページ一覧で操作対象の状態を確認してください';
  let body: { reason?: unknown; page?: { id?: unknown; title?: unknown; lines?: unknown } };
  try {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    body = await response.json() as typeof body;
  } catch {
    return showError(elements, signal, fallback);
  }
  if (body?.reason === 'title') {
    return showError(elements, signal, '指定したタイトルはすでに使われています。別のタイトルを指定してください');
  }
  const page = body?.page;
  if (body?.reason !== 'version' || page?.id !== pageId || typeof page.title !== 'string' || !Array.isArray(page.lines)) {
    return showError(elements, signal, fallback);
  }
  // pageToJson は deleted を返さず、pageMutations は 0 行を削除済みとして扱う。
  if (page.lines.length === 0) {
    return showError(elements, signal, '他の編集と競合しました。このページは削除されています');
  }
  if (abandoned(elements, signal)) return;

  const link = document.createElement('a');
  link.href = pageHref(project, page.title);
  link.textContent = page.title === displayedTitle ? 'ページを再読み込みする' : '現在のページを開く';
  elements.error.replaceChildren(document.createTextNode('他の編集と競合しました。'), link);
  elements.error.hidden = false;
}

const root = requireElement('#page-menu-root', HTMLElement);
const { project, title: titleText, pageId, version: versionText } = root.dataset;
if (project === undefined || titleText === undefined || pageId === undefined || pageId === '' || versionText === undefined) {
  throw new Error('page menu data attributes are missing');
}
const pageTitle = titleText;
const version = Number(versionText);
if (!Number.isInteger(version)) throw new Error('page version is invalid');

// 767px 以下でページメニューをたたむつまみ（#299）。押すと 3 つのボタンの帯に広げ、もう一度押すとたたむ。
// 768px 以上ではつまみを描かず、ボタンを常に並べる（CSS）。
const drawer = root.parentElement;
const drawerToggle = drawer?.querySelector('.page-menu-toggle');
if (drawer !== null && drawerToggle instanceof HTMLButtonElement) {
  drawerToggle.addEventListener('click', () => {
    const open = !drawer.classList.contains('open');
    drawer.classList.toggle('open', open);
    drawerToggle.setAttribute('aria-expanded', String(open));
  });
}

// ページ情報の作成・更新の日時を、相対の日時（「8 年前」）にする。正確な日時は、閲覧者の時間帯で
// title（tooltip）に置く（Cosense と同じ）。単位は、差が 1 以上になる最も大きい単位を選び、端数は切り捨てる。
const relativeFormat = new Intl.RelativeTimeFormat('ja', { numeric: 'always' });
const exactFormat = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'medium' });
const relativeUnits: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 86_400],
  ['month', 30 * 86_400],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

function relativeTime(date: Date): string {
  const seconds = (date.getTime() - Date.now()) / 1000;
  const [unit, size] = relativeUnits.find(([, length]) => Math.abs(seconds) >= length) ?? ['second', 1];
  return relativeFormat.format(Math.trunc(seconds / size), unit);
}

for (const time of root.querySelectorAll<HTMLTimeElement>('.page-info-menu time')) {
  const date = new Date(time.dateTime);
  if (Number.isNaN(date.getTime())) continue;
  time.textContent = relativeTime(date);
  time.title = exactFormat.format(date);
}

// ダイアログで始めたページ操作は、そのダイアログを閉じたら（キャンセル・Escape）やめる。保存し終えるのを
// 待つあいだや複製元を読むあいだに閉じたら、その後のどの await の先でも server へ書き込みを送らない。
// 閉じた後の編集は自動保存が保存し、やめた操作がその版を使うことはない（#323）。
function operationSignal(dialog: HTMLDialogElement): AbortSignal {
  const controller = new AbortController();
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  return controller.signal;
}

// close イベントは閉じた後の task で届くので、まだ届いていなくても、ダイアログが閉じていればやめたものとする。
function abandoned(elements: DialogElements, signal: AbortSignal): boolean {
  return signal.aborted || !elements.dialog.open;
}

// 複製・リネーム・削除のダイアログの操作（#335）。
// - ダイアログを開くたびに、その回の signal を作る。閉じるか開き直したら止め、止めた操作の応答は、失敗の表示にも
//   画面の移動にも使わない。close イベントは閉じた後の task で届くので、開き直したときにもここで止める。
// - 操作を始めてから応答が届くまでは、ダイアログを閉じて開き直しても、同じフォームの次の操作を始めない
//   （同じ書き込みを並列に送らない）。その間は送信のボタンを押せなくする。
// - 失敗して終わったら、もう一度送れる。画面を移り始めたら押せないままにし、移るのが取りやめになったら、
//   ダイアログを開き直せば押せる。押せないあいだは、フォームの submit（requestSubmit など）でも始めない。
const dialogSessions = new Map<HTMLDialogElement, AbortController>();
const pendingOperations = new Set<HTMLDialogElement>();

function submitButton(elements: DialogElements): HTMLButtonElement {
  const button = elements.form.querySelector('button[type="submit"]');
  if (!(button instanceof HTMLButtonElement)) throw new Error(`${elements.form.id} has no submit button`);
  return button;
}

function openOperationDialog(elements: DialogElements): void {
  dialogSessions.get(elements.dialog)?.abort();
  const session = new AbortController();
  dialogSessions.set(elements.dialog, session);
  // 前の回に閉じたときの close イベントが、開き直した後に届くことがある。そのときダイアログは開いているので、
  // この回は止めない。この回を止めたら、この listener も外れる。
  elements.dialog.addEventListener('close', () => {
    if (!elements.dialog.open) session.abort();
  }, { signal: session.signal });
  elements.error.hidden = true;
  submitButton(elements).disabled = pendingOperations.has(elements.dialog);
  elements.dialog.showModal();
}

// run は、画面を移り始めたら true を返す。
function startOperation(elements: DialogElements, run: (signal: AbortSignal) => Promise<boolean | void>): void {
  const signal = dialogSessions.get(elements.dialog)?.signal;
  const submit = submitButton(elements);
  if (signal === undefined || abandoned(elements, signal) || pendingOperations.has(elements.dialog) || submit.disabled) return;
  pendingOperations.add(elements.dialog);
  submit.disabled = true;
  elements.error.hidden = true;
  void run(signal).catch(() => false).then((leaving) => {
    pendingOperations.delete(elements.dialog);
    if (leaving !== true) submit.disabled = false;
  });
}

// やめた操作の応答では、画面を移らない。移り始めたら true を返す。
function leave(elements: DialogElements, signal: AbortSignal, href: string): boolean {
  if (abandoned(elements, signal)) return false;
  window.location.assign(href);
  return true;
}

// 操作するページの版とタイトル。編集中なら、手元の編集を保存し終えるのを待ち、その版とタイトルを
// 使う（#192）。保存できない状態なら、理由の文で reject する。編集していなければ閲覧表示の値を使う。
async function currentPage(signal: AbortSignal): Promise<SettledPage> {
  return requestSettledPage(signal) ?? { version, title: pageTitle };
}

// 操作をやめていたら、理由を出さずに undefined を返す。
async function settledOrShowError(elements: DialogElements, signal: AbortSignal): Promise<SettledPage | undefined> {
  try {
    const current = await currentPage(signal);
    return abandoned(elements, signal) ? undefined : current;
  } catch (error) {
    showError(elements, signal, error instanceof Error ? error.message : String(error));
    return undefined;
  }
}

const duplicate = dialogElements('duplicate');
const rename = dialogElements('rename');
const remove = dialogElements('delete');
const duplicateTitle = requireElement('#duplicate-title', HTMLInputElement);
const renameTitle = requireElement('#rename-title', HTMLInputElement);
const rewriteLinks = requireElement('#rename-rewrite-links', HTMLInputElement);

// ピン留め（#378）。本文と版を変えないので、手元の編集の保存は待たない。押している間は二重に送らない。
// 失敗したら、ボタンの文を変えずに alert で伝える（ダイアログを持たない操作なので、出す場所がほかに無い）。
const pinButton = requireElement('#pin-button', HTMLButtonElement);
function showPinned(pinned: boolean): void {
  pinButton.dataset.pinned = String(pinned);
  pinButton.textContent = pinned ? 'ピン留めを外す' : 'ピン留めする';
}
pinButton.addEventListener('click', () => {
  if (pinButton.disabled) return;
  const pinned = pinButton.dataset.pinned !== 'true';
  pinButton.disabled = true;
  void (async () => {
    try {
      const response = await fetch(`/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(pageTitle)}/pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'page-menu' },
        body: JSON.stringify({ pageId, pinned }),
      });
      if (!response.ok) {
        window.alert(await errorMessage(response));
        return;
      }
      showPinned(pinned);
    } catch {
      window.alert('通信に失敗しました。もう一度お試しください');
    } finally {
      pinButton.disabled = false;
    }
  })();
});

requireElement('#duplicate-button', HTMLButtonElement).addEventListener('click', () => openOperationDialog(duplicate));
requireElement('#history-button', HTMLButtonElement).addEventListener('click', () => openHistory());
requireElement('#rename-button', HTMLButtonElement).addEventListener('click', () => openOperationDialog(rename));
requireElement('#delete-button', HTMLButtonElement).addEventListener('click', () => openOperationDialog(remove));
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-dialog-close]')) {
  button.addEventListener('click', () => button.closest('dialog')?.close());
}

duplicate.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const newTitle = duplicateTitle.value.trim();
  startOperation(duplicate, async (signal) => {
    if (isReservedTitle(newTitle)) return showError(duplicate, signal, reservedTitleMessage(newTitle));
    if (isTooLongTitleChange(newTitle, undefined)) return showError(duplicate, signal, LONG_TITLE_MESSAGE);
    const current = await settledOrShowError(duplicate, signal);
    if (current === undefined) return;
    try {
      const sourceResponse = await fetch(`/api/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(current.title)}`, {
        headers: { 'X-Knot-Client': 'page-menu' },
      });
      if (!sourceResponse.ok) return showError(duplicate, signal, await errorMessage(sourceResponse));
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const source = await sourceResponse.json() as { lines: { text: string }[] };
      if (abandoned(duplicate, signal)) return;
      const response = await fetch(`/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(newTitle)}/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'page-menu' },
        body: JSON.stringify({ commitId: ulid(), baseVersion: 0, ops: duplicateOps(source.lines, newTitle, ulid) }),
      });
      if (!response.ok) return showDuplicateError(duplicate, signal, response, project);
      return leave(duplicate, signal, pageHref(project, newTitle));
    } catch {
      showError(duplicate, signal, '通信に失敗しました。もう一度お試しください');
    }
  });
});

rename.form.addEventListener('submit', (event) => {
  event.preventDefault();
  const newTitle = renameTitle.value.trim();
  startOperation(rename, async (signal) => {
    const current = await settledOrShowError(rename, signal);
    if (current === undefined) return;
    // 予約する前からある new のページを New にするような、照合して同じタイトルのままのリネームはサーバも許す。
    if (isReservedTitleChange(newTitle, current.title)) return showError(rename, signal, reservedTitleMessage(newTitle));
    if (isTooLongTitleChange(newTitle, current.title)) return showError(rename, signal, LONG_TITLE_MESSAGE);
    try {
      const response = await fetch(`/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(current.title)}/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'page-menu' },
        body: JSON.stringify({ pageId, newTitle, baseVersion: current.version, rewriteLinks: rewriteLinks.checked }),
      });
      if (!response.ok) {
        if (response.status === 409) return showConflict(rename, signal, response, project, pageId, current.title);
        return showError(rename, signal, await errorMessage(response));
      }
      return leave(rename, signal, pageHref(project, newTitle));
    } catch {
      showError(rename, signal, '通信に失敗しました。もう一度お試しください');
    }
  });
});

remove.form.addEventListener('submit', (event) => {
  event.preventDefault();
  startOperation(remove, async (signal) => {
    const current = await settledOrShowError(remove, signal);
    if (current === undefined) return;
    try {
      const response = await fetch(`/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(current.title)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'page-menu' },
        body: JSON.stringify({ pageId, baseVersion: current.version }),
      });
      if (!response.ok) {
        if (response.status === 409) return showConflict(remove, signal, response, project, pageId, current.title);
        return showError(remove, signal, await errorMessage(response));
      }
      return leave(remove, signal, `/${encodeURIComponent(project)}`);
    } catch {
      showError(remove, signal, '通信に失敗しました。もう一度お試しください');
    }
  });
});

// ページの履歴（#383）。開くたびに履歴を読み直し、スライダーで版をたどる。「この版の本文に戻す」は、
// 他のページ操作と同じく手元の編集を保存し終えてから、今の版を基準に全文置換（ADR 0014）を送る。
const history = dialogElements('history');
const historyLoading = requireElement('#history-loading', HTMLElement);
const historyControls = requireElement('#history-controls', HTMLElement);
const historySlider = requireElement('#history-slider', HTMLInputElement);
const historyMeta = requireElement('#history-meta', HTMLElement);
const historyLines = requireElement('#history-lines', HTMLOListElement);
const historyRestore = requireElement('#history-restore', HTMLButtonElement);
let historyVersions: HistoryVersion[] = [];
// 戻す操作を送ってから応答が届くまで。版を選び直しても、その間は次の操作を受け付けない。
let restoring = false;
// 戻し終えたら、読み込んだ履歴は古い。画面の読み直しが取りやめになっても、履歴を読み直すまでは戻さない。
let historyOutdated = false;

function selectedHistoryVersion(): HistoryVersion | undefined {
  return historyVersions[Number(historySlider.value) - 1];
}

function renderHistoryVersion(): void {
  const selected = selectedHistoryVersion();
  if (selected === undefined) return;
  const latest = historyVersions.at(-1);
  const created = new Date(selected.created * 1000);
  const changes = [
    selected.inserted === 0 ? '' : `+${selected.inserted}`,
    selected.updated === 0 ? '' : `~${selected.updated}`,
    selected.deleted === 0 ? '' : `−${selected.deleted}`,
  ].filter((part) => part !== '').join(' ');
  historyMeta.textContent = [
    `版 ${selected.version} / ${latest?.version ?? selected.version}`,
    `${exactFormat.format(created)}（${relativeTime(created)}）`,
    selected.actorName ?? '',
    changes,
  ].filter((part) => part !== '').join(' ・ ');
  const index = Number(historySlider.value) - 1;
  historyLines.replaceChildren(...historyRows(historyVersions[index - 1]?.lines ?? [], selected).map((row) => {
    const item = document.createElement(row.kind === 'removed' ? 'del' : 'li');
    if (row.kind === 'removed') {
      const wrapper = document.createElement('li');
      wrapper.className = 'history-removed';
      item.textContent = row.text;
      wrapper.append(item);
      return wrapper;
    }
    item.textContent = row.text;
    if (row.kind === 'changed') item.className = 'history-changed';
    return item;
  }));
  historyRestore.disabled = restoring || historyOutdated || latest === undefined || sameBodyAsLatest(latest, selected);
}

historySlider.addEventListener('input', renderHistoryVersion);

// 関数宣言にすると巻き上げで dataset の検査より前に呼べることになり、project と pageId の絞り込みが効かない。
const openHistory = (): void => {
  history.error.hidden = true;
  historyLoading.hidden = false;
  historyControls.hidden = true;
  historyLines.replaceChildren();
  historyRestore.disabled = true;
  historyVersions = [];
  historyOutdated = false;
  history.dialog.showModal();
  const signal = operationSignal(history.dialog);
  void (async () => {
    const current = await settledOrShowError(history, signal);
    if (current === undefined) return;
    try {
      const response = await fetch(
        `/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(current.title)}/history?pageId=${encodeURIComponent(pageId)}`,
        { headers: { 'X-Knot-Client': 'page-menu' } },
      );
      if (abandoned(history, signal)) return;
      if (!response.ok) return showError(history, signal, await errorMessage(response));
      const versions = replayHistory(parseHistoryCommits(await response.json()));
      if (abandoned(history, signal)) return;
      historyVersions = versions;
      historySlider.max = String(versions.length);
      historySlider.value = String(versions.length);
      historyLoading.hidden = true;
      historyControls.hidden = versions.length === 0;
      renderHistoryVersion();
    } catch (error) {
      if (abandoned(history, signal)) return;
      historyLoading.hidden = true;
      showError(history, signal, error instanceof TypeError ? '通信に失敗しました。もう一度お試しください' : '履歴を読み込めませんでした');
    }
  })();
};

// 戻す操作を終えたら、ダイアログが閉じられていなくても次の操作を受け付ける。
const finishRestore = (): void => {
  restoring = false;
  renderHistoryVersion();
};

history.form.addEventListener('submit', (event) => {
  event.preventDefault();
  // 戻すボタンを押せないあいだは、フォームの submit（requestSubmit など）でも戻さない。
  if (restoring || historyRestore.disabled) return;
  history.error.hidden = true;
  const selected = selectedHistoryVersion();
  const latest = historyVersions.at(-1);
  if (selected === undefined || latest === undefined || sameBodyAsLatest(latest, selected)) return;
  // 基準は、画面を開いたときの版ではなく、履歴を読んだときの最新の版にする。画面を開いた後にほかの編集が
  // 保存されていても、履歴を開き直せば戻せる。
  const ops = restoreOps(latest, selected, ulid);
  restoring = true;
  historyRestore.disabled = true;
  const signal = operationSignal(history.dialog);
  void (async () => {
    // 手元の編集を保存し終えてから送る。保存で版が進んでいれば、下の送信は競合する。
    const current = await settledOrShowError(history, signal);
    if (current === undefined) {
      finishRestore();
      return;
    }
    try {
      const response = await fetch(`/api/knot/pages/${encodeURIComponent(project)}/${encodeTitleForUrl(current.title)}/commits`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Knot-Client': 'page-menu' },
        body: JSON.stringify({ pageId, commitId: ulid(), baseVersion: latest.version, ops }),
      });
      if (abandoned(history, signal)) {
        finishRestore();
        return;
      }
      if (!response.ok) {
        finishRestore();
        if (response.status === 409) return showError(history, signal, '他の編集と競合しました。履歴を開き直してください');
        return showError(history, signal, await errorMessage(response));
      }
      // 読み直すまで戻すボタンは押せないままにする。読み直しが取りやめになったら、履歴を開き直せば押せる。
      restoring = false;
      historyOutdated = true;
      window.location.reload();
    } catch {
      finishRestore();
      showError(history, signal, '通信に失敗しました。もう一度お試しください');
    }
  })();
});
