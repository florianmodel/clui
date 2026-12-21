import type { UISchema, Workflow } from './ui-schema.js';

export interface CatalogJob {
  projectId: string;
  workflow: Workflow;
  queries: string[];
}

interface Definition {
  project: string;
  binary: string;
  id: string;
  title: string;
  input: string;
  output: string;
  args: string[];
  queries: string[];
  magic?: string;
  extraInputs?: Array<{ id: string; label: string; accept: string }>;
}

const input = '/input/file/{file}';
const output = '/output/{file.stem}';
const definitions: Definition[] = [];

function add(project: string, binary: string, id: string, title: string, ext: string, out: string,
  args: string[], queries: string[], magic?: string): void {
  definitions.push({ project, binary, id, title, input: ext, output: out, args, queries, magic });
}

const ff = (id: string, title: string, ext: string, out: string, options: string[], queries: string[], magic?: string) =>
  add('ffmpeg--ffmpeg', 'ffmpeg', id, title, ext, out, ['-nostdin', '-y', '-i', input, ...options, output + '.' + out], queries, magic);
ff('video_mp4', 'Convert video to MP4', '.mov', 'mp4', ['-c:v', 'libx264', '-c:a', 'aac'], ['convert mov to mp4', 'convert a mov video to mp4']);
ff('video_webm', 'Convert video to WebM', '.mp4', 'webm', ['-c:v', 'libvpx-vp9', '-c:a', 'libopus'], ['convert mp4 to webm', 'convert a video to webm']);
ff('video_mkv', 'Convert video to MKV', '.mp4', 'mkv', ['-c', 'copy'], ['convert mp4 to mkv']);
ff('video_mov', 'Convert video to MOV', '.mp4', 'mov', ['-c', 'copy'], ['convert mp4 to mov']);
ff('video_small', 'Compress video', '.mp4', 'mp4', ['-c:v', 'libx264', '-crf', '28', '-c:a', 'aac'], ['compress video', 'make an mp4 smaller']);
ff('video_720', 'Resize video to 720p', '.mp4', 'mp4', ['-vf', 'scale=-2:720', '-c:v', 'libx264', '-c:a', 'aac'], ['resize video to 720p']);
ff('video_gif', 'Convert video to GIF', '.mp4', 'gif', ['-vf', 'fps=10,scale=480:-1'], ['convert video to gif', 'convert mp4 to gif'], '474946');
ff('video_frame', 'Save first video frame', '.mp4', 'png', ['-frames:v', '1'], ['extract a frame from video', 'save the first video frame'], '89504e470d0a1a0a');
ff('audio_mp3', 'Convert audio to MP3', '.wav', 'mp3', ['-vn', '-c:a', 'libmp3lame'], ['convert wav to mp3', 'convert audio to mp3']);
ff('audio_wav', 'Convert audio to WAV', '.mp3', 'wav', ['-vn', '-c:a', 'pcm_s16le'], ['convert mp3 to wav', 'convert audio to wav'], '52494646');
ff('audio_flac', 'Convert audio to FLAC', '.wav', 'flac', ['-vn', '-c:a', 'flac'], ['convert wav to flac'], '664c6143');
ff('audio_ogg', 'Convert audio to Ogg', '.wav', 'ogg', ['-vn', '-c:a', 'libopus'], ['convert wav to ogg'], '4f676753');
ff('audio_m4a', 'Convert audio to M4A', '.wav', 'm4a', ['-vn', '-c:a', 'aac'], ['convert wav to m4a']);
ff('extract_mp3', 'Extract MP3 from video', '.mp4', 'mp3', ['-vn', '-c:a', 'libmp3lame'], ['extract mp3 from video', 'extract audio from video']);

const im = (id: string, title: string, ext: string, out: string, opts: string[], queries: string[], magic?: string) =>
  add('imagemagick--imagemagick', 'convert', id, title, ext, out, [input, ...opts, output + '.' + out], queries, magic);
im('png_jpg', 'Convert PNG to JPEG', '.png', 'jpg', ['-background', 'white', '-alpha', 'remove'], ['convert png to jpg', 'convert png to jpeg'], 'ffd8ff');
im('jpg_png', 'Convert JPEG to PNG', '.jpg', 'png', [], ['convert jpg to png', 'convert jpeg to png'], '89504e470d0a1a0a');
im('png_webp', 'Convert PNG to WebP', '.png', 'webp', [], ['convert png to webp'], '52494646');
im('jpg_webp', 'Convert JPEG to WebP', '.jpg', 'webp', [], ['convert jpg to webp', 'convert jpeg to webp'], '52494646');
im('webp_png', 'Convert WebP to PNG', '.webp', 'png', [], ['convert webp to png'], '89504e470d0a1a0a');
im('png_small', 'Resize PNG', '.png', 'png', ['-resize', '50%'], ['resize png', 'resize a png to half size'], '89504e470d0a1a0a');
im('jpg_small', 'Compress JPEG', '.jpg', 'jpg', ['-quality', '70'], ['compress jpg', 'compress jpeg'], 'ffd8ff');
im('png_gray', 'Make PNG grayscale', '.png', 'png', ['-colorspace', 'Gray'], ['make png grayscale'], '89504e470d0a1a0a');
im('jpg_rotate', 'Rotate JPEG', '.jpg', 'jpg', ['-rotate', '90'], ['rotate jpg 90 degrees', 'rotate jpeg 90 degrees'], 'ffd8ff');
im('png_gif', 'Convert PNG to GIF', '.png', 'gif', [], ['convert png to gif'], '474946');

const pd = (id: string, title: string, ext: string, from: string, to: string, out: string, queries: string[], magic?: string) =>
  add('jgm--pandoc', 'pandoc', id, title, ext, out, ['-f', from, '-t', to, input, '-o', output + '.' + out], queries, magic);
pd('md_html', 'Convert Markdown to HTML', '.md', 'markdown', 'html', 'html', ['convert markdown to html'], undefined);
pd('html_md', 'Convert HTML to Markdown', '.html', 'html', 'markdown', 'md', ['convert html to markdown']);
pd('md_docx', 'Convert Markdown to Word', '.md', 'markdown', 'docx', 'docx', ['convert markdown to word', 'convert markdown to docx'], '504b0304');
pd('docx_md', 'Convert Word to Markdown', '.docx', 'docx', 'markdown', 'md', ['convert word to markdown', 'convert docx to markdown']);
pd('docx_txt', 'Extract Word text', '.docx', 'docx', 'plain', 'txt', ['convert docx to text', 'extract text from word']);
pd('md_txt', 'Convert Markdown to text', '.md', 'markdown', 'plain', 'txt', ['convert markdown to text']);
pd('html_txt', 'Extract HTML text', '.html', 'html', 'plain', 'txt', ['convert html to text']);
pd('txt_html', 'Convert text to HTML', '.txt', 'markdown', 'html', 'html', ['convert text to html']);

add('tesseract-ocr--tesseract', 'tesseract', 'png_text', 'Read text from PNG', '.png', 'txt',
  [input, output], ['extract text from png', 'ocr png']);
add('tesseract-ocr--tesseract', 'tesseract', 'jpg_text', 'Read text from JPEG', '.jpg', 'txt',
  [input, output], ['extract text from jpeg', 'ocr jpg']);

add('artifexsoftware--pdf2docx', 'pdf2docx', 'pdf_docx', 'Convert PDF to Word', '.pdf', 'docx',
  ['convert', input, output + '.docx'], ['convert pdf to word', 'convert pdf to docx'], '504b0304');
add('saulpw--visidata', 'vd', 'csv_json', 'Convert CSV to JSON', '.csv', 'json',
  ['--batch', input, '-o', output + '.json'], ['convert csv to json']);
add('saulpw--visidata', 'vd', 'json_csv', 'Convert JSON to CSV', '.json', 'csv',
  ['--batch', input, '-o', output + '.csv'], ['convert json to csv']);
pd('docx_html', 'Convert Word to HTML', '.docx', 'docx', 'html', 'html', ['convert word to html']);
pd('html_docx', 'Convert HTML to Word', '.html', 'html', 'docx', 'docx', ['convert html to word'], '504b0304');
pd('txt_md', 'Convert text to Markdown', '.txt', 'markdown', 'markdown', 'md', ['convert text to markdown']);
pd('md_epub', 'Convert Markdown to EPUB', '.md', 'markdown', 'epub', 'epub', ['convert markdown to epub'], '504b0304');
pd('epub_txt', 'Extract EPUB text', '.epub', 'epub', 'plain', 'txt', ['convert epub to text']);

definitions.push({
  project: 'qpdf--qpdf', binary: 'qpdf', id: 'pdf_merge', title: 'Merge PDF files',
  input: '.pdf', output: 'pdf', magic: '255044462d',
  extraInputs: [{ id: 'second', label: 'Choose a second PDF', accept: '.pdf' }],
  args: ['--empty', '--pages', input, '/input/second/{second}', '--', '/output/merged.pdf'],
  queries: ['merge pdf files', 'merge two pdfs', 'merge pdfs'],
}, {
  project: 'qpdf--qpdf', binary: 'qpdf', id: 'pdf_split', title: 'Split PDF into pages',
  input: '.pdf', output: 'pdf', magic: '255044462d',
  args: ['--split-pages', input, '/output/page-%d.pdf'],
  queries: ['split pdf', 'split pdf into pages', 'split pdf pages'],
});

export const CATALOG_JOBS: CatalogJob[] = definitions.map(d => ({
  projectId: d.project,
  queries: d.queries,
  workflow: {
    id: d.id, name: d.title, description: d.title,
    steps: [
      { id: 'file', label: 'Choose a file', type: 'file_input', required: true, accept: d.input },
      ...(d.extraInputs ?? []).map(step => ({ ...step, type: 'file_input' as const, required: true })),
    ],
    execute: {
      executable: d.binary, args: d.args, outputDir: '/output', outputPattern: '*.' + d.output,
      outputChecks: { minBytes: 1, ...(d.magic ? { magicHex: d.magic } : {}) },
    },
  },
}));

function normalize(value: string): string {
  return value.toLowerCase().trim().replace(/[.!?]+$/, '').replace(/^please\s+/, '').replace(/\s+/g, ' ');
}

/** Match complete supported requests, keeping source and destination order significant. */
export function matchCatalogJob(intent: string): { projectId: string; workflow: Workflow } | undefined {
  const query = normalize(intent);
  if (!query) return undefined;
  const matches = CATALOG_JOBS.filter(job => job.queries.some(q => normalize(q) === query));
  if (matches.length !== 1) return undefined;
  return { projectId: matches[0].projectId, workflow: structuredClone(matches[0].workflow) };
}

export function catalogSchema(projectId: string, intent?: string): UISchema | null {
  const jobs = CATALOG_JOBS.filter(job => job.projectId.toLowerCase() === projectId.toLowerCase());
  if (!jobs.length) return null;
  const match = intent?.trim() ? matchCatalogJob(intent) : undefined;
  if (intent?.trim() && (!match || match.projectId !== jobs[0].projectId)) return null;
  const workflows = jobs.map(job => structuredClone(job.workflow));
  if (match) workflows.sort((a, b) => Number(b.id === match.workflow.id) - Number(a.id === match.workflow.id));
  const canonical = jobs[0].projectId;
  return {
    projectId: canonical, projectName: canonical.split('--')[1], description: 'Local file tools',
    version: '1', dockerImage: '', workflows,
  };
}
