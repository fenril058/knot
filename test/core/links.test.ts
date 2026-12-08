import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractRefs } from '../../src/core/links.ts';

void test('ブラケットリンクとハッシュタグを title_lc で集める', () => {
  const { linkTargets } = extractRefs('タイトル\n[Foo Bar] と #tag と [foo_bar]');
  assert.deepEqual(linkTargets.map((t) => t.titleLc).toSorted(), ['foo_bar', 'tag']);
});

void test('装飾の入れ子の中のリンクも拾う', () => {
  const { linkTargets } = extractRefs('タイトル\n[* [Nested]]');
  assert.deepEqual(linkTargets.map((t) => t.titleLc), ['nested']);
});

void test('行 permalink の行 ID を除いてページ名にする', () => {
  const { linkTargets } = extractRefs('タイトル\n[テロメア#61f23df197c291000066c1cf]');
  assert.deepEqual(linkTargets.map((t) => t.titleLc), ['テロメア'.toLowerCase()]);
});

void test('アイコン記法の参照は iconTargets に入り、リンク先（linkTargets）には入らない（#279）', () => {
  const { linkTargets, iconTargets } = extractRefs('タイトル\n[alice.icon]');
  assert.deepEqual(linkTargets, []);
  assert.deepEqual(iconTargets, [{ title: 'alice', titleLc: 'alice' }]);
});

void test('同じページへのリンクとアイコン記法の両方があれば、リンク先にだけ入る', () => {
  const { linkTargets, iconTargets } = extractRefs('タイトル\n[Alice.icon] と [alice]');
  assert.deepEqual(linkTargets, [{ title: 'alice', titleLc: 'alice' }]);
  assert.deepEqual(iconTargets, []);
});

void test('外部 URL・他プロジェクトリンク・コードブロックはリンク対象外', () => {
  const src = 'タイトル\n[https://example.com t] [/other/page]\ncode:x.py\n [not_a_link]';
  assert.deepEqual(extractRefs(src).linkTargets, []);
});

void test('代表画像は最初の画像 URL', () => {
  const src = 'タイトル\n[https://example.com/page]\n[https://gyazo.com/abc] [https://example.com/b.png]';
  assert.equal(extractRefs(src).image, 'https://gyazo.com/abc');
});

void test('画像がなければ null', () => {
  assert.equal(extractRefs('タイトル\n本文だけ').image, null);
});

void test('ブラケットの .png URL だけのページは image ノードとして拾われる', () => {
  const src = 'タイトル\n[https://example.com/b.png]';
  assert.equal(extractRefs(src).image, 'https://example.com/b.png');
});

void test('実物形式の Gyazo ハッシュ URL は image ノードとして拾われる', () => {
  // パーサが src を thumb URL に書き換える（実測値）。
  const src = 'タイトル\n[https://gyazo.com/0204f06d4ed4af1554dc3c2a87a806b2]';
  assert.equal(
    extractRefs(src).image,
    'https://gyazo.com/0204f06d4ed4af1554dc3c2a87a806b2/thumb/1000',
  );
});

void test('[[...]] の strongImage 記法も代表画像になる', () => {
  const src = 'タイトル\n[[https://example.com/b.png]]';
  assert.equal(extractRefs(src).image, 'https://example.com/b.png');
});

void test('アップロード画像(/files/)も image に採用し、画像以外の /files/ は採用しない', () => {
  assert.equal(extractRefs('タイトル\n[/files/01ABC/x.png]').image, '/files/01ABC/x.png');
  assert.equal(extractRefs('タイトル\n[/files/01ABC/doc.pdf]').image, null);
  assert.equal(extractRefs('タイトル\n[/elsewhere/x.png]').image, null);
});

void test('table 記法の中のリンクも linkTargets に入る', () => {
  const src = 'タイトル\ntable:名前\n\t[TableLink]\tcell2';
  assert.deepEqual(extractRefs(src).linkTargets.map((t) => t.titleLc), ['tablelink']);
});

void test('ULID 形式の行 ID も除去され、リンク先は重複しない', () => {
  const src = 'タイトル\n[ページ#01HZXW3E8PJQK5M2N4R6T8V0AB] [ページ]';
  assert.deepEqual(extractRefs(src).linkTargets.map((t) => t.titleLc), ['ページ']);
});

void test('タイトル中の # は保持し、末尾の行 ID だけを除去する', () => {
  const src = 'タイトル\n[C#の話#61f23df197c291000066c1cf]';
  assert.deepEqual(extractRefs(src).linkTargets.map((t) => t.titleLc), ['c#の話']);
});

void test('linkTargets は原文タイトルと lc 形の組を返す', () => {
  const refs = extractRefs('タイトル\n[Foo Bar] と #TagName と [foo bar]');
  assert.deepEqual(refs.linkTargets, [
    { title: 'Foo Bar', titleLc: 'foo_bar' },
    { title: 'TagName', titleLc: 'tagname' },
  ]);
});

void test('アイコンの繰り返し記法は、そのページへの参照 1 つになる', () => {
  const { iconTargets } = extractRefs('タイトル\n[alice.icon*3]');
  assert.deepEqual(iconTargets.map((t) => t.titleLc), ['alice']);
});
