const MAX_CHARS = 48;

const LEADING = /^(?:(?:ok(?:ay)?|sure|so|great)[,.!]?\s+)?(?:i(?:['’]ll| will| am going to|['’]m going to)|let me|we(?:['’]ll| will))\s+(?:make|create|build|write|put together|design|set up)\s+(?:you\s+)?(?:an?|the|some|one)?\s*/i;
const FILLER = /^(?:local\s+|simple\s+|small\s+|little\s+|quick\s+)*(?:html\s+)?(?:web\s*)?(?:page|app|tool|site)\s+(?:that|which|with|to|for|called|named)\s+/i;

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes the common HTML entities, then drops control and bidi characters. */
function decodeAndClean(text: string): string {
  const decoded = text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]+));/g, (whole, dec, hex, name) => {
    if (name) return NAMED_ENTITIES[name] ?? whole;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  });
  // eslint-disable-next-line no-control-regex
  return decoded.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}

function tidy(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= MAX_CHARS) return flat;
  const cut = flat.slice(0, MAX_CHARS + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 16 ? cut.slice(0, space) : cut.slice(0, MAX_CHARS)).trim();
}

function finish(text: string): string {
  const trimmed = tidy(text).replace(/[\s.,;:!?\-–—"“”'‘’()]+$/u, '').replace(/^[\s"“”'‘’]+/u, '');
  return trimmed ? trimmed.charAt(0).toUpperCase() + trimmed.slice(1) : '';
}

export const MAX_TITLE_CHARS = 80;
const MAX_STORED_TITLE_CHARS = 60;

/** Control and bidi characters removed, whitespace collapsed, at most 80 characters. Empty when nothing is left. */
export function cleanCreationTitle(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_TITLE_CHARS)
    .trim();
}

const PROSE_START = /^(?:i(?:['’]ll|['’]m|['’]d| will| am| can| would)\b|sure\b|here\b|certainly\b|of course\b|okay\b|ok\b|absolutely\b|let me\b|let['’]s\b|we['’]ll\b|we will\b|great\b)/i;

/** True for assistant chatter ("I'll make a local page…") or anything too long to be a name. */
export function looksLikeProse(title: string): boolean {
  return title.length > MAX_STORED_TITLE_CHARS || PROSE_START.test(title.trim());
}

function fromPageHtml(pageHtml: string): string {
  const title = /<title[^>]*>([\s\S]{1,200}?)<\/title>/i.exec(pageHtml);
  const fromTitle = title ? finish(decodeAndClean(title[1].replace(/<[^>]*>/g, ''))) : '';
  if (fromTitle) return fromTitle;
  const h1 = /<h1[^>]*>([\s\S]{1,200}?)<\/h1>/i.exec(pageHtml);
  return h1 ? finish(decodeAndClean(h1[1].replace(/<[^>]*>/g, ''))) : '';
}

/** The title to show: the stored one, unless it reads like assistant prose; then the page's own, else "Untitled page". */
export function displayCreationTitle(stored: unknown, readPage: () => string): string {
  const clean = cleanCreationTitle(stored);
  if (clean && !looksLikeProse(clean) && clean !== 'Untitled') return clean;
  let html = '';
  try { html = readPage(); } catch { /* unreadable page */ }
  const fromPage = cleanCreationTitle(fromPageHtml(html));
  if (fromPage && !looksLikeProse(fromPage)) return fromPage;
  return 'Untitled page';
}

/** A short noun phrase for a made page: its own <title> (or first heading) if present, else the plan sentence reduced. */
export function creationTitle(pageHtml: string, summary: string): string {
  const fromPage = fromPageHtml(pageHtml);
  if (fromPage) return fromPage;
  const stripped = summary.trim().replace(LEADING, '').replace(FILLER, '');
  return finish(stripped) || finish(summary) || 'Untitled';
}
