export interface CuratedTool {
  owner: string;
  repo: string;
  icon: string;
  description: string;
  why: string;
  keywords: string[];
}

export const CURATED_TOOLS: CuratedTool[] = [
  {
    owner: 'FFmpeg', repo: 'FFmpeg',
    icon: '🎬',
    description: 'Convert, compress, trim and change video and audio files. Works with almost every format.',
    why: 'Industry-standard video and audio processing that handles virtually every format.',
    keywords: ['video', 'ffmpeg', 'compress', 'transcode', 'convert', 'mp4', 'mkv', 'avi', 'mov', 'h264', 'h265', 'hevc', 'encode', 'decode', 'stream', 'clip', 'trim', 'cut', 'merge', 'audio', 'mp3', 'aac', 'gif', 'webm'],
  },
  {
    owner: 'yt-dlp', repo: 'yt-dlp',
    icon: '📺',
    description: 'Download videos and audio from YouTube and thousands of other sites.',
    why: 'Reliable video downloader supporting many sites including YouTube, Vimeo, Twitter, and TikTok.',
    keywords: ['download', 'youtube', 'video', 'yt', 'yt-dlp', 'ytdl', 'vimeo', 'twitter', 'instagram', 'tiktok', 'twitch', 'stream', 'url', 'web'],
  },
  {
    owner: 'ImageMagick', repo: 'ImageMagick',
    icon: '🖼️',
    description: 'Resize, convert, rotate and edit images and photos, one or many at a time.',
    why: 'Swiss-army knife for image processing with strong batch resize and conversion workflows.',
    keywords: ['image', 'photo', 'resize', 'convert', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'tiff', 'bmp', 'svg', 'thumbnail', 'crop', 'rotate', 'compress', 'magick', 'batch'],
  },
  {
    owner: 'jgm', repo: 'pandoc',
    icon: '📝',
    description: 'Convert documents between formats like Word, PDF, Markdown and web pages.',
    why: 'The go-to tool for converting documents between common text formats.',
    keywords: ['document', 'convert', 'markdown', 'html', 'pdf', 'word', 'docx', 'latex', 'epub', 'pandoc', 'text', 'rst', 'asciidoc', 'format'],
  },
  {
    owner: 'tesseract-ocr', repo: 'tesseract',
    icon: '🔍',
    description: 'Read the text in images and scanned documents (OCR), in over 100 languages.',
    why: 'Strong fit for extracting readable text from images, scanned PDFs, or screenshots.',
    keywords: ['ocr', 'text', 'extract', 'scan', 'image', 'pdf', 'tesseract', 'recognize', 'recognition', 'handwriting', 'document', 'read'],
  },
  {
    owner: 'Stirling-Tools', repo: 'Stirling-PDF',
    icon: '📄',
    description: 'Split, merge, convert and edit PDF files.',
    why: 'All-in-one PDF toolkit for merging, splitting, compressing, rotating, and converting PDFs.',
    keywords: ['pdf', 'merge', 'split', 'compress', 'rotate', 'convert', 'extract', 'pages', 'watermark', 'encrypt', 'decrypt', 'password', 'document'],
  },
  {
    owner: 'py-pdf', repo: 'pypdf',
    icon: '📑',
    description: 'Split, merge, crop and rotate PDF pages.',
    why: 'Simple and reliable PDF manipulation for splitting, merging, and extracting pages.',
    keywords: ['pdf', 'merge', 'split', 'extract', 'pages', 'crop', 'rotate', 'python', 'pypdf'],
  },
  {
    owner: 'HandBrake', repo: 'HandBrake',
    icon: '📦',
    description: 'Convert and compress videos so they play everywhere and take less space.',
    why: 'Great for compressing large video files while keeping quality reasonable.',
    keywords: ['video', 'compress', 'transcode', 'encode', 'h264', 'h265', 'mp4', 'mkv', 'handbrake', 'reduce', 'size', 'quality', 'bluray', 'dvd'],
  },
  {
    owner: 'lovell', repo: 'sharp',
    icon: '⚡',
    description: 'Quickly resize and convert images.',
    why: 'Blazing-fast image resizing and format conversion for batch workflows.',
    keywords: ['image', 'resize', 'convert', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'sharp', 'thumbnail', 'batch', 'optimize', 'compress'],
  },
  {
    owner: 'svg', repo: 'svgo',
    icon: '🎨',
    description: 'Make SVG images smaller without changing how they look.',
    why: 'A good fit for reducing SVG file sizes without visible quality loss.',
    keywords: ['svg', 'optimize', 'compress', 'minify', 'vector', 'image', 'clean', 'reduce', 'size'],
  },
  {
    owner: 'mozilla', repo: 'mozjpeg',
    icon: '🖼️',
    description: 'Make JPEG photos smaller at the same visual quality.',
    why: 'Excellent for shrinking JPEG file sizes for the web.',
    keywords: ['jpeg', 'jpg', 'compress', 'optimize', 'image', 'web', 'size', 'reduce', 'quality', 'mozjpeg'],
  },
  {
    owner: 'kornelski', repo: 'gifski',
    icon: '🎞️',
    description: 'Turn a video into a high-quality GIF.',
    why: 'Strong choice for making smooth, high-quality GIFs from video clips.',
    keywords: ['gif', 'animate', 'animation', 'convert', 'video', 'frames', 'gifski', 'create'],
  },
  {
    owner: 'bbc', repo: 'audiowaveform',
    icon: '🔊',
    description: 'Draw a waveform picture from an audio file such as MP3 or WAV.',
    why: 'Good for turning audio into waveform images or peak data.',
    keywords: ['audio', 'waveform', 'visualize', 'mp3', 'wav', 'flac', 'ogg', 'image', 'peaks', 'sound'],
  },
  {
    owner: 'saulpw', repo: 'visidata',
    icon: '📊',
    description: 'Look through, clean up and convert spreadsheets and data files like CSV and Excel.',
    why: 'A good fit for inspecting and converting tabular data files quickly.',
    keywords: ['data', 'csv', 'json', 'excel', 'table', 'explore', 'convert', 'clean', 'tsv', 'spreadsheet', 'filter', 'sort'],
  },
  {
    owner: 'aristocratos', repo: 'btop',
    icon: '📈',
    description: 'See what is using the processor, memory and disk on your computer.',
    why: 'Useful when the goal is watching live system resource usage.',
    keywords: ['monitor', 'system', 'cpu', 'memory', 'disk', 'network', 'process', 'resource', 'performance', 'stats'],
  },
  {
    owner: 'nicowillis', repo: 'croc',
    icon: '🐊',
    description: 'Send files securely from one computer to another.',
    why: 'Simple, fast, and encrypted file transfer between two computers.',
    keywords: ['transfer', 'send', 'file', 'share', 'network', 'receive', 'copy', 'croc', 'peer'],
  },
  {
    owner: 'BurntSushi', repo: 'ripgrep',
    icon: '🔎',
    description: 'Search for text inside all the files in a folder.',
    why: 'Extremely fast search across files when you need to find text in a folder.',
    keywords: ['search', 'grep', 'find', 'text', 'regex', 'files', 'directory', 'ripgrep', 'rg', 'pattern'],
  },
];

function tokenize(input: string | string[]): string[] {
  const raw = Array.isArray(input) ? input.join(' ') : input;
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

export function findCuratedToolMatches(query: string | string[], limit = 3): CuratedTool[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const scored = CURATED_TOOLS.map((tool) => {
    let score = 0;
    // Match whole words. Short fragments in a sentence must not vote for
    // unrelated tools just because they occur inside English descriptions.
    const words = new Set(tokenize([tool.description, tool.why]));
    for (const token of new Set(tokens)) {
      if (token === tool.repo.toLowerCase()) score += 7;
      else if (tool.keywords.includes(token)) score += 4;
      else if (token.length > 3 && token.endsWith('s') && tool.keywords.includes(token.slice(0, -1))) score += 3;
      else if (token.length > 3 && tool.keywords.some(keyword => keyword.length >= 4 && token.startsWith(keyword))) score += 2;
      else if (token.length >= 5 && words.has(token)) score += 1;
    }

    return { tool, score };
  });

  return scored
    .filter((entry) => entry.score >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.tool);
}

/** Names people know these tools by; generated names would read "Yt Dlp". */
const KNOWN_NAMES: Record<string, string> = {
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'FFmpeg',
  imagemagick: 'ImageMagick',
  pandoc: 'Pandoc',
  tesseract: 'Tesseract',
  'stirling-pdf': 'Stirling PDF',
  pypdf: 'pypdf',
  handbrake: 'HandBrake',
  sharp: 'sharp',
  svgo: 'SVGO',
  mozjpeg: 'MozJPEG',
  gifski: 'gifski',
  audiowaveform: 'audiowaveform',
  visidata: 'VisiData',
  btop: 'btop',
  croc: 'croc',
  ripgrep: 'ripgrep',
};

export function friendlyProjectName(repo: string): string {
  const known = KNOWN_NAMES[repo.toLowerCase()];
  if (known) return known;
  return repo.replace(/[-_]/g, ' ').replace(/\b\w/g, (char) => char.toUpperCase());
}

export function getToolIconForRepo(repo: string): string {
  const lower = repo.toLowerCase();
  if (lower.includes('ffmpeg') || lower.includes('video')) return '🎬';
  if (lower.includes('image') || lower.includes('magick')) return '🖼️';
  if (lower.includes('pdf')) return '📄';
  if (lower.includes('audio') || lower.includes('mp3')) return '🎵';
  if (lower.includes('yt') || lower.includes('youtube')) return '📺';
  if (lower.includes('pandoc') || lower.includes('doc')) return '📝';
  if (lower.includes('zip') || lower.includes('compress')) return '📦';
  return '⚙️';
}
