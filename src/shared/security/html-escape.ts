export const escapeHtml = (value: unknown): string => String(value ?? '').replace(/[&<>"']/g, (char) => {
  switch (char) {
    case '&': return '&amp;';
    case '<': return '&lt;';
    case '>': return '&gt;';
    case '"': return '&quot;';
    case '\'': return '&#39;';
    default: return char;
  }
});

export const escapeAttr = (value: unknown): string => escapeHtml(value).replace(/`/g, '&#96;');

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
  rsquo: '\'',
  lsquo: '\'',
  ldquo: '"',
  rdquo: '"',
  mdash: '-',
  ndash: '-',
  hellip: '...'
});

const safeFromCodePoint = (code: number, fallback: string): string => (
  Number.isInteger(code) && code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
    ? String.fromCodePoint(code)
    : fallback
);

export const decodeHtmlEntities = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '';
  let decoded = String(value);
  for (let i = 0; i < 2; i += 1) {
    decoded = decoded
      .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => safeFromCodePoint(Number.parseInt(hex, 16), match))
      .replace(/&#(\d+);/g, (match, num: string) => safeFromCodePoint(Number.parseInt(num, 10), match))
      .replace(/&([a-z]+);/gi, (match, name: string) => {
        const key = String(name || '').toLowerCase();
        return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, key)
          ? (NAMED_HTML_ENTITIES[key] ?? match)
          : match;
      });
  }
  return decoded;
};

export const sanitizeClassToken = (value: unknown): string => {
  const token = String(value ?? '').trim();
  if (!token) return '';
  return /^[A-Za-z0-9_-]+$/.test(token) ? token : '';
};

export const sanitizeClassList = (...values: unknown[]): string => {
  const tokens: string[] = [];
  values.flat().forEach((value) => {
    String(value ?? '')
      .split(/\s+/)
      .forEach((token) => {
        const safeToken = sanitizeClassToken(token);
        if (safeToken && !tokens.includes(safeToken)) {
          tokens.push(safeToken);
        }
      });
  });
  return tokens.join(' ');
};
