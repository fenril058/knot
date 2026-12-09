import { Prec, StateEffect, StateField, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { formatDate } from '../../../core/dateFormat.ts';

// 日時の挿入（#393）。キーは Cosense と同じく、macOS は Ctrl + T、Windows・Linux は Alt + T（ブラウザが
// Ctrl + T を新しいタブに使うため）。入れた直後にもう一度押すと、入れた字を次の書式の日時に置き換える。

type Stamp = { from: number; to: number; index: number };

const setStamp = StateEffect.define<Stamp>();

// 直前に入れた日時の位置と書式の番号。ほかの変更や caret の移動があれば忘れる。
const stampField = StateField.define<Stamp | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setStamp)) return effect.value;
    return transaction.docChanged || transaction.selection !== undefined ? null : value;
  },
});

// 主選択を日時に置き換える。直前に入れた日時の直後に caret があれば、その日時を次の書式で入れ直す。
export function timestampTransaction(state: EditorState, formats: readonly string[], date: Date): TransactionSpec | null {
  if (formats.length === 0) return null;
  const main = state.selection.main;
  const stamp = state.field(stampField, false) ?? null;
  const cycling = stamp !== null && main.empty && main.head === stamp.to;
  const index = cycling ? (stamp.index + 1) % formats.length : 0;
  const from = cycling ? stamp.from : main.from;
  const to = cycling ? stamp.to : main.to;
  const insert = formatDate(date, formats[index] ?? '');
  return {
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    effects: setStamp.of({ from, to: from + insert.length, index }),
    userEvent: 'input',
    scrollIntoView: true,
  };
}

export function timestamp(options: { formats: () => readonly string[]; now?: () => Date }): Extension {
  const now = options.now ?? ((): Date => new Date());
  return [
    stampField,
    // macOS の既定の割り当て（defaultKeymap）は Ctrl + T を文字の入れ替えに使うので、それより先に試す。
    Prec.high(keymap.of([{
      mac: 'Ctrl-t',
      win: 'Alt-t',
      linux: 'Alt-t',
      run: (view) => {
        const transaction = timestampTransaction(view.state, options.formats(), now());
        if (transaction === null) return false;
        view.dispatch(transaction);
        return true;
      },
    }])),
  ];
}
