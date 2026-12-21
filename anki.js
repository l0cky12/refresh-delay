const ANKI_SEPARATORS = { tab: '\t', comma: ',', semicolon: ';', pipe: '|', space: ' ', colon: ':' };
const ANKI_META_COLUMNS = ['guid column', 'notetype column', 'deck column', 'tags column'];
const ANKI_HEADER = /^#(separator|html|tags|columns|notetype|deck|guid|notetype column|deck column|tags column|guid column|if matches):(.*)$/i;
const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
// Only real tag names, so IOS syntax like <1-99> or <cr> in a card survives.
const HTML_TAG =
  /<\/?(a|abbr|b|big|blockquote|br|code|del|div|em|font|h[1-6]|hr|i|img|ins|kbd|li|mark|ol|p|pre|s|samp|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul)\b[^>]*>/gi;
const BLOCK_END = /<br\b[^>]*>|<\/(div|p|li|tr|h[1-6]|pre|blockquote)>/gi;
const CLOZE = /\{\{c(\d+)::(.*?)(?:::(.*?))?\}\}/gs;

function decodeEntity(match, code) {
  if (code[0] !== '#') return HTML_ENTITIES[code.toLowerCase()] ?? match;
  const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
}

function cleanText(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function htmlToText(html) {
  return cleanText(
    html
      .replace(BLOCK_END, '\n')
      .replace(HTML_TAG, '')
      .replace(/\[sound:[^\]]*\]/g, '')
      .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, decodeEntity)
  );
}

function splitRecords(text, separator) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === separator) {
      row.push(field);
      field = '';
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (c !== '\r') {
      field += c;
    }
  }
  if (field !== '' || row.length) rows.push([...row, field]);
  return rows;
}

function guessSeparator(name, body) {
  if (name) return ANKI_SEPARATORS[name.toLowerCase()] ?? (name.length === 1 ? name : '\t');
  const first = body.replace(/"(?:[^"]|"")*"/g, '').split('\n').find((line) => line.trim()) ?? '';
  return ['\t', ';', ','].find((c) => first.includes(c)) ?? '\t';
}

function cardsFromNote([front = '', back = '']) {
  const ords = [...new Set([...front.matchAll(CLOZE)].map((m) => m[1]))];
  if (!ords.length) return front && back ? [{ front, back }] : [];
  return ords.map((ord) => {
    const answers = [];
    const prompt = front.replace(CLOZE, (_, n, text, hint) => {
      if (n !== ord) return text;
      answers.push(text);
      return `[${hint || '...'}]`;
    });
    return { front: prompt, back: answers.join(', ') };
  });
}

// Reads Anki's "Notes in Plain Text" or "Cards in Plain Text" export, or any
// front/back CSV or TSV. The first two non-meta columns are front and back.
function parseAnki(text) {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/);
  const headers = {};
  let start = 0;
  for (let header; (header = ANKI_HEADER.exec(lines[start] ?? '')); start++) {
    headers[header[1].toLowerCase()] = header[2].trim();
  }
  const body = lines.slice(start).join('\n');
  const html = headers.html?.toLowerCase() !== 'false';
  const meta = new Set(ANKI_META_COLUMNS.map((key) => Number(headers[key]) - 1).filter((i) => i >= 0));
  return splitRecords(body, guessSeparator(headers.separator, body)).flatMap((row) =>
    cardsFromNote(row.filter((_, i) => !meta.has(i)).map((field) => (html ? htmlToText(field) : cleanText(field))))
  );
}
