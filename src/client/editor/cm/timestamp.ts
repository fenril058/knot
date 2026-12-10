import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { formatDate } from '../../../core/dateFormat.ts';

// 日時の挿入（#393）。キーは Cosense と同じく、macOS は Ctrl + T、Windows・Linux は Alt + T（ブラウザが
// Ctrl + T を新しいタブに使うため）。入れた直後にもう一度押すと、入れた字を次の書式の日時に置き換える。

type Range = { from: number; to: number };
type Stamp = { ranges: readonly Range[]; index: number };

const setStamp = StateEffect.define<Stamp>();

// 直前に入れた日時の位置（選択ごと）と書式の番号。ほかの変更や caret の移動があれば忘れる。
const stampField = StateField.define<Stamp | null>({
  create: () => null,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setStamp)) return effect.value;
    return transaction.docChanged || transaction.selection !== undefined ? null : value;
  },
});

// 選択のそれぞれを日時に置き換える。どの caret も直前に入れた日時の直後にあれば、それらの日時を次の書式で入れ直す。
export function timestampTransaction(state: EditorState, formats: readonly string[], date: Date): TransactionSpec | null {
  if (formats.length === 0) return null;
  const { ranges, mainIndex } = state.selection;
  const stamp = state.field(stampField, false) ?? null;
  const cycling = stamp !== null && stamp.ranges.length === ranges.length
    && ranges.every((range, i) => range.empty && range.head === stamp.ranges[i]?.to);
  const index = cycling ? (stamp.index + 1) % formats.length : 0;
  const targets: readonly Range[] = cycling ? stamp.ranges : ranges.map(({ from, to }) => ({ from, to }));
  const insert = formatDate(date, formats[index] ?? '');
  const changes = state.changes(targets.map(({ from, to }) => ({ from, to, insert })));
  const inserted = targets.map(({ from }) => {
    const start = changes.mapPos(from, -1);
    return { from: start, to: start + insert.length };
  });
  return {
    changes,
    selection: EditorSelection.create(inserted.map(({ to }) => EditorSelection.cursor(to)), mainIndex),
    effects: setStamp.of({ ranges: inserted, index }),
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
