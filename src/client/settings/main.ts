import { formatDate } from '../../core/dateFormat.ts';
import {
  DEFAULT_DATE_SETTINGS, formatsFromLines, loadDateSettings, resetDateSettings, saveDateSettings, type DateSettings,
} from '../dateSettings.ts';

// 設定の画面（#394）。日付の書式を localStorage に読み書きし、今の日時で書いた例を出す。

function requireElement<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`${selector} is missing`);
  return element;
}

const form = requireElement('#date-settings-form', HTMLFormElement);
const titleInput = requireElement('#daily-page-title', HTMLInputElement);
const titlePreview = requireElement('#daily-page-title-preview', HTMLSpanElement);
const formatsInput = requireElement('#timestamp-formats', HTMLTextAreaElement);
const formatsPreview = requireElement('#timestamp-formats-preview', HTMLOListElement);
const status = requireElement('#date-settings-status', HTMLParagraphElement);
const reset = requireElement('#date-settings-reset', HTMLButtonElement);

function renderPreview(): void {
  const now = new Date();
  titlePreview.textContent = formatDate(now, titleInput.value).trim();
  formatsPreview.replaceChildren(...formatsFromLines(formatsInput.value).map((format) => {
    const item = document.createElement('li');
    item.textContent = formatDate(now, format);
    return item;
  }));
}

function fill(settings: DateSettings): void {
  titleInput.value = settings.dailyPageTitle;
  formatsInput.value = settings.timestampFormats.join('\n');
  renderPreview();
}

titleInput.addEventListener('input', renderPreview);
formatsInput.addEventListener('input', renderPreview);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const timestampFormats = formatsFromLines(formatsInput.value);
  if (titleInput.value.trim() === '' || timestampFormats.length === 0) {
    status.textContent = '今日のページのタイトルと、日時の挿入の書式を 1 つ以上入れてください。';
    return;
  }
  try {
    saveDateSettings({ dailyPageTitle: titleInput.value, timestampFormats });
    status.textContent = '保存しました。';
  } catch {
    status.textContent = '保存できませんでした。このブラウザでは設定を保存できません。';
  }
});

reset.addEventListener('click', () => {
  try {
    resetDateSettings();
  } catch {
    status.textContent = '既定に戻せませんでした。このブラウザでは設定を保存できません。';
    return;
  }
  fill(DEFAULT_DATE_SETTINGS);
  status.textContent = '既定に戻しました。';
});

fill(loadDateSettings());
