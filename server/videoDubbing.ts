import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import {
  ALLOWED_TTS_MODELS,
  GeminiApiError,
  MediaResolution,
  Type,
  VideoMetadataContentLayer,
  classifyGeminiError,
  generateWithRetry,
  getModelConfig,
  safeParseJson,
} from './gemini.ts';
import {
  ALLOWED_TTS_VOICES,
  buildCombinedWav,
  parseWavAudio,
  synthesizeSingleTtsChunk,
} from './tts.ts';

const execFileAsync = promisify(execFile);

const FFMPEG_BIN = '/usr/bin/ffmpeg';
const FFPROBE_BIN = '/usr/bin/ffprobe';

export const MAX_VIDEO_UPLOAD_BYTES = 150 * 1024 * 1024; // 150 MB
export const MAX_DIRECT_URL_VIDEO_BYTES = 120 * 1024 * 1024; // 120 MB
export const MAX_VIDEO_DURATION_SECONDS = 3600; // 60 minutes
export const AUDIO_CHUNK_SECONDS = 180; // 3-minute transcription chunks for long videos
export const ALLOWED_VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.webm',
  '.mkv',
  '.m4v',
  '.avi',
]);

const FEMALE_VOICES = ['Kore', 'Zephyr'] as const;
const MALE_VOICES = ['Puck', 'Charon', 'Fenrir'] as const;
const ALL_VOICES = ['Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir'] as const;

const VOICE_GENDER_MAP: Record<string, 'female' | 'male'> = {
  Kore: 'female',
  Zephyr: 'female',
  Puck: 'male',
  Charon: 'male',
  Fenrir: 'male',
};

const NON_YOUTUBE_RESTRICTED_PLATFORMS: Array<{ pattern: RegExp; name: string }> = [
  { pattern: /(^|\.)vimeo\.com$/i, name: 'Vimeo' },
  { pattern: /(^|\.)tiktok\.com$/i, name: 'TikTok' },
  { pattern: /(^|\.)instagram\.com$/i, name: 'Instagram' },
  { pattern: /(^|\.)facebook\.com$/i, name: 'Facebook' },
  { pattern: /(^|\.)fb\.watch$/i, name: 'Facebook' },
  { pattern: /(^|\.)netflix\.com$/i, name: 'Netflix' },
  { pattern: /(^|\.)primevideo\.com$/i, name: 'Prime Video' },
  { pattern: /(^|\.)disneyplus\.com$/i, name: 'Disney+' },
  { pattern: /(^|\.)hotstar\.com$/i, name: 'Hotstar' },
  { pattern: /(^|\.)dailymotion\.com$/i, name: 'Dailymotion' },
  { pattern: /(^|\.)twitch\.tv$/i, name: 'Twitch' },
  { pattern: /(^|\.)twitter\.com$/i, name: 'X / Twitter' },
  { pattern: /(^|\.)x\.com$/i, name: 'X / Twitter' },
];

export type VideoSourceMode = 'youtube' | 'direct-url' | 'upload';

export type VideoDubStage =
  | 'validating'
  | 'extracting'
  | 'transcribing'
  | 'translating'
  | 'synthesizing'
  | 'aligning'
  | 'complete';

export interface VideoDubProgressEvent {
  stage: VideoDubStage;
  stepNumber: number;
  totalSteps: number;
  percent: number;
  message: string;
  detail?: string;
}

export interface VideoUrlCheckResult {
  allowed: boolean;
  mode: 'youtube' | 'direct-url' | 'unsupported';
  status:
    | 'YOUTUBE_LINK'
    | 'DIRECT_VIDEO'
    | 'PLATFORM_RESTRICTED'
    | 'INVALID_YOUTUBE_URL'
    | 'INVALID_URL'
    | 'UNSUPPORTED_VIDEO_SOURCE';
  youtubeVideoId?: string;
  canonicalUrl?: string;
  videoTitle?: string;
  authorName?: string;
  platformName?: string;
  contentType?: string;
  contentLength?: number;
  audioReplacementSupported: boolean;
  message: string;
  suggestion: string;
}

export interface VideoDubSpeaker {
  speakerId: string;
  label: string;
  gender: 'female' | 'male' | 'unknown';
  voiceName: string;
  segmentCount: number;
}

export interface VideoDubSegment {
  id: number;
  speakerId: string;
  speakerLabel: string;
  voiceName: string;
  startSec: number;
  endSec: number;
  alignedStartSec: number;
  alignedEndSec: number;
  speedFactor: number;
  originalText: string;
  translatedText: string;
}

export interface VideoDubResult {
  sourceMode: VideoSourceMode;
  audioReplacementSupported: boolean;
  synchronizedDubbingSupported?: boolean;
  platformRestrictionNotice?: string;
  youtubeVideoId?: string;
  canonicalUrl?: string;
  videoTitle?: string;
  authorName?: string;
  summaryInTargetLanguage?: string;
  videoDurationSeconds: number;
  videoWidth?: number;
  videoHeight?: number;
  detectedLanguage: string;
  targetLanguage: string;
  sameLanguage?: boolean;
  audioMode?: 'original' | 'translated';
  translationQuality: 'fast' | 'high';
  voiceMode: 'auto-multi' | 'single';
  audioBase64?: string;
  mimeType?: 'audio/wav';
  translatedAudioDurationSeconds?: number;
  progressiveDubbing?: boolean;
  transcriptCoveredSeconds?: number;
  coverageComplete?: boolean;
  speakers: VideoDubSpeaker[];
  segments: VideoDubSegment[];
  originalTranscript: string;
  translatedTranscript: string;
  chunkCount: number;
  modelsUsed: {
    transcription: string;
    translation: string;
    tts?: string;
  };
}

export interface ProcessVideoUrlOptions {
  url: string;
  sourceLanguage?: string;
  targetLanguage: string;
  translationQuality?: 'fast' | 'high';
  voiceMode?: 'auto-multi' | 'single';
  preferredVoice?: string;
  ttsModel?: string;
  chunkSeconds?: number;
  progressiveMode?: boolean;
  onProgress?: (evt: VideoDubProgressEvent) => void;
}

export interface ProcessUploadedVideoOptions {
  inputFilePath: string;
  originalFileName: string;
  mimeType?: string;
  sourceLanguage?: string;
  targetLanguage: string;
  translationQuality?: 'fast' | 'high';
  voiceMode?: 'auto-multi' | 'single';
  preferredVoice?: string;
  ttsModel?: string;
  chunkSeconds?: number;
  progressiveMode?: boolean;
  onProgress?: (evt: VideoDubProgressEvent) => void;
}

function isPrivateIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === '::' ||
      lower === '::1' ||
      lower.startsWith('fc') ||
      lower.startsWith('fd') ||
      lower.startsWith('fe80:') ||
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

function isDisallowedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isPrivateIpAddress(lower);
  }
  return false;
}

export function isYouTubeHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^www\./, '');
  return (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com'
  );
}

export function extractYouTubeVideoIdFromUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const first = url.pathname.split('/').filter(Boolean)[0];
    return first && /^[a-zA-Z0-9_-]{11}$/.test(first) ? first : null;
  }
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
    const segments = url.pathname.split('/').filter(Boolean);
    if (
      (segments[0] === 'embed' ||
        segments[0] === 'shorts' ||
        segments[0] === 'live' ||
        segments[0] === 'v') &&
      segments[1] &&
      /^[a-zA-Z0-9_-]{11}$/.test(segments[1])
    ) {
      return segments[1];
    }
  }
  return null;
}

const LANGUAGE_CODE_ALIASES: Record<string, string> = {
  en: 'English',
  'en-us': 'English',
  'en-gb': 'English',
  'en-in': 'English',
  te: 'Telugu',
  'te-in': 'Telugu',
  hi: 'Hindi',
  'hi-in': 'Hindi',
  ta: 'Tamil',
  'ta-in': 'Tamil',
  kn: 'Kannada',
  'kn-in': 'Kannada',
  ml: 'Malayalam',
  'ml-in': 'Malayalam',
  bn: 'Bengali',
  'bn-in': 'Bengali',
  'bn-bd': 'Bengali',
  ur: 'Urdu',
  'ur-pk': 'Urdu',
  'ur-in': 'Urdu',
  mr: 'Marathi',
  'mr-in': 'Marathi',
  gu: 'Gujarati',
  'gu-in': 'Gujarati',
  pa: 'Punjabi',
  'pa-in': 'Punjabi',
  or: 'Odia',
  oriya: 'Odia',
  as: 'Assamese',
  ne: 'Nepali',
  si: 'Sinhala',
  ar: 'Arabic',
  fa: 'Persian (Farsi)',
  farsi: 'Persian (Farsi)',
  persian: 'Persian (Farsi)',
  he: 'Hebrew',
  zh: 'Chinese (Simplified)',
  'zh-cn': 'Chinese (Simplified)',
  'zh-hans': 'Chinese (Simplified)',
  chinese: 'Chinese (Simplified)',
  'zh-tw': 'Chinese (Traditional)',
  'zh-hant': 'Chinese (Traditional)',
  ja: 'Japanese',
  ko: 'Korean',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  pt: 'Portuguese',
  it: 'Italian',
  ru: 'Russian',
  nl: 'Dutch',
  pl: 'Polish',
  tr: 'Turkish',
  vi: 'Vietnamese',
  th: 'Thai',
  id: 'Indonesian',
  ms: 'Malay',
  tl: 'Filipino',
  tagalog: 'Filipino',
  sw: 'Swahili',
  am: 'Amharic',
  el: 'Greek',
  uk: 'Ukrainian',
  sv: 'Swedish',
  no: 'Norwegian',
  da: 'Danish',
  fi: 'Finnish',
  cs: 'Czech',
  ro: 'Romanian',
  hu: 'Hungarian',
  my: 'Burmese',
  km: 'Khmer',
};

interface ScriptRule {
  scriptName: string;
  regex: RegExp;
  minRatio: number;
}

const TARGET_SCRIPT_RULES: Record<string, ScriptRule> = {
  telugu: { scriptName: 'Telugu script (తెలుగు)', regex: /[\u0C00-\u0C7F]/g, minRatio: 0.32 },
  hindi: { scriptName: 'Devanagari script (हिन्दी)', regex: /[\u0900-\u097F]/g, minRatio: 0.32 },
  marathi: { scriptName: 'Devanagari script (मराठी)', regex: /[\u0900-\u097F]/g, minRatio: 0.32 },
  nepali: { scriptName: 'Devanagari script (नेपाली)', regex: /[\u0900-\u097F]/g, minRatio: 0.32 },
  sanskrit: { scriptName: 'Devanagari script', regex: /[\u0900-\u097F]/g, minRatio: 0.32 },
  tamil: { scriptName: 'Tamil script (தமிழ்)', regex: /[\u0B80-\u0BFF]/g, minRatio: 0.32 },
  kannada: { scriptName: 'Kannada script (ಕನ್ನಡ)', regex: /[\u0C80-\u0CFF]/g, minRatio: 0.32 },
  malayalam: { scriptName: 'Malayalam script (മലയാളം)', regex: /[\u0D00-\u0D7F]/g, minRatio: 0.32 },
  bengali: { scriptName: 'Bengali script (বাংলা)', regex: /[\u0980-\u09FF]/g, minRatio: 0.32 },
  assamese: { scriptName: 'Assamese/Bengali script (অসমীয়া)', regex: /[\u0980-\u09FF]/g, minRatio: 0.32 },
  gujarati: { scriptName: 'Gujarati script (ગુજરાતી)', regex: /[\u0A80-\u0AFF]/g, minRatio: 0.32 },
  punjabi: { scriptName: 'Gurmukhi script (ਪੰਜਾਬੀ)', regex: /[\u0A00-\u0A7F]/g, minRatio: 0.32 },
  odia: { scriptName: 'Odia script (ଓଡ଼ିଆ)', regex: /[\u0B00-\u0B7F]/g, minRatio: 0.32 },
  sinhala: { scriptName: 'Sinhala script (සිංහල)', regex: /[\u0D80-\u0DFF]/g, minRatio: 0.32 },
  urdu: { scriptName: 'Arabic/Nastaliq script (اردو)', regex: /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g, minRatio: 0.32 },
  arabic: { scriptName: 'Arabic script (العربية)', regex: /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g, minRatio: 0.32 },
  'persian (farsi)': { scriptName: 'Persian script (فارسی)', regex: /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g, minRatio: 0.32 },
  hebrew: { scriptName: 'Hebrew script (עברית)', regex: /[\u0590-\u05FF]/g, minRatio: 0.32 },
  thai: { scriptName: 'Thai script (ไทย)', regex: /[\u0E00-\u0E7F]/g, minRatio: 0.32 },
  burmese: { scriptName: 'Myanmar script (မြန်မာ)', regex: /[\u1000-\u109F]/g, minRatio: 0.32 },
  khmer: { scriptName: 'Khmer script (ខ្មែរ)', regex: /[\u1780-\u17FF]/g, minRatio: 0.32 },
  amharic: { scriptName: 'Ethiopic script (አማርኛ)', regex: /[\u1200-\u137F]/g, minRatio: 0.32 },
  greek: { scriptName: 'Greek script (Ελληνικά)', regex: /[\u0370-\u03FF]/g, minRatio: 0.32 },
  russian: { scriptName: 'Cyrillic script (Русский)', regex: /[\u0400-\u04FF]/g, minRatio: 0.32 },
  ukrainian: { scriptName: 'Cyrillic script (Українська)', regex: /[\u0400-\u04FF]/g, minRatio: 0.32 },
  japanese: { scriptName: 'Japanese script (日本語)', regex: /[\u3040-\u30FF\u4E00-\u9FFF]/g, minRatio: 0.25 },
  korean: { scriptName: 'Hangul script (한국어)', regex: /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/g, minRatio: 0.25 },
  'chinese (simplified)': { scriptName: 'Simplified Chinese (简体中文)', regex: /[\u4E00-\u9FFF]/g, minRatio: 0.25 },
  'chinese (traditional)': { scriptName: 'Traditional Chinese (繁體中文)', regex: /[\u4E00-\u9FFF]/g, minRatio: 0.25 },
};

function normalizeLanguageName(raw: string): string {
  const cleaned = (raw || '').trim();
  if (!cleaned) return '';
  const lower = cleaned.toLowerCase();
  if (LANGUAGE_CODE_ALIASES[lower]) return LANGUAGE_CODE_ALIASES[lower];
  // Handle values like "Telugu (తెలుగు)" or "English (US)" while preserving "Chinese (Simplified)"
  if (!lower.startsWith('chinese') && !lower.startsWith('persian')) {
    const stripped = cleaned.replace(/\s*\([^)]*\)\s*$/, '').trim();
    const strippedLower = stripped.toLowerCase();
    if (LANGUAGE_CODE_ALIASES[strippedLower]) return LANGUAGE_CODE_ALIASES[strippedLower];
    if (stripped) return stripped;
  }
  return cleaned;
}

function languagesMatch(a: string, b: string): boolean {
  const normA = normalizeLanguageName(a).toLowerCase();
  const normB = normalizeLanguageName(b).toLowerCase();
  if (!normA || !normB || normA === 'auto' || normA === 'detected speech') return false;
  return normA === normB;
}

function getScriptRule(language: string): ScriptRule | null {
  const norm = normalizeLanguageName(language).toLowerCase();
  return TARGET_SCRIPT_RULES[norm] || null;
}

function validateTargetLanguage(rawLanguage: string): string {
  const trimmed = normalizeLanguageName(rawLanguage);
  if (!trimmed || trimmed.length < 2 || trimmed.length > 60 || !/^[\p{L}\p{M}\s()\-']+$/u.test(trimmed)) {
    throw new GeminiApiError({
      message: 'Please select a valid target language (for example: English, Telugu, Hindi, Tamil, Spanish, or Arabic).',
      httpStatus: 400,
      code: 'UNSUPPORTED_LANGUAGE',
      retryable: false,
      suggestion: 'Choose a supported language from the Target Language selector.',
    });
  }
  return trimmed;
}

function normalizeTextForComparison(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function verifyTextMatchesTargetLanguage(opts: {
  text: string;
  targetLanguage: string;
  originalText?: string;
  sourceLanguage?: string;
}): { ok: boolean; reason?: string } {
  const candidate = (opts.text || '').trim();
  if (!candidate) {
    return { ok: false, reason: 'Empty translated text' };
  }

  const targetNorm = normalizeLanguageName(opts.targetLanguage).toLowerCase();
  const sourceNorm = opts.sourceLanguage ? normalizeLanguageName(opts.sourceLanguage).toLowerCase() : '';
  const sameLang = Boolean(sourceNorm && sourceNorm !== 'auto' && sourceNorm === targetNorm);
  if (sameLang) {
    return { ok: true };
  }

  // Strip URLs before inspecting script ratios so embedded links don't skew checks
  const withoutUrls = candidate.replace(/https?:\/\/\S+/gi, ' ');
  const allLetters = withoutUrls.match(/\p{L}/gu) || [];
  if (allLetters.length < 4) {
    // Very short interjections/numbers ("OK", "2026", "AI") are allowed as-is
    return { ok: true };
  }

  const rule = getScriptRule(targetNorm);
  if (rule) {
    const targetMatches = withoutUrls.match(rule.regex) || [];
    const ratio = targetMatches.length / allLetters.length;
    if (ratio < rule.minRatio) {
      return {
        ok: false,
        reason: `Output is not in ${opts.targetLanguage} (${rule.scriptName}; matched ${Math.round(ratio * 100)}% of letters)`,
      };
    }
    return { ok: true };
  }

  if (targetNorm === 'english') {
    const latinMatches = withoutUrls.match(/[A-Za-z]/g) || [];
    const ratio = latinMatches.length / allLetters.length;
    if (ratio < 0.6) {
      return {
        ok: false,
        reason: `Output is not in English Latin script (matched ${Math.round(ratio * 100)}% Latin letters)`,
      };
    }
  }

  // For cross-language Latin-script pairs (e.g. English -> Spanish), catch verbatim copies
  if (opts.originalText) {
    const normOrig = normalizeTextForComparison(opts.originalText);
    const normCand = normalizeTextForComparison(candidate);
    const wordCount = normOrig ? normOrig.split(' ').filter(Boolean).length : 0;
    if (wordCount >= 4 && normOrig === normCand) {
      return {
        ok: false,
        reason: `Output remained identical to the original ${opts.sourceLanguage || 'source'} text`,
      };
    }
  }

  return { ok: true };
}

async function repairSegmentsTranslationBatch(opts: {
  items: Array<{ id: number; originalText: string; previousAttempt?: string; reason?: string }>;
  sourceLanguage: string;
  targetLanguage: string;
  quality: 'fast' | 'high';
  strictRetry?: boolean;
}): Promise<Map<number, string>> {
  const repaired = new Map<number, string>();
  const batchSize = 14;
  const scriptRule = getScriptRule(opts.targetLanguage);
  const scriptInstruction = scriptRule
    ? `Write ALL spoken words STRICTLY in ${scriptRule.scriptName}. Do NOT return English or source-language sentences inside translatedText. Keep only short technical acronyms (like AI, API, URL, SQL, HTML, CSS) or exact proper nouns when natural.`
    : opts.targetLanguage.toLowerCase() === 'english'
      ? 'Write ALL spoken words STRICTLY in natural, fluent English using Latin script. Do NOT leave Telugu, Hindi, Tamil, or other non-English script.'
      : `Write ALL spoken words STRICTLY in natural, fluent ${opts.targetLanguage}. Do NOT copy the original ${opts.sourceLanguage} sentence verbatim.`;

  const chunks: Array<typeof opts.items> = [];
  for (let i = 0; i < opts.items.length; i += batchSize) {
    chunks.push(opts.items.slice(i, i + batchSize));
  }

  const processChunk = async (chunk: typeof opts.items) => {
    const strictNotice = opts.strictRetry
      ? '\nCRITICAL RETRY: The previous translation attempt returned the WRONG language or script. Translate every single line completely into the requested target language now.'
      : '';

    const prompt = `You are a strict native-language video dubbing translator.
Source Language: ${opts.sourceLanguage}
Target Language: ${opts.targetLanguage}
Quality Mode: ${opts.quality === 'high' ? 'High-Accuracy Academic Dubbing' : 'Natural Spoken Dubbing'}
${scriptInstruction}${strictNotice}

Rules:
- Translate every input item's "originalText" into natural, conversational spoken ${opts.targetLanguage}.
- Never copy "originalText" unchanged into "translatedText" unless source and target languages are identical.
- Do NOT include speaker prefixes, timestamps, brackets, notes, or explanations.
- Return every input id with a non-empty translatedText in ${opts.targetLanguage}.

ITEMS JSON:
${JSON.stringify(
      chunk.map((c) => ({
        id: c.id,
        originalText: c.originalText,
        ...(opts.strictRetry && c.reason ? { fixReason: c.reason } : {}),
      }))
    )}`;

    const { response } = await generateWithRetry(
      {
        contents: prompt,
        config: {
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              translations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.INTEGER },
                    translatedText: { type: Type.STRING },
                  },
                  required: ['id', 'translatedText'],
                },
              },
            },
            required: ['translations'],
          },
        },
      },
      {
        tier: opts.quality === 'high' ? 'primary' : 'lite',
        allowSupportedFallback: true,
        maxAttempts: 1,
        timeoutMs: 65_000,
      }
    );

    const parsed = safeParseJson<{
      translations?: Array<{ id?: number; translatedText?: string }>;
    } | null>(response.text, null);

    const list = Array.isArray(parsed?.translations) ? parsed!.translations : [];
    for (const row of list) {
      if (
        typeof row.id === 'number' &&
        typeof row.translatedText === 'string' &&
        row.translatedText.trim()
      ) {
        repaired.set(row.id, row.translatedText.trim());
      }
    }
  };

  // Run translation repair chunks in parallel with bounded concurrency (2) for faster turnaround
  const concurrency = Math.min(2, chunks.length);
  let nextIdx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIdx < chunks.length) {
      const idx = nextIdx++;
      await processChunk(chunks[idx]);
    }
  });
  await Promise.all(workers);

  return repaired;
}

async function ensureSegmentsTranslatedToTarget(opts: {
  segments: Array<{ id: number; originalText: string; translatedText: string }>;
  detectedLanguage: string;
  targetLanguage: string;
  quality: 'fast' | 'high';
  summaryText?: string;
  onProgress?: (evt: VideoDubProgressEvent) => void;
}): Promise<{
  translatedTexts: Map<number, string>;
  summaryText?: string;
  repairedCount: number;
}> {
  const targetNorm = normalizeLanguageName(opts.targetLanguage).toLowerCase();
  const sourceNorm = normalizeLanguageName(opts.detectedLanguage).toLowerCase();
  const translatedTexts = new Map<number, string>();
  for (const s of opts.segments) {
    translatedTexts.set(s.id, (s.translatedText || '').trim());
  }

  // When source and target genuinely match, preserve original transcript as-is
  if (sourceNorm && sourceNorm !== 'auto' && sourceNorm !== 'detected speech' && sourceNorm === targetNorm) {
    return {
      translatedTexts: new Map(opts.segments.map((s) => [s.id, (s.translatedText || s.originalText).trim()])),
      summaryText: opts.summaryText,
      repairedCount: 0,
    };
  }

  const findInvalid = () => {
    const bad: Array<{ id: number; originalText: string; previousAttempt?: string; reason?: string }> = [];
    for (const seg of opts.segments) {
      const candidate = (translatedTexts.get(seg.id) || '').trim();
      const check = verifyTextMatchesTargetLanguage({
        text: candidate,
        targetLanguage: opts.targetLanguage,
        originalText: seg.originalText,
        sourceLanguage: opts.detectedLanguage,
      });
      if (!check.ok) {
        bad.push({
          id: seg.id,
          originalText: seg.originalText,
          previousAttempt: candidate,
          reason: check.reason,
        });
      }
    }
    return bad;
  };

  let invalid = findInvalid();
  let repairedCount = 0;

  // Run up to 2 dedicated text-only translation passes for any missing or wrong-language segments
  for (let pass = 1; pass <= 2 && invalid.length > 0; pass++) {
    opts.onProgress?.({
      stage: 'translating',
      stepNumber: 3,
      totalSteps: 4,
      percent: pass === 1 ? 76 : 80,
      message: `Translating and verifying ${invalid.length} segment${invalid.length === 1 ? '' : 's'} into ${opts.targetLanguage}...`,
    });

    const batchOut = await repairSegmentsTranslationBatch({
      items: invalid,
      sourceLanguage: opts.detectedLanguage,
      targetLanguage: opts.targetLanguage,
      quality: opts.quality,
      strictRetry: pass === 2,
    });

    for (const [id, text] of batchOut.entries()) {
      const seg = opts.segments.find((s) => s.id === id);
      if (!seg) continue;
      const recheck = verifyTextMatchesTargetLanguage({
        text,
        targetLanguage: opts.targetLanguage,
        originalText: seg.originalText,
        sourceLanguage: opts.detectedLanguage,
      });
      if (recheck.ok) {
        translatedTexts.set(id, text);
        repairedCount++;
      } else if (!translatedTexts.get(id)) {
        translatedTexts.set(id, text);
      }
    }

    invalid = findInvalid();
  }

  // Strictly block returning original/wrong-language text as the target translation!
  if (invalid.length > 0) {
    const failedRatio = invalid.length / Math.max(opts.segments.length, 1);
    const sampleReason = invalid[0]?.reason || `Expected ${opts.targetLanguage}`;
    throw new GeminiApiError({
      message: `Translation verification failed: ${invalid.length} of ${opts.segments.length} segment(s) could not be verified in ${opts.targetLanguage} (${Math.round(failedRatio * 100)}%). ${sampleReason}.`,
      httpStatus: 422,
      code: 'TRANSLATION_VALIDATION_ERROR',
      retryable: true,
      suggestion: `Click Retry to re-run ${opts.targetLanguage} translation. Original audio has not been replaced with wrong-language speech.`,
    });
  }

  // Also ensure the video overview summary is actually written in the target language
  let verifiedSummary = opts.summaryText?.trim() || undefined;
  if (verifiedSummary) {
    const sumCheck = verifyTextMatchesTargetLanguage({
      text: verifiedSummary,
      targetLanguage: opts.targetLanguage,
      sourceLanguage: opts.detectedLanguage,
    });
    if (!sumCheck.ok) {
      try {
        const sumFix = await repairSegmentsTranslationBatch({
          items: [{ id: 0, originalText: verifiedSummary, reason: sumCheck.reason }],
          sourceLanguage: opts.detectedLanguage,
          targetLanguage: opts.targetLanguage,
          quality: opts.quality,
          strictRetry: true,
        });
        const fixed = sumFix.get(0);
        if (
          fixed &&
          verifyTextMatchesTargetLanguage({
            text: fixed,
            targetLanguage: opts.targetLanguage,
            sourceLanguage: opts.detectedLanguage,
          }).ok
        ) {
          verifiedSummary = fixed;
        } else {
          verifiedSummary = undefined;
        }
      } catch {
        verifiedSummary = undefined;
      }
    }
  }

  return { translatedTexts, summaryText: verifiedSummary, repairedCount };
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new GeminiApiError({
      message: 'Please enter a valid video URL starting with https:// or http://.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      suggestion: 'Check the link format or switch to Authorised Video Upload.',
    });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GeminiApiError({
      message: 'Only http:// and https:// video links are supported.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  if (isDisallowedHostname(parsed.hostname)) {
    throw new GeminiApiError({
      message: 'Local or private network URLs cannot be accessed by the server.',
      httpStatus: 400,
      code: 'UNSUPPORTED_VIDEO_SOURCE',
      retryable: false,
      suggestion: 'Use a public YouTube link, a public direct video URL, or upload your local video file directly.',
    });
  }

  try {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (!records.length || records.some((r) => isPrivateIpAddress(r.address))) {
      throw new GeminiApiError({
        message: 'That URL resolves to a restricted network address and cannot be fetched.',
        httpStatus: 400,
        code: 'UNSUPPORTED_VIDEO_SOURCE',
        retryable: false,
      });
    }
  } catch (err) {
    if (err instanceof GeminiApiError) throw err;
    throw new GeminiApiError({
      message: `Could not reach host "${parsed.hostname}". Please verify the video link.`,
      httpStatus: 400,
      code: 'MISSING_VIDEO_ACCESS',
      retryable: false,
      suggestion: 'Verify the URL is publicly reachable or upload an authorised video file.',
    });
  }

  return parsed;
}

function detectNonYouTubeRestrictedPlatform(hostname: string): string | null {
  for (const item of NON_YOUTUBE_RESTRICTED_PLATFORMS) {
    if (item.pattern.test(hostname)) {
      return item.name;
    }
  }
  return null;
}

function getSafeVideoExtension(filenameOrPath: string, contentType?: string): string {
  const ext = path.extname(filenameOrPath.split('?')[0] || '').toLowerCase();
  if (ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return ext;
  }
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('video/mp4')) return '.mp4';
  if (ct.includes('video/quicktime')) return '.mov';
  if (ct.includes('video/webm')) return '.webm';
  if (ct.includes('video/x-matroska')) return '.mkv';
  if (ct.includes('video/x-msvideo')) return '.avi';
  return '.mp4';
}

async function fetchYouTubeOEmbed(canonicalUrl: string): Promise<{
  ok: boolean;
  status: number;
  title?: string;
  authorName?: string;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7_000);
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const res = await fetch(oembedUrl, { signal: controller.signal });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const data = (await res.json()) as { title?: string; author_name?: string };
    return {
      ok: true,
      status: 200,
      title: data.title,
      authorName: data.author_name,
    };
  } catch {
    // Non-fatal network flake on oEmbed — let Gemini check public access directly
    return { ok: true, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Validate a video URL and identify whether it should run in:
 * - YouTube Link Mode (official YouTube IFrame Player + Gemini video understanding + translated captions/transcripts)
 * - Direct Authorised Video URL Mode (full audio-only replacement)
 * - Unsupported / Restricted Source (clear explanation + upload fallback)
 */
export async function validateVideoUrlForDubbing(rawUrl: string): Promise<VideoUrlCheckResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'INVALID_URL',
      audioReplacementSupported: false,
      message: 'Please paste a YouTube link or direct video URL.',
      suggestion: 'Example: https://www.youtube.com/watch?v=... or upload an authorised video file.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'INVALID_URL',
      audioReplacementSupported: false,
      message: 'That does not look like a valid URL. Make sure it starts with https:// or http://.',
      suggestion: 'Paste a full YouTube video link or upload an authorised MP4/MOV/WebM file.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'INVALID_URL',
      audioReplacementSupported: false,
      message: 'Only http:// and https:// video links are supported.',
      suggestion: 'Upload an authorised video file from your device instead.',
    };
  }

  if (isDisallowedHostname(parsed.hostname)) {
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'INVALID_URL',
      audioReplacementSupported: false,
      message: 'Local or private network links cannot be accessed by the server.',
      suggestion: 'Switch to Authorised Video Upload to select a video stored on your device.',
    };
  }

  // 1. YouTube URL detection -> Official YouTube Link Mode (NEVER treated as a file upload!)
  if (isYouTubeHostname(parsed.hostname)) {
    const videoId = extractYouTubeVideoIdFromUrl(parsed);
    if (!videoId) {
      return {
        allowed: false,
        mode: 'unsupported',
        status: 'INVALID_YOUTUBE_URL',
        platformName: 'YouTube',
        audioReplacementSupported: false,
        message:
          'Invalid YouTube URL: no valid 11-character YouTube video ID was found in this link.',
        suggestion:
          'Copy the full video link (for example https://www.youtube.com/watch?v=VIDEO_ID or https://youtu.be/VIDEO_ID).',
      };
    }

    const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const oembed = await fetchYouTubeOEmbed(canonicalUrl);
    if (
      !oembed.ok &&
      (oembed.status === 400 || oembed.status === 401 || oembed.status === 403 || oembed.status === 404)
    ) {
      return {
        allowed: false,
        mode: 'unsupported',
        status: 'PLATFORM_RESTRICTED',
        youtubeVideoId: videoId,
        canonicalUrl,
        platformName: 'YouTube',
        audioReplacementSupported: false,
        message:
          oembed.status === 404 || oembed.status === 400
            ? 'This YouTube video could not be found or is private/deleted.'
            : 'This YouTube video is restricted from embedding or external access by its owner.',
        suggestion:
          'Try a public YouTube video link, or upload an authorised video file in Upload Mode.',
      };
    }

    return {
      allowed: true,
      mode: 'youtube',
      status: 'YOUTUBE_LINK',
      youtubeVideoId: videoId,
      canonicalUrl,
      videoTitle: oembed.title,
      authorName: oembed.authorName,
      platformName: 'YouTube',
      audioReplacementSupported: false,
      message:
        'YouTube video ready. Original YouTube playback is preserved using the official YouTube player with AI-translated subtitles and timestamped transcripts.',
      suggestion:
        'YouTube policies do not allow unauthorised extraction or replacement of YouTube audio tracks. For full translated AI voice replacement, upload an authorised video file in Upload Mode.',
    };
  }

  // 2. Other DRM / restricted streaming platforms
  const restrictedPlatform = detectNonYouTubeRestrictedPlatform(parsed.hostname);
  if (restrictedPlatform) {
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'PLATFORM_RESTRICTED',
      platformName: restrictedPlatform,
      audioReplacementSupported: false,
      message: `${restrictedPlatform} restricts direct video access and audio track replacement. We respect platform policies and never bypass DRM or access restrictions.`,
      suggestion:
        'Use a public YouTube link for translated captions & transcripts, or upload an authorised video file (MP4, MOV, WebM, MKV, M4V, AVI) for full translated voice audio replacement.',
    };
  }

  // 3. Direct public playable video URL
  try {
    await assertPublicHttpUrl(trimmed);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to verify video URL.';
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'INVALID_URL',
      audioReplacementSupported: false,
      message: msg,
      suggestion: 'Check the URL or upload an authorised video file instead.',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    let currentUrl = trimmed;
    let res: Response | null = null;

    try {
      for (let hop = 0; hop < 3; hop++) {
        res = await fetch(currentUrl, {
          method: 'HEAD',
          redirect: 'manual',
          signal: controller.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) break;
          const next = new URL(loc, currentUrl).toString();
          const nextParsed = await assertPublicHttpUrl(next);
          if (isYouTubeHostname(nextParsed.hostname)) {
            return await validateVideoUrlForDubbing(next);
          }
          const nextRestricted = detectNonYouTubeRestrictedPlatform(nextParsed.hostname);
          if (nextRestricted) {
            return {
              allowed: false,
              mode: 'unsupported',
              status: 'PLATFORM_RESTRICTED',
              platformName: nextRestricted,
              audioReplacementSupported: false,
              message: `This link redirects to ${nextRestricted}, which restricts direct audio replacement.`,
              suggestion: 'Upload an authorised video file instead.',
            };
          }
          currentUrl = next;
          continue;
        }
        break;
      }

      if (!res || res.status === 405 || res.status === 403 || res.status === 501) {
        res = await fetch(currentUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-1023' },
          redirect: 'manual',
          signal: controller.signal,
        });
      }
    } finally {
      clearTimeout(timer);
    }

    if (!res || (!res.ok && res.status !== 206)) {
      return {
        allowed: false,
        mode: 'unsupported',
        status: 'UNSUPPORTED_VIDEO_SOURCE',
        audioReplacementSupported: false,
        message: `The remote video host returned HTTP ${res?.status ?? 'error'} and could not be accessed directly.`,
        suggestion: 'Ensure the direct video link is publicly accessible or upload an authorised video file.',
      };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const contentLengthRaw = res.headers.get('content-length');
    const contentRange = res.headers.get('content-range');
    let contentLength = contentLengthRaw ? Number(contentLengthRaw) : undefined;
    if (contentRange) {
      const m = contentRange.match(/\/(\d+)$/);
      if (m?.[1]) contentLength = Number(m[1]);
    }

    const ext = path.extname(new URL(currentUrl).pathname).toLowerCase();
    const looksLikeVideo =
      contentType.startsWith('video/') ||
      (contentType.includes('octet-stream') && ALLOWED_VIDEO_EXTENSIONS.has(ext));

    if (!looksLikeVideo) {
      return {
        allowed: false,
        mode: 'unsupported',
        status: 'UNSUPPORTED_VIDEO_SOURCE',
        contentType,
        audioReplacementSupported: false,
        message: `This URL points to "${contentType || 'a webpage'}" rather than a YouTube video or direct playable video stream.`,
        suggestion:
          'Paste a YouTube link (for translated subtitles & transcripts), a direct .mp4/.webm video link, or upload an authorised video file.',
      };
    }

    if (contentLength && Number.isFinite(contentLength) && contentLength > MAX_DIRECT_URL_VIDEO_BYTES) {
      return {
        allowed: false,
        mode: 'unsupported',
        status: 'UNSUPPORTED_VIDEO_SOURCE',
        contentType,
        contentLength,
        audioReplacementSupported: false,
        message: `This remote video is ${(contentLength / (1024 * 1024)).toFixed(1)} MB, exceeding the ${MAX_DIRECT_URL_VIDEO_BYTES / (1024 * 1024)} MB direct URL limit.`,
        suggestion: 'Upload a compressed copy or shorter clip (up to 150 MB).',
      };
    }

    return {
      allowed: true,
      mode: 'direct-url',
      status: 'DIRECT_VIDEO',
      contentType,
      contentLength,
      audioReplacementSupported: true,
      message: 'Direct playable video verified. Ready for full audio-only language replacement.',
      suggestion: 'Select your target language and convert the audio track.',
    };
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Timed out while checking the remote video URL.'
        : 'Unable to reach the remote video URL.';
    return {
      allowed: false,
      mode: 'unsupported',
      status: 'UNSUPPORTED_VIDEO_SOURCE',
      audioReplacementSupported: false,
      message: msg,
      suggestion: 'Check the URL or upload an authorised video file directly.',
    };
  }
}

/**
 * YouTube Link Mode: Uses ONLY official metadata + Gemini multimodal video understanding
 * (`fileData: { fileUri }`) to identify spoken language, extract timestamped speech, and translate
 * into the target language. NEVER extracts, downloads, or replaces YouTube audio.
 */
async function analyzeAndTranslateYouTubeVideo(opts: {
  videoId: string;
  canonicalUrl: string;
  videoTitle?: string;
  authorName?: string;
  sourceLanguage?: string;
  targetLanguage: string;
  quality: 'fast' | 'high';
  voiceMode?: 'auto-multi' | 'single';
  preferredVoice?: string;
  onProgress?: (evt: VideoDubProgressEvent) => void;
}): Promise<VideoDubResult> {
  opts.onProgress?.({
    stage: 'transcribing',
    stepNumber: 2,
    totalSteps: 4,
    percent: 32,
    message: 'Detecting original language...',
    detail: opts.videoTitle || opts.canonicalUrl,
  });

  const sourceHint =
    opts.sourceLanguage && opts.sourceLanguage.toLowerCase() !== 'auto'
      ? `The expected spoken language is ${opts.sourceLanguage} (still verify and report accurately from the actual audio).`
      : 'Automatically detect the primary spoken language from the actual audio of this YouTube video.';

  const hintMatchesTarget =
    opts.sourceLanguage &&
    opts.sourceLanguage.toLowerCase() !== 'auto' &&
    languagesMatch(opts.sourceLanguage, opts.targetLanguage);

  const qualityNote =
    opts.quality === 'high'
      ? 'High-Accuracy Academic Dubbing: preserve every concept, name, number, and technical term faithfully with natural spoken fluency.'
      : 'Natural Continuous Dubbing: write smooth, idiomatic spoken phrasing designed to be voiced aloud continuously in sync with the speaker.';

  const prompt = `Watch and analyze this YouTube video thoroughly using permitted video understanding.
${sourceHint}
Target Language for Translation: ${opts.targetLanguage}
Quality Mode: ${qualityNote}

Rules:
1. If you CANNOT access the video (private, unavailable, restricted, or blocked), set "accessStatus" to "no_access", explain why in "accessNote", and leave "segments" empty. NEVER fabricate or guess content you cannot watch!
2. If the video IS accessible but contains NO spoken dialogue (e.g. purely instrumental music or silent footage), set "accessStatus" to "no_speech", explain why in "accessNote", and leave "segments" empty.
3. Otherwise set "accessStatus" to "ok" and return:
   - "title": accurate title of the video
   - "detectedLanguage": clean English name of the ACTUAL primary spoken language heard in the audio (e.g., "Telugu", "English", "Hindi", "Tamil", "Spanish", etc.)
   - "estimatedDurationSeconds": accurate total video length in seconds
   - "summaryInTargetLanguage": concise 2–3 sentence overview of the video in ${opts.targetLanguage}
   - "segments": ordered, continuous timestamped speech segments covering ALL spoken dialogue across the ENTIRE video starting from 0:00 / the VERY FIRST spoken syllable (NEVER skip the intro hook in the first 0–10 seconds, and continue through the final minute!). Group complete natural sentences/clauses (roughly 4–15 seconds each; never cut mid-sentence). Ensure timestamps strictly match when the speaker actually starts and stops speaking, never overlapping and never exceeding the video duration. Each segment MUST include:
     - "startSec": exact start time in seconds (number >= 0, e.g. 0.0 if speech starts immediately)
     - "endSec": exact end time in seconds (number > startSec)
     - "speakerLabel": consistent speaker ID like "Speaker 1", "Speaker 2"
     - "speakerGender": "female", "male", or "unknown"
     - "originalText": faithful spoken transcript in the original language and native script
     - "translatedText": ${hintMatchesTarget ? `if the actual detected spoken language matches ${opts.targetLanguage}, simply copy "originalText" unchanged; otherwise translate strictly into natural spoken ${opts.targetLanguage} using its proper native script` : `natural, fluent spoken ${opts.targetLanguage} dubbing line STRICTLY translated into ${opts.targetLanguage} using its proper native script (NEVER copy originalText verbatim unless the ACTUAL detected spoken language is already ${opts.targetLanguage})`}, sized concisely so a voice actor can speak it comfortably within (endSec - startSec) seconds with no awkward pauses or stage directions.

Return JSON only.`;

  const canonicalUri = (opts.canonicalUrl || '').trim();
  if (!canonicalUri) {
    throw new GeminiApiError({
      message: 'YouTube video URL is empty or invalid.',
      httpStatus: 400,
      code: 'INVALID_YOUTUBE_URL',
      retryable: false,
    });
  }

  let responseText: string | undefined;
  let modelUsed = '';

  const runYouTubeAnalysis = async (mode: 'audio-only' | 'low-fps') => {
    const videoPart =
      mode === 'audio-only'
        ? {
            fileData: { fileUri: canonicalUri },
            videoMetadata: { contentLayers: [VideoMetadataContentLayer.AUDIO] },
          }
        : {
            fileData: { fileUri: canonicalUri },
            videoMetadata: { fps: 0.2 },
          };

    return await generateWithRetry(
      {
        contents: {
          parts: [videoPart, { text: prompt }],
        },
        config: {
          ...(mode === 'low-fps' ? { mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW } : {}),
          maxOutputTokens: 32_768,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              accessStatus: { type: Type.STRING },
              accessNote: { type: Type.STRING },
              title: { type: Type.STRING },
              detectedLanguage: { type: Type.STRING },
              estimatedDurationSeconds: { type: Type.NUMBER },
              summaryInTargetLanguage: { type: Type.STRING },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    speakerLabel: { type: Type.STRING },
                    speakerGender: { type: Type.STRING },
                    originalText: { type: Type.STRING },
                    translatedText: { type: Type.STRING },
                  },
                  required: [
                    'startSec',
                    'endSec',
                    'speakerLabel',
                    'originalText',
                    'translatedText',
                  ],
                },
              },
            },
            required: [
              'accessStatus',
              'accessNote',
              'title',
              'detectedLanguage',
              'estimatedDurationSeconds',
              'summaryInTargetLanguage',
              'segments',
            ],
          },
        },
      },
      {
        tier: 'lite',
        allowSupportedFallback: true,
        maxAttempts: 1,
        timeoutMs: 95_000,
      }
    );
  };

  try {
    let result;
    try {
      // Audio-only layer cuts YouTube input tokens dramatically (~10-15x fewer tokens than default 1fps video)
      // so even multi-hour videos fit safely inside the 1M token window and transcribe faster.
      result = await runYouTubeAnalysis('audio-only');
    } catch (firstErr: unknown) {
      const firstMsg = firstErr instanceof Error ? firstErr.message.toLowerCase() : String(firstErr).toLowerCase();
      if (
        firstMsg.includes('contentlayer') ||
        firstMsg.includes('content_layer') ||
        firstMsg.includes('unknown name "contentlayers"')
      ) {
        result = await runYouTubeAnalysis('low-fps');
      } else {
        throw firstErr;
      }
    }
    responseText = result.response.text;
    modelUsed = result.modelUsed;
  } catch (err: unknown) {
    const classified = classifyGeminiError(err);
    const rawMsg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
    const isTokenLimitError =
      rawMsg.includes('input token count exceeds') ||
      rawMsg.includes('maximum token limit') ||
      rawMsg.includes('exceeds the maximum number of tokens');

    if (isTokenLimitError) {
      throw classified;
    }

    const looksLikeApiKeyOrBilling =
      classified.isQuotaError ||
      classified.code === 'INVALID_API_KEY' ||
      classified.code === 'MISSING_API_KEY' ||
      classified.code === 'BILLING_REQUIRED' ||
      (classified.code === 'PERMISSION_DENIED' &&
        (rawMsg.includes('api key') || rawMsg.includes('billing') || rawMsg.includes('project') || rawMsg.includes('consumer')));

    if (looksLikeApiKeyOrBilling) {
      throw classified;
    }

    // If Gemini rejected the YouTube URI (private, deleted, age-gated, region-blocked, or inaccessible video)
    if (
      classified.code === 'INVALID_REQUEST' ||
      classified.code === 'PERMISSION_DENIED' ||
      classified.httpStatus === 400 ||
      classified.httpStatus === 403 ||
      classified.httpStatus === 404
    ) {
      throw new GeminiApiError({
        message:
          'Unable to access this YouTube video for AI analysis. It may be private, deleted, age-restricted, region-locked, or unavailable.',
        httpStatus: 403,
        code: 'MISSING_VIDEO_ACCESS',
        retryable: false,
        model: classified.model,
        suggestion:
          'Verify the video is public on YouTube, try another public YouTube link, or upload an authorised video file in Upload Mode.',
      });
    }
    throw classified;
  }

  opts.onProgress?.({
    stage: 'translating',
    stepNumber: 3,
    totalSteps: 4,
    percent: 72,
    message: `Preparing continuous ${opts.targetLanguage} dubbing timeline and transcripts...`,
  });

  const parsed = safeParseJson<{
    accessStatus?: string;
    accessNote?: string;
    title?: string;
    detectedLanguage?: string;
    estimatedDurationSeconds?: number;
    summaryInTargetLanguage?: string;
    segments?: Array<{
      startSec?: number;
      endSec?: number;
      speakerLabel?: string;
      speakerGender?: string;
      originalText?: string;
      translatedText?: string;
    }>;
  } | null>(responseText, null);

  if (!parsed) {
    throw new GeminiApiError({
      message: 'Gemini returned an incomplete response while analyzing this YouTube video. Please click Retry.',
      httpStatus: 502,
      code: 'AI_ERROR',
      retryable: true,
      model: modelUsed,
    });
  }

  const statusLower = String(parsed.accessStatus || 'ok').toLowerCase();
  if (statusLower === 'no_access') {
    throw new GeminiApiError({
      message:
        parsed.accessNote?.trim() ||
        'This YouTube video cannot be accessed (it may be private, deleted, age-restricted, or region-locked).',
      httpStatus: 403,
      code: 'MISSING_VIDEO_ACCESS',
      retryable: false,
      model: modelUsed,
      suggestion: 'Try a public YouTube link or upload an authorised video file.',
    });
  }

  const rawSegments = Array.isArray(parsed.segments) ? parsed.segments : [];
  if (statusLower === 'no_speech' || rawSegments.length === 0) {
    throw new GeminiApiError({
      message:
        parsed.accessNote?.trim() ||
        'No spoken dialogue or accessible speech transcript was found in this YouTube video.',
      httpStatus: 422,
      code: 'MISSING_TRANSCRIPT',
      retryable: false,
      model: modelUsed,
      suggestion:
        'Try a YouTube video with clear spoken dialogue, or upload an authorised video file directly.',
    });
  }

  const tempRaw: RawTranscribedSegment[] = [];
  const tempTranslations: string[] = [];

  for (const seg of rawSegments) {
    const orig = String(seg.originalText || '').trim();
    const trans = String(seg.translatedText || '').trim();
    if (!orig && !trans) continue;

    const startSec = Number.isFinite(Number(seg.startSec)) ? Math.max(0, Number(seg.startSec)) : 0;
    const endSecRaw = Number.isFinite(Number(seg.endSec)) ? Number(seg.endSec) : startSec + 4;
    const endSec = Math.max(startSec + 0.5, endSecRaw);
    const speakerLabel = String(seg.speakerLabel || 'Speaker 1').trim() || 'Speaker 1';
    const rawGender = String(seg.speakerGender || '').toLowerCase();
    const speakerGender: 'female' | 'male' | 'unknown' =
      rawGender === 'female' ? 'female' : rawGender === 'male' ? 'male' : 'unknown';

    tempRaw.push({
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(endSec.toFixed(2)),
      speakerId: speakerLabel,
      speakerGender,
      originalText: orig || trans,
    });
    // NEVER silently copy originalText into translatedText — leave empty if missing so
    // ensureSegmentsTranslatedToTarget() strictly translates and verifies in targetLanguage.
    tempTranslations.push(trans);
  }

  // Sort by start time and enforce strictly non-overlapping timestamps
  const order = tempRaw.map((_, i) => i).sort((a, b) => tempRaw[a].startSec - tempRaw[b].startSec);
  const sortedRaw: RawTranscribedSegment[] = order.map((idx) => tempRaw[idx]);
  const sortedTrans: string[] = order.map((idx) => tempTranslations[idx]);

  for (let i = 0; i < sortedRaw.length; i++) {
    if (i > 0 && sortedRaw[i].startSec < sortedRaw[i - 1].endSec) {
      sortedRaw[i - 1].endSec = Number(
        Math.max(sortedRaw[i - 1].startSec + 0.4, sortedRaw[i].startSec).toFixed(2)
      );
      if (sortedRaw[i].startSec < sortedRaw[i - 1].endSec) {
        sortedRaw[i].startSec = sortedRaw[i - 1].endSec;
        if (sortedRaw[i].endSec <= sortedRaw[i].startSec + 0.4) {
          sortedRaw[i].endSec = Number((sortedRaw[i].startSec + 0.8).toFixed(2));
        }
      }
    }
  }

  const effectiveVoiceMode: 'auto-multi' | 'single' =
    opts.voiceMode === 'single' ? 'single' : 'auto-multi';
  const effectivePreferredVoice =
    opts.preferredVoice && ALLOWED_TTS_VOICES.has(opts.preferredVoice)
      ? opts.preferredVoice
      : 'Kore';

  const { speakerVoiceMap, speakers } = assignConsistentSpeakerVoices(
    sortedRaw,
    effectiveVoiceMode,
    effectivePreferredVoice
  );

  const cleanedSegments: VideoDubSegment[] = sortedRaw.map((s, idx) => ({
    id: idx,
    speakerId: s.speakerId,
    speakerLabel: s.speakerId,
    voiceName: speakerVoiceMap.get(s.speakerId) || effectivePreferredVoice,
    startSec: s.startSec,
    endSec: s.endSec,
    alignedStartSec: s.startSec,
    alignedEndSec: s.endSec,
    speedFactor: 1,
    originalText: s.originalText,
    translatedText: sortedTrans[idx],
  }));

  if (cleanedSegments.length === 0) {
    throw new GeminiApiError({
      message: 'No readable spoken segments could be extracted from this YouTube video.',
      httpStatus: 422,
      code: 'MISSING_TRANSCRIPT',
      retryable: false,
      model: modelUsed,
      suggestion: 'Try another public YouTube video with spoken dialogue or upload an authorised video file.',
    });
  }

  const lastSegEnd = cleanedSegments[cleanedSegments.length - 1]?.endSec || 0;
  const durationSeconds = Number(
    Math.max(
      Number.isFinite(Number(parsed.estimatedDurationSeconds))
        ? Number(parsed.estimatedDurationSeconds)
        : 0,
      lastSegEnd
    ).toFixed(2)
  );

  const detectedLanguage =
    normalizeLanguageName(parsed.detectedLanguage || '') ||
    (opts.sourceLanguage && opts.sourceLanguage !== 'auto'
      ? normalizeLanguageName(opts.sourceLanguage)
      : 'Detected Speech');

  // CASE A: Detected spoken language === Selected target language -> Skip translation & TTS completely!
  const sameLanguage = languagesMatch(detectedLanguage, opts.targetLanguage);
  let verifiedSummary = parsed.summaryInTargetLanguage?.trim() || undefined;

  if (sameLanguage) {
    for (const seg of cleanedSegments) {
      seg.translatedText = seg.originalText;
    }
    opts.onProgress?.({
      stage: 'complete',
      stepNumber: 4,
      totalSteps: 4,
      percent: 100,
      message: 'Original and selected languages match.',
    });
  } else {
    // CASE B: Detected spoken language !== Selected target language -> Strictly translate & verify!
    opts.onProgress?.({
      stage: 'translating',
      stepNumber: 3,
      totalSteps: 4,
      percent: 68,
      message: 'Translating transcript...',
    });

    const verifiedTranslation = await ensureSegmentsTranslatedToTarget({
      segments: cleanedSegments,
      detectedLanguage,
      targetLanguage: opts.targetLanguage,
      quality: opts.quality,
      summaryText: verifiedSummary,
      onProgress: opts.onProgress,
    });

    for (const seg of cleanedSegments) {
      const verifiedLine = verifiedTranslation.translatedTexts.get(seg.id);
      if (verifiedLine) {
        seg.translatedText = verifiedLine;
      }
    }
    verifiedSummary = verifiedTranslation.summaryText;

    opts.onProgress?.({
      stage: 'synthesizing',
      stepNumber: 3,
      totalSteps: 4,
      percent: 84,
      message: 'Preparing first audio segment...',
    });
  }

  const originalTranscript = cleanedSegments
    .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.originalText}`)
    .join('\n');
  const translatedTranscript = cleanedSegments
    .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.translatedText}`)
    .join('\n');

  return {
    sourceMode: 'youtube',
    audioReplacementSupported: false,
    synchronizedDubbingSupported: !sameLanguage,
    platformRestrictionNotice: sameLanguage
      ? `Original spoken language (${detectedLanguage}) matches your selected language (${opts.targetLanguage}). Original YouTube audio plays directly with zero translation or TTS calls.`
      : 'YouTube policy prohibits modifying the embedded video stream directly. In Translated Audio Mode, the official YouTube player stays muted while a continuous, timestamp-aligned AI dubbed voice track plays in sync with the original video visuals. Switch to Original Audio anytime to hear the original soundtrack, or upload an authorised video file for a downloadable dubbed file.',
    youtubeVideoId: opts.videoId,
    canonicalUrl: opts.canonicalUrl,
    videoTitle: opts.videoTitle || parsed.title?.trim() || `YouTube Video (${opts.videoId})`,
    authorName: opts.authorName,
    summaryInTargetLanguage: verifiedSummary,
    videoDurationSeconds: durationSeconds,
    transcriptCoveredSeconds: Number(lastSegEnd.toFixed(2)),
    coverageComplete: durationSeconds <= 90 || lastSegEnd >= durationSeconds * 0.8,
    detectedLanguage,
    targetLanguage: opts.targetLanguage,
    sameLanguage,
    audioMode: sameLanguage ? 'original' : 'translated',
    translationQuality: opts.quality,
    voiceMode: effectiveVoiceMode,
    speakers,
    segments: cleanedSegments,
    originalTranscript,
    translatedTranscript,
    chunkCount: 1,
    modelsUsed: {
      transcription: modelUsed,
      translation: sameLanguage ? 'skipped-same-language' : modelUsed,
      tts: sameLanguage ? undefined : getModelConfig().TTS,
    },
  };
}

async function downloadDirectVideoToFile(url: string, workDir: string): Promise<string> {
  const check = await validateVideoUrlForDubbing(url);
  if (!check.allowed || check.mode !== 'direct-url') {
    throw new GeminiApiError({
      message: check.message,
      httpStatus: 400,
      code:
        check.status === 'INVALID_YOUTUBE_URL'
          ? 'INVALID_YOUTUBE_URL'
          : 'UNSUPPORTED_VIDEO_SOURCE',
      retryable: false,
      suggestion: check.suggestion,
    });
  }

  let currentUrl = url.trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);

  try {
    let res: Response | null = null;
    for (let hop = 0; hop < 3; hop++) {
      await assertPublicHttpUrl(currentUrl);
      res = await fetch(currentUrl, { redirect: 'manual', signal: controller.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!res || !res.ok || !res.body) {
      throw new GeminiApiError({
        message: `Unable to access the remote video (HTTP ${res?.status ?? 'error'}).`,
        httpStatus: 403,
        code: 'MISSING_VIDEO_ACCESS',
        retryable: false,
        suggestion: 'Download the authorised video to your device and upload it in Upload Mode.',
      });
    }

    const ext = getSafeVideoExtension(currentUrl, res.headers.get('content-type') || undefined);
    const outPath = path.join(workDir, `input${ext}`);
    const reader = res.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_DIRECT_URL_VIDEO_BYTES) {
          await reader.cancel();
          throw new GeminiApiError({
            message: `Remote video exceeded the ${MAX_DIRECT_URL_VIDEO_BYTES / (1024 * 1024)} MB download limit.`,
            httpStatus: 400,
            code: 'UNSUPPORTED_VIDEO_SOURCE',
            retryable: false,
          });
        }
        chunks.push(Buffer.from(value));
      }
    }

    if (totalBytes < 1024) {
      throw new GeminiApiError({
        message: 'The downloaded video file appears empty or unreadable.',
        httpStatus: 400,
        code: 'UNSUPPORTED_VIDEO_SOURCE',
        retryable: false,
      });
    }

    await fs.writeFile(outPath, Buffer.concat(chunks));
    return outPath;
  } catch (err) {
    if (err instanceof GeminiApiError) throw err;
    throw new GeminiApiError({
      message:
        err instanceof Error && err.name === 'AbortError'
          ? 'Downloading the remote video timed out.'
          : 'Network error while fetching the remote video URL.',
      httpStatus: 502,
      code: 'MISSING_VIDEO_ACCESS',
      retryable: true,
      suggestion: 'Click Retry or upload the video file from your device.',
    });
  } finally {
    clearTimeout(timer);
  }
}

interface MediaProbeInfo {
  durationSeconds: number;
  hasAudio: boolean;
  hasVideo: boolean;
  videoWidth?: number;
  videoHeight?: number;
}

async function probeVideoFile(filePath: string): Promise<MediaProbeInfo> {
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration:stream=index,codec_type,width,height',
        '-of',
        'json',
        filePath,
      ],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 }
    );

    const parsed = JSON.parse(stdout || '{}') as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
    };

    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const duration = Number(parsed.format?.duration || 0);

    if (!Number.isFinite(duration) || duration < 0.2) {
      throw new GeminiApiError({
        message: 'Could not read a valid video duration. The uploaded file may be corrupted or unsupported.',
        httpStatus: 400,
        code: 'UNSUPPORTED_FILE_FORMAT',
        retryable: false,
        suggestion: 'Please upload a valid MP4, MOV, WebM, MKV, M4V, or AVI video file.',
      });
    }

    if (duration > MAX_VIDEO_DURATION_SECONDS) {
      throw new GeminiApiError({
        message: 'Videos longer than 60 minutes are not supported in a single conversion.',
        httpStatus: 400,
        code: 'INVALID_REQUEST',
        retryable: false,
        suggestion: 'Trim the video into shorter clips and convert each clip.',
      });
    }

    return {
      durationSeconds: Number(duration.toFixed(2)),
      hasAudio: Boolean(audioStream),
      hasVideo: Boolean(videoStream),
      videoWidth: videoStream?.width,
      videoHeight: videoStream?.height,
    };
  } catch (err) {
    if (err instanceof GeminiApiError) throw err;
    throw new GeminiApiError({
      message: 'Unable to inspect the uploaded video file. Make sure it is a valid MP4, MOV, WebM, MKV, M4V, or AVI video.',
      httpStatus: 400,
      code: 'UNSUPPORTED_FILE_FORMAT',
      retryable: false,
    });
  }
}

async function extractAndChunkAudio(
  inputVideoPath: string,
  workDir: string,
  totalDuration: number,
  chunkSeconds: number
): Promise<Array<{ path: string; offsetSec: number; durationSec: number }>> {
  const fullMp3Path = path.join(workDir, 'extracted_full.mp3');

  try {
    await execFileAsync(
      FFMPEG_BIN,
      [
        '-y',
        '-i',
        inputVideoPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '64k',
        fullMp3Path,
      ],
      { timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }
    );
  } catch {
    throw new GeminiApiError({
      message: 'Failed to extract audio from this uploaded video file. The audio codec may be damaged or unsupported.',
      httpStatus: 400,
      code: 'UNSUPPORTED_FILE_FORMAT',
      retryable: false,
      suggestion: 'Re-export the video as standard MP4 (H.264 + AAC) and upload again.',
    });
  }

  const safeChunkSec = Math.max(20, Math.min(chunkSeconds, 240));
  if (totalDuration <= safeChunkSec + 5) {
    return [{ path: fullMp3Path, offsetSec: 0, durationSec: totalDuration }];
  }

  const chunks: Array<{ path: string; offsetSec: number; durationSec: number }> = [];
  let offset = 0;
  let idx = 0;
  while (offset < totalDuration - 0.15) {
    const segDur = Math.min(safeChunkSec, totalDuration - offset);
    if (segDur < 0.25) break;
    const outChunk = path.join(workDir, `audio_chunk_${idx}.mp3`);
    await execFileAsync(
      FFMPEG_BIN,
      [
        '-y',
        '-ss',
        offset.toFixed(2),
        '-t',
        segDur.toFixed(2),
        '-i',
        fullMp3Path,
        '-ac',
        '1',
        '-ar',
        '16000',
        '-b:a',
        '64k',
        outChunk,
      ],
      { timeout: 90_000, maxBuffer: 4 * 1024 * 1024 }
    );
    const stat = await fs.stat(outChunk).catch(() => null);
    if (!stat || stat.size < 1024) {
      // Audio track ended earlier than container duration — stop chunking cleanly
      break;
    }
    chunks.push({
      path: outChunk,
      offsetSec: Number(offset.toFixed(2)),
      durationSec: Number(segDur.toFixed(2)),
    });
    offset += safeChunkSec;
    idx++;
  }

  return chunks.length > 0
    ? chunks
    : [{ path: fullMp3Path, offsetSec: 0, durationSec: totalDuration }];
}

interface RawTranscribedSegment {
  startSec: number;
  endSec: number;
  speakerId: string;
  speakerGender: 'female' | 'male' | 'unknown';
  originalText: string;
}

async function transcribeAudioChunks(opts: {
  chunks: Array<{ path: string; offsetSec: number; durationSec: number }>;
  totalDuration: number;
  sourceLanguage?: string;
  quality: 'fast' | 'high';
  onProgress?: (evt: VideoDubProgressEvent) => void;
}): Promise<{
  detectedLanguage: string;
  segments: RawTranscribedSegment[];
  modelUsed: string;
}> {
  const allSegments: RawTranscribedSegment[] = [];
  const languageVotes = new Map<string, number>();
  let modelUsed = '';

  const sourceHint =
    opts.sourceLanguage && opts.sourceLanguage.toLowerCase() !== 'auto'
      ? `The expected spoken language is ${opts.sourceLanguage} (still verify and report accurately).`
      : 'Automatically identify the primary spoken language in the audio.';

  for (let i = 0; i < opts.chunks.length; i++) {
    const chunk = opts.chunks[i];
    opts.onProgress?.({
      stage: 'transcribing',
      stepNumber: 2,
      totalSteps: 6,
      percent: Math.round(16 + (i / opts.chunks.length) * 20),
      message:
        opts.chunks.length > 1
          ? `Recognizing speech, language & speakers (part ${i + 1} of ${opts.chunks.length})...`
          : 'Recognizing speech, detecting original language & speakers...',
    });

    const audioBytes = await fs.readFile(chunk.path);
    const audioBase64 = audioBytes.toString('base64');

    const prompt = `Listen carefully to this audio clip (total clip duration: ${chunk.durationSec.toFixed(2)} seconds).
${sourceHint}

Perform accurate speech-to-text transcription with timestamps and speaker diarization:
1. Report "detectedLanguage" as the clean English name of the primary spoken language (for example: "English", "Telugu", "Hindi", "Tamil", "Kannada", "Malayalam", "Bengali", "Spanish", "French", "German", "Japanese", "Chinese", "Arabic").
2. Transcribe ALL spoken dialogue verbatim in the original spoken language and native script.
3. Group natural sentences or phrases into timestamped segments (typically 2 to 12 seconds each; never split mid-word).
4. Provide accurate "startSec" and "endSec" timestamps in seconds relative to THIS clip (between 0 and ${chunk.durationSec.toFixed(2)}), strictly increasing and non-overlapping.
5. Assign consistent speaker IDs ("Speaker 1", "Speaker 2", etc.) whenever different voices speak, and estimate "speakerGender" ("female", "male", or "unknown").
6. If there is no speech in this clip, return an empty segments array.
Return JSON only.`;

    const { response, modelUsed: used } = await generateWithRetry(
      {
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'audio/mp3',
                  data: audioBase64,
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              detectedLanguage: { type: Type.STRING },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    speakerId: { type: Type.STRING },
                    speakerGender: { type: Type.STRING },
                    text: { type: Type.STRING },
                  },
                  required: ['startSec', 'endSec', 'speakerId', 'speakerGender', 'text'],
                },
              },
            },
            required: ['detectedLanguage', 'segments'],
          },
        },
      },
      {
        tier: opts.quality === 'high' ? 'primary' : 'lite',
        allowSupportedFallback: true,
      }
    );

    modelUsed = used;
    const parsed = safeParseJson<{
      detectedLanguage?: string;
      segments?: Array<{
        startSec?: number;
        endSec?: number;
        speakerId?: string;
        speakerGender?: string;
        text?: string;
      }>;
    } | null>(response.text, null);

    if (parsed?.detectedLanguage && parsed.detectedLanguage.trim()) {
      const lang = parsed.detectedLanguage.trim();
      languageVotes.set(lang, (languageVotes.get(lang) || 0) + 1);
    }

    const chunkSegs = Array.isArray(parsed?.segments) ? parsed!.segments : [];
    for (const seg of chunkSegs) {
      const cleanText = String(seg.text || '').trim();
      if (!cleanText) continue;

      const rawStart = Number.isFinite(Number(seg.startSec)) ? Number(seg.startSec) : 0;
      const rawEnd = Number.isFinite(Number(seg.endSec)) ? Number(seg.endSec) : rawStart + 2.5;
      const clampedLocalStart = Math.max(0, Math.min(rawStart, Math.max(chunk.durationSec - 0.3, 0)));
      const clampedLocalEnd = Math.max(
        clampedLocalStart + 0.4,
        Math.min(rawEnd, chunk.durationSec)
      );

      const absStart = Math.min(opts.totalDuration - 0.25, chunk.offsetSec + clampedLocalStart);
      const absEnd = Math.min(opts.totalDuration, Math.max(absStart + 0.35, chunk.offsetSec + clampedLocalEnd));

      const rawGender = String(seg.speakerGender || '').toLowerCase();
      const speakerGender: 'female' | 'male' | 'unknown' =
        rawGender === 'female' ? 'female' : rawGender === 'male' ? 'male' : 'unknown';

      const speakerId = String(seg.speakerId || 'Speaker 1').trim() || 'Speaker 1';

      allSegments.push({
        startSec: Number(absStart.toFixed(2)),
        endSec: Number(absEnd.toFixed(2)),
        speakerId,
        speakerGender,
        originalText: cleanText,
      });
    }

    if (i < opts.chunks.length - 1) {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  allSegments.sort((a, b) => a.startSec - b.startSec);
  for (let i = 0; i < allSegments.length; i++) {
    if (i > 0 && allSegments[i].startSec < allSegments[i - 1].endSec) {
      allSegments[i - 1].endSec = Number(
        Math.max(allSegments[i - 1].startSec + 0.35, allSegments[i].startSec).toFixed(2)
      );
    }
    if (allSegments[i].endSec <= allSegments[i].startSec + 0.25) {
      allSegments[i].endSec = Number(
        Math.min(opts.totalDuration, allSegments[i].startSec + 0.6).toFixed(2)
      );
    }
  }

  let detectedLanguage =
    opts.sourceLanguage && opts.sourceLanguage.toLowerCase() !== 'auto'
      ? opts.sourceLanguage
      : 'English';
  let topCount = 0;
  for (const [lang, count] of languageVotes.entries()) {
    if (count > topCount) {
      topCount = count;
      detectedLanguage = lang;
    }
  }

  return {
    detectedLanguage,
    segments: allSegments,
    modelUsed: modelUsed || getModelConfig().LITE,
  };
}

async function translateSegments(opts: {
  segments: RawTranscribedSegment[];
  detectedLanguage: string;
  targetLanguage: string;
  quality: 'fast' | 'high';
  onProgress?: (evt: VideoDubProgressEvent) => void;
}): Promise<{ translatedMap: Map<number, string>; modelUsed: string }> {
  const translatedMap = new Map<number, string>();
  const batchSize = 32;
  const totalBatches = Math.ceil(opts.segments.length / batchSize);
  let modelUsed = '';

  for (let b = 0; b < totalBatches; b++) {
    const startIdx = b * batchSize;
    const batch = opts.segments.slice(startIdx, startIdx + batchSize).map((seg, offset) => ({
      id: startIdx + offset,
      speaker: seg.speakerId,
      durationSec: Number((seg.endSec - seg.startSec).toFixed(2)),
      text: seg.originalText,
    }));

    opts.onProgress?.({
      stage: 'translating',
      stepNumber: 3,
      totalSteps: 6,
      percent: Math.round(38 + (b / Math.max(totalBatches, 1)) * 14),
      message:
        totalBatches > 1
          ? `Translating spoken dialogue into ${opts.targetLanguage} (batch ${b + 1}/${totalBatches})...`
          : `Translating spoken dialogue from ${opts.detectedLanguage} into ${opts.targetLanguage}...`,
    });

    const qualityGuide =
      opts.quality === 'high'
        ? 'High-Accuracy Academic Dubbing Mode: preserve technical terms, exact meaning, tone, names, and numbers with natural idiomatic phrasing.'
        : 'Standard Fast Dubbing Mode: produce crisp, clear, natural spoken translation.';

    const prompt = `You are a professional voice-dubbing translator.
Source Language: ${opts.detectedLanguage}
Target Language: ${opts.targetLanguage}
Mode: ${qualityGuide}

Translate every dialogue segment below into natural, spoken ${opts.targetLanguage} (using the proper native script of ${opts.targetLanguage}):
- Preserve the original meaning, intent, speaker names, numbers, and domain terminology.
- Keep each translated line concise enough to be spoken comfortably within its indicated durationSec (suitable for synchronized audio dubbing).
- Do NOT add stage directions, speaker prefixes, brackets, or commentary — return ONLY the spoken translated sentence for each segment id.
- Return every segment id from the input list with a non-empty translatedText.

SEGMENTS JSON:
${JSON.stringify(batch)}`;

    const { response, modelUsed: used } = await generateWithRetry(
      {
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              translations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    id: { type: Type.INTEGER },
                    translatedText: { type: Type.STRING },
                  },
                  required: ['id', 'translatedText'],
                },
              },
            },
            required: ['translations'],
          },
        },
      },
      {
        tier: opts.quality === 'high' ? 'primary' : 'lite',
        allowSupportedFallback: true,
      }
    );

    modelUsed = used;
    const parsed = safeParseJson<{
      translations?: Array<{ id?: number; translatedText?: string }>;
    } | null>(response.text, null);

    const items = Array.isArray(parsed?.translations) ? parsed!.translations : [];
    for (const item of items) {
      if (typeof item.id === 'number' && typeof item.translatedText === 'string' && item.translatedText.trim()) {
        translatedMap.set(item.id, item.translatedText.trim());
      }
    }

    // Leave any missing segment IDs absent so ensureSegmentsTranslatedToTarget() translates & verifies them
    // instead of silently leaking original-language text into the dubbed audio.

    if (b < totalBatches - 1) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  return { translatedMap, modelUsed: modelUsed || getModelConfig().LITE };
}

function assignConsistentSpeakerVoices(
  segments: RawTranscribedSegment[],
  voiceMode: 'auto-multi' | 'single',
  preferredVoice: string
): {
  speakerVoiceMap: Map<string, string>;
  speakers: VideoDubSpeaker[];
} {
  const safePreferred = ALLOWED_TTS_VOICES.has(preferredVoice) ? preferredVoice : 'Kore';

  const speakerStats = new Map<
    string,
    {
      speakerId: string;
      femaleVotes: number;
      maleVotes: number;
      segmentCount: number;
    }
  >();

  for (const seg of segments) {
    const existing = speakerStats.get(seg.speakerId) || {
      speakerId: seg.speakerId,
      femaleVotes: 0,
      maleVotes: 0,
      segmentCount: 0,
    };
    existing.segmentCount += 1;
    if (seg.speakerGender === 'female') existing.femaleVotes += 1;
    if (seg.speakerGender === 'male') existing.maleVotes += 1;
    speakerStats.set(seg.speakerId, existing);
  }

  const speakerVoiceMap = new Map<string, string>();
  const speakers: VideoDubSpeaker[] = [];
  const usedVoices = new Set<string>();
  let idx = 0;

  for (const stat of speakerStats.values()) {
    const gender: 'female' | 'male' | 'unknown' =
      stat.femaleVotes > stat.maleVotes
        ? 'female'
        : stat.maleVotes > stat.femaleVotes
          ? 'male'
          : 'unknown';

    let chosenVoice: string;
    if (voiceMode === 'single') {
      chosenVoice = safePreferred;
    } else {
      if (
        idx === 0 &&
        (gender === 'unknown' || VOICE_GENDER_MAP[safePreferred] === gender)
      ) {
        chosenVoice = safePreferred;
      } else {
        const preferredPool =
          gender === 'female'
            ? [...FEMALE_VOICES, ...MALE_VOICES]
            : gender === 'male'
              ? [...MALE_VOICES, ...FEMALE_VOICES]
              : [...ALL_VOICES];

        const unusedMatch = preferredPool.find((v) => !usedVoices.has(v));
        chosenVoice = unusedMatch || preferredPool[idx % preferredPool.length];
      }
      usedVoices.add(chosenVoice);
    }

    speakerVoiceMap.set(stat.speakerId, chosenVoice);
    speakers.push({
      speakerId: stat.speakerId,
      label: stat.speakerId,
      gender,
      voiceName: chosenVoice,
      segmentCount: stat.segmentCount,
    });
    idx++;
  }

  return { speakerVoiceMap, speakers };
}

async function resampleOrTempoFitWav(opts: {
  inputWavPath: string;
  outputWavPath: string;
  targetSampleRate: number;
  tempo: number;
}): Promise<Buffer> {
  const args = ['-y', '-i', opts.inputWavPath];

  if (opts.tempo > 1.015) {
    const filters: string[] = [];
    let remaining = opts.tempo;
    while (remaining > 2.0) {
      filters.push('atempo=2.0');
      remaining /= 2.0;
    }
    filters.push(`atempo=${remaining.toFixed(3)}`);
    args.push('-filter:a', filters.join(','));
  }

  args.push('-ar', String(opts.targetSampleRate), '-ac', '1', '-sample_fmt', 's16', opts.outputWavPath);

  try {
    await execFileAsync(FFMPEG_BIN, args, {
      timeout: 30_000,
      maxBuffer: 6 * 1024 * 1024,
    });
    return await fs.readFile(opts.outputWavPath);
  } catch {
    throw new GeminiApiError({
      message: 'Failed to synchronize the translated speech segment to the video timeline.',
      httpStatus: 500,
      code: 'AUDIO_SYNC_ERROR',
      retryable: true,
      suggestion: 'Click Retry to re-run audio timeline alignment.',
    });
  }
}

/**
 * Trims leading digital silence prepended by neural TTS engines while preserving
 * a 25ms consonant-safe breath pad so English and regional speech begins instantly.
 */
function trimLeadingSilencePcm(
  pcmData: Buffer,
  sampleRate: number,
  bitsPerSample = 16,
  channels = 1
): Buffer {
  if (bitsPerSample !== 16 || sampleRate <= 0 || channels <= 0) return pcmData;
  const frameBytes = 2 * channels;
  const totalFrames = Math.floor(pcmData.length / frameBytes);
  if (totalFrames < Math.floor(sampleRate * 0.15)) return pcmData;

  const threshold = 260; // ~ -42 dBFS on 16-bit signed PCM
  const windowFrames = Math.max(1, Math.floor(sampleRate * 0.01)); // 10ms scan window
  let firstActiveFrame = -1;

  for (let f = 0; f < totalFrames; f += windowFrames) {
    const end = Math.min(totalFrames, f + windowFrames);
    for (let i = f; i < end; i++) {
      let peak = 0;
      for (let ch = 0; ch < channels; ch++) {
        const s = Math.abs(pcmData.readInt16LE(i * frameBytes + ch * 2));
        if (s > peak) peak = s;
      }
      if (peak >= threshold) {
        firstActiveFrame = f;
        break;
      }
    }
    if (firstActiveFrame >= 0) break;
  }

  // Leave clip untouched if already active near start or all-silent
  if (firstActiveFrame <= 0) return pcmData;

  const padFrames = Math.floor(sampleRate * 0.025); // 25ms consonant-safe lead-in
  const trimFrames = Math.max(0, firstActiveFrame - padFrames);
  if (trimFrames <= Math.floor(sampleRate * 0.03)) return pcmData; // Skip negligible <30ms trim

  const remainingFrames = totalFrames - trimFrames;
  if (remainingFrames < Math.floor(sampleRate * 0.1)) return pcmData; // Never trim below 100ms

  return pcmData.subarray(trimFrames * frameBytes);
}

function mixAlignedPcmTimeline(opts: {
  totalDurationSeconds: number;
  sampleRate: number;
  clips: Array<{
    startSec: number;
    pcmData: Buffer;
  }>;
}): Buffer {
  const totalSamples = Math.max(
    Math.ceil(opts.totalDurationSeconds * opts.sampleRate),
    opts.sampleRate
  );
  const mixBuffer = new Int32Array(totalSamples);
  const fadeSamples = Math.min(Math.floor(opts.sampleRate * 0.01), 240);

  for (const clip of opts.clips) {
    const startSample = Math.max(0, Math.round(clip.startSec * opts.sampleRate));
    const clipSamples = Math.floor(clip.pcmData.length / 2);
    const writableSamples = Math.min(clipSamples, totalSamples - startSample);
    if (writableSamples <= 0) continue;

    for (let i = 0; i < writableSamples; i++) {
      let sample = clip.pcmData.readInt16LE(i * 2);

      if (i < fadeSamples) {
        sample = Math.round(sample * (i / fadeSamples));
      } else if (i >= writableSamples - fadeSamples) {
        const tail = writableSamples - 1 - i;
        sample = Math.round(sample * (tail / fadeSamples));
      }

      mixBuffer[startSample + i] += sample;
    }
  }

  const outPcm = Buffer.alloc(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const v = mixBuffer[i];
    const clamped = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    outPcm.writeInt16LE(clamped, i * 2);
  }

  return buildCombinedWav([outPcm], opts.sampleRate, 1, 16);
}

/**
 * Shared local audio-replacement pipeline for authorised media files (uploaded videos
 * or verified direct video URLs). Never called on YouTube links.
 */
async function runAuthorisedAudioReplacementOnFile(opts: {
  workingVideoPath: string;
  sourceMode: 'upload' | 'direct-url';
  videoTitle?: string;
  sourceLanguage?: string;
  targetLanguage: string;
  quality: 'fast' | 'high';
  voiceMode: 'auto-multi' | 'single';
  preferredVoice: string;
  primaryTtsModel: string;
  fallbackTtsModel: string;
  chunkSeconds?: number;
  progressiveMode?: boolean;
  workDir: string;
  onProgress?: (evt: VideoDubProgressEvent) => void;
}): Promise<VideoDubResult> {
  // Step 1: Probe media & extract audio track only
  const probe = await probeVideoFile(opts.workingVideoPath);
  if (!probe.hasAudio) {
    throw new GeminiApiError({
      message:
        'This video does not contain an audio track to translate. Please upload a video with spoken audio.',
      httpStatus: 400,
      code: 'MISSING_TRANSCRIPT',
      retryable: false,
      suggestion: 'Verify the original video plays spoken audio before uploading.',
    });
  }

  opts.onProgress?.({
    stage: 'extracting',
    stepNumber: 1,
    totalSteps: 6,
    percent: 12,
    message: `Extracting original audio track (${probe.durationSeconds.toFixed(1)}s) while keeping video visuals untouched...`,
  });

  const audioChunks = await extractAndChunkAudio(
    opts.workingVideoPath,
    opts.workDir,
    probe.durationSeconds,
    opts.chunkSeconds || AUDIO_CHUNK_SECONDS
  );

  // Step 2 & 3: Speech-to-text with timestamps, language detection & speaker diarization
  const {
    detectedLanguage,
    segments: rawSegments,
    modelUsed: transcriptionModel,
  } = await transcribeAudioChunks({
    chunks: audioChunks,
    totalDuration: probe.durationSeconds,
    sourceLanguage: opts.sourceLanguage,
    quality: opts.quality,
    onProgress: opts.onProgress,
  });

  if (rawSegments.length === 0) {
    throw new GeminiApiError({
      message:
        'No spoken dialogue was detected in this video audio track. Only videos containing clear speech can be translated.',
      httpStatus: 422,
      code: 'MISSING_TRANSCRIPT',
      retryable: false,
      suggestion: 'Make sure the video has clear spoken speech and try again.',
    });
  }

  // CASE A: Original detected language matches selected target language -> Skip translation & TTS!
  if (languagesMatch(detectedLanguage, opts.targetLanguage)) {
    const { speakers } = assignConsistentSpeakerVoices(
      rawSegments,
      opts.voiceMode,
      opts.preferredVoice
    );
    const sameSegments: VideoDubSegment[] = rawSegments.map((seg, idx) => ({
      id: idx,
      speakerId: seg.speakerId,
      speakerLabel: seg.speakerId,
      voiceName: opts.preferredVoice,
      startSec: seg.startSec,
      endSec: seg.endSec,
      alignedStartSec: seg.startSec,
      alignedEndSec: seg.endSec,
      speedFactor: 1.0,
      originalText: seg.originalText,
      translatedText: seg.originalText,
    }));
    const transcript = sameSegments
      .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.originalText}`)
      .join('\n');

    opts.onProgress?.({
      stage: 'complete',
      stepNumber: 6,
      totalSteps: 6,
      percent: 100,
      message: 'Original and selected languages match.',
    });

    return {
      sourceMode: opts.sourceMode,
      audioReplacementSupported: false,
      videoTitle: opts.videoTitle,
      videoDurationSeconds: probe.durationSeconds,
      videoWidth: probe.videoWidth,
      videoHeight: probe.videoHeight,
      detectedLanguage,
      targetLanguage: opts.targetLanguage,
      sameLanguage: true,
      audioMode: 'original',
      translationQuality: opts.quality,
      voiceMode: opts.voiceMode,
      speakers,
      segments: sameSegments,
      originalTranscript: transcript,
      translatedTranscript: transcript,
      chunkCount: audioChunks.length,
      modelsUsed: {
        transcription: transcriptionModel,
        translation: 'skipped-same-language',
      },
    };
  }

  // Step 4: Context-aware translation into target language + strict script/language validation
  opts.onProgress?.({
    stage: 'translating',
    stepNumber: 3,
    totalSteps: 6,
    percent: 42,
    message: 'Translating transcript...',
  });

  const { translatedMap, modelUsed: translationModel } = await translateSegments({
    segments: rawSegments,
    detectedLanguage,
    targetLanguage: opts.targetLanguage,
    quality: opts.quality,
    onProgress: opts.onProgress,
  });

  const verifiedUploadTranslation = await ensureSegmentsTranslatedToTarget({
    segments: rawSegments.map((seg, idx) => ({
      id: idx,
      originalText: seg.originalText,
      translatedText: (translatedMap.get(idx) || '').trim(),
    })),
    detectedLanguage,
    targetLanguage: opts.targetLanguage,
    quality: opts.quality,
    onProgress: opts.onProgress,
  });

  // Step 5: Consistent distinct multi-speaker voice mapping
  const { speakerVoiceMap, speakers } = assignConsistentSpeakerVoices(
    rawSegments,
    opts.voiceMode,
    opts.preferredVoice
  );

  const lastRawSegEnd = rawSegments[rawSegments.length - 1]?.endSec || 0;
  const transcriptCoveredSeconds = Number(Math.min(probe.durationSeconds, lastRawSegEnd).toFixed(2));
  const coverageComplete =
    probe.durationSeconds <= 60 || transcriptCoveredSeconds >= probe.durationSeconds * 0.8;

  // Progressive Full-Video Queue Mode: return the complete verified translated timeline
  // immediately (covering 00:00 through full videoDurationSeconds) so the browser plays
  // Window 0 right away and generates all remaining 50s windows in the background queue
  // without hitting HTTP/SSE timeouts or massive monolithic WAV payloads.
  if (opts.progressiveMode) {
    const progressiveSegments: VideoDubSegment[] = rawSegments.map((seg, i) => {
      const translatedText = (verifiedUploadTranslation.translatedTexts.get(i) || '').trim();
      if (!translatedText) {
        throw new GeminiApiError({
          message: `Segment ${i + 1} is missing a verified ${opts.targetLanguage} translation.`,
          httpStatus: 422,
          code: 'TRANSLATION_VALIDATION_ERROR',
          retryable: true,
          suggestion: 'Click Retry to re-run translation before generating dubbed speech.',
        });
      }
      return {
        id: i,
        speakerId: seg.speakerId,
        speakerLabel: seg.speakerId,
        voiceName: speakerVoiceMap.get(seg.speakerId) || opts.preferredVoice,
        startSec: seg.startSec,
        endSec: seg.endSec,
        alignedStartSec: seg.startSec,
        alignedEndSec: seg.endSec,
        speedFactor: 1.0,
        originalText: seg.originalText,
        translatedText,
      };
    });

    const originalTranscript = progressiveSegments
      .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.originalText}`)
      .join('\n');
    const translatedTranscript = progressiveSegments
      .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.translatedText}`)
      .join('\n');

    opts.onProgress?.({
      stage: 'synthesizing',
      stepNumber: 4,
      totalSteps: 6,
      percent: 58,
      message: `Transcript translated (${formatShortTime(transcriptCoveredSeconds)} / ${formatShortTime(probe.durationSeconds)}). Starting audio queue...`,
    });

    return {
      sourceMode: opts.sourceMode,
      audioReplacementSupported: true,
      synchronizedDubbingSupported: true,
      progressiveDubbing: true,
      videoTitle: opts.videoTitle,
      videoDurationSeconds: probe.durationSeconds,
      transcriptCoveredSeconds,
      coverageComplete,
      videoWidth: probe.videoWidth,
      videoHeight: probe.videoHeight,
      detectedLanguage,
      targetLanguage: opts.targetLanguage,
      sameLanguage: false,
      audioMode: 'translated',
      translationQuality: opts.quality,
      voiceMode: opts.voiceMode,
      speakers,
      segments: progressiveSegments,
      originalTranscript,
      translatedTranscript,
      chunkCount: audioChunks.length,
      modelsUsed: {
        transcription: transcriptionModel,
        translation: translationModel,
        tts: opts.primaryTtsModel,
      },
    };
  }

  // Step 6 & 7 (non-progressive fallback): Per-segment synthesis when progressiveMode is explicitly disabled
  const targetSampleRate = probe.durationSeconds > 300 ? 16_000 : 24_000;
  const finalSegments: VideoDubSegment[] = [];
  const mixedClips: Array<{ startSec: number; pcmData: Buffer }> = [];
  let finalTtsModelUsed = opts.primaryTtsModel;
  let cursorFloorSec = 0;

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const translatedText = (verifiedUploadTranslation.translatedTexts.get(i) || '').trim();
    if (!translatedText) {
      throw new GeminiApiError({
        message: `Segment ${i + 1} is missing a verified ${opts.targetLanguage} translation.`,
        httpStatus: 422,
        code: 'TRANSLATION_VALIDATION_ERROR',
        retryable: true,
        suggestion: 'Click Retry to re-run translation before generating dubbed speech.',
      });
    }
    const voiceName = speakerVoiceMap.get(seg.speakerId) || opts.preferredVoice;

    opts.onProgress?.({
      stage: 'synthesizing',
      stepNumber: 4,
      totalSteps: 6,
      percent: Math.round(54 + (i / rawSegments.length) * 34),
      message: `Generating ${opts.targetLanguage} AI voice (${voiceName}) — segment ${i + 1} of ${rawSegments.length}...`,
      detail: `${seg.speakerId} · ${seg.startSec.toFixed(1)}s–${seg.endSec.toFixed(1)}s`,
    });

    const style = `Natural, clear, expressive voice dubbing actor speaking fluently in ${opts.targetLanguage}`;
    let wavBuffer: Buffer;
    try {
      const synthesized = await synthesizeSingleTtsChunk({
        chunkText: translatedText,
        voiceName,
        style,
        primaryModel: opts.primaryTtsModel,
        fallbackModel: opts.fallbackTtsModel,
        language: opts.targetLanguage,
      });
      wavBuffer = synthesized.wavBuffer;
      finalTtsModelUsed = synthesized.modelUsed;
    } catch (ttsErr: unknown) {
      const classified = classifyGeminiError(ttsErr, opts.primaryTtsModel);
      // Preserve auth, quota, and billing codes verbatim; label other TTS failures specifically
      if (
        classified.isQuotaError ||
        classified.code === 'INVALID_API_KEY' ||
        classified.code === 'MISSING_API_KEY' ||
        classified.code === 'PERMISSION_DENIED' ||
        classified.code === 'BILLING_REQUIRED'
      ) {
        throw classified;
      }
      throw new GeminiApiError({
        message: `TTS speech generation failed on segment ${i + 1}: ${classified.message}`,
        httpStatus: classified.httpStatus || 502,
        code: 'TTS_GENERATION_ERROR',
        retryable: true,
        model: classified.model || opts.primaryTtsModel,
        suggestion: 'Click Retry, try a different voice, or check your target language selection.',
      });
    }

    const parsedRaw = parseWavAudio(wavBuffer);
    const trimmedRawPcm = trimLeadingSilencePcm(
      parsedRaw.pcmData,
      parsedRaw.sampleRate,
      parsedRaw.bitsPerSample,
      parsedRaw.channels
    );
    const rawTtsDuration = trimmedRawPcm.length / Math.max(parsedRaw.byteRate, 1);

    let idealStartSec = seg.startSec;
    if (i === 0 && idealStartSec > 0 && idealStartSec <= 2.5) {
      idealStartSec = 0;
    }
    const alignedStartSec = Number(Math.max(idealStartSec, cursorFloorSec).toFixed(2));
    const nextOrigStart =
      i < rawSegments.length - 1 ? rawSegments[i + 1].startSec : probe.durationSeconds;
    const origDur = Math.max(0.5, seg.endSec - seg.startSec);
    const hardBoundary = Math.max(alignedStartSec + 0.5, nextOrigStart - 0.04);
    const comfortableTarget = Math.max(origDur * 1.18, origDur + 0.35);
    const availableSlotSec = Math.max(
      0.5,
      Math.min(hardBoundary - alignedStartSec, comfortableTarget, probe.durationSeconds - alignedStartSec)
    );

    let speedFactor = 1.0;
    if (rawTtsDuration > availableSlotSec && availableSlotSec > 0.35) {
      speedFactor = Math.min(1.45, Math.max(1.0, rawTtsDuration / availableSlotSec));
    }

    let finalPcm = trimmedRawPcm;
    let finalClipDur = rawTtsDuration;

    const needsFfmpegPass =
      speedFactor > 1.015 ||
      parsedRaw.sampleRate !== targetSampleRate ||
      parsedRaw.channels !== 1 ||
      parsedRaw.bitsPerSample !== 16;

    if (needsFfmpegPass) {
      const rawPath = path.join(opts.workDir, `tts_raw_${i}.wav`);
      const fitPath = path.join(opts.workDir, `tts_fit_${i}.wav`);
      await fs.writeFile(rawPath, wavBuffer);
      const fittedWav = await resampleOrTempoFitWav({
        inputWavPath: rawPath,
        outputWavPath: fitPath,
        targetSampleRate,
        tempo: speedFactor,
      });
      const parsedFit = parseWavAudio(fittedWav);
      finalPcm = trimLeadingSilencePcm(
        parsedFit.pcmData,
        parsedFit.sampleRate,
        parsedFit.bitsPerSample,
        parsedFit.channels
      );
      finalClipDur = finalPcm.length / Math.max(parsedFit.byteRate, 1);
    }

    const maxRemainingSec = Math.max(0.25, probe.durationSeconds - alignedStartSec);
    const nextClipCapSec =
      i < rawSegments.length - 1
        ? Math.max(0.45, rawSegments[i + 1].startSec - alignedStartSec + 0.15)
        : maxRemainingSec;
    const effectiveMaxSec = Math.min(maxRemainingSec, nextClipCapSec);

    if (finalClipDur > effectiveMaxSec) {
      const maxBytes = Math.floor(effectiveMaxSec * targetSampleRate) * 2;
      finalPcm = finalPcm.subarray(0, Math.min(finalPcm.length, maxBytes));
      finalClipDur = finalPcm.length / (targetSampleRate * 2);
    }

    const alignedEndSec = Number(
      Math.min(probe.durationSeconds, alignedStartSec + finalClipDur).toFixed(2)
    );
    cursorFloorSec = Math.min(probe.durationSeconds - 0.1, alignedEndSec + 0.03);

    mixedClips.push({
      startSec: alignedStartSec,
      pcmData: finalPcm,
    });

    finalSegments.push({
      id: i,
      speakerId: seg.speakerId,
      speakerLabel: seg.speakerId,
      voiceName,
      startSec: seg.startSec,
      endSec: seg.endSec,
      alignedStartSec,
      alignedEndSec,
      speedFactor: Number(speedFactor.toFixed(2)),
      originalText: seg.originalText,
      translatedText,
    });

    if (i < rawSegments.length - 1) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  // Step 8: Assemble one exact-duration synchronized WAV track matching original video length
  opts.onProgress?.({
    stage: 'aligning',
    stepNumber: 5,
    totalSteps: 6,
    percent: 93,
    message: 'Synchronizing translated voice segments to original video timestamps...',
  });

  const combinedWav = mixAlignedPcmTimeline({
    totalDurationSeconds: probe.durationSeconds,
    sampleRate: targetSampleRate,
    clips: mixedClips,
  });

  const translatedAudioDurationSeconds = Number(
    ((combinedWav.length - 44) / (targetSampleRate * 2)).toFixed(2)
  );

  const originalTranscript = finalSegments
    .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.originalText}`)
    .join('\n');
  const translatedTranscript = finalSegments
    .map((s) => `[${formatShortTime(s.startSec)}] ${s.speakerLabel}: ${s.translatedText}`)
    .join('\n');

  opts.onProgress?.({
    stage: 'complete',
    stepNumber: 6,
    totalSteps: 6,
    percent: 100,
    message: `Audio replacement complete in ${opts.targetLanguage}. Original visuals preserved.`,
  });

  return {
    sourceMode: opts.sourceMode,
    audioReplacementSupported: true,
    videoTitle: opts.videoTitle,
    videoDurationSeconds: probe.durationSeconds,
    videoWidth: probe.videoWidth,
    videoHeight: probe.videoHeight,
    detectedLanguage,
    targetLanguage: opts.targetLanguage,
    sameLanguage: false,
    audioMode: 'translated',
    translationQuality: opts.quality,
    voiceMode: opts.voiceMode,
    audioBase64: combinedWav.toString('base64'),
    mimeType: 'audio/wav',
    translatedAudioDurationSeconds,
    speakers,
    segments: finalSegments,
    originalTranscript,
    translatedTranscript,
    chunkCount: audioChunks.length,
    modelsUsed: {
      transcription: transcriptionModel,
      translation: translationModel,
      tts: finalTtsModelUsed,
    },
  };
}

/**
 * DEDICATED PIPELINE 1: processVideoUrl()
 * Handles YouTube links (official player + Gemini video understanding + translated subtitles/transcripts)
 * and verified direct playable video URLs. NEVER validates a URL as an uploaded file.
 */
export async function processVideoUrl(options: ProcessVideoUrlOptions): Promise<VideoDubResult> {
  const targetLanguage = validateTargetLanguage(options.targetLanguage);
  const rawUrl = (options.url || '').trim();
  if (!rawUrl) {
    throw new GeminiApiError({
      message: 'Please paste a YouTube video link or direct playable video URL.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  options.onProgress?.({
    stage: 'validating',
    stepNumber: 1,
    totalSteps: 4,
    percent: 10,
    message: 'Validating video link and checking platform permissions...',
  });

  const urlCheck = await validateVideoUrlForDubbing(rawUrl);
  if (!urlCheck.allowed) {
    const code =
      urlCheck.status === 'INVALID_YOUTUBE_URL'
        ? 'INVALID_YOUTUBE_URL'
        : urlCheck.status === 'PLATFORM_RESTRICTED' && urlCheck.platformName === 'YouTube'
          ? 'MISSING_VIDEO_ACCESS'
          : 'UNSUPPORTED_VIDEO_SOURCE';
    throw new GeminiApiError({
      message: urlCheck.message,
      httpStatus: code === 'MISSING_VIDEO_ACCESS' ? 403 : 400,
      code,
      retryable: false,
      suggestion: urlCheck.suggestion,
    });
  }

  const quality: 'fast' | 'high' = options.translationQuality === 'high' ? 'high' : 'fast';

  // YouTube Link Mode -> Official IFrame player + Gemini multimodal understanding (NEVER audio extraction!)
  if (urlCheck.mode === 'youtube' && urlCheck.youtubeVideoId && urlCheck.canonicalUrl) {
    const voiceMode: 'auto-multi' | 'single' =
      options.voiceMode === 'single' ? 'single' : 'auto-multi';
    const preferredVoice =
      options.preferredVoice && ALLOWED_TTS_VOICES.has(options.preferredVoice)
        ? options.preferredVoice
        : 'Kore';
    return analyzeAndTranslateYouTubeVideo({
      videoId: urlCheck.youtubeVideoId,
      canonicalUrl: urlCheck.canonicalUrl,
      videoTitle: urlCheck.videoTitle,
      authorName: urlCheck.authorName,
      sourceLanguage: options.sourceLanguage,
      targetLanguage,
      quality,
      voiceMode,
      preferredVoice,
      onProgress: options.onProgress,
    });
  }

  // Direct Playable Authorised Video URL Mode -> Full audio-only replacement
  const cfg = getModelConfig();
  const voiceMode: 'auto-multi' | 'single' =
    options.voiceMode === 'single' ? 'single' : 'auto-multi';
  const preferredVoice =
    options.preferredVoice && ALLOWED_TTS_VOICES.has(options.preferredVoice)
      ? options.preferredVoice
      : 'Kore';
  const primaryTtsModel =
    options.ttsModel && ALLOWED_TTS_MODELS.has(options.ttsModel) ? options.ttsModel : cfg.TTS;
  const fallbackTtsModel =
    primaryTtsModel === 'gemini-3.8-flash-lite-tts'
      ? cfg.TTS_FALLBACK
      : 'gemini-3.8-flash-lite-tts';

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uala-dub-url-'));
  try {
    const localVideoPath = await downloadDirectVideoToFile(rawUrl, workDir);
    return await runAuthorisedAudioReplacementOnFile({
      workingVideoPath: localVideoPath,
      sourceMode: 'direct-url',
      videoTitle: path.basename(new URL(rawUrl).pathname) || 'Direct Video',
      sourceLanguage: options.sourceLanguage,
      targetLanguage,
      quality,
      voiceMode,
      preferredVoice,
      primaryTtsModel,
      fallbackTtsModel,
      chunkSeconds: options.chunkSeconds,
      progressiveMode: options.progressiveMode,
      workDir,
      onProgress: options.onProgress,
    });
  } catch (err: unknown) {
    throw classifyGeminiError(err, primaryTtsModel);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * DEDICATED PIPELINE 2: processUploadedVideo()
 * Handles ONLY authorised uploaded video files (MP4, MOV, WebM, MKV, M4V, AVI) for full
 * audio-only replacement keeping original visuals untouched.
 */
export async function processUploadedVideo(
  options: ProcessUploadedVideoOptions
): Promise<VideoDubResult> {
  const targetLanguage = validateTargetLanguage(options.targetLanguage);
  const ext = path.extname(options.originalFileName || '').toLowerCase();
  const mime = (options.mimeType || '').toLowerCase();

  if (!ALLOWED_VIDEO_EXTENSIONS.has(ext) && !mime.startsWith('video/')) {
    throw new GeminiApiError({
      message:
        'Unsupported uploaded file format. Please upload an MP4, MOV, WebM, MKV, M4V, or AVI video file.',
      httpStatus: 400,
      code: 'UNSUPPORTED_FILE_FORMAT',
      retryable: false,
      suggestion: 'If you have a YouTube link instead of a video file, switch to the YouTube / Video Link tab.',
    });
  }

  const cfg = getModelConfig();
  const quality: 'fast' | 'high' = options.translationQuality === 'high' ? 'high' : 'fast';
  const voiceMode: 'auto-multi' | 'single' =
    options.voiceMode === 'single' ? 'single' : 'auto-multi';
  const preferredVoice =
    options.preferredVoice && ALLOWED_TTS_VOICES.has(options.preferredVoice)
      ? options.preferredVoice
      : 'Kore';
  const primaryTtsModel =
    options.ttsModel && ALLOWED_TTS_MODELS.has(options.ttsModel) ? options.ttsModel : cfg.TTS;
  const fallbackTtsModel =
    primaryTtsModel === 'gemini-3.8-flash-lite-tts'
      ? cfg.TTS_FALLBACK
      : 'gemini-3.8-flash-lite-tts';

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uala-dub-upload-'));
  try {
    options.onProgress?.({
      stage: 'validating',
      stepNumber: 1,
      totalSteps: 6,
      percent: 5,
      message: 'Inspecting uploaded video streams and duration...',
    });

    return await runAuthorisedAudioReplacementOnFile({
      workingVideoPath: options.inputFilePath,
      sourceMode: 'upload',
      videoTitle: options.originalFileName,
      sourceLanguage: options.sourceLanguage,
      targetLanguage,
      quality,
      voiceMode,
      preferredVoice,
      primaryTtsModel,
      fallbackTtsModel,
      chunkSeconds: options.chunkSeconds,
      progressiveMode: options.progressiveMode,
      workDir,
      onProgress: options.onProgress,
    });
  } catch (err: unknown) {
    throw classifyGeminiError(err, primaryTtsModel);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

export interface TimelineDubInputSegment {
  id: number;
  startSec: number;
  endSec: number;
  speakerId?: string;
  voiceName?: string;
  translatedText: string;
}

export interface TimelineDubWindowResult {
  hasSpeech: boolean;
  windowStartSec: number;
  windowEndSec: number;
  durationSeconds: number;
  audioBase64?: string;
  mimeType?: 'audio/wav';
  segmentCount: number;
  groupCount: number;
  modelUsed: string;
  voiceSummary: string[];
  firstSpeechStartSec?: number;
}

interface DubSpeechGroup {
  startSec: number;
  endSec: number;
  speakerId: string;
  voiceName: string;
  text: string;
  segmentIds: number[];
}

/**
 * Group consecutive same-speaker subtitle segments with tiny gaps into natural
 * breath-group dubbing utterances so Gemini TTS speaks with continuous, human prosody
 * instead of resetting cadence on every short caption box.
 */
function groupSegmentsForNaturalDubbing(
  segments: TimelineDubInputSegment[],
  fallbackVoice: string,
  voiceMode: 'auto-multi' | 'single'
): DubSpeechGroup[] {
  const sorted = [...segments]
    .filter((s) => s.translatedText && s.translatedText.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  const groups: DubSpeechGroup[] = [];
  // Merge contiguous same-speaker sentences into smooth continuous dubbing monologues
  // so speech flows naturally with zero choppy caption-style restarts and minimal TTS calls.
  const MAX_GAP_SEC = 3.5;
  const MAX_GROUP_DURATION_SEC = 65;
  const MAX_GROUP_CHARS = 1250;

  for (const seg of sorted) {
    const cleanText = seg.translatedText.trim();
    const speakerId = (seg.speakerId || 'Speaker 1').trim() || 'Speaker 1';
    const voiceName =
      voiceMode === 'single'
        ? fallbackVoice
        : seg.voiceName && ALLOWED_TTS_VOICES.has(seg.voiceName)
          ? seg.voiceName
          : fallbackVoice;

    const prev = groups[groups.length - 1];
    const gap = prev ? seg.startSec - prev.endSec : Infinity;
    const combinedDur = prev ? seg.endSec - prev.startSec : Infinity;
    const combinedChars = prev ? prev.text.length + 1 + cleanText.length : Infinity;

    if (
      prev &&
      prev.speakerId === speakerId &&
      prev.voiceName === voiceName &&
      gap <= MAX_GAP_SEC &&
      combinedDur <= MAX_GROUP_DURATION_SEC &&
      combinedChars <= MAX_GROUP_CHARS
    ) {
      prev.endSec = Math.max(prev.endSec, seg.endSec);
      const needsPunct = !/[.!?।\u061F\u3002\uFF01\uFF1F,;:\u2014-]$/.test(prev.text);
      prev.text = needsPunct ? `${prev.text}. ${cleanText}` : `${prev.text} ${cleanText}`;
      prev.segmentIds.push(seg.id);
    } else {
      groups.push({
        startSec: Math.max(0, seg.startSec),
        endSec: Math.max(seg.startSec + 0.5, seg.endSec),
        speakerId,
        voiceName,
        text: cleanText,
        segmentIds: [seg.id],
      });
    }
  }

  return groups;
}

/**
 * Synthesize one continuous, sample-accurate, tempo-fitted WAV dubbing track for a
 * YouTube video timeline window [windowStartSec, windowEndSec].
 * Reuses FFmpeg tempo fitting + PCM timeline mixing so speech flows naturally with zero
 * overlaps, zero dead network gaps between sentences, and exact timestamp alignment.
 */
export async function synthesizeYouTubeDubTimelineWindow(opts: {
  segments: TimelineDubInputSegment[];
  language: string;
  voiceMode?: 'auto-multi' | 'single';
  preferredVoice?: string;
  ttsModel?: string;
  windowStartSec: number;
  windowEndSec: number;
  videoDurationSeconds: number;
}): Promise<TimelineDubWindowResult> {
  const language = validateTargetLanguage(opts.language);
  const cfg = getModelConfig();
  const voiceMode: 'auto-multi' | 'single' =
    opts.voiceMode === 'single' ? 'single' : 'auto-multi';
  const fallbackVoice =
    opts.preferredVoice && ALLOWED_TTS_VOICES.has(opts.preferredVoice)
      ? opts.preferredVoice
      : 'Kore';
  const primaryTtsModel =
    opts.ttsModel && ALLOWED_TTS_MODELS.has(opts.ttsModel) ? opts.ttsModel : cfg.TTS;
  const fallbackTtsModel =
    primaryTtsModel === 'gemini-3.8-flash-tts'
      ? 'gemini-3.8-flash-lite-tts'
      : 'gemini-3.8-flash-tts';

  const windowStartSec = Math.max(0, Number(opts.windowStartSec) || 0);
  const windowEndSec = Math.max(windowStartSec + 1, Number(opts.windowEndSec) || windowStartSec + 45);
  const windowDurationSec = Number((windowEndSec - windowStartSec).toFixed(2));
  const isFinalWindow = windowEndSec >= Math.max(0, opts.videoDurationSeconds) - 0.5;

  // Strict ownership: each segment belongs to exactly ONE window so no line is ever repeated
  const ownedSegments = opts.segments.filter((seg) => {
    if (!seg || !seg.translatedText || !seg.translatedText.trim()) return false;
    const s = Number(seg.startSec);
    if (!Number.isFinite(s)) return false;
    return isFinalWindow
      ? s >= windowStartSec && s <= windowEndSec + 0.5
      : s >= windowStartSec && s < windowEndSec;
  });

  if (ownedSegments.length === 0) {
    return {
      hasSpeech: false,
      windowStartSec,
      windowEndSec,
      durationSeconds: windowDurationSec,
      segmentCount: 0,
      groupCount: 0,
      modelUsed: primaryTtsModel,
      voiceSummary: [],
    };
  }

  // Guard TTS: refuse to voice untranslated/wrong-language text as the target language!
  const combinedWindowText = ownedSegments.map((s) => s.translatedText.trim()).join(' ');
  const langCheck = verifyTextMatchesTargetLanguage({
    text: combinedWindowText,
    targetLanguage: language,
  });
  if (!langCheck.ok) {
    throw new GeminiApiError({
      message: `Blocked wrong-language TTS synthesis: ${langCheck.reason}. Re-translate the video into ${language} before generating dubbed audio.`,
      httpStatus: 422,
      code: 'TRANSLATION_LANGUAGE_MISMATCH',
      retryable: false,
      suggestion: `Click "Re-analyze" to generate a verified ${language} translation before voicing.`,
    });
  }

  const groups = groupSegmentsForNaturalDubbing(ownedSegments, fallbackVoice, voiceMode);
  const sampleRate = 24_000;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'uala-yt-dub-'));

  try {
    const mixedClips: Array<{ startSec: number; pcmData: Buffer }> = [];
    const voicesUsed = new Set<string>();
    let finalModelUsed = primaryTtsModel;
    let cursorFloorLocalSec = 0;

    // Synthesize natural breath-groups sequentially through the global TTS pacing queue
    // so rate limits are respected while keeping prosody continuous per utterance
    for (let i = 0; i < groups.length; i++) {
      const grp = groups[i];
      const nextGroupStartSec =
        i < groups.length - 1 ? groups[i + 1].startSec : windowEndSec;

      const style = `Speak STRICTLY in native ${language} with accurate ${language} pronunciation and intonation. Natural, fluent, broadcast-quality video dubbing voice actor speaking smoothly and continuously with steady conversational pace and no theatrical pauses.`;

      const synthesized = await synthesizeSingleTtsChunk({
        chunkText: grp.text,
        voiceName: grp.voiceName,
        style,
        primaryModel: primaryTtsModel,
        fallbackModel: fallbackTtsModel,
        language,
      });
      finalModelUsed = synthesized.modelUsed;
      voicesUsed.add(grp.voiceName);

      const parsedRaw = parseWavAudio(synthesized.wavBuffer);
      const trimmedRawPcm = trimLeadingSilencePcm(
        parsedRaw.pcmData,
        parsedRaw.sampleRate,
        parsedRaw.bitsPerSample,
        parsedRaw.channels
      );
      const rawTtsDuration = trimmedRawPcm.length / Math.max(parsedRaw.byteRate, 1);

      // Compute exact placement inside this window [0, windowDurationSec].
      // For Window 0, trim minor leading offsets (< 2.5s) so dubbed speech engages immediately
      // with the video start instead of creating dead silent intro lag.
      let idealLocalStart = Math.max(0, grp.startSec - windowStartSec);
      if (i === 0 && windowStartSec === 0 && idealLocalStart > 0 && idealLocalStart <= 2.5) {
        idealLocalStart = 0;
      }
      const alignedLocalStart = Math.max(idealLocalStart, cursorFloorLocalSec);
      const origSlotDur = Math.max(0.6, grp.endSec - grp.startSec);
      const hardBoundaryLocal = Math.max(
        alignedLocalStart + 0.6,
        Math.min(
          windowDurationSec + 2.5,
          nextGroupStartSec - windowStartSec - 0.04
        )
      );
      const comfortableTarget = Math.max(origSlotDur * 1.15, origSlotDur + 0.25);
      const availableSlotSec = Math.max(
        0.55,
        Math.min(hardBoundaryLocal - alignedLocalStart, comfortableTarget)
      );

      let speedFactor = 1.0;
      if (rawTtsDuration > availableSlotSec && availableSlotSec > 0.4) {
        speedFactor = Math.min(1.42, Math.max(1.0, rawTtsDuration / availableSlotSec));
      }

      let finalPcm = trimmedRawPcm;
      let finalClipDur = rawTtsDuration;

      const needsFfmpegPass =
        speedFactor > 1.02 ||
        parsedRaw.sampleRate !== sampleRate ||
        parsedRaw.channels !== 1 ||
        parsedRaw.bitsPerSample !== 16;

      if (needsFfmpegPass) {
        const rawPath = path.join(workDir, `grp_raw_${i}.wav`);
        const fitPath = path.join(workDir, `grp_fit_${i}.wav`);
        await fs.writeFile(rawPath, synthesized.wavBuffer);
        const fittedWav = await resampleOrTempoFitWav({
          inputWavPath: rawPath,
          outputWavPath: fitPath,
          targetSampleRate: sampleRate,
          tempo: speedFactor,
        });
        const parsedFit = parseWavAudio(fittedWav);
        finalPcm = trimLeadingSilencePcm(
          parsedFit.pcmData,
          parsedFit.sampleRate,
          parsedFit.bitsPerSample,
          parsedFit.channels
        );
        finalClipDur = finalPcm.length / Math.max(parsedFit.byteRate, 1);
      }

      // Hard-cap against next group's start to guarantee zero overlapping voices
      const maxNoOverlap =
        i < groups.length - 1
          ? Math.max(0.5, nextGroupStartSec - windowStartSec - alignedLocalStart - 0.03)
          : Math.max(0.5, windowDurationSec + 2.5 - alignedLocalStart);

      if (finalClipDur > maxNoOverlap) {
        const maxBytes = Math.floor(maxNoOverlap * sampleRate) * 2;
        finalPcm = finalPcm.subarray(0, Math.min(finalPcm.length, maxBytes));
        finalClipDur = finalPcm.length / (sampleRate * 2);
      }

      mixedClips.push({
        startSec: alignedLocalStart,
        pcmData: finalPcm,
      });
      cursorFloorLocalSec = alignedLocalStart + finalClipDur + 0.04;
    }

    const totalMixSec = Math.max(
      windowDurationSec,
      ...mixedClips.map((c) => c.startSec + c.pcmData.length / (sampleRate * 2))
    );

    const combinedWav = mixAlignedPcmTimeline({
      totalDurationSeconds: totalMixSec,
      sampleRate,
      clips: mixedClips,
    });

    return {
      hasSpeech: true,
      windowStartSec,
      windowEndSec: Number((windowStartSec + totalMixSec).toFixed(2)),
      durationSeconds: Number(totalMixSec.toFixed(2)),
      audioBase64: combinedWav.toString('base64'),
      mimeType: 'audio/wav',
      segmentCount: ownedSegments.length,
      groupCount: groups.length,
      modelUsed: finalModelUsed,
      voiceSummary: [...voicesUsed],
      firstSpeechStartSec: Number((windowStartSec + (mixedClips[0]?.startSec ?? Math.max(0, groups[0].startSec - windowStartSec))).toFixed(2)),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

function formatShortTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}
