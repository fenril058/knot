// 日付の書式（#393）。moment.js の書式の記号のうち、次のものだけを日時に置き換え、ほかの字はそのまま出す。
//   YYYY 西暦（4 桁）、YY 西暦の下 2 桁、MM 月（2 桁）、M 月、DD 日（2 桁）、D 日、
//   HH 時（24 時間制、2 桁）、H 時（24 時間制）、mm 分（2 桁）、ss 秒（2 桁）
// moment.js の [ ] で字を逃がす書き方は扱わない。knot の本文の [ ] はリンクなので、書式 [YYYY-MM-DD] は
// 日付のページへのリンクを書く。日時は Date のローカルのタイムゾーンで読む。
const TOKEN_RE = /YYYY|YY|MM|M|DD|D|HH|H|mm|ss/gu;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatDate(date: Date, format: string): string {
  return format.replace(TOKEN_RE, (token) => {
    switch (token) {
      case 'YYYY': return String(date.getFullYear()).padStart(4, '0');
      case 'YY': return pad(date.getFullYear() % 100);
      case 'MM': return pad(date.getMonth() + 1);
      case 'M': return String(date.getMonth() + 1);
      case 'DD': return pad(date.getDate());
      case 'D': return String(date.getDate());
      case 'HH': return pad(date.getHours());
      case 'H': return String(date.getHours());
      case 'mm': return pad(date.getMinutes());
      default: return pad(date.getSeconds());
    }
  });
}
