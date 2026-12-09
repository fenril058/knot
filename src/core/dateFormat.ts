// 日付の書式（#393）。Cosense の日時の挿入と同じく、moment.js の書式として読む。
// 字句の分け方は moment.js 2.30.1 の formattingTokens と同じにする。[ ] で囲んだ字と \ の後ろの字は、
// 記号として読まずにそのまま出す。[ と ] そのものは [[] と []] で出す（Cosense のヘルプの書き方）。
// 日時に置き換えるのは、ロケールに依らない数字の記号だけにする。曜日・月の名前・午前午後などの、
// ほかの moment.js の記号は扱わず、そのまま出す。日時は Date のローカルのタイムゾーンで読む。
const FORMAT_TOKEN_RE =
  /(\[[^[]*\])|(\\)?([Hh]mm(ss)?|Mo|MM?M?M?|Do|DDDo|DD?D?D?|ddd?d?|do?|w[o|w]?|W[o|W]?|Qo?|N{1,5}|YYYYYY|YYYYY|YYYY|YY|y{2,4}|yo?|gg(ggg?)?|GG(GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|.)/gu;

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0');
}

function hours12(date: Date): number {
  return date.getHours() % 12 || 12;
}

function formatToken(date: Date, token: string): string | undefined {
  switch (token) {
    case 'YYYY': return pad(date.getFullYear(), 4);
    case 'YY': return pad(date.getFullYear() % 100);
    case 'MM': return pad(date.getMonth() + 1);
    case 'M': return String(date.getMonth() + 1);
    case 'DD': return pad(date.getDate());
    case 'D': return String(date.getDate());
    case 'HH': return pad(date.getHours());
    case 'H': return String(date.getHours());
    case 'hh': return pad(hours12(date));
    case 'h': return String(hours12(date));
    case 'mm': return pad(date.getMinutes());
    case 'm': return String(date.getMinutes());
    case 'ss': return pad(date.getSeconds());
    case 's': return String(date.getSeconds());
    // moment.js は時と分の続きを 1 つの記号として読む。
    case 'Hmm': return `${date.getHours()}${pad(date.getMinutes())}`;
    case 'Hmmss': return `${date.getHours()}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    case 'hmm': return `${hours12(date)}${pad(date.getMinutes())}`;
    case 'hmmss': return `${hours12(date)}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    default: return undefined;
  }
}

// moment.js の removeFormattingTokens と同じ。
function literal(token: string): string {
  return /\[[\s\S]/u.test(token) ? token.replace(/^\[|\]$/gu, '') : token.replaceAll('\\', '');
}

export function formatDate(date: Date, format: string): string {
  let output = '';
  for (const [token] of format.matchAll(FORMAT_TOKEN_RE)) output += formatToken(date, token) ?? literal(token);
  return output;
}
