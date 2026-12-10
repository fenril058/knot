// ページの pinned の値。Cosense の API の pin と同じく、ピン留めした時刻（秒）を Number.MAX_SAFE_INTEGER から
// 引く（scrapbox.io/api/pages/help-jp で確認）。ピン留めの古いページほど値が大きいので、一覧の pinned の降順で
// ピン留めした順に並び、新しくピン留めしたページはピン留めのページの最後に入る。0 はピン留めしていない。
export function pinValue(pinnedAt: number): number {
  return Number.MAX_SAFE_INTEGER - pinnedAt;
}
