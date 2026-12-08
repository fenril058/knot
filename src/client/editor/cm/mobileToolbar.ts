import { redo, undo } from '@codemirror/commands';
import { EditorSelection, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { dedentLines, indentLines, moveBlockDown, moveBlockUp } from '../outline.ts';
import { outlineCommand } from './keymap.ts';

// スマートフォンの編集のボタンの帯（#385）。software keyboard には Tab・矢印と修飾キー・ctrl + z が無いので、
// インデント・ブロックの移動（#375 のアウトライン編集と同じ操作）・括弧・undo / redo をボタンで出す。
// touch が主の端末で、エディタに focus がある間だけ、visual viewport の下端（software keyboard の上）に出す。

// 選択を [ ] で囲む。選択が無いときは [] を入れて caret をその間に置く（Cosense の「文字を選択して [ キー」）。
export function wrapBrackets(state: EditorState): TransactionSpec {
  return {
    ...state.changeByRange((range) => {
      const selected = state.sliceDoc(range.from, range.to);
      return {
        changes: { from: range.from, to: range.to, insert: `[${selected}]` },
        range: selected === ''
          ? EditorSelection.cursor(range.from + 1)
          : EditorSelection.range(range.from + 1, range.from + 1 + selected.length),
      };
    }),
    userEvent: 'input',
    scrollIntoView: true,
  };
}

type ToolbarAction = { label: string; text: string; run: (view: EditorView) => boolean };

const actions: ToolbarAction[] = [
  { label: 'インデントを浅くする', text: '⇤', run: outlineCommand(dedentLines, 'delete.dedent') },
  { label: 'インデントを深くする', text: '⇥', run: outlineCommand(indentLines, 'input.indent') },
  { label: 'ブロックを上へ移す', text: '↑', run: outlineCommand(moveBlockUp, 'move.line') },
  { label: 'ブロックを下へ移す', text: '↓', run: outlineCommand(moveBlockDown, 'move.line') },
  { label: '括弧で囲む', text: '[ ]', run: (view) => { view.dispatch(wrapBrackets(view.state)); return true; } },
  { label: '元に戻す', text: '↶', run: undo },
  { label: 'やり直す', text: '↷', run: redo },
];

const touchPrimary = '(hover: none) and (pointer: coarse)';

class MobileToolbar {
  readonly #view: EditorView;
  readonly #element: HTMLElement;
  readonly #media = window.matchMedia(touchPrimary);
  readonly #place = (): void => this.placeAboveKeyboard();
  // focus がエディタか帯の中にあるかを、focus の移動が終わってから見て、帯を出すか隠すかを決め直す。
  readonly #refresh = (): void => {
    requestAnimationFrame(() => this.show(this.#view.hasFocus || this.#element.contains(document.activeElement)));
  };

  constructor(view: EditorView) {
    this.#view = view;
    this.#element = document.createElement('div');
    this.#element.className = 'mobile-toolbar';
    this.#element.setAttribute('role', 'toolbar');
    this.#element.setAttribute('aria-label', '編集の操作');
    this.#element.hidden = true;
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.text;
      button.setAttribute('aria-label', action.label);
      const run = (): void => {
        action.run(this.#view);
        if (!this.#view.hasFocus) this.#view.focus();
      };
      // 押してもエディタから focus を外さない。外すと software keyboard が閉じる。pointerdown の既定の動作を
      // 止めると、WebKit は click を送らない（Playwright の mobile WebKit で確認）。指やマウスで押したときは
      // pointerup で実行し、click はキーボードで押したとき（detail が 0）だけ受ける。
      let pressed = false;
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        pressed = true;
      });
      button.addEventListener('pointercancel', () => { pressed = false; });
      button.addEventListener('pointerleave', () => { pressed = false; });
      button.addEventListener('pointerup', () => {
        if (!pressed) return;
        pressed = false;
        run();
      });
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', (event) => {
        if (event.detail === 0) run();
      });
      this.#element.append(button);
    }
    // キーボードや支援技術で帯のボタンへ focus が移っても、帯を隠さない。隠すと、そのボタンを押せない。
    this.#element.addEventListener('focusout', this.#refresh);
    document.body.append(this.#element);
    window.visualViewport?.addEventListener('resize', this.#place);
    window.visualViewport?.addEventListener('scroll', this.#place);
    // 編集中に入力の機器が変わる（タブレットにキーボードとマウスをつなぐなど）と、出す条件も変わる。
    this.#media.addEventListener('change', this.#refresh);
    this.show(view.hasFocus);
  }

  get height(): number {
    return this.#element.hidden ? 0 : this.#element.getBoundingClientRect().height;
  }

  update(update: ViewUpdate): void {
    if (!update.focusChanged) return;
    if (update.view.hasFocus) this.show(true);
    else this.#refresh();
  }

  // 指やマウスで押しても focus は本文に残る（pointerdown を止めている）。focus がエディタと帯の外へ出たら隠す。
  show(focused: boolean): void {
    const visible = focused && this.#media.matches;
    if (this.#element.hidden === !visible) return;
    this.#element.hidden = !visible;
    if (visible) this.placeAboveKeyboard();
    this.#view.requestMeasure();
  }

  // position: fixed の bottom: 0 は layout viewport の下端で、software keyboard が出ると keyboard の後ろに
  // 隠れる（iOS Safari、Android Chrome 108 以降）。visual viewport の下端まで持ち上げる。
  placeAboveKeyboard(): void {
    const viewport = window.visualViewport;
    if (viewport === null || viewport === undefined) return;
    const covered = window.innerHeight - (viewport.offsetTop + viewport.height);
    this.#element.style.transform = covered > 0 ? `translateY(${-covered}px)` : '';
  }

  destroy(): void {
    window.visualViewport?.removeEventListener('resize', this.#place);
    window.visualViewport?.removeEventListener('scroll', this.#place);
    this.#media.removeEventListener('change', this.#refresh);
    this.#element.remove();
  }
}

const toolbarPlugin = ViewPlugin.fromClass(MobileToolbar);

export function mobileToolbar(): Extension {
  return [
    toolbarPlugin,
    // caret が帯の下に隠れないよう、帯の高さを画面の下の余白にする。
    EditorView.scrollMargins.of((view) => ({ bottom: view.plugin(toolbarPlugin)?.height ?? 0 })),
  ];
}
