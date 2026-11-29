import * as fs from 'fs';
import * as path from 'path';
import { SAMPLE_FILE_DATA } from './SampleFileData.js';

/**
 * Small, valid sample files used to try a freshly set-up job once before the
 * person ever sees it. One table of formats, no per-tool logic: a job's accept
 * list is matched against the table.
 */

const TITLE = 'CLUI sample';
const BODY = 'This is a short sample document used to test a tool.';

interface SampleFormat {
  mime: string;
  /** Produces the file bytes. */
  make: () => Buffer;
}

const text = (value: string) => () => Buffer.from(value, 'utf8');
const binary = (ext: string) => () => Buffer.from(SAMPLE_FILE_DATA[ext] ?? '', 'base64');

// ---- minimal generators (deterministic) ------------------------------------

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** Zip with stored (uncompressed) entries and a fixed timestamp. */
function makeZip(entries: Array<[string, string]>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const DOS_TIME = 0;
  const DOS_DATE = (2024 - 1980) << 9 | 1 << 5 | 1;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = crc32(data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(0, 8);
    head.writeUInt16LE(DOS_TIME, 10);
    head.writeUInt16LE(DOS_DATE, 12);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(nameBuf.length, 26);
    local.push(head, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt16LE(DOS_TIME, 12);
    cen.writeUInt16LE(DOS_DATE, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += head.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBuf, end]);
}

function makePdf(): Buffer {
  const stream = `BT /F1 20 Tf 72 700 Td (${TITLE}) Tj 0 -30 Td /F1 12 Tf (${BODY}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function makeEpub(): Buffer {
  const xhtml = (body: string) => `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${TITLE}</title></head><body>${body}</body></html>`;
  return makeZip([
    ['mimetype', 'application/epub+zip'],
    ['META-INF/container.xml', '<?xml version="1.0"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'],
    ['content.opf', `<?xml version="1.0" encoding="utf-8"?>\n<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">clui-sample</dc:identifier><dc:title>${TITLE}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2024-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>`],
    ['nav.xhtml', xhtml(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol><li><a href="chapter1.xhtml">${TITLE}</a></li></ol></nav>`)],
    ['chapter1.xhtml', xhtml(`<h1>${TITLE}</h1><p>${BODY}</p>`)],
  ]);
}

const SVG = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48" viewBox="0 0 64 48"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8844"/><stop offset="1" stop-color="#2244ff"/></linearGradient></defs><rect width="64" height="48" fill="url(#g)"/><circle cx="32" cy="24" r="12" fill="#fff"/></svg>\n`;

const image = (ext: string): SampleFormat => ({ mime: `image/${ext}`, make: binary(`.${ext}`) });

/** Everything this module can produce, keyed by lowercase extension with dot. */
const FORMATS: Record<string, SampleFormat> = {
  // images
  '.png': image('png'),
  '.jpg': { mime: 'image/jpeg', make: binary('.jpg') },
  '.jpeg': { mime: 'image/jpeg', make: binary('.jpg') },
  '.gif': image('gif'),
  '.bmp': image('bmp'),
  '.webp': image('webp'),
  '.tiff': image('tiff'),
  '.tif': { mime: 'image/tiff', make: binary('.tiff') },
  '.heic': { mime: 'image/heic', make: binary('.heic') },
  '.heif': { mime: 'image/heif', make: binary('.heic') },
  '.avif': image('avif'),
  '.svg': { mime: 'image/svg+xml', make: text(SVG) },
  // video
  '.mp4': { mime: 'video/mp4', make: binary('.mp4') },
  '.mov': { mime: 'video/quicktime', make: binary('.mov') },
  '.m4v': { mime: 'video/x-m4v', make: binary('.m4v') },
  '.webm': { mime: 'video/webm', make: binary('.webm') },
  '.mkv': { mime: 'video/x-matroska', make: binary('.mkv') },
  '.avi': { mime: 'video/x-msvideo', make: binary('.avi') },
  // audio
  '.mp3': { mime: 'audio/mpeg', make: binary('.mp3') },
  '.wav': { mime: 'audio/wav', make: binary('.wav') },
  '.m4a': { mime: 'audio/mp4', make: binary('.m4a') },
  '.aac': { mime: 'audio/aac', make: binary('.aac') },
  '.ogg': { mime: 'audio/ogg', make: binary('.ogg') },
  '.flac': { mime: 'audio/flac', make: binary('.flac') },
  // documents
  '.pdf': { mime: 'application/pdf', make: makePdf },
  '.txt': { mime: 'text/plain', make: text(`${TITLE}\n\n${BODY}\n`) },
  '.md': { mime: 'text/markdown', make: text(`# ${TITLE}\n\n${BODY}\n\n- one\n- two\n`) },
  '.html': { mime: 'text/html', make: text(`<!doctype html>\n<html><head><meta charset="utf-8"><title>${TITLE}</title></head><body><h1>${TITLE}</h1><p>${BODY}</p></body></html>\n`) },
  '.htm': { mime: 'text/html', make: text(`<!doctype html>\n<html><head><meta charset="utf-8"><title>${TITLE}</title></head><body><h1>${TITLE}</h1><p>${BODY}</p></body></html>\n`) },
  '.csv': { mime: 'text/csv', make: text('name,count,price\napple,3,1.25\npear,5,2.50\nplum,2,0.75\n') },
  '.json': { mime: 'application/json', make: text(`${JSON.stringify({ title: TITLE, items: [{ name: 'apple', count: 3 }, { name: 'pear', count: 5 }] }, null, 2)}\n`) },
  '.xml': { mime: 'application/xml', make: text(`<?xml version="1.0" encoding="UTF-8"?>\n<document><title>${TITLE}</title><body>${BODY}</body></document>\n`) },
  '.rtf': { mime: 'application/rtf', make: text(`{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Helvetica;}}\\f0\\fs36 ${TITLE}\\par\\fs24 ${BODY}\\par}\n`) },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', make: binary('.docx') },
  '.odt': { mime: 'application/vnd.oasis.opendocument.text', make: binary('.odt') },
  '.epub': { mime: 'application/epub+zip', make: makeEpub },
  // archives
  '.zip': { mime: 'application/zip', make: () => makeZip([['sample.txt', `${BODY}\n`], ['notes/readme.txt', `${TITLE}\n`]]) },
};

/** Order tried when the job accepts anything, or a whole category. */
const PREFERENCE = [
  '.txt', '.png', '.jpg', '.pdf', '.mp4', '.mp3', '.wav', '.docx', '.csv', '.json', '.md', '.html', '.xml',
  '.gif', '.bmp', '.webp', '.tiff', '.heic', '.avif', '.svg', '.mov', '.m4v', '.webm', '.mkv', '.avi',
  '.m4a', '.aac', '.ogg', '.flac', '.rtf', '.odt', '.epub', '.zip', '.jpeg', '.heif', '.tif', '.htm',
];

const MIME_TO_EXTS: Map<string, string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const ext of PREFERENCE) {
    const mime = FORMATS[ext]?.mime;
    if (mime) map.set(mime, [...(map.get(mime) ?? []), ext]);
  }
  return map;
})();

/** Extensions (lowercase, with dot) this module can produce a valid sample for. */
export function sampleExtensions(): string[] {
  return Object.keys(FORMATS);
}

/**
 * Turn an accept list into the candidate extensions, in order. Understands
 * ".png", "png", "image/*", "image/png", "*", "*\/*" and odd spacing/casing.
 * Returns null when everything is accepted.
 */
function candidates(accept: string | undefined): string[] | null {
  const tokens = (accept ?? '').split(/[,\s;]+/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) return null;
  const out: string[] = [];
  const add = (ext: string) => { if (FORMATS[ext] && !out.includes(ext)) out.push(ext); };
  for (const token of tokens) {
    if (token === '*' || token === '*/*' || token === '.*') return null;
    if (token.includes('/')) {
      const [type, sub] = token.split('/');
      if (sub === '*') {
        for (const ext of PREFERENCE) if (FORMATS[ext].mime.startsWith(`${type}/`)) add(ext);
      } else {
        for (const ext of MIME_TO_EXTS.get(token) ?? []) add(ext);
        if (sub === 'jpg') add('.jpg');
      }
      continue;
    }
    add(token.startsWith('.') ? token : `.${token}`);
  }
  return out;
}

/**
 * Write one small, valid sample file whose type the job accepts into `dir`.
 * `accept` is the job's comma-separated accept list (".png,.jpg") or undefined (any).
 * `preferExt` (e.g. ".heic") is tried first when given and producible.
 * Returns the written path, or null when no accepted type can be produced.
 */
export function writeSampleFile(accept: string | undefined, dir: string, preferExt?: string): string | null {
  const accepted = candidates(accept);
  const order = accepted ?? PREFERENCE;
  const prefer = preferExt ? (preferExt.toLowerCase().startsWith('.') ? preferExt.toLowerCase() : `.${preferExt.toLowerCase()}`) : undefined;
  const ordered = prefer && FORMATS[prefer] && (!accepted || accepted.includes(prefer))
    ? [prefer, ...order.filter((e) => e !== prefer)]
    : order;
  for (const ext of ordered) {
    const bytes = FORMATS[ext]?.make();
    if (!bytes || bytes.length === 0) continue;
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `sample${ext}`);
    fs.writeFileSync(target, bytes);
    return target;
  }
  return null;
}
