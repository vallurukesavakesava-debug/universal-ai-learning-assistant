import mammoth from 'mammoth';
import JSZip from 'jszip';
import net from 'node:net';
import dns from 'node:dns/promises';
import {
  GeminiApiError,
  MediaResolution,
  VideoMetadataContentLayer,
  generateWithRetry,
  getModelConfig,
  Type,
  safeParseJson,
} from './gemini.ts';
import { makeCacheKey, withCacheAndDedup } from './cache.ts';

export const MAX_FILE_BYTES = 18 * 1024 * 1024; // 18 MB
export const MAX_TEXT_CHARS = 120_000;

export interface ExtractedVisual {
  id: string;
  label: string;
  dataUrl: string;
  location: string;
  caption?: string;
}

export interface IngestedContent {
  sourceType:
    | 'youtube'
    | 'video_url'
    | 'pdf'
    | 'docx'
    | 'pptx'
    | 'txt'
    | 'image'
    | 'text'
    | 'website'
    | 'audio'
    | 'topic';
  title: string;
  sourceLabel: string;
  detectedLanguage: string;
  text: string;
  wordCount: number;
  pageOrSlideCount?: number;
  truncated?: boolean;
  mediaInline?: {
    mimeType: string;
    data: string;
  };
  extractedVisuals: ExtractedVisual[];
  youtubeVideoId?: string;
  groundingSources?: { title: string; uri: string }[];
  cached?: boolean;
  modelUsed?: string;
}

const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.pptx',
  '.ppt',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.js',
  '.ts',
  '.py',
  '.java',
  '.cpp',
  '.html',
  '.css',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.webm',
]);

export function getFileExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

export function isAllowedFile(filename: string): boolean {
  return ALLOWED_EXTENSIONS.has(getFileExtension(filename));
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function truncateSafely(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_TEXT_CHARS) {
    return { text, truncated: false };
  }
  return {
    text: text.slice(0, MAX_TEXT_CHARS),
    truncated: true,
  };
}

function isPrivateIpAddress(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    if (parts[0] === 0 || parts[0] >= 224) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80') ||
      lower.startsWith('::ffff:127.') ||
      lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') ||
      lower.startsWith('::ffff:169.254.')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

function isPrivateOrBlockedHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal' ||
    lower === '0.0.0.0' ||
    lower === '::1'
  ) {
    return true;
  }

  if (net.isIP(lower)) {
    return isPrivateIpAddress(lower);
  }
  return false;
}

export function validateExternalUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new GeminiApiError({
      message: 'Please enter a valid web or video URL starting with https://',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GeminiApiError({
      message: 'Only http:// and https:// URLs are supported.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new GeminiApiError({
      message: 'Local or private network addresses cannot be accessed.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  return parsed;
}

async function assertPublicDns(hostname: string): Promise<void> {
  if (isPrivateOrBlockedHost(hostname)) {
    throw new GeminiApiError({
      message: 'Local or private network addresses cannot be accessed.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  try {
    const records = await dns.lookup(hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
      throw new GeminiApiError({
        message: 'That URL resolves to a restricted network address and cannot be fetched.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
  } catch (err) {
    if (err instanceof GeminiApiError) throw err;
    throw new GeminiApiError({
      message: `Could not reach website host "${hostname}". Please verify the URL is correct and public.`,
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
}

export function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[a-zA-Z0-9_-]{6,16}$/.test(id) ? id : null;
  }
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,16}$/.test(v)) return v;
    const segments = url.pathname.split('/').filter(Boolean);
    if (
      (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') &&
      segments[1]
    ) {
      return /^[a-zA-Z0-9_-]{6,16}$/.test(segments[1]) ? segments[1] : null;
    }
  }
  return null;
}

/**
 * Zero-API local language detector using Unicode script ranges & common word markers.
 */
export function detectLanguageLocally(sampleText: string): string {
  const sample = sampleText.slice(0, 2000).trim();
  if (!sample) return 'English';

  const scriptRules: Array<{ name: string; regex: RegExp }> = [
    { name: 'Telugu', regex: /[\u0C00-\u0C7F]/g },
    { name: 'Hindi', regex: /[\u0900-\u097F]/g },
    { name: 'Tamil', regex: /[\u0B80-\u0BFF]/g },
    { name: 'Kannada', regex: /[\u0C80-\u0CFF]/g },
    { name: 'Malayalam', regex: /[\u0D00-\u0D7F]/g },
    { name: 'Bengali', regex: /[\u0980-\u09FF]/g },
    { name: 'Gujarati', regex: /[\u0A80-\u0AFF]/g },
    { name: 'Punjabi', regex: /[\u0A00-\u0A7F]/g },
    { name: 'Odia', regex: /[\u0B00-\u0B7F]/g },
    { name: 'Japanese', regex: /[\u3040-\u30FF]/g },
    { name: 'Korean', regex: /[\uAC00-\uD7AF]/g },
    { name: 'Chinese', regex: /[\u4E00-\u9FFF]/g },
    { name: 'Arabic', regex: /[\u0600-\u06FF]/g },
    { name: 'Russian', regex: /[\u0400-\u04FF]/g },
    { name: 'Greek', regex: /[\u0370-\u03FF]/g },
    { name: 'Hebrew', regex: /[\u0590-\u05FF]/g },
    { name: 'Thai', regex: /[\u0E00-\u0E7F]/g },
  ];

  let bestScript: { name: string; count: number } | null = null;
  for (const rule of scriptRules) {
    const matches = sample.match(rule.regex);
    if (matches && matches.length >= 3) {
      if (!bestScript || matches.length > bestScript.count) {
        bestScript = { name: rule.name, count: matches.length };
      }
    }
  }
  if (bestScript) {
    if (
      bestScript.name === 'Arabic' &&
      /[\u0679\u067E\u0686\u0688\u0691\u0698\u06A9\u06AF\u06BA\u06BE\u06C1\u06D2]/.test(sample)
    ) {
      return 'Urdu';
    }
    return bestScript.name;
  }

  const lower = ` ${sample.toLowerCase()} `;
  if (
    /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(sample)
  ) {
    return 'Vietnamese';
  }
  if (/\b(el|la|los|las|para|con|una|que|por|está|son)\b/.test(lower) && /[ñáéíóú¿¡]/.test(lower)) {
    return 'Spanish';
  }
  if (/\b(le|la|les|des|une|pour|avec|dans|est|sont|être)\b/.test(lower) && /[éèêçàù]/.test(lower)) {
    return 'French';
  }
  if (/\b(der|die|das|und|ist|ein|eine|mit|für|nicht|werden)\b/.test(lower) && /[äöüß]/.test(lower)) {
    return 'German';
  }
  if (/\b(não|para|com|uma|que|são|está|também|como)\b/.test(lower) && /[ãõçáéíóú]/.test(lower)) {
    return 'Portuguese';
  }

  return 'English';
}

async function extractZipMediaImages(
  zip: JSZip,
  mediaPrefix: string,
  locationPrefix: string
): Promise<ExtractedVisual[]> {
  const visuals: ExtractedVisual[] = [];
  const entries = Object.keys(zip.files)
    .filter((name) => name.startsWith(mediaPrefix) && /\.(png|jpe?g|webp)$/i.test(name))
    .slice(0, 6);

  for (let i = 0; i < entries.length; i++) {
    const name = entries[i];
    const file = zip.files[name];
    if (!file) continue;
    const buf = await file.async('nodebuffer');
    if (buf.length === 0 || buf.length > 3 * 1024 * 1024) continue;
    const ext = getFileExtension(name);
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    visuals.push({
      id: `vis-${i + 1}`,
      label: `Embedded Figure ${i + 1}`,
      dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      location: `${locationPrefix} Media ${i + 1}`,
    });
  }
  return visuals;
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => {
      const code = Number(n);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    });
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractReadableTextFromHtml(html: string, fallbackTitle: string): {
  title: string;
  text: string;
} {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([\s\S]*?)["']/i
  );
  const rawTitle = decodeHtmlEntities(
    (ogTitleMatch?.[1] || titleMatch?.[1] || fallbackTitle).replace(/\s+/g, ' ').trim()
  );

  // Prefer <article> or <main> content block when substantial
  const articleMatch = html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i);
  let body = articleMatch?.[1] || mainMatch?.[1] || html;

  // Strip scripts, styles, comments, nav, footer, header, aside, svg, noscript
  body = body
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|iframe|form|nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|br|section|article|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const cleaned = decodeHtmlEntities(body)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // If <article>/<main> had almost nothing, fall back to full <body>
  if (cleaned.length < 180 && (articleMatch || mainMatch)) {
    const bodyTag = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html;
    const fullClean = decodeHtmlEntities(
      bodyTag
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|svg|iframe|form|nav|footer)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter((line) => line.length > 0)
      .join('\n\n')
      .trim();
    return { title: rawTitle || fallbackTitle, text: fullClean };
  }

  return { title: rawTitle || fallbackTitle, text: cleaned };
}

/**
 * Direct SSRF-safe HTTP/HTML fetch for readable web articles (fast, 0 Gemini calls).
 */
async function fetchWebsiteReadableContent(url: URL): Promise<{
  ok: boolean;
  title: string;
  text: string;
  status: number;
  contentType: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    let currentUrl = url.toString();
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop++) {
      const parsedHop = validateExternalUrl(currentUrl);
      await assertPublicDns(parsedHop.hostname);
      res = await fetch(currentUrl, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; UniversalAILearningAssistant/1.0; +https://example.org)',
          Accept: 'text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.5',
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!res || !res.ok) {
      return {
        ok: false,
        title: url.hostname,
        text: '',
        status: res?.status ?? 0,
        contentType: res?.headers.get('content-type') || '',
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (
      !contentType.includes('text/html') &&
      !contentType.includes('text/plain') &&
      !contentType.includes('application/xhtml+xml') &&
      !contentType.includes('application/json')
    ) {
      return { ok: false, title: url.hostname, text: '', status: res.status, contentType };
    }

    const rawBody = (await res.text()).slice(0, 1_500_000);
    if (!rawBody.trim()) {
      return { ok: false, title: url.hostname, text: '', status: res.status, contentType };
    }

    if (contentType.includes('text/plain') || contentType.includes('application/json')) {
      return {
        ok: rawBody.trim().length > 40,
        title: url.hostname,
        text: rawBody.trim(),
        status: res.status,
        contentType,
      };
    }

    const { title, text } = extractReadableTextFromHtml(rawBody, url.hostname);
    return {
      ok: text.length >= 160,
      title,
      text,
      status: res.status,
      contentType,
    };
  } catch {
    return { ok: false, title: url.hostname, text: '', status: 0, contentType: '' };
  } finally {
    clearTimeout(timer);
  }
}

export async function processUploadedFile(file: {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
}): Promise<IngestedContent> {
  if (!file || !file.originalname) {
    throw new GeminiApiError({
      message: 'Please select a valid non-empty file to upload.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  const ext = getFileExtension(file.originalname);
  if (!isAllowedFile(file.originalname)) {
    throw new GeminiApiError({
      message: `Unsupported file format (${ext || file.mimetype}). Supported formats: PDF, DOCX, PPTX, TXT, JPG, PNG, WEBP, MP3, WAV, M4A, OGG, WEBM.`,
      httpStatus: 400,
      code: 'UNSUPPORTED_FILE_FORMAT',
      retryable: false,
    });
  }
  if (!file.buffer || file.buffer.length === 0) {
    throw new GeminiApiError({
      message: `The uploaded file "${file.originalname}" is empty (0 bytes). Please select a valid file containing data.`,
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  if (file.buffer.length > MAX_FILE_BYTES) {
    throw new GeminiApiError({
      message: 'File exceeds the 18 MB limit. Please upload a smaller file or split the document.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  // 1. Plain text / code files — ZERO Gemini API calls!
  if (
    ['.txt', '.md', '.csv', '.json', '.js', '.ts', '.py', '.java', '.cpp', '.html', '.css'].includes(
      ext
    )
  ) {
    const raw = file.buffer.toString('utf-8').trim();
    if (!raw) {
      throw new GeminiApiError({
        message: 'This text file appears to be empty. Please upload a file with readable content.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    const { text, truncated } = truncateSafely(raw);
    const detectedLanguage = detectLanguageLocally(text);
    return {
      sourceType: 'txt',
      title: file.originalname,
      sourceLabel: `${file.originalname} (${(file.buffer.length / 1024).toFixed(1)} KB)`,
      detectedLanguage,
      text,
      wordCount: countWords(text),
      truncated,
      extractedVisuals: [],
    };
  }

  // 2. Word documents (DOCX) — ZERO Gemini API calls!
  if (ext === '.docx') {
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    const rawText = result.value?.trim() || '';
    if (!rawText) {
      throw new GeminiApiError({
        message:
          'No readable text could be extracted from this Word document. If it contains scanned images, try exporting it as a PDF or uploading page images.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    let extractedVisuals: ExtractedVisual[] = [];
    try {
      const zip = await JSZip.loadAsync(file.buffer);
      extractedVisuals = await extractZipMediaImages(zip, 'word/media/', 'Document');
    } catch {
      extractedVisuals = [];
    }
    const { text, truncated } = truncateSafely(rawText);
    const detectedLanguage = detectLanguageLocally(text);
    return {
      sourceType: 'docx',
      title: file.originalname,
      sourceLabel: `${file.originalname} · DOCX`,
      detectedLanguage,
      text,
      wordCount: countWords(text),
      truncated,
      extractedVisuals,
    };
  }

  // 3. PowerPoint presentations (PPTX / PPT) — ZERO Gemini API calls!
  if (ext === '.pptx' || ext === '.ppt') {
    if (ext === '.ppt') {
      throw new GeminiApiError({
        message:
          'Legacy binary .ppt files cannot be parsed directly. Please save the presentation as .pptx or export as PDF and upload again.',
        httpStatus: 400,
        code: 'UNSUPPORTED_FILE_FORMAT',
        retryable: false,
      });
    }
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(file.buffer);
    } catch {
      throw new GeminiApiError({
        message:
          'Could not read this PPTX file. Please ensure it is a valid PowerPoint (.pptx) archive.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const slideNames = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
        return na - nb;
      });

    const slideTexts: string[] = [];
    for (let i = 0; i < slideNames.length; i++) {
      const xml = await zip.files[slideNames[i]].async('string');
      const matches = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((m) =>
        decodeXmlEntities(m[1]).trim()
      );
      const slideContent = matches.filter(Boolean).join(' ');
      if (slideContent) {
        slideTexts.push(`--- Slide ${i + 1} ---\n${slideContent}`);
      }
    }

    const extractedVisuals = await extractZipMediaImages(zip, 'ppt/media/', 'Slide');
    const rawText = slideTexts.join('\n\n');
    if (!rawText && extractedVisuals.length === 0) {
      throw new GeminiApiError({
        message:
          'No readable text or images were found in this presentation. Try exporting it as PDF.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    const { text, truncated } = truncateSafely(rawText || 'Presentation contains visual slides.');
    const detectedLanguage = detectLanguageLocally(text);
    return {
      sourceType: 'pptx',
      title: file.originalname,
      sourceLabel: `${file.originalname} · ${slideNames.length} slides`,
      detectedLanguage,
      text,
      wordCount: countWords(text),
      pageOrSlideCount: slideNames.length,
      truncated,
      extractedVisuals,
    };
  }

  // 4. PDF documents — single cached extraction call; verified non-empty base64
  if (ext === '.pdf') {
    const base64 = file.buffer.toString('base64');
    if (!base64 || base64.length < 16) {
      throw new GeminiApiError({
        message: 'PDF file data is empty or corrupted. Please re-export the PDF and try again.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    const cacheKey = makeCacheKey('ingest-pdf', {
      name: file.originalname,
      size: file.buffer.length,
      head: base64.slice(0, 256),
      tail: base64.slice(-256),
    });

    const { value, cached } = await withCacheAndDedup(cacheKey, {}, async () => {
      const { response, modelUsed } = await generateWithRetry(
        {
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: base64,
                },
              },
              {
                text: `Extract and organize all readable text, headings, formulas, tables, and descriptions of important diagrams/charts from this PDF document with page markers (e.g., [Page 1]). Also detect the primary language, a concise title, and estimated page count. Return JSON only.`,
              },
            ],
          },
          config: {
            ...(file.buffer.length > 2 * 1024 * 1024
              ? { mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                detectedLanguage: { type: Type.STRING },
                pageCount: { type: Type.INTEGER },
                extractedText: { type: Type.STRING },
              },
              required: ['title', 'detectedLanguage', 'pageCount', 'extractedText'],
            },
          },
        },
        { tier: 'lite', allowSupportedFallback: true }
      );

      const parsed = safeParseJson<{
        title: string;
        detectedLanguage: string;
        pageCount: number;
        extractedText: string;
      }>(response.text, {
        title: file.originalname,
        detectedLanguage: 'English',
        pageCount: 1,
        extractedText: response.text || '',
      });

      const { text, truncated } = truncateSafely(parsed.extractedText || '');
      if (!text.trim()) {
        throw new GeminiApiError({
          message: 'No readable text could be extracted from this PDF.',
          httpStatus: 422,
          code: 'INVALID_REQUEST',
          retryable: false,
        });
      }
      return {
        sourceType: 'pdf' as const,
        title: parsed.title || file.originalname,
        sourceLabel: `${file.originalname} · ${parsed.pageCount || 1} pages`,
        detectedLanguage: parsed.detectedLanguage || detectLanguageLocally(text),
        text,
        wordCount: countWords(text),
        pageOrSlideCount: parsed.pageCount || 1,
        truncated,
        extractedVisuals: [],
        modelUsed,
      };
    });

    return { ...value, cached };
  }

  // 5. Images (JPG, PNG, WEBP) — cached vision extraction; verified non-empty base64
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    const base64 = file.buffer.toString('base64');
    if (!base64 || base64.length < 16) {
      throw new GeminiApiError({
        message: 'Image file data is empty or corrupted. Please choose another image.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    const cacheKey = makeCacheKey('ingest-img', {
      name: file.originalname,
      size: file.buffer.length,
      head: base64.slice(0, 256),
    });

    const { value, cached } = await withCacheAndDedup(cacheKey, {}, async () => {
      const { response, modelUsed } = await generateWithRetry(
        {
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: mime,
                  data: base64,
                },
              },
              {
                text: `Analyze this image thoroughly for a learner. Transcribe any visible text, equations, labels, or diagrams, identify the main subject, and describe every important concept shown. Detect the language of any text (default English). Return JSON only.`,
              },
            ],
          },
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                detectedLanguage: { type: Type.STRING },
                subject: { type: Type.STRING },
                extractedText: { type: Type.STRING },
                caption: { type: Type.STRING },
              },
              required: ['title', 'detectedLanguage', 'subject', 'extractedText', 'caption'],
            },
          },
        },
        { tier: 'lite', allowSupportedFallback: true }
      );

      const parsed = safeParseJson<{
        title: string;
        detectedLanguage: string;
        subject: string;
        extractedText: string;
        caption: string;
      }>(response.text, {
        title: file.originalname,
        detectedLanguage: 'English',
        subject: 'Uploaded Visual',
        extractedText: response.text || '',
        caption: 'Analyzed visual content',
      });

      const body = (parsed.extractedText || parsed.caption || '').trim();
      return {
        sourceType: 'image' as const,
        title: parsed.title || file.originalname,
        sourceLabel: `${file.originalname} · Image`,
        detectedLanguage: parsed.detectedLanguage || detectLanguageLocally(body),
        text: body,
        wordCount: countWords(body),
        mediaInline: base64.length < 3_000_000 ? { mimeType: mime, data: base64 } : undefined,
        extractedVisuals: [
          {
            id: 'uploaded-image-1',
            label: parsed.subject || file.originalname,
            dataUrl: `data:${mime};base64,${base64}`,
            location: 'Uploaded Image',
            caption: parsed.caption,
          },
        ],
        modelUsed,
      };
    });

    return { ...value, cached };
  }

  // 6. Audio files (MP3, WAV, M4A, OGG, WEBM) via v1beta transcribe model
  if (['.mp3', '.wav', '.m4a', '.ogg', '.webm'].includes(ext)) {
    const mimeMap: Record<string, string> = {
      '.mp3': 'audio/mp3',
      '.wav': 'audio/wav',
      '.m4a': 'audio/mp4',
      '.ogg': 'audio/ogg',
      '.webm': 'audio/webm',
    };
    const mime = mimeMap[ext] || 'audio/mp3';
    const base64 = file.buffer.toString('base64');
    if (!base64 || base64.length < 64) {
      throw new GeminiApiError({
        message: 'Audio file is empty or too short to transcribe.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }
    const cfg = getModelConfig();
    const cacheKey = makeCacheKey('ingest-audio', {
      name: file.originalname,
      size: file.buffer.length,
      head: base64.slice(0, 256),
    });

    const { value, cached } = await withCacheAndDedup(cacheKey, {}, async () => {
      // Primary: v1beta gemini-3.5-transcribe (fixes v1 HTTP 404!)
      let transcript = '';
      let modelUsed = cfg.TRANSCRIBE;
      try {
        const res = await generateWithRetry(
          {
            model: cfg.TRANSCRIBE,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: mime,
                    data: base64,
                  },
                },
                {
                  text: 'Transcribe this audio accurately in its original spoken language. Include speaker changes or section breaks where helpful.',
                },
              ],
            },
          },
          { apiVersion: 'v1beta', maxAttempts: 2 }
        );
        transcript = res.response.text?.trim() || '';
        modelUsed = res.modelUsed;
      } catch (transcribeErr: unknown) {
        const classified = classifyErrorSafely(transcribeErr);
        if (classified.code === 'MISSING_API_KEY' || classified.code === 'INVALID_API_KEY') {
          throw classified;
        }
        // Fallback: multimodal transcription via fast general model if transcribe returns empty/404/429
        console.warn(`[Audio Ingest] ${cfg.TRANSCRIBE} failed (${classified.code}), falling back to ${cfg.LITE}`);
        const fb = await generateWithRetry(
          {
            model: cfg.LITE,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: mime,
                    data: base64,
                  },
                },
                {
                  text: 'Transcribe all spoken words from this audio accurately in the original spoken language.',
                },
              ],
            },
          },
          { allowSupportedFallback: true, maxAttempts: 2 }
        );
        transcript = fb.response.text?.trim() || '';
        modelUsed = fb.modelUsed;
      }

      if (!transcript) {
        throw new GeminiApiError({
          message:
            'No spoken dialogue could be transcribed from this audio file. Please verify the file contains clear audible speech.',
          httpStatus: 422,
          code: 'MISSING_TRANSCRIPT',
          retryable: false,
        });
      }
      const { text, truncated } = truncateSafely(transcript);
      const detectedLanguage = detectLanguageLocally(text);
      return {
        sourceType: 'audio' as const,
        title: file.originalname,
        sourceLabel: `${file.originalname} · Audio Transcript`,
        detectedLanguage,
        text,
        wordCount: countWords(text),
        truncated,
        extractedVisuals: [],
        modelUsed,
      };
    });

    return { ...value, cached };
  }

  throw new GeminiApiError({
    message: 'Unable to process this file type.',
    httpStatus: 400,
    code: 'UNSUPPORTED_FILE_FORMAT',
    retryable: false,
  });
}

function classifyErrorSafely(err: unknown): GeminiApiError {
  if (err instanceof GeminiApiError) return err;
  return new GeminiApiError({
    message: err instanceof Error ? err.message : 'Unexpected audio processing error.',
    httpStatus: 500,
    code: 'AI_ERROR',
    retryable: true,
  });
}

export async function processUrlInput(
  rawUrl: string,
  requestedType: 'youtube' | 'video_url' | 'website',
  bypassCache = false
): Promise<IngestedContent> {
  const parsedUrl = validateExternalUrl(rawUrl);
  const ytId = extractYouTubeVideoId(parsedUrl);
  const effectiveType = ytId ? 'youtube' : requestedType;

  const cacheKey = makeCacheKey('ingest-url-v2', {
    url: parsedUrl.toString(),
    effectiveType,
  });

  const { value, cached } = await withCacheAndDedup(
    cacheKey,
    { bypassCache },
    async () => {
      // 1. YouTube video -> strictly separate from website URL fetching!
      if (effectiveType === 'youtube' && ytId) {
        const canonicalUrl = `https://www.youtube.com/watch?v=${ytId}`;
        try {
          const ytPrompt = `Watch and analyze this YouTube video concisely and accurately. Provide:
1. Exact video title
2. Primary spoken language
3. A structured chapter-by-chapter breakdown with timestamps [MM:SS] covering key spoken concepts, visual slides/diagrams, formulas, and demonstrations.
Start strictly with:
TITLE: <title>
LANGUAGE: <language>
CONTENT:
<timestamped breakdown>`;

          let ytResult;
          try {
            // Low FPS + low media resolution preserves slides/diagrams while cutting video tokens ~8-16x
            ytResult = await generateWithRetry(
              {
                contents: {
                  parts: [
                    {
                      fileData: { fileUri: canonicalUrl },
                      videoMetadata: { fps: 0.2 },
                    },
                    { text: ytPrompt },
                  ],
                },
                config: {
                  mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
                },
              },
              { tier: 'lite', allowSupportedFallback: true, maxAttempts: 1 }
            );
          } catch (firstErr: unknown) {
            const msg = firstErr instanceof Error ? firstErr.message.toLowerCase() : String(firstErr).toLowerCase();
            if (msg.includes('token limit') || msg.includes('input token count exceeds')) {
              // Retry ultra-long videos using audio-only layer so multi-hour lectures stay under 1M tokens
              ytResult = await generateWithRetry(
                {
                  contents: {
                    parts: [
                      {
                        fileData: { fileUri: canonicalUrl },
                        videoMetadata: { contentLayers: [VideoMetadataContentLayer.AUDIO] },
                      },
                      { text: ytPrompt },
                    ],
                  },
                },
                { tier: 'lite', allowSupportedFallback: true, maxAttempts: 1 }
              );
            } else {
              throw firstErr;
            }
          }

          const { response, modelUsed } = ytResult;

          const raw = response.text?.trim() || '';
          if (raw.length > 60) {
            const titleMatch = raw.match(/TITLE:\s*(.+)/i);
            const langMatch = raw.match(/LANGUAGE:\s*(.+)/i);
            const contentIdx = raw.search(/CONTENT:/i);
            const body = contentIdx >= 0 ? raw.slice(contentIdx + 8).trim() : raw;
            const { text, truncated } = truncateSafely(body);
            return {
              sourceType: 'youtube' as const,
              title: titleMatch?.[1]?.trim() || `YouTube Video (${ytId})`,
              sourceLabel: canonicalUrl,
              detectedLanguage: langMatch?.[1]?.trim() || detectLanguageLocally(text),
              text,
              wordCount: countWords(text),
              truncated,
              youtubeVideoId: ytId,
              extractedVisuals: [],
              groundingSources: [
                { title: titleMatch?.[1]?.trim() || 'YouTube Video', uri: canonicalUrl },
              ],
              modelUsed,
            };
          }
        } catch (err: unknown) {
          if (
            err instanceof GeminiApiError &&
            (err.isQuotaError ||
              err.code === 'INVALID_API_KEY' ||
              err.code === 'MISSING_API_KEY' ||
              err.code === 'BILLING_REQUIRED')
          ) {
            throw err;
          }
          // Fall through cleanly to urlContext below
        }
      }

      // 2. Website URL -> Try SSRF-safe direct HTML extraction FIRST (fast, reliable, 0 Gemini calls!)
      if (effectiveType === 'website') {
        const direct = await fetchWebsiteReadableContent(parsedUrl);
        if (direct.ok && direct.text.length >= 160) {
          const { text, truncated } = truncateSafely(direct.text);
          return {
            sourceType: 'website' as const,
            title: direct.title || parsedUrl.hostname,
            sourceLabel: parsedUrl.toString(),
            detectedLanguage: detectLanguageLocally(text),
            text,
            wordCount: countWords(text),
            truncated,
            extractedVisuals: [],
            groundingSources: [{ title: direct.title || parsedUrl.hostname, uri: parsedUrl.toString() }],
            modelUsed: 'direct-html-extractor',
          };
        }
      }

      // 3. Fallback: Gemini urlContext (strictly text-only — NEVER sends empty fileData/inlineData!)
      const { response, modelUsed } = await generateWithRetry(
        {
          contents: {
            parts: [
              {
                text: `Access and read the content at this URL: ${parsedUrl.toString()}

If the page or video is completely inaccessible, private, behind a login/paywall, or returns no readable content, respond ONLY starting with:
INACCESSIBLE: <clear explanation of why it cannot be accessed>

Otherwise, extract the complete educational/informational content faithfully, preserving sections, facts, dates, figures, and any video timestamps if present. Start strictly with:
TITLE: <page or video title>
LANGUAGE: <primary language of the source>
CONTENT:
<complete extracted content>`,
              },
            ],
          },
          config: {
            tools: [{ urlContext: {} }],
          },
        },
        { tier: 'lite', allowSupportedFallback: true, maxAttempts: 2 }
      );

      const raw = response.text?.trim() || '';
      if (!raw || raw.toUpperCase().startsWith('INACCESSIBLE:')) {
        const reason =
          raw.replace(/^INACCESSIBLE:\s*/i, '').trim() ||
          'The source URL could not be accessed (it may be private, paywalled, region-restricted, or blocking automated readers).';
        throw new GeminiApiError({
          message: `${reason} You can switch to uploading a PDF, DOCX, PPTX, image, or audio file, or paste the text / video transcript directly.`,
          httpStatus: 400,
          code: 'INVALID_REQUEST',
          retryable: false,
        });
      }

      const titleMatch = raw.match(/TITLE:\s*(.+)/i);
      const langMatch = raw.match(/LANGUAGE:\s*(.+)/i);
      const contentIdx = raw.search(/CONTENT:/i);
      const body = contentIdx >= 0 ? raw.slice(contentIdx + 8).trim() : raw;

      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
      const groundingSources: { title: string; uri: string }[] = [];
      for (const ch of chunks) {
        if (ch.web?.uri) {
          groundingSources.push({
            title: ch.web.title || ch.web.uri,
            uri: ch.web.uri,
          });
        }
      }

      const { text, truncated } = truncateSafely(body);
      return {
        sourceType: effectiveType,
        title: titleMatch?.[1]?.trim() || parsedUrl.hostname,
        sourceLabel: parsedUrl.toString(),
        detectedLanguage: langMatch?.[1]?.trim() || detectLanguageLocally(text),
        text,
        wordCount: countWords(text),
        truncated,
        youtubeVideoId: ytId || undefined,
        extractedVisuals: [],
        groundingSources,
        modelUsed,
      };
    }
  );

  return { ...value, cached };
}
