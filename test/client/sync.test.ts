import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import { applyOps } from '../../src/core/apply.ts';
import { type Line } from '../../src/core/ops.ts';
import { MAX_TITLE_LENGTH } from '../../src/core/title.ts';
import { mapSelectionByLineId } from '../../src/client/editor/documentChanges.ts';
import {
  type EditorRecord,
  lineMeta,
  parseEditorRecord,
  serializeEditorRecord,
  SyncEngine,
  type SyncEffect,
} from '../../src/client/editor/sync.ts';
import { lcg } from '../helpers/rand.ts';

const line = (id: string, text: string, version = 1, userId = 'other'): Line => ({
  id,
  text,
  created: 10,
  updated: 20,
  updatedVersion: version,
  userId,
});

const idGenerator = () => {
  let next = 0;
  return () => `new-${next++}`;
};

const engine = (lines: Line[], title = lines[0]?.text ?? 'Title') => new SyncEngine({
  snapshot: { version: 1, lines },
  title,
  userId: 'self',
  isNew: false,
  makeId: idGenerator(),
  now: () => 100,
});

const effect = <T extends SyncEffect['type']>(effects: SyncEffect[], type: T) =>
  effects.find((candidate): candidate is Extract<SyncEffect, { type: T }> => candidate.type === type);

const documentText = (lines: readonly Pick<Line, 'text'>[]) => lines.map(({ text }) => text).join('\n');

function linePosition(lines: readonly Pick<Line, 'id' | 'text'>[], id: string, column: number): number {
  const index = lines.findIndex((candidate) => candidate.id === id);
  assert.notEqual(index, -1);
  return lines.slice(0, index).reduce((offset, candidate) => offset + candidate.text.length + 1, 0) + column;
}

void test('基本往復: 編集を送信して成功すると確認済み snapshot と永続化が進む', () => {
  const sync = engine([line('title', 'Title'), line('body', 'old')]);

  assert.deepEqual(sync.bufferChanged(['Title', 'new']), [{ type: 'schedule' }]);
  const sent = sync.flush();
  assert.equal(effect(sent, 'send')?.commit.baseVersion, 1);
  assert.equal(sync.status, 'saving');

  const acknowledged = sync.ackSuccess(2);
  assert.deepEqual(acknowledged, [{ type: 'persist', record: null }]);
  assert.deepEqual(sync.confirmedLines.map(({ text }) => text), ['Title', 'new']);
  assert.equal(sync.status, 'saved');
});

// ページの無いタイトルを 2 か所で書き始めると、後から保存した側の作成（baseVersion 0）は、先に作られたページとの
// 409 になる。手元のタイトル行を先に作られたページのタイトル行として扱い、本文だけを合わせる（#381）。
const newPageEngine = (title: string) => new SyncEngine({
  snapshot: { version: 0, lines: [] },
  title,
  userId: 'self',
  isNew: true,
  makeId: idGenerator(),
  now: () => 100,
});

void test('新しいページの作成が同じタイトルのページと競合すると、タイトル行を重ねずに本文を合わせて送る', () => {
  const sync = newPageEngine('Today');
  sync.bufferChanged(['Today', 'local draft']);
  sync.flush();
  const effects = sync.ackConflict({
    id: 'page', version: 1, title: 'Today', lines: [line('title', 'Today'), line('remote', 'remote body')],
  });
  const replaced = effect(effects, 'replace-document');
  assert.equal(replaced?.texts.filter((text) => text === 'Today').length, 1);
  assert.deepEqual((replaced?.texts ?? []).toSorted(), ['Today', 'local draft', 'remote body'].toSorted());
  assert.equal(replaced?.texts[0], 'Today');
  const sent = effect(effects, 'send');
  assert.equal(sent?.commit.baseVersion, 1);
  assert.deepEqual(sent?.commit.ops.map((op) => op.type), ['insert']);
  assert.equal(sync.pageId, 'page');
});

void test('手元のタイトルが大文字小文字だけ違うときは、先に作られたページのタイトルを残す', () => {
  const sync = newPageEngine('today');
  sync.bufferChanged(['today', 'local draft']);
  sync.flush();
  const effects = sync.ackConflict({
    id: 'page', version: 1, title: 'Today', lines: [line('title', 'Today'), line('remote', 'remote body')],
  });
  const replaced = effect(effects, 'replace-document');
  assert.equal(replaced?.texts[0], 'Today');
  assert.ok(!replaced?.texts.includes('today'));
  assert.ok(effect(effects, 'send')?.commit.ops.every((op) => op.type === 'insert'));
});

// 先にあるページに合わせる（#381）のは、開いたタイトルのページが先に作られたときだけ。新規ページの画面などで書いた
// タイトルが既にあるときは、打ちかけのタイトル（Java と打って止まり、Script と続ける途中など）で先にあるページに
// 乗り換えて、本文を書き込んだりリネームしたりしないよう、合わせずに保存を止める（#438 のレビュー）。
const existingPage = (title: string) => ({
  id: 'existing', version: 1, title, lines: [line('existing-title', title), line('existing-body', 'existing')],
});

void test('書いたタイトルのページが既にあると、そのページに合わせず、タイトルを変えるまで保存を止める', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['Java', 'body']);
  sync.flush();
  const effects = sync.ackConflict(existingPage('Java'));
  assert.equal(effect(effects, 'send'), undefined);
  // 回復記録から戻すときは、この文書で表示を作る。先にあるページの行を混ぜない。
  assert.deepEqual(effect(effects, 'replace-document')?.texts, ['Java', 'body']);
  assert.deepEqual(effect(effects, 'persist')?.record, {
    kind: 'unsaved-draft', confirmed: { version: 0, lines: [] }, title: '', texts: ['Java', 'body'], existingTitle: 'Java',
  });
  assert.equal(sync.status, 'dirty');
  assert.equal(sync.blockingTitle, 'exists');
  assert.equal(sync.pageId, undefined);
  assert.equal(effect(sync.flush(), 'send'), undefined);

  sync.bufferChanged(['JavaScript', 'body']);
  assert.equal(sync.blockingTitle, undefined);
  const sent = effect(sync.flush(), 'send');
  assert.equal(sent?.title, 'JavaScript');
  assert.equal(sent?.commit.baseVersion, 0);
  assert.equal(sent?.commit.pageId, undefined);
  assert.deepEqual(sent?.commit.ops.map((op) => op.type), ['insert', 'insert']);
});

void test('ページを作る保存の送信中にタイトル行を書き換えたら、既にあったページに書き込まず、書き換えたタイトルで作る', () => {
  for (const opened of ['', 'A']) {
    const sync = newPageEngine(opened);
    sync.bufferChanged(['A', 'body']);
    sync.flush();
    sync.bufferChanged(['D', 'draft']);
    const sent = effect(sync.ackConflict(existingPage('A')), 'send');
    assert.equal(sent?.title, 'D', opened);
    assert.equal(sent?.commit.baseVersion, 0, opened);
    assert.equal(sent?.commit.pageId, undefined, opened);
    assert.equal(sync.pageId, undefined, opened);
  }

  const reserved = newPageEngine('');
  reserved.bufferChanged(['A', 'body']);
  reserved.flush();
  reserved.bufferChanged(['new', 'draft']);
  assert.equal(effect(reserved.ackConflict(existingPage('A')), 'send'), undefined);
  assert.equal(reserved.blockingTitle, 'reserved');
});

// サーバが URL のタイトルを別のページに解く（#443 を直す前の %45 と E など）と、409 で返るページのタイトルは送ったタイトルと
// 違う。送ったタイトルで止めないと、同じ 409 へすぐ再送し続ける。
void test('送ったタイトルと違うタイトルのページとの 409 でも、同じタイトルへ送り続けない', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['%45', 'body']);
  assert.equal(effect(sync.flush(), 'send')?.title, '%45');
  assert.equal(effect(sync.ackConflict(existingPage('E')), 'send'), undefined);
  assert.equal(sync.blockingTitle, 'exists');
  assert.equal(sync.status, 'dirty');
});

// 先にあるページがほかのタブで消されたりリネームされたりすると、同じタイトルで作れるようになる。それは送るまで
// 分からないので、タイトル行をほかのタイトルにしたら、既にあると分かったタイトルを忘れ、戻したときにまた送る。
void test('タイトル行をほかのタイトルにしてから戻すと、既にあると分かったタイトルへもう一度送る', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['Java', 'body']);
  sync.flush();
  sync.ackConflict(existingPage('Java'));
  assert.equal(sync.blockingTitle, 'exists');

  sync.bufferChanged(['', 'body']);
  assert.equal(sync.blockingTitle, 'empty');
  sync.bufferChanged(['Java', 'body']);
  assert.equal(sync.blockingTitle, undefined);
  assert.equal(effect(sync.flush(), 'send')?.title, 'Java');
});

void test('409 を受ける前にタイトル行をほかのタイトルにしていたら、既にあると分かったタイトルを覚えない', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['Java', 'mine']);
  sync.flush();
  sync.bufferChanged(['', 'mine']);
  sync.ackConflict(existingPage('Java'));
  assert.equal(sync.blockingTitle, 'empty');

  sync.bufferChanged(['Java', 'mine']);
  assert.equal(sync.blockingTitle, undefined);
  assert.equal(effect(sync.flush(), 'send')?.title, 'Java');
});

void test('既にあるタイトルのために止めた回復記録を戻すと、止めた理由を出す', () => {
  const sync = new SyncEngine({
    snapshot: { version: 0, lines: [] },
    title: '',
    userId: 'self',
    isNew: false,
    unsavedDraft: {
      kind: 'unsaved-draft', confirmed: { version: 0, lines: [] }, title: '', texts: ['Java', 'body'], existingTitle: 'Java',
    },
    makeId: idGenerator(),
    now: () => 100,
  });
  assert.equal(sync.blockingTitle, 'exists');
  assert.equal(sync.status, 'dirty');
  assert.equal(parseEditorRecord(JSON.stringify({
    kind: 'unsaved-draft', confirmed: { version: 0, lines: [] }, title: '', texts: ['Java'], existingTitle: 1,
  })), null);
});

// 新規ページの画面（/:project/new、#436）はタイトルを持たずに始まる。ページを作る保存は、開いたときのタイトルではなく、
// その時点のタイトル行のタイトルへ送る。
void test('ページを作る保存は、その時点のタイトル行のタイトルへ送る', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['Today', 'body']);
  const effects = sync.flush();
  const sent = effect(effects, 'send');
  assert.equal(sent?.title, 'Today');
  assert.equal(sent?.commit.baseVersion, 0);
  const persisted = effect(effects, 'persist')?.record;
  assert.equal(persisted?.kind, undefined);
  assert.equal(persisted?.title, 'Today');
});

void test('ページの無いタイトルの画面で、最初の保存の前にタイトル行を書き換えたら、書き換えたタイトルで作る', () => {
  const sync = newPageEngine('Old');
  sync.bufferChanged(['Renamed', 'body']);
  assert.equal(effect(sync.flush(), 'send')?.title, 'Renamed');
});

void test('ページを作る前は、タイトル行が空の間は送らず、書いた本文を回復記録に残す', () => {
  for (const emptyTitle of ['', '  ']) {
    const sync = newPageEngine('');
    sync.bufferChanged([emptyTitle, 'body']);
    assert.equal(sync.blockingTitle, 'empty');
    const effects = sync.flush();
    assert.equal(effect(effects, 'send'), undefined);
    assert.equal(sync.status, 'dirty');
    assert.deepEqual(effect(effects, 'persist')?.record, {
      kind: 'unsaved-draft', confirmed: { version: 0, lines: [] }, title: '', texts: [emptyTitle, 'body'],
    });

    sync.bufferChanged(['Title', 'body']);
    assert.equal(sync.blockingTitle, undefined);
    assert.equal(effect(sync.flush(), 'send')?.title, 'Title');
  }
});

void test('ページを作る前に、何も書いていない空のタイトル行だけなら、送らず回復記録も残さない', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['x']);
  sync.bufferChanged(['']);
  assert.deepEqual(sync.flush(), []);
  assert.equal(sync.blockingTitle, 'empty');
});

void test('タイトル行が new の間は、ページを作る保存を送らない', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['New', 'body']);
  assert.equal(sync.blockingTitle, 'reserved');
  const effects = sync.flush();
  assert.equal(effect(effects, 'send'), undefined);
  assert.equal(effect(effects, 'persist')?.record?.kind, 'unsaved-draft');
});

void test('既存ページのタイトル行を new に書き換えている間は送らず、書き換えをやめたら送る', () => {
  const sync = engine([line('title', 'Old'), line('body', 'body')]);
  sync.bufferChanged(['new', 'body']);
  assert.equal(sync.blockingTitle, 'reserved');
  assert.equal(effect(sync.flush(), 'send'), undefined);
  assert.equal(sync.status, 'dirty');

  sync.bufferChanged(['news', 'body']);
  assert.equal(sync.blockingTitle, undefined);
  assert.equal(effect(sync.flush(), 'send')?.commit.ops[0]?.type, 'update');
});

void test('送信中にタイトル行を new に書き換えたら、成功応答の後も続きを送らない', () => {
  const sync = engine([line('title', 'Old'), line('body', 'body')]);
  sync.bufferChanged(['Old', 'changed']);
  sync.flush();
  sync.bufferChanged(['new', 'changed']);
  const effects = sync.ackSuccess(2);
  assert.equal(effect(effects, 'send'), undefined);
  assert.equal(sync.status, 'dirty');
  assert.equal(sync.blockingTitle, 'reserved');
});

// 競合の自動再送と手動の解決も、flush と同じく予約のタイトルを送らない（#438 のレビュー）。
void test('競合をリベースした結果のタイトル行が予約のタイトルなら、再送せずに止める', () => {
  const sync = engine([line('title', 'Old'), line('body', 'body')]);
  sync.bufferChanged(['Old', 'changed']);
  sync.flush();
  sync.bufferChanged(['new', 'changed']);
  const effects = sync.ackConflict({
    id: 'page', version: 2, title: 'Old', lines: [line('title', 'Old'), line('body', 'body'), line('remote', 'remote', 2)],
  });
  assert.equal(effect(effects, 'send'), undefined);
  assert.deepEqual(effect(effects, 'replace-document')?.texts, ['new', 'changed', 'remote']);
  assert.equal(effect(effects, 'persist')?.record?.kind, 'unsaved-draft');
  assert.equal(sync.status, 'dirty');
  assert.equal(sync.blockingTitle, 'reserved');

  sync.bufferChanged(['News', 'changed', 'remote']);
  const sent = effect(sync.flush(), 'send');
  assert.equal(sent?.commit.baseVersion, 2);
});

void test('競合を解決するときにタイトル行が予約のタイトルなら、送らずに止める', () => {
  const sync = engine([line('title', 'Old'), line('body', 'body')]);
  sync.bufferChanged(['Old', 'mine']);
  sync.flush();
  sync.ackConflict({ id: 'page', version: 2, title: 'Old', lines: [line('title', 'Old'), line('body', 'theirs', 2)] });
  assert.equal(sync.status, 'conflict');
  sync.bufferChanged(['..', 'mine']);
  const effects = sync.resolveConflict();
  assert.equal(effect(effects, 'send'), undefined);
  assert.equal(effect(effects, 'persist')?.record?.kind, 'unsaved-draft');
  assert.equal(sync.status, 'dirty');
  assert.equal(sync.blockingTitle, 'reserved');

  sync.bufferChanged(['Dots', 'mine']);
  assert.equal(effect(sync.flush(), 'send')?.commit.baseVersion, 2);
});

void test('タイトル行が空のまま残した回復記録を戻すと、タイトルを書いたときにそのタイトルで作る', () => {
  const sync = new SyncEngine({
    snapshot: { version: 0, lines: [] },
    title: '',
    userId: 'self',
    isNew: false,
    unsavedDraft: { kind: 'unsaved-draft', confirmed: { version: 0, lines: [] }, title: '', texts: ['', 'body'] },
    makeId: idGenerator(),
    now: () => 100,
  });
  assert.equal(sync.blockingTitle, 'empty');
  // 止めた理由がタイトル行にあるので、エラーではなく未保存として戻す。状態の欄に理由を出すため（#438）。
  assert.equal(sync.status, 'dirty');
  assert.deepEqual(sync.flush(), []);
  sync.bufferChanged(['Restored', 'body']);
  assert.equal(effect(sync.flush(), 'send')?.title, 'Restored');
});

// URL のパスの . と .. はブラウザが畳むので、そのタイトルへ送ると別の path へ届き、再送が止まらなくなる（#438）。
void test('タイトル行が . か .. の間は、ページを作る保存も既存ページの保存も送らない', () => {
  for (const title of ['.', '..']) {
    const created = newPageEngine('');
    created.bufferChanged([title, 'body']);
    assert.equal(created.blockingTitle, 'reserved', title);
    assert.equal(effect(created.flush(), 'send'), undefined, title);

    const existing = engine([line('title', 'Old'), line('body', 'body')]);
    existing.bufferChanged([title, 'body']);
    assert.equal(existing.blockingTitle, 'reserved', title);
    assert.equal(effect(existing.flush(), 'send'), undefined, title);
  }
});

void test('長すぎるタイトルの間は送らず、上限までのタイトルにすると送る（#458）', () => {
  const longest = 'あ'.repeat(MAX_TITLE_LENGTH);
  for (const sync of [newPageEngine(''), engine([line('title', 'Old'), line('body', 'body')])]) {
    sync.bufferChanged([`${longest}い`, 'body']);
    assert.equal(sync.blockingTitle, 'too-long');
    assert.equal(effect(sync.flush(), 'send'), undefined);
    sync.bufferChanged([longest, 'body']);
    assert.equal(sync.blockingTitle, undefined);
    assert.notEqual(effect(sync.flush(), 'send'), undefined);
  }
});

void test('適用されていない失敗なら、送信中に書き換えた内容を新しいコミットで送る（#458）', () => {
  const sync = newPageEngine('');
  sync.bufferChanged(['First', 'body']);
  const first = effect(sync.flush(), 'send');
  sync.bufferChanged(['Fixed', 'body']);

  const effects = sync.ackBad({ neverApplied: true });

  assert.equal(sync.status, 'dirty');
  assert.notEqual(effect(effects, 'schedule'), undefined);
  assert.deepEqual(effect(effects, 'persist')?.record?.kind, 'unsaved-draft');
  const second = effect(sync.flush(), 'send');
  assert.equal(second?.title, 'Fixed');
  assert.notEqual(second?.commit.commitId, first?.commit.commitId);

  // 書き換えていなければ、同じ内容を送り直さない。
  sync.ackBad({ neverApplied: true });
  assert.equal(sync.status, 'error');
  assert.deepEqual(sync.flush(), []);
});

void test('適用されたかもしれないコミットが失敗したら、行の二重の挿入を避けて、自動では作り直さない（#458）', () => {
  const sync = engine([line('title', 'T')]);
  sync.bufferChanged(['T', 'one']);
  assert.notEqual(effect(sync.flush(), 'send'), undefined);
  sync.ackFailure();
  sync.bufferChanged(['T', 'one', 'two']);

  const effects = sync.ackBad();

  assert.equal(effect(effects, 'schedule'), undefined);
  assert.equal(sync.status, 'error');
  assert.deepEqual(sync.flush(), []);
  const record = effect(effects, 'persist')?.record;
  assert.deepEqual(record?.kind === 'unsaved-draft' ? record.texts : undefined, ['T', 'one', 'two']);
});

void test('上限より前からある長いタイトルのページは、タイトルを変えない編集を止めない', () => {
  const title = 'あ'.repeat(MAX_TITLE_LENGTH + 1);
  const sync = engine([line('title', title), line('body', 'body')]);
  sync.bufferChanged([title, 'edited']);
  assert.equal(sync.blockingTitle, undefined);
  assert.equal(effect(sync.flush(), 'send')?.commit.ops.length, 1);
});

void test('予約より前からある new のページは、大文字小文字の書き換えは送り、ほかの予約のタイトルへの書き換えは送らない', () => {
  const sync = engine([line('title', 'new'), line('body', 'body')]);
  sync.bufferChanged(['New', 'body']);
  assert.equal(sync.blockingTitle, undefined);
  assert.equal(effect(sync.flush(), 'send')?.commit.ops[0]?.type, 'update');

  const other = engine([line('title', 'new'), line('body', 'body')]);
  other.bufferChanged(['.', 'body']);
  assert.equal(other.blockingTitle, 'reserved');
  assert.equal(effect(other.flush(), 'send'), undefined);
});

void test('送信中の追加編集は成功応答後に新 snapshot 基準の第2コミットになる', () => {
  const sync = engine([line('title', 'Title'), line('body', 'body')]);
  sync.bufferChanged(['Title', 'first']);
  sync.flush();

  const buffered = sync.bufferChanged(['Title', 'second']);
  assert.deepEqual(buffered, [{ type: 'schedule' }]);
  const bufferedRecord = effect(sync.flush(), 'persist')?.record;
  assert.equal(bufferedRecord?.kind, undefined);
  if (bufferedRecord === null || bufferedRecord === undefined || bufferedRecord.kind !== undefined) {
    throw new Error('pending record missing');
  }
  assert.deepEqual(bufferedRecord.draftTexts, ['Title', 'second']);
  const effects = sync.ackSuccess(2);
  const send = effect(effects, 'send');

  assert.deepEqual(send?.commit.ops, [{ type: 'update', id: 'body', text: 'second' }]);
  assert.equal(send?.commit.baseVersion, 2);
  assert.equal(sync.status, 'saving');
});

void test('送信中の追加編集を pending から復元して第2コミットにできる', () => {
  const base = [line('title', 'Title'), line('body', 'body')];
  const first = engine(base);
  first.bufferChanged(['Title', 'first']);
  first.flush();
  assert.deepEqual(first.bufferChanged(['Title', 'second']), [{ type: 'schedule' }]);
  const record = effect(first.flush(), 'persist')?.record;
  assert.ok(record !== null && record !== undefined && record.kind === undefined);
  if (record === null || record === undefined || record.kind !== undefined) throw new Error('pending record missing');

  const restored = new SyncEngine({
    snapshot: { version: record.baseVersion, lines: record.baseLines },
    title: record.title,
    userId: 'self',
    isNew: false,
    pending: record,
    makeId: idGenerator(),
    now: () => 100,
  });
  const second = effect(restored.ackSuccess(2), 'send');

  assert.equal(second?.commit.baseVersion, 2);
  assert.deepEqual(second?.commit.ops, [{ type: 'update', id: 'body', text: 'second' }]);
});

void test('inflight 中の flush は第2リクエストを送らない', () => {
  const sync = engine([line('title', 'Title'), line('body', 'body')]);
  sync.bufferChanged(['Title', 'changed']);
  sync.flush();

  assert.deepEqual(sync.flush(), []);
});

void test('409 の3-way rebase は他者の変更を残して自分の変更だけを再送する', () => {
  const base = [line('title', 'Title'), line('mine', 'mine before'), line('theirs', 'theirs before')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'mine changed', 'theirs before']);
  const firstCommitId = effect(sync.flush(), 'send')?.commit.commitId;
  const latest = [base[0]!, base[1]!, line('theirs', 'theirs changed', 2)];

  const effects = sync.ackConflict({ version: 2, title: 'Title', lines: latest });
  const send = effect(effects, 'send');
  const replacement = effect(effects, 'replace-document');

  assert.deepEqual(replacement?.texts, ['Title', 'mine changed', 'theirs changed']);
  assert.notEqual(replacement?.changes, undefined);
  assert.equal(replacement?.excludeFromUndoHistory, true);
  assert.notEqual(send?.commit.commitId, firstCommitId);
  assert.equal(send?.commit.baseVersion, 2);
  assert.deepEqual(send?.commit.ops, [{ type: 'update', id: 'mine', text: 'mine changed' }]);
  const merged = applyOps(latest, send?.commit.ops ?? [], { userId: 'self', now: 100, version: 3 });
  assert.deepEqual(merged.map(({ text }) => text), ['Title', 'mine changed', 'theirs changed']);
});

void test('409 の最新版で行 ID が並べ替わっても移動行のカーソルを同じ列へ写す', () => {
  const base = [
    line('title', 'Title'),
    line('a', 'A'),
    line('b', 'B'),
    line('c', 'Ccc'),
    line('d', 'D'),
  ];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'A local', 'B', 'Ccc', 'D']);
  sync.flush();
  const latest = [base[0]!, base[3]!, base[1]!, base[2]!, base[4]!];

  const replacement = effect(sync.ackConflict({ version: 2, title: 'Title', lines: latest }), 'replace-document');
  assert.notEqual(replacement?.changes, undefined);
  assert.notEqual(replacement?.selectionLines, undefined);
  if (replacement?.changes === undefined || replacement.selectionLines === undefined) {
    throw new Error('replacement mapping is missing');
  }
  const before = replacement.selectionLines.before;
  const after = replacement.selectionLines.after;
  const state = EditorState.create({
    doc: documentText(before),
    selection: EditorSelection.cursor(linePosition(before, 'c', 1)),
  });
  const changes = ChangeSet.of(replacement.changes, state.doc.length);
  const updated = state.update({
    changes,
    selection: mapSelectionByLineId(before, after, state.selection, changes),
  }).state;

  assert.equal(updated.doc.toString(), documentText(after));
  assert.equal(updated.selection.main.head, linePosition(after, 'c', 1));
});

void test('競合草稿は表示直後と解消中の編集後に永続化できる', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();

  const conflicted = sync.ackConflict({
    version: 2,
    title: 'Title',
    lines: [base[0]!, line('body', 'latest', 2)],
  });
  const firstDraft = effect(conflicted, 'persist')?.record;
  assert.equal(firstDraft?.kind, 'conflict-draft');
  assert.deepEqual(firstDraft?.texts, ['Title', 'local']);

  const edited = sync.bufferChanged(['Title', 'edited during conflict']);
  assert.deepEqual(edited, [{ type: 'schedule' }]);
  const editedDraft = effect(sync.flush(), 'persist')?.record;
  assert.equal(editedDraft?.kind, 'conflict-draft');
  assert.deepEqual(editedDraft?.texts, ['Title', 'edited during conflict']);
});

void test('競合草稿を復元すると自動送信せず解消待ちを再開する', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const latest = [base[0]!, line('body', 'latest', 2)];
  const first = engine(base);
  first.bufferChanged(['Title', 'local']);
  first.flush();
  const record = effect(first.ackConflict({ version: 2, title: 'Title', lines: latest }), 'persist')?.record;
  assert.equal(record?.kind, 'conflict-draft');
  if (record?.kind !== 'conflict-draft') throw new Error('conflict draft missing');

  const restored = new SyncEngine({
    snapshot: record.latest,
    title: record.title,
    userId: 'self',
    isNew: false,
    conflictDraft: { ...record, texts: ['Title', 'edited during conflict'] },
    makeId: idGenerator(),
    now: () => 100,
  });

  assert.equal(restored.status, 'conflict');
  assert.deepEqual(restored.restoredEffects(), [
    { type: 'replace-document', texts: ['Title', 'edited during conflict'] },
    { type: 'present-conflict', conflicts: record.conflicts },
  ]);
  assert.equal(effect(restored.flush(), 'send'), undefined);
});

void test('同一行の異なる更新は自動再送せず、手元の内容を競合解消まで保持する', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();

  const effects = sync.ackConflict({
    version: 2,
    title: 'Title',
    lines: [base[0]!, line('body', 'latest', 2)],
  });
  const conflict = effect(effects, 'present-conflict');

  assert.equal(effect(effects, 'send'), undefined);
  assert.equal(sync.status, 'conflict');
  assert.deepEqual(effect(effects, 'replace-document')?.texts, ['Title', 'local']);
  assert.equal(effect(effects, 'replace-document')?.excludeFromUndoHistory, true);
  assert.deepEqual(conflict?.conflicts, [{
    lineId: 'body',
    base: { kind: 'present', text: 'base' },
    local: { kind: 'present', text: 'local' },
    latest: { kind: 'present', text: 'latest' },
  }]);
  assert.equal(effect(sync.flush(), 'persist')?.record?.kind, 'conflict-draft');
});

void test('同じ本文が連続していても編集した行 ID の競合を検出する', () => {
  const base = [line('title', 'Title'), line('first', 'same'), line('second', 'same')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local', 'same']);
  sync.flush();

  const effects = sync.ackConflict({
    version: 2,
    title: 'Title',
    lines: [base[0]!, line('first', 'remote', 2), base[2]!],
  });

  assert.equal(effect(effects, 'send'), undefined);
  assert.deepEqual(effect(effects, 'present-conflict')?.conflicts.map(({ lineId }) => lineId), ['first']);
});

void test('同文2行の片方を削除した曖昧な差分もサーバ上の最新版で更新されていれば競合にする', () => {
  const base = [line('first', 'same'), line('second', 'same')];
  const sync = engine(base, 'same');
  sync.bufferChanged(['same']);
  sync.flush();

  const effects = sync.ackConflict({
    version: 2,
    title: 'remote',
    lines: [line('first', 'remote', 2), base[1]!],
  });

  assert.equal(effect(effects, 'send'), undefined);
  assert.deepEqual(effect(effects, 'present-conflict')?.conflicts.map(({ lineId }) => lineId), ['first']);
});

void test('競合中の編集は自動保存せず、明示的な解消後に最新版へ送る', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, line('body', 'latest', 2)] });

  assert.deepEqual(sync.bufferChanged(['Title', 'resolved']), [{ type: 'schedule' }]);
  assert.equal(effect(sync.flush(), 'persist')?.record?.kind, 'conflict-draft');

  const resolved = sync.resolveConflict();
  const send = effect(resolved, 'send');
  assert.equal(send?.commit.baseVersion, 2);
  assert.deepEqual(send?.commit.ops, [{ type: 'update', id: 'body', text: 'resolved' }]);
  assert.equal(sync.status, 'saving');
});

void test('競合解消コミットが拒否された場合は草稿を残して解消待ちへ戻る', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, line('body', 'latest', 2)] });
  sync.bufferChanged(['Title', 'resolved']);
  sync.resolveConflict();

  const effects = sync.ackBad();

  assert.equal(sync.status, 'conflict');
  assert.deepEqual(effect(effects, 'replace-document')?.texts, ['Title', 'resolved']);
  assert.equal(effect(effects, 'present-conflict')?.conflicts[0]?.lineId, 'body');
  const record = effect(effects, 'persist')?.record;
  assert.equal(record?.kind, 'conflict-draft');
  if (record?.kind !== 'conflict-draft') throw new Error('conflict draft missing');
  assert.deepEqual(record.texts, ['Title', 'resolved']);
  assert.equal(effect(sync.resolveConflict(), 'send')?.commit.baseVersion, 2);
});

void test('競合解消の送信中 record を復元した後も拒否時に解消待ちへ戻る', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const first = engine(base);
  first.bufferChanged(['Title', 'local']);
  first.flush();
  first.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, line('body', 'latest', 2)] });
  const record = effect(first.resolveConflict(), 'persist')?.record;
  assert.equal(record?.kind, undefined);
  if (record === null || record === undefined || record.kind !== undefined) throw new Error('pending record missing');
  assert.notEqual(record.conflictContext, undefined);

  const restored = new SyncEngine({
    snapshot: { version: record.baseVersion, lines: record.baseLines },
    title: record.title,
    userId: 'self',
    isNew: false,
    pending: record,
    makeId: idGenerator(),
    now: () => 100,
  });

  assert.equal(restored.ackBad().some((candidate) => candidate.type === 'present-conflict'), true);
  assert.equal(restored.status, 'conflict');
});

void test('競合解消の送信中に加えた編集の第2コミットが拒否されても草稿を残す', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, line('body', 'latest', 2)] });
  sync.bufferChanged(['Title', 'resolved']);
  sync.resolveConflict();
  sync.bufferChanged(['Title', 'edited while resolving']);

  const second = sync.ackSuccess(3);
  assert.equal(effect(second, 'send')?.commit.baseVersion, 3);
  const rejected = sync.ackBad();

  assert.equal(sync.status, 'error');
  const record = effect(rejected, 'persist')?.record;
  assert.equal(record?.kind, 'unsaved-draft');
  if (record?.kind !== 'unsaved-draft') throw new Error('unsaved draft missing');
  assert.deepEqual(record.texts, ['Title', 'edited while resolving']);
});

void test('競合解消でサーバ上の内容を選んだ場合は再送せず pending を消す', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const latest = [base[0]!, line('body', 'latest', 2)];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'Title', lines: latest });

  sync.bufferChanged(['Title', 'latest']);

  assert.deepEqual(sync.resolveConflict(), [{ type: 'persist', record: null }]);
  assert.equal(sync.status, 'saved');
});

void test('手元の削除とサーバ上の最新版の更新の競合で最新版を選ぶと元の行 ID とメタデータを保つ', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const latestBody = line('body', 'latest', 2, 'other');
  const sync = engine(base);
  sync.bufferChanged(['Title']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, latestBody] });

  sync.bufferChanged(['Title', 'latest']);

  assert.deepEqual(sync.resolveConflict(), [{ type: 'persist', record: null }]);
  assert.deepEqual(sync.confirmedLines, [base[0]!, latestBody]);
});

void test('同じ本文が並んでいても手元の削除と最新版の更新で最新版を選べば行を落とさない', () => {
  const base = [line('removed', 'old'), line('keep', 'same')];
  const latest = [line('removed', 'same', 2), base[1]!];
  const sync = engine(base, 'old');
  sync.bufferChanged(['same']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'same', lines: latest });

  sync.bufferChanged(['same', 'same']);

  assert.deepEqual(sync.resolveConflict(), [{ type: 'persist', record: null }]);
  assert.deepEqual(sync.confirmedLines, latest);
});

void test('同じ本文が並ぶ update 競合を基準値で解消しても既存 ID を保つ', () => {
  const base = [line('first', 'same'), line('second', 'same')];
  const sync = engine(base, 'same');
  sync.bufferChanged(['local', 'same']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'remote', lines: [line('first', 'remote', 2), base[1]!] });

  sync.bufferChanged(['same', 'same']);
  const send = effect(sync.resolveConflict(), 'send');

  assert.deepEqual(send?.commit.ops, [{ type: 'update', id: 'first', text: 'same' }]);
});

void test('競合解消で削除と追加の行数が同じでも残した行の ID を付け替えない', () => {
  const base = [line('first', 'base'), line('keep', 'keep')];
  const sync = engine(base, 'base');
  sync.bufferChanged(['local', 'keep']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'remote', lines: [line('first', 'remote', 2), base[1]!] });

  sync.bufferChanged(['keep', 'new']);
  const send = effect(sync.resolveConflict(), 'send');

  assert.deepEqual(send?.commit.ops[0], { type: 'delete', id: 'first' });
  const insert = send?.commit.ops[1];
  assert.equal(insert?.type, 'insert');
  if (insert?.type !== 'insert') throw new Error('insert op missing');
  assert.equal(insert.after, 'keep');
  assert.equal(insert.text, 'new');
});

void test('競合解消で行を並べ替えても送信後の本文がエディタ内容と一致する', () => {
  const base = [line('a', 'x'), line('b', 'y')];
  const latest = [base[0]!, line('b', 'z', 2)];
  const sync = engine(base, 'x');
  sync.bufferChanged(['x']);
  sync.flush();
  sync.ackConflict({ version: 2, title: 'x', lines: latest });

  sync.bufferChanged(['z', 'x']);
  const send = effect(sync.resolveConflict(), 'send');
  const resolved = applyOps(latest, send?.commit.ops ?? [], { userId: 'self', now: 100, version: 3 });

  assert.deepEqual(resolved.map(({ text }) => text), ['z', 'x']);
});

void test('競合解消コミットの自動リベース再送が拒否されたら未保存草稿として残す', () => {
  const base = [line('title', 'Title'), line('body', 'base'), line('other', 'before')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local', 'before']);
  sync.flush();
  sync.ackConflict({
    version: 2,
    title: 'Title',
    lines: [base[0]!, line('body', 'remote', 2), base[2]!],
  });
  sync.resolveConflict();

  const rebased = sync.ackConflict({
    version: 3,
    title: 'Title',
    lines: [base[0]!, line('body', 'remote', 2), line('other', 'changed', 3)],
  });
  assert.notEqual(effect(rebased, 'send'), undefined);

  const rejected = sync.ackBad();
  assert.equal(rejected.some((candidate) => candidate.type === 'present-conflict'), false);
  const record = effect(rejected, 'persist')?.record;
  assert.equal(record?.kind, 'unsaved-draft');
  if (record?.kind !== 'unsaved-draft') throw new Error('unsaved draft missing');
  assert.deepEqual(record.texts, ['Title', 'local', 'changed']);
  assert.equal(sync.status, 'error');
});

void test('サーバ上の最新版の削除と手元の更新の競合を手元側で解消すると元の行 ID で再送する', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local']);
  sync.flush();

  const conflicts = sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!] });
  assert.deepEqual(effect(conflicts, 'replace-document')?.texts, ['Title', 'local']);

  const send = effect(sync.resolveConflict(), 'send');
  assert.deepEqual(send?.commit.ops, [{ type: 'insert', id: 'body', after: 'title', text: 'local' }]);
});

void test('409 で挿入アンカーが消えてもローカルの挿入内容を再送する', () => {
  const base = [line('title', 'Title'), line('anchor', 'anchor'), line('tail', 'tail')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'anchor', 'inserted', 'tail']);
  const first = effect(sync.flush(), 'send');
  const firstInsertId = first?.commit.ops.find((op) => op.type === 'insert')?.id;
  const latest = [base[0]!, base[2]!];

  const send = effect(sync.ackConflict({ version: 2, title: 'Title', lines: latest }), 'send');
  const insert = send?.commit.ops.find((op) => op.type === 'insert');

  assert.equal(insert?.text, 'inserted');
  assert.equal(insert?.id, firstInsertId);
  const merged = applyOps(latest, send?.commit.ops ?? [], { userId: 'self', now: 100, version: 3 });
  assert.ok(merged.some(({ text }) => text === 'inserted'));
});

void test('競合画面で手元の挿入行を編集しても初回送信時の行 ID を保つ', () => {
  const base = [line('title', 'Title'), line('body', 'base')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'local', 'inserted']);
  const first = effect(sync.flush(), 'send');
  const firstInsertId = first?.commit.ops.find((op) => op.type === 'insert')?.id;
  sync.ackConflict({ version: 2, title: 'Title', lines: [base[0]!, line('body', 'remote', 2)] });

  sync.bufferChanged(['Title', 'local', 'edited insert']);
  const resolved = effect(sync.resolveConflict(), 'send');
  const resolvedInsert = resolved?.commit.ops.find((op) => op.type === 'insert');

  assert.equal(resolvedInsert?.id, firstInsertId);
  assert.equal(resolvedInsert?.text, 'edited insert');
});

void test('競合解消 ops の適用結果は並べ替えや増減を含むエディタ本文と一致する', () => {
  const base = [line('title', 'Title'), line('body', 'base'), line('tail', 'tail')];
  const latest = [base[0]!, line('body', 'remote', 2), base[2]!];
  const cases = [
    ['Title', 'resolved', 'edited insert', 'tail'],
    ['tail', 'Title', 'resolved'],
    ['Title', 'remote', 'tail'],
  ];
  for (const resolvedTexts of cases) {
    const sync = engine(base);
    sync.bufferChanged(['Title', 'local', 'inserted', 'tail']);
    sync.flush();
    sync.ackConflict({ version: 2, title: 'Title', lines: latest });
    sync.bufferChanged(resolvedTexts);

    const effects = sync.resolveConflict();
    const send = effect(effects, 'send');
    const actual = send === undefined
      ? sync.confirmedLines
      : applyOps(latest, send.commit.ops, { userId: 'self', now: 100, version: 3 });
    assert.deepEqual(actual.map(({ text }) => text), resolvedTexts);
  }
});

void test('ackFailure 後の flush は同じ commitId と内容で再送する', () => {
  const sync = engine([line('title', 'Title'), line('body', 'body')]);
  sync.bufferChanged(['Title', 'changed']);
  const first = effect(sync.flush(), 'send');

  assert.deepEqual(sync.ackFailure(), [{ type: 'schedule' }]);
  assert.equal(sync.status, 'error');
  const retry = effect(sync.flush(), 'send');
  assert.deepEqual(retry, first);
  assert.equal(sync.status, 'saving');
});

void test('ackBad は拒否されたコミットを再送せず、次の編集を新しいコミットにする', () => {
  const sync = engine([line('title', 'Title'), line('body', 'body')]);
  sync.bufferChanged(['Title', 'rejected']);
  const rejected = effect(sync.flush(), 'send');

  const failed = sync.ackBad();
  assert.equal(effect(failed, 'persist')?.record?.kind, 'unsaved-draft');
  assert.deepEqual(effect(failed, 'replace-document')?.texts, ['Title', 'rejected']);
  assert.equal(sync.status, 'error');
  assert.deepEqual(sync.flush(), []);

  assert.deepEqual(sync.bufferChanged(['Title', 'corrected']), [{ type: 'schedule' }]);
  const retried = effect(sync.flush(), 'send');
  assert.notEqual(retried?.commit.commitId, rejected?.commit.commitId);
  assert.deepEqual(retried?.commit.ops, [{ type: 'update', id: 'body', text: 'corrected' }]);
  assert.equal(sync.status, 'saving');
});

void test('ackBad の後に本文を確認済みの内容へ戻すと、saved にして回復記録を消す', () => {
  const sync = engine([line('title', 'Home'), line('body', 'initial')]);
  sync.bufferChanged(['Home', 'rejected']);
  sync.flush();
  assert.equal(effect(sync.ackBad(), 'persist')?.record?.kind, 'unsaved-draft');

  sync.bufferChanged(['Home', 'initial']);

  assert.deepEqual(sync.flush(), [{ type: 'persist', record: null }]);
  assert.equal(sync.status, 'saved');
  // 消した後は、差分の無い flush のたびに消し直さない。
  assert.deepEqual(sync.flush(), []);
});

void test('unsaved-draft から復元した後に本文を確認済みの内容へ戻すと、回復記録を消す', () => {
  const confirmed = { version: 1, lines: [line('title', 'Home'), line('body', 'initial')] };
  const sync = new SyncEngine({
    snapshot: confirmed,
    title: 'Home',
    userId: 'self',
    isNew: false,
    unsavedDraft: { kind: 'unsaved-draft', confirmed, title: 'Home', texts: ['Home', 'rejected'] },
    makeId: idGenerator(),
    now: () => 100,
  });
  assert.equal(sync.status, 'error');

  sync.bufferChanged(['Home', 'initial']);

  assert.deepEqual(sync.flush(), [{ type: 'persist', record: null }]);
  assert.equal(sync.status, 'saved');
});

// 編集、flush、送信への応答（成功・通信の失敗・拒否）を擬似乱数で並べ、どの操作の後でも「saved なら、この編集画面の
// 回復記録は無い」が成り立つかを確かめる（#429）。persist effect は 1 つの保存域へ反映し、応答は送信が出ているときだけ
// 返す。version 不一致の応答（ackConflict）とリベース、競合は含めていない。
void test('プロパティ: saved のときは回復記録が残っていない', () => {
  const rnd = lcg(429);
  const variants = [['Title', 'body'], ['Title', 'edited'], ['Title', 'body', 'added']];
  for (let round = 0; round < 100; round++) {
    const sync = engine([line('title', 'Title'), line('body', 'body')]);
    let stored: EditorRecord | null = null;
    let sending = false;
    let version = 1;
    const steps: string[] = [];
    const run = (name: string, effects: SyncEffect[]) => {
      steps.push(name);
      for (const candidate of effects) {
        if (candidate.type === 'persist') stored = candidate.record;
        if (candidate.type === 'send') sending = true;
      }
    };
    for (let step = 0; step < 20; step++) {
      const action = Math.floor(rnd() * 3);
      if (action === 0) {
        const index = Math.floor(rnd() * variants.length);
        run(`edit ${index}`, sync.bufferChanged(variants[index]!));
      } else if (action === 1 || !sending) {
        run('flush', sync.flush());
      } else {
        sending = false;
        const response = Math.floor(rnd() * 3);
        if (response === 0) {
          version += 1;
          run('ackSuccess', sync.ackSuccess(version));
        } else if (response === 1) {
          run('ackFailure', sync.ackFailure());
        } else {
          run('ackBad', sync.ackBad());
        }
      }
      if (sync.status === 'saved') assert.equal(stored, null, `round ${round}: ${steps.join(' → ')}`);
    }
  }
});

void test('flush は PendingRecord を永続化し、JSON 往復と不正入力を扱う', () => {
  const base = [line('title', 'Title'), line('body', 'body')];
  const sync = engine(base);
  sync.bufferChanged(['Title', 'changed']);
  const effects = sync.flush();
  const send = effect(effects, 'send');
  const record = effect(effects, 'persist')?.record;

  assert.deepEqual(record, {
    commitId: send?.commit.commitId,
    baseVersion: 1,
    ops: [{ type: 'update', id: 'body', text: 'changed' }],
    baseLines: base,
    title: 'Title',
  });
  assert.deepEqual(parseEditorRecord(serializeEditorRecord(record)), record);
  assert.equal(parseEditorRecord('{broken'), null);
  assert.equal(parseEditorRecord(JSON.stringify({ ...record, ops: [{ type: 'wat' }] })), null);
});

void test('新規ページは編集イベント前に送らず、初回は version 0 のタイトル insert', () => {
  const sync = new SyncEngine({
    snapshot: { version: 0, lines: [] },
    title: 'New page',
    userId: 'self',
    isNew: true,
    makeId: idGenerator(),
    now: () => 100,
  });

  assert.deepEqual(sync.flush(), []);
  sync.bufferChanged(['New page']);
  const send = effect(sync.flush(), 'send');
  assert.equal(send?.commit.baseVersion, 0);
  assert.deepEqual(send?.commit.ops[0], {
    type: 'insert',
    id: 'new-0',
    after: '_head',
    text: 'New page',
  });
});

void test('新規ページの作成応答で得た pageId を次の送信に使う', () => {
  const sync = new SyncEngine({
    snapshot: { version: 0, lines: [] },
    title: 'New page',
    userId: 'self',
    isNew: true,
    makeId: idGenerator(),
    now: () => 100,
  });
  sync.bufferChanged(['New page']);
  sync.flush();
  sync.bufferChanged(['New page', 'body']);

  const next = effect(sync.ackSuccess(1, 'page-1'), 'send');

  assert.equal(next?.commit.pageId, 'page-1');
});

void test('タイトル確定後は currentTitle と次の送信先 title が更新される', () => {
  const sync = engine([line('title', 'Old title'), line('body', 'body')], 'Old title');
  sync.bufferChanged(['New title', 'body']);
  sync.flush();
  sync.bufferChanged(['New title', 'changed after rename']);

  const effects = sync.ackSuccess(2);
  assert.equal(sync.currentTitle, 'New title');
  assert.equal(effect(effects, 'send')?.title, 'New title');
});

void test('既存ページの送信にはタイトル変更後も同じ pageId を含める', () => {
  const base = [line('title', 'Old title'), line('body', 'body')];
  const sync = new SyncEngine({
    snapshot: { version: 1, lines: base },
    title: 'Old title',
    pageId: 'page-1',
    userId: 'self',
    isNew: false,
    makeId: idGenerator(),
    now: () => 100,
  });
  sync.bufferChanged(['Local title', 'body']);
  const first = effect(sync.flush(), 'send');
  assert.equal(first?.commit.pageId, 'page-1');

  const rebased = sync.ackConflict({
    id: 'page-1',
    version: 2,
    title: 'Remote title',
    lines: [line('title', 'Remote title', 2), base[1]!],
  });
  assert.equal(effect(rebased, 'persist')?.record?.pageId, 'page-1');
});

void test('lineMeta は keep の元メタと行 ID を保ち、追加行には自己メタと最大 version を使う', () => {
  const confirmed = [line('a', 'keep', 3, 'other'), line('b', 'remove', 4, 'other-2')];

  // 追加行はまだサーバに無いので、行へのリンクに使う ID が無い。
  assert.deepEqual(lineMeta(confirmed, ['keep', 'added'], { userId: 'self', now: 999 }), [
    { id: 'a', updated: 20, userId: 'other', updatedVersion: 3 },
    { id: undefined, updated: 999, userId: 'self', updatedVersion: Number.MAX_SAFE_INTEGER },
  ]);
});

void test('pending 復元: ackFailure 後の flush が元の commitId と ops をそのまま再送する', () => {
  const base = [line('title', 'Title'), line('body', 'old')];
  const record = {
    commitId: 'pending-commit',
    baseVersion: 1,
    ops: [{ type: 'update' as const, id: 'body', text: 'new' }],
    baseLines: base,
    title: 'Title',
  };
  const sync = new SyncEngine({
    snapshot: { version: 1, lines: base },
    title: 'Title',
    userId: 'self',
    isNew: false,
    pending: record,
    makeId: idGenerator(),
    now: () => 100,
  });

  assert.equal(sync.status, 'saving');
  assert.deepEqual(sync.flush(), []); // inflight 中は新規送信しない
  sync.ackFailure();
  const send = effect(sync.flush(), 'send');
  assert.equal(send?.commit.commitId, 'pending-commit');
  assert.deepEqual(send?.commit.ops, record.ops);

  const persistAfter = sync.ackSuccess(2);
  assert.equal(effect(persistAfter, 'persist')?.record, null);
  assert.deepEqual(sync.confirmedLines.map(({ text }) => text), ['Title', 'new']);
});

void test('pending 復元: ackConflict は元 inflight を破棄して新しい commitId でリベース再送する', () => {
  const base = [line('title', 'Title'), line('body', 'old')];
  const record = {
    commitId: 'pending-commit',
    baseVersion: 1,
    ops: [{ type: 'update' as const, id: 'body', text: 'mine' }],
    baseLines: base,
    title: 'Title',
  };
  const sync = new SyncEngine({
    snapshot: { version: 1, lines: base },
    title: 'Title',
    userId: 'self',
    isNew: false,
    pending: record,
    makeId: idGenerator(),
    now: () => 100,
  });

  const latest = [line('title', 'Title', 2), line('body', 'old', 1), line('extra', 'theirs', 2)];
  const send = effect(sync.ackConflict({ version: 2, title: 'Title', lines: latest }), 'send');
  assert.notEqual(send?.commit.commitId, 'pending-commit');
  assert.equal(send?.commit.baseVersion, 2);
  const applied = applyOps(latest, send.commit.ops, { userId: 'self', now: 100, version: 3 });
  assert.deepEqual(applied.map(({ text }) => text), ['Title', 'mine', 'theirs']);
});
