import { applyOps } from '../../core/apply.ts';
import { alignLines, diffLines } from '../../core/diff.ts';
import { ulid } from '../../core/id.ts';
import { type Line, type LineOp } from '../../core/ops.ts';
import { rebase, type RebaseConflict } from '../../core/rebase.ts';
import { isReservedTitleChange, isTooLongTitleChange, titleLc } from '../../core/title.ts';
import { documentChanges, type DocumentChange } from './documentChanges.ts';

export type Snapshot = { version: number; lines: Line[] };

export type PendingRecord = {
  // Existing recovery records predate the discriminant and must remain readable.
  kind?: undefined;
  commitId: string;
  baseVersion: number;
  ops: LineOp[];
  baseLines: Line[];
  title: string;
  pageId?: string;
  draftTexts?: string[];
  conflictContext?: {
    candidateLines: Line[];
    conflicts: RebaseConflict[];
  };
};

export type ConflictDraftRecord = {
  kind: 'conflict-draft';
  latest: Snapshot;
  title: string;
  candidateLines: Line[];
  conflicts: RebaseConflict[];
  texts: string[];
  pageId?: string;
};

export type UnsavedDraftRecord = {
  kind: 'unsaved-draft';
  confirmed: Snapshot;
  title: string;
  texts: string[];
  pageId?: string;
  // ページを作るコミットを送って、そのタイトルのページが既にあると分かったときの、送ったタイトル。戻したときも
  // 止めた理由を出すため。
  existingTitle?: string;
};

export type EditorRecord = PendingRecord | ConflictDraftRecord | UnsavedDraftRecord;

export type SyncEffect =
  | { type: 'send'; commit: { pageId?: string; commitId: string; baseVersion: number; ops: LineOp[] }; title: string }
  | { type: 'persist'; record: EditorRecord | null }
  | {
      type: 'replace-document';
      texts: string[];
      // 表示中の文書を実際に変える effect では、行 ID への追従に必要な changes を省略しない。
      changes?: DocumentChange[];
      // ChangeSet の単調な位置写像では行の並べ替えに追従できないため、selection 用に行の同一性を渡す。
      selectionLines?: {
        before: Array<Pick<Line, 'id' | 'text'>>;
        after: Array<Pick<Line, 'id' | 'text'>>;
      };
      // サーバ上の最新版を取り込む文書置換だけを undo 履歴から除外する。
      excludeFromUndoHistory?: true;
    }
  | { type: 'present-conflict'; conflicts: RebaseConflict[] }
  | { type: 'schedule' };

type Inflight = PendingRecord & { expectedLines: Line[] };
type SyncStatus = 'saved' | 'saving' | 'dirty' | 'conflict' | 'error';
// タイトル行の字のために保存を止めている理由（#436）。empty はページを作る前のタイトル行が空のとき、reserved は
// タイトル行が予約のタイトル（new、.、..。core/title.ts）のとき、exists はページを作る前のタイトル行のページが
// 既にあるとき（ページを作るコミットの 409 で知る）。どれも送らずにタイトル行の書き換えを待つ。
export type BlockingTitle = 'empty' | 'reserved' | 'too-long' | 'exists';

export class SyncEngine {
  readonly #userId: string;
  readonly #makeId: () => string;
  readonly #now: () => number;
  readonly #isNew: boolean;
  #confirmed: Snapshot;
  #buffer: string[];
  #inflight: Inflight | null = null;
  #conflictCandidate: Line[] | null = null;
  #conflicts: RebaseConflict[] = [];
  #hasBufferChanged = false;
  #retryPending = false;
  #blockedDraft = false;
  // この編集画面の回復記録に unsaved-draft を書いた（または unsaved-draft から復元した）か。次のコミットの
  // PendingRecord で上書きするまで残るので、本文を確認済みの内容へ戻して saved にするときは消す（#429）。
  #unsavedDraftStored = false;
  #recordDirty = false;
  #status: SyncStatus = 'saved';
  #currentTitle: string;
  // ページを作るコミットを送って、そのタイトルのページが既にあると分かったときの、送ったタイトル。409 で返るページの
  // タイトルではない。サーバが URL のタイトルを別のページに解く（#443 を直す前の %45 と E など）と、返るタイトルは送った
  // タイトルと違い、それで比べると同じ 409 へすぐ再送し続ける。
  #existingTitle: string | undefined;
  #pageId: string | undefined;

  constructor(init: {
    snapshot: Snapshot;
    title: string;
    userId: string;
    isNew: boolean;
    pending?: PendingRecord;
    conflictDraft?: ConflictDraftRecord;
    unsavedDraft?: UnsavedDraftRecord;
    pageId?: string;
    makeId?: () => string;
    now?: () => number;
  }) {
    this.#confirmed = { version: init.snapshot.version, lines: [...init.snapshot.lines] };
    this.#currentTitle = init.title;
    this.#pageId = init.pageId;
    this.#userId = init.userId;
    this.#isNew = init.isNew;
    this.#makeId = init.makeId ?? (() => ulid());
    this.#now = init.now ?? Date.now;
    this.#buffer = init.isNew ? [init.title] : init.snapshot.lines.map(({ text }) => text);
    // 永続化済みの送信中コミットを inflight として復元する（同じ commitId・同じ ops で再送するため）。
    if (init.pending !== undefined) {
      this.#pageId = init.pending.pageId ?? this.#pageId;
      const expectedLines = applyOps(
        init.pending.baseLines,
        init.pending.ops,
        this.#context(init.pending.baseVersion + 1),
      );
      this.#inflight = { ...init.pending, expectedLines };
      this.#conflictCandidate = init.pending.conflictContext === undefined
        ? null
        : [...init.pending.conflictContext.candidateLines];
      this.#conflicts = init.pending.conflictContext === undefined
        ? []
        : [...init.pending.conflictContext.conflicts];
      this.#buffer = init.pending.draftTexts === undefined
        ? expectedLines.map(({ text }) => text)
        : [...init.pending.draftTexts];
      this.#hasBufferChanged = true;
      this.#status = 'saving';
    }
    if (init.conflictDraft !== undefined) {
      this.#confirmed = {
        version: init.conflictDraft.latest.version,
        lines: [...init.conflictDraft.latest.lines],
      };
      this.#currentTitle = init.conflictDraft.title;
      this.#pageId = init.conflictDraft.pageId;
      this.#conflictCandidate = [...init.conflictDraft.candidateLines];
      this.#conflicts = [...init.conflictDraft.conflicts];
      this.#buffer = [...init.conflictDraft.texts];
      this.#hasBufferChanged = true;
      this.#status = 'conflict';
    }
    if (init.unsavedDraft !== undefined) {
      this.#confirmed = {
        version: init.unsavedDraft.confirmed.version,
        lines: [...init.unsavedDraft.confirmed.lines],
      };
      this.#currentTitle = init.unsavedDraft.title;
      this.#pageId = init.unsavedDraft.pageId;
      this.#buffer = [...init.unsavedDraft.texts];
      this.#existingTitle = init.unsavedDraft.existingTitle;
      this.#hasBufferChanged = true;
      this.#blockedDraft = true;
      this.#unsavedDraftStored = true;
      // タイトル行のために止めた記録なら、エラーではなく未保存として戻し、止めた理由を出す（#438 のレビュー）。
      this.#status = this.blockingTitle === undefined ? 'error' : 'dirty';
    }
  }

  get status(): SyncStatus {
    return this.#status;
  }

  get currentTitle(): string {
    return this.#currentTitle;
  }

  get pageId(): string | undefined {
    return this.#pageId;
  }

  get confirmedLines(): readonly Line[] {
    return this.#confirmed.lines;
  }

  // サーバが確定した版。ページ操作（複製・リネーム・削除）の baseVersion に使う。
  get confirmedVersion(): number {
    return this.#confirmed.version;
  }

  // 編集中のタイトル行。保存を止めた理由を出すときに使う。
  get titleLine(): string {
    return this.#buffer[0] ?? '';
  }

  get blockingTitle(): BlockingTitle | undefined {
    const title = this.titleLine;
    if (this.#creating() && title.trim() === '') return 'empty';
    // 予約する前からある new のページは、照合して同じタイトルのままの編集を止めない。サーバも止めない。
    if (isReservedTitleChange(title, this.#confirmed.lines[0]?.text)) return 'reserved';
    if (isTooLongTitleChange(title, this.#confirmed.lines[0]?.text)) return 'too-long';
    if (this.#creating() && this.#existingTitle !== undefined && titleLc(title) === titleLc(this.#existingTitle)) {
      return 'exists';
    }
    return undefined;
  }

  bufferChanged(texts: string[]): SyncEffect[] {
    this.#buffer = [...texts];
    this.#hasBufferChanged = true;
    this.#blockedDraft = false;
    // 先にあるページは、ほかのタブで消されたりリネームされたりしうる。それは送るまで分からないので、タイトル行を
    // ほかのタイトルにしたら忘れ、そのタイトルに戻したときにまた送って確かめる。
    if (this.#existingTitle !== undefined && titleLc(texts[0] ?? '') !== titleLc(this.#existingTitle)) {
      this.#existingTitle = undefined;
    }
    if (this.#status === 'conflict') {
      this.#recordDirty = true;
      return [{ type: 'schedule' }];
    }
    this.#status = 'dirty';
    if (this.#inflight === null) return [{ type: 'schedule' }];
    this.#inflight.draftTexts = [...texts];
    this.#recordDirty = true;
    return [{ type: 'schedule' }];
  }

  flush(): SyncEffect[] {
    if (this.#status === 'conflict') {
      this.#recordDirty = false;
      return [{ type: 'persist', record: this.#conflictDraft() }];
    }
    if (this.#blockedDraft) return [];
    if (this.#inflight !== null) {
      const effects: SyncEffect[] = [];
      if (this.#retryPending) {
        this.#retryPending = false;
        this.#status = 'saving';
        effects.push(this.#sendEffect(this.#inflight));
      }
      if (this.#recordDirty) {
        this.#recordDirty = false;
        effects.push({ type: 'persist', record: this.#pendingRecord() });
      }
      return effects;
    }
    if (this.#isNew && !this.#hasBufferChanged) return [];

    const ops = diffLines(this.#confirmed.lines, this.#buffer, this.#makeId);
    if (ops.length === 0) {
      this.#status = 'saved';
      if (!this.#unsavedDraftStored) return [];
      this.#unsavedDraftStored = false;
      return [{ type: 'persist', record: null }];
    }
    if (this.blockingTitle !== undefined) return this.#holdForTitle();
    return this.#startCommit(ops);
  }

  ackSuccess(version: number, pageId?: string): SyncEffect[] {
    if (this.#inflight === null) return [];

    this.#confirmed = { version, lines: this.#inflight.expectedLines };
    this.#pageId = pageId ?? this.#pageId;
    this.#inflight = null;
    this.#conflictCandidate = null;
    this.#conflicts = [];
    this.#retryPending = false;
    this.#recordDirty = false;
    this.#updateCurrentTitle();

    const effects: SyncEffect[] = [{ type: 'persist', record: null }];
    const ops = diffLines(this.#confirmed.lines, this.#buffer, this.#makeId);
    if (ops.length === 0) {
      this.#status = 'saved';
      return effects;
    }
    if (this.blockingTitle !== undefined) return this.#holdReplacingRecord();
    effects.push(...this.#startCommit(ops));
    return effects;
  }

  ackConflict(latest: { id?: string; version: number; title: string; lines: Line[] }): SyncEffect[] {
    if (this.#inflight === null) return [];
    if (this.#creating() && !this.#adoptsCreatedPage(latest.title)) return this.#refuseExistingPage(this.#inflight.title);

    const sentLines = this.#inflight.expectedLines;
    const localOps = diffLines(sentLines, this.#buffer, this.#makeId);
    const unadjustedLocal = localOps.length === 0
      ? sentLines
      : applyOps(sentLines, localOps, this.#context(this.#confirmed.version + 1));
    const aligned = alignAmbiguousDuplicateDeletionWithLatestChange(
      this.#confirmed.lines,
      unadjustedLocal,
      latest.lines,
    );
    const { base, local } = adoptExistingTitleLine(this.#confirmed.lines, aligned, latest.lines);
    const result = rebase(base, local, latest.lines);

    this.#confirmed = { version: latest.version, lines: [...latest.lines] };
    this.#currentTitle = latest.title;
    this.#pageId = latest.id ?? this.#pageId;
    this.#inflight = null;
    this.#retryPending = false;
    this.#recordDirty = false;

    if (result.kind === 'conflict') {
      const candidate = applyOps(latest.lines, result.candidateOps, this.#context(latest.version + 1));
      this.#conflictCandidate = candidate;
      this.#conflicts = [...result.conflicts];
      this.#buffer = candidate.map(({ text }) => text);
      this.#status = 'conflict';
      return [
        replaceDocumentEffect(local, candidate, { excludeFromUndoHistory: true }),
        { type: 'present-conflict', conflicts: result.conflicts },
        { type: 'persist', record: this.#conflictDraft() },
      ];
    }

    if (result.ops.length === 0) {
      this.#conflictCandidate = null;
      this.#conflicts = [];
      this.#buffer = latest.lines.map(({ text }) => text);
      this.#hasBufferChanged = false;
      this.#status = 'saved';
      return [
        replaceDocumentEffect(local, latest.lines, { excludeFromUndoHistory: true }),
        { type: 'persist', record: null },
      ];
    }

    this.#conflictCandidate = null;
    this.#conflicts = [];
    const rebasedLines = applyOps(latest.lines, result.ops, this.#context(latest.version + 1));
    this.#buffer = rebasedLines.map(({ text }) => text);
    const replaced = replaceDocumentEffect(local, rebasedLines, { excludeFromUndoHistory: true });
    // リベースした結果も、flush と同じくタイトル行が送れないタイトルなら送らない。
    if (this.blockingTitle !== undefined) return [replaced, ...this.#holdReplacingRecord()];
    return [replaced, ...this.#startCommit(result.ops)];
  }

  restoredEffects(): SyncEffect[] {
    if (this.#status === 'conflict') {
      return [
        { type: 'replace-document', texts: [...this.#buffer] },
        { type: 'present-conflict', conflicts: [...this.#conflicts] },
      ];
    }
    return this.#blockedDraft ? [{ type: 'replace-document', texts: [...this.#buffer] }] : [];
  }

  resolveConflict(): SyncEffect[] {
    if (this.#status !== 'conflict' || this.#conflictCandidate === null) return [];
    const resolvedLines = sameTexts(this.#confirmed.lines, this.#buffer)
      ? this.#confirmed.lines
      : sameTexts(this.#conflictCandidate, this.#buffer)
        ? this.#conflictCandidate
        : this.#resolveEditedLines();
    const result = rebase(this.#confirmed.lines, resolvedLines, this.#confirmed.lines);
    if (result.kind === 'conflict') throw new Error('resolved lines unexpectedly conflict with latest lines');
    const ops = result.ops;
    if (ops.length === 0) {
      this.#conflictCandidate = null;
      this.#conflicts = [];
      this.#hasBufferChanged = false;
      this.#status = 'saved';
      return [{ type: 'persist', record: null }];
    }
    if (this.blockingTitle !== undefined) {
      this.#conflictCandidate = null;
      this.#conflicts = [];
      return this.#holdReplacingRecord();
    }
    return this.#startCommit(ops);
  }

  ackFailure(): SyncEffect[] {
    if (this.#inflight === null) return [];
    this.#retryPending = true;
    this.#status = 'error';
    return [{ type: 'schedule' }];
  }

  // neverApplied は、送信中のコミットが適用されていないと言い切れるとき。適用されていて応答だけを失ったコミットを
  // 新しい commitId と行 ID で作り直すと、同じ行を二重に挿入する。
  ackBad({ neverApplied = false }: { neverApplied?: boolean } = {}): SyncEffect[] {
    if (this.#inflight === null) return [];
    const editedSinceSent = !sameTexts(this.#inflight.expectedLines, this.#buffer);
    this.#inflight = null;
    this.#retryPending = false;
    this.#recordDirty = false;
    if (this.#conflictCandidate !== null) {
      this.#status = 'conflict';
      return [
        { type: 'replace-document', texts: [...this.#buffer] },
        { type: 'present-conflict', conflicts: [...this.#conflicts] },
        { type: 'persist', record: this.#conflictDraft() },
      ];
    }
    this.#unsavedDraftStored = true;
    // 送信中に書き換えていれば、失敗したのは今の内容ではない。書き換えた内容は新しいコミットで送る（#458）。
    if (neverApplied && editedSinceSent) {
      this.#status = 'dirty';
      return [
        { type: 'replace-document', texts: [...this.#buffer] },
        { type: 'persist', record: this.#unsavedDraft() },
        { type: 'schedule' },
      ];
    }
    this.#blockedDraft = true;
    this.#status = 'error';
    return [
      { type: 'replace-document', texts: [...this.#buffer] },
      { type: 'persist', record: this.#unsavedDraft() },
    ];
  }

  // ページがまだ無い（作る前の）とき。
  #creating(): boolean {
    return this.#confirmed.version === 0 && this.#confirmed.lines.length === 0;
  }

  // タイトル行のために送らない間も、書いた字は回復記録に残す。何も書いていなければ残さない。
  #holdForTitle(): SyncEffect[] {
    this.#status = 'dirty';
    const record = this.#buffer.some((text) => text.trim() !== '') ? this.#unsavedDraft() : null;
    if (record === null && !this.#unsavedDraftStored) return [];
    this.#unsavedDraftStored = record !== null;
    return [{ type: 'persist', record }];
  }

  // 送ったコミットや競合の回復記録は、止めた編集の記録で置き換える。残す字が無ければ消すだけにする。
  #holdReplacingRecord(): SyncEffect[] {
    const held = this.#holdForTitle();
    return held.length === 0 ? [{ type: 'persist', record: null }] : held;
  }

  // ページを作るコミットが、同じタイトルのページとの 409 になったとき、そのページに合わせる（#381）のは、開いた
  // タイトルのページが先に作られ、タイトル行も今そのタイトルのときだけ。新規ページの画面で書いたタイトルや、
  // 書き換えたタイトルのページに合わせると、打ちかけのタイトル（Java と打って止まり、Script と続ける途中など）で
  // 先にあるページへ乗り換え、本文を書き込んだりリネームしたりする（#438 のレビュー）。
  #adoptsCreatedPage(latestTitle: string): boolean {
    const latestLc = titleLc(latestTitle);
    return titleLc(this.#currentTitle) === latestLc && titleLc(this.#buffer[0] ?? '') === latestLc;
  }

  // 書いたタイトルのページが既にあるとき。そのページに合わせず作る前に戻し、タイトル行を書き換えるまで止める。
  // 送信中にタイトル行を書き換えていれば、書き換えたタイトルで作り直す。
  #refuseExistingPage(sentTitle: string): SyncEffect[] {
    this.#inflight = null;
    this.#retryPending = false;
    this.#recordDirty = false;
    // 送信中にタイトル行をほかのタイトルにしていたら覚えない（bufferChanged で忘れるのと同じ）。覚えると、そのタイトルに
    // 戻したときに、先にあるページが消されていても送らない。
    this.#existingTitle = titleLc(this.#buffer[0] ?? '') === titleLc(sentTitle) ? sentTitle : undefined;
    // 文書は変えないが、回復記録から戻すときはこの文書で表示を作る（先にあるページの行を混ぜない）。
    const keep: SyncEffect = { type: 'replace-document', texts: [...this.#buffer] };
    if (this.blockingTitle !== undefined) return [keep, ...this.#holdReplacingRecord()];
    return [keep, ...this.#startCommit(diffLines(this.#confirmed.lines, this.#buffer, this.#makeId))];
  }

  #startCommit(ops: LineOp[]): SyncEffect[] {
    const expectedLines = applyOps(this.#confirmed.lines, ops, this.#context(this.#confirmed.version + 1));
    // ページを作るコミットは、開いたときのタイトルではなく、その時点のタイトル行のタイトルへ送る（#436）。
    // 新規ページの画面はタイトルを持たずに始まり、ページの無いタイトルの画面でもタイトル行を書き換えられる。
    const title = this.#creating() ? expectedLines[0]?.text ?? this.#currentTitle : this.#currentTitle;
    const record: PendingRecord = {
      commitId: this.#makeId(),
      baseVersion: this.#confirmed.version,
      ops,
      baseLines: [...this.#confirmed.lines],
      title,
      ...(this.#pageId === undefined ? {} : { pageId: this.#pageId }),
      ...(this.#conflictCandidate === null
        ? {}
        : {
            conflictContext: {
              candidateLines: [...this.#conflictCandidate],
              conflicts: [...this.#conflicts],
            },
          }),
    };
    this.#inflight = { ...record, expectedLines };
    this.#status = 'saving';
    this.#unsavedDraftStored = false;
    return [this.#sendEffect(record), { type: 'persist', record }];
  }

  #sendEffect(record: PendingRecord): Extract<SyncEffect, { type: 'send' }> {
    return {
      type: 'send',
      commit: {
        ...(record.pageId === undefined ? {} : { pageId: record.pageId }),
        commitId: record.commitId,
        baseVersion: record.baseVersion,
        ops: record.ops,
      },
      title: record.title,
    };
  }

  #pendingRecord(): PendingRecord {
    if (this.#inflight === null) throw new Error('inflight commit is missing');
    return {
      commitId: this.#inflight.commitId,
      baseVersion: this.#inflight.baseVersion,
      ops: this.#inflight.ops,
      baseLines: this.#inflight.baseLines,
      title: this.#inflight.title,
      ...(this.#inflight.pageId === undefined ? {} : { pageId: this.#inflight.pageId }),
      ...(this.#inflight.draftTexts === undefined ? {} : { draftTexts: [...this.#inflight.draftTexts] }),
      ...(this.#inflight.conflictContext === undefined
        ? {}
        : {
            conflictContext: {
              candidateLines: [...this.#inflight.conflictContext.candidateLines],
              conflicts: [...this.#inflight.conflictContext.conflicts],
            },
          }),
    };
  }

  #context(version: number) {
    return { userId: this.#userId, now: this.#now(), version };
  }

  #updateCurrentTitle(): void {
    const title = this.#confirmed.lines[0]?.text;
    if (title !== undefined) this.#currentTitle = title;
  }

  #conflictDraft(): ConflictDraftRecord {
    if (this.#conflictCandidate === null) throw new Error('conflict candidate is missing');
    return {
      kind: 'conflict-draft',
      latest: { version: this.#confirmed.version, lines: [...this.#confirmed.lines] },
      title: this.#currentTitle,
      candidateLines: [...this.#conflictCandidate],
      conflicts: [...this.#conflicts],
      texts: [...this.#buffer],
      ...(this.#pageId === undefined ? {} : { pageId: this.#pageId }),
    };
  }

  #unsavedDraft(): UnsavedDraftRecord {
    return {
      kind: 'unsaved-draft',
      confirmed: { version: this.#confirmed.version, lines: [...this.#confirmed.lines] },
      title: this.#currentTitle,
      texts: [...this.#buffer],
      ...(this.#pageId === undefined ? {} : { pageId: this.#pageId }),
      ...(this.#creating() && this.#existingTitle !== undefined ? { existingTitle: this.#existingTitle } : {}),
    };
  }

  #resolveEditedLines(): Line[] {
    if (this.#conflictCandidate === null) throw new Error('conflict candidate is missing');
    const edits = diffLines(this.#confirmed.lines, this.#buffer, this.#makeId);
    const generatedLines = applyOps(this.#confirmed.lines, edits, this.#context(this.#confirmed.version + 1));
    const candidateIdentities = alignedIdentities(this.#conflictCandidate, this.#buffer);
    const latestIds = new Set(this.#confirmed.lines.map((line) => line.id));
    const usedIds = new Set<string>();
    return generatedLines.map((generated, index) => {
      const candidate = candidateIdentities[index];
      const reusableCandidate = candidate !== undefined && !latestIds.has(candidate.id) && !usedIds.has(candidate.id)
        ? candidate
        : undefined;
      const chosen = latestIds.has(generated.id) || reusableCandidate === undefined
        ? generated
        : { ...generated, id: reusableCandidate.id, created: reusableCandidate.created };
      usedIds.add(chosen.id);
      return chosen;
    });
  }
}

function replaceDocumentEffect(
  before: readonly Line[],
  after: readonly Line[],
  options: { excludeFromUndoHistory?: true } = {},
): Extract<SyncEffect, { type: 'replace-document' }> {
  return {
    type: 'replace-document',
    texts: after.map(({ text }) => text),
    changes: documentChanges(before, after),
    selectionLines: {
      before: before.map(({ id, text }) => ({ id, text })),
      after: after.map(({ id, text }) => ({ id, text })),
    },
    ...options,
  };
}

// ページの作成（空の基準からの commit）が、同じタイトルで先に作られたページとの 409 になったとき（#381）。
// 空の基準のままリベースすると、手元のタイトル行も挿入として扱われ、先に作られたページの本文にタイトルと
// 同じ行が入る。手元のタイトル行を先に作られたページのタイトル行と同じ行とし、本文だけを合わせる。
// 基準のタイトル行の字は手元と同じにして、タイトルの字はサーバ上の最新版を残す（大文字小文字だけが違う
// 手元の表記でリネームしない）。手元のタイトル行の字は、表示中の文書との対応のため変えない。
function adoptExistingTitleLine(
  base: Line[], local: Line[], latest: Line[],
): { base: Line[]; local: Line[] } {
  const localTitle = local[0];
  const latestTitle = latest[0];
  if (base.length !== 0 || localTitle === undefined || latestTitle === undefined) return { base, local };
  if (titleLc(localTitle.text) !== titleLc(latestTitle.text)) return { base, local };
  return {
    base: [{ ...latestTitle, text: localTitle.text }],
    local: [{ ...localTitle, id: latestTitle.id }, ...local.slice(1)],
  };
}

function sameTexts(lines: readonly Line[], texts: readonly string[]): boolean {
  return lines.length === texts.length && lines.every((line, index) => line.text === texts[index]);
}

// The text editor cannot identify which one of several equal lines was deleted.
// Align an ambiguous deletion with a duplicate changed in the latest snapshot so rebase reports
// a conservative delete/update conflict instead of silently accepting both edits.
function alignAmbiguousDuplicateDeletionWithLatestChange(base: Line[], local: Line[], latest: Line[]): Line[] {
  const localById = new Map(local.map((line) => [line.id, line]));
  const latestById = new Map(latest.map((line) => [line.id, line]));
  const byText = new Map<string, Line[]>();
  for (const line of base) {
    const group = byText.get(line.text) ?? [];
    group.push(line);
    byText.set(line.text, group);
  }
  const replacements = new Map<string, Line>();
  for (const duplicateLines of byText.values()) {
    if (duplicateLines.length < 2) continue;
    const removed = duplicateLines.filter((line) => !localById.has(line.id));
    const latestChangedButLocallyUnchanged = duplicateLines.filter((line) => {
      const localLine = localById.get(line.id);
      const latestLine = latestById.get(line.id);
      return localLine?.text === line.text && latestLine !== undefined && latestLine.text !== line.text;
    });
    const pairs = Math.min(removed.length, latestChangedButLocallyUnchanged.length);
    for (let index = 0; index < pairs; index++) {
      replacements.set(latestChangedButLocallyUnchanged[index]!.id, removed[index]!);
    }
  }
  return replacements.size === 0
    ? local
    : local.map((line) => replacements.get(line.id) ?? line);
}

function alignedIdentities(lines: Line[], texts: string[]): Array<Line | undefined> {
  const identities: Array<Line | undefined> = [];
  const steps = alignLines(lines, texts);
  let index = 0;
  while (index < steps.length) {
    const step = steps[index]!;
    if (step.kind === 'keep') {
      identities.push(step.line);
      index++;
      continue;
    }
    const deleted: Line[] = [];
    let added = 0;
    while (index < steps.length && steps[index]!.kind !== 'keep') {
      const changed = steps[index++]!;
      if (changed.kind === 'del') deleted.push(changed.line);
      else if (changed.kind === 'add') added++;
    }
    for (let offset = 0; offset < added; offset++) identities.push(deleted[offset]);
  }
  return identities;
}

// 行ごとのテロメアの情報。id は行へのリンクに使う行の ID で、サーバにまだ無い行には無い。
type LineMeta = { id: string | undefined; updated: number; userId: string; updatedVersion: number };

export function lineMeta(
  confirmed: readonly Line[],
  bufferTexts: readonly string[],
  self: { userId: string; now: number },
): LineMeta[] {
  return alignLines([...confirmed], [...bufferTexts]).flatMap((step): LineMeta[] => {
    if (step.kind === 'del') return [];
    if (step.kind === 'keep') {
      return [{
        id: step.line.id,
        updated: step.line.updated,
        userId: step.line.userId,
        updatedVersion: step.line.updatedVersion,
      }];
    }
    // まだサーバに無い行。行へのリンクはまだ作れない。
    return [{
      id: undefined,
      updated: self.now,
      userId: self.userId,
      updatedVersion: Number.MAX_SAFE_INTEGER,
    }];
  });
}

export function serializeEditorRecord(record: EditorRecord): string {
  return JSON.stringify(record);
}

export function parseEditorRecord(raw: string): EditorRecord | null {
  try {
    const value: unknown = JSON.parse(raw);
    return isPendingRecord(value) || isConflictDraftRecord(value) || isUnsavedDraftRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLine(value: unknown): value is Line {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.text === 'string'
    && typeof value.created === 'number'
    && typeof value.updated === 'number'
    && typeof value.updatedVersion === 'number'
    && typeof value.userId === 'string';
}

function isLineOp(value: unknown): value is LineOp {
  if (!isRecord(value) || typeof value.type !== 'string' || typeof value.id !== 'string') return false;
  if (value.type === 'delete') return true;
  if (value.type === 'update') return typeof value.text === 'string';
  return value.type === 'insert' && typeof value.after === 'string' && typeof value.text === 'string';
}

function isPendingRecord(value: unknown): value is PendingRecord {
  return isRecord(value)
    && value.kind === undefined
    && typeof value.commitId === 'string'
    && typeof value.baseVersion === 'number'
    && Array.isArray(value.ops)
    && value.ops.every(isLineOp)
    && Array.isArray(value.baseLines)
    && value.baseLines.every(isLine)
    && typeof value.title === 'string'
    && (value.pageId === undefined || typeof value.pageId === 'string')
    && (value.draftTexts === undefined || (
      Array.isArray(value.draftTexts) && value.draftTexts.every((text) => typeof text === 'string')
    ))
    && (value.conflictContext === undefined || isConflictContext(value.conflictContext));
}

function isSnapshot(value: unknown): value is Snapshot {
  return isRecord(value)
    && typeof value.version === 'number'
    && Array.isArray(value.lines)
    && value.lines.every(isLine);
}

function isLineState(value: unknown): boolean {
  return isRecord(value)
    && (value.kind === 'deleted' || (value.kind === 'present' && typeof value.text === 'string'));
}

function isConflict(value: unknown): value is RebaseConflict {
  return isRecord(value)
    && typeof value.lineId === 'string'
    && isLineState(value.base)
    && isLineState(value.local)
    && isLineState(value.latest);
}

function isConflictContext(value: unknown): boolean {
  return isRecord(value)
    && Array.isArray(value.candidateLines)
    && value.candidateLines.every(isLine)
    && Array.isArray(value.conflicts)
    && value.conflicts.every(isConflict);
}

function isConflictDraftRecord(value: unknown): value is ConflictDraftRecord {
  return isRecord(value)
    && value.kind === 'conflict-draft'
    && isSnapshot(value.latest)
    && typeof value.title === 'string'
    && Array.isArray(value.candidateLines)
    && value.candidateLines.every(isLine)
    && Array.isArray(value.conflicts)
    && value.conflicts.every(isConflict)
    && Array.isArray(value.texts)
    && value.texts.every((text) => typeof text === 'string')
    && (value.pageId === undefined || typeof value.pageId === 'string');
}

function isUnsavedDraftRecord(value: unknown): value is UnsavedDraftRecord {
  return isRecord(value)
    && value.kind === 'unsaved-draft'
    && isSnapshot(value.confirmed)
    && typeof value.title === 'string'
    && Array.isArray(value.texts)
    && value.texts.every((text) => typeof text === 'string')
    && (value.pageId === undefined || typeof value.pageId === 'string')
    && (value.existingTitle === undefined || typeof value.existingTitle === 'string');
}
