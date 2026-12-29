import {
  ALLOWED_TTS_MODELS,
  GeminiApiError,
  classifyGeminiError,
  clearModelCooldown,
  getCooldownRemainingSec,
  getGeminiBetaClient,
  getModelConfig,
  isModelInCooldown,
  markModelCooldown,
} from './gemini.ts';

export const ALLOWED_TTS_VOICES = new Set(['Kore', 'Zephyr', 'Puck', 'Charon', 'Fenrir']);

export interface SentenceTiming {
  index: number;
  text: string;
  startSec: number;
  endSec: number;
  chunkIndex: number;
}

export interface TtsSynthesisResult {
  audioBase64: string;
  mimeType: 'audio/wav';
  spokenScript: string;
  voiceName: string;
  modelUsed: string;
  chunkCount: number;
  durationSeconds: number;
  sentenceTimings: SentenceTiming[];
  truncated: boolean;
}

export interface TtsProgressEvent {
  currentChunk: number;
  totalChunks: number;
  status: string;
}

const MAX_SPEECH_CHARS = 15_000;
const TTS_CHUNK_CHAR_LIMIT = 1_250;
const MAX_TTS_CHUNKS = 12;
const PCM_SAMPLE_RATE = 24_000;
const PCM_CHANNELS = 1;
const PCM_BITS_PER_SAMPLE = 16;
const PCM_BYTE_RATE = PCM_SAMPLE_RATE * PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8);

// Simple global pacing queue so concurrent TTS requests don't slam upstream rate limits
let ttsQueueChain: Promise<void> = Promise.resolve();
let lastTtsCallAt = 0;
const MIN_TTS_GAP_MS = 450;

async function withTtsPacing<T>(fn: () => Promise<T>): Promise<T> {
  const previous = ttsQueueChain;
  let release!: () => void;
  ttsQueueChain = new Promise<void>((resolve) => {
    release = resolve;
  });

  await previous;
  try {
    const elapsed = Date.now() - lastTtsCallAt;
    if (elapsed < MIN_TTS_GAP_MS) {
      await new Promise((r) => setTimeout(r, MIN_TTS_GAP_MS - elapsed));
    }
    lastTtsCallAt = Date.now();
    return await fn();
  } finally {
    release();
  }
}

/**
 * Clean Markdown / code formatting into clean spoken prose without losing readable words.
 */
export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' Code snippet omitted for audio. ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+(.+)$/gm, '$1. ')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_`>~|]+/g, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Split text into individual sentences supporting Latin, Devanagari (।), Telugu, Hindi,
 * Tamil, Arabic (؟), and CJK (。！？) sentence boundaries without dropping words.
 */
export function splitIntoSentences(text: string): string[] {
  const clean = text.trim();
  if (!clean) return [];

  const parts = clean.match(
    /[^.!?।\u061F\u3002\uFF01\uFF1F]+(?:[.!?।\u061F\u3002\uFF01\uFF1F]+["')\]]*)?/g
  );
  if (!parts) return [clean];

  return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * Group sentences into sequential TTS chunks under TTS_CHUNK_CHAR_LIMIT while preserving
 * every word and avoiding mid-word or mid-sentence cuts.
 */
export function splitTextIntoTtsChunks(text: string): {
  chunks: Array<{ text: string; sentences: string[] }>;
  truncated: boolean;
  fullSpokenText: string;
} {
  const truncatedByMax = text.length > MAX_SPEECH_CHARS;
  const workingText = truncatedByMax ? text.slice(0, MAX_SPEECH_CHARS) : text;
  const rawSentences = splitIntoSentences(workingText);

  // Break any single ultra-long sentence cleanly on word boundaries
  const safeSentences: string[] = [];
  for (const s of rawSentences) {
    if (s.length <= TTS_CHUNK_CHAR_LIMIT) {
      safeSentences.push(s);
    } else {
      const words = s.split(/\s+/);
      let piece = '';
      for (const word of words) {
        if (piece.length + word.length + 1 > TTS_CHUNK_CHAR_LIMIT && piece.length > 0) {
          safeSentences.push(piece.trim());
          piece = word;
        } else {
          piece = piece ? `${piece} ${word}` : word;
        }
      }
      if (piece.trim()) safeSentences.push(piece.trim());
    }
  }

  const chunks: Array<{ text: string; sentences: string[] }> = [];
  let currentSentences: string[] = [];
  let currentLen = 0;

  for (const sentence of safeSentences) {
    const addition = currentLen === 0 ? sentence.length : sentence.length + 1;
    if (currentLen + addition > TTS_CHUNK_CHAR_LIMIT && currentSentences.length > 0) {
      chunks.push({
        text: currentSentences.join(' '),
        sentences: currentSentences,
      });
      if (chunks.length >= MAX_TTS_CHUNKS) {
        currentSentences = [];
        break;
      }
      currentSentences = [sentence];
      currentLen = sentence.length;
    } else {
      currentSentences.push(sentence);
      currentLen += addition;
    }
  }

  if (currentSentences.length > 0 && chunks.length < MAX_TTS_CHUNKS) {
    chunks.push({
      text: currentSentences.join(' '),
      sentences: currentSentences,
    });
  }

  const fullSpokenText = chunks.map((c) => c.text).join(' ').trim();
  const truncated = truncatedByMax || fullSpokenText.length < text.trim().length - 4;

  return { chunks, truncated, fullSpokenText };
}

/**
 * Parse a WAV buffer to locate its exact PCM `data` subchunk & audio format header.
 * If the buffer is raw headerless PCM (e.g. L16 24kHz mono), wraps it cleanly.
 */
export function parseWavAudio(buf: Buffer): {
  pcmData: Buffer;
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  byteRate: number;
} {
  if (
    buf.length > 44 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WAVE'
  ) {
    let sampleRate = PCM_SAMPLE_RATE;
    let channels = PCM_CHANNELS;
    let bitsPerSample = PCM_BITS_PER_SAMPLE;
    let offset = 12;

    while (offset + 8 <= buf.length) {
      const chunkId = buf.toString('ascii', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      const dataStart = offset + 8;

      if (chunkId === 'fmt ' && dataStart + 16 <= buf.length) {
        channels = buf.readUInt16LE(dataStart + 2) || PCM_CHANNELS;
        sampleRate = buf.readUInt32LE(dataStart + 4) || PCM_SAMPLE_RATE;
        bitsPerSample = buf.readUInt16LE(dataStart + 14) || PCM_BITS_PER_SAMPLE;
      } else if (chunkId === 'data') {
        const end = chunkSize > 0 ? Math.min(buf.length, dataStart + chunkSize) : buf.length;
        const pcmData = buf.subarray(dataStart, end);
        const byteRate = sampleRate * channels * (bitsPerSample / 8);
        return { pcmData, sampleRate, channels, bitsPerSample, byteRate };
      }

      const paddedSize = chunkSize + (chunkSize % 2);
      if (paddedSize <= 0) break;
      offset = dataStart + paddedSize;
    }

    const pcmData = buf.subarray(44);
    const byteRate = sampleRate * channels * (bitsPerSample / 8);
    return { pcmData, sampleRate, channels, bitsPerSample, byteRate };
  }

  return {
    pcmData: buf,
    sampleRate: PCM_SAMPLE_RATE,
    channels: PCM_CHANNELS,
    bitsPerSample: PCM_BITS_PER_SAMPLE,
    byteRate: PCM_BYTE_RATE,
  };
}

/**
 * Validate 16-bit PCM buffer contains real audible signal (rejects empty/all-zero silence).
 */
export function isAudiblePcm(pcmData: Buffer, bitsPerSample = 16): boolean {
  if (pcmData.length < 320) return false;
  if (bitsPerSample !== 16) return pcmData.length > 500;
  const sampleCount = Math.floor(pcmData.length / 2);
  const step = Math.max(1, Math.floor(sampleCount / 2000));
  let peak = 0;
  for (let i = 0; i < sampleCount; i += step) {
    const abs = Math.abs(pcmData.readInt16LE(i * 2));
    if (abs > peak) peak = abs;
    if (peak >= 80) return true;
  }
  return peak >= 40;
}

/**
 * Build a single standards-compliant 44-byte RIFF/WAVE file from concatenated PCM audio buffers.
 */
export function buildCombinedWav(
  pcmBuffers: Buffer[],
  sampleRate = PCM_SAMPLE_RATE,
  channels = PCM_CHANNELS,
  bitsPerSample = PCM_BITS_PER_SAMPLE
): Buffer {
  const combinedPcm = Buffer.concat(pcmBuffers);
  const blockAlign = channels * (bitsPerSample / 8);
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + combinedPcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(combinedPcm.length, 40);

  return Buffer.concat([header, combinedPcm]);
}

const TTS_LANGUAGE_BCP47: Record<string, string> = {
  english: 'en-US',
  telugu: 'te-IN',
  hindi: 'hi-IN',
  tamil: 'ta-IN',
  kannada: 'kn-IN',
  malayalam: 'ml-IN',
  bengali: 'bn-IN',
  urdu: 'ur-PK',
  marathi: 'mr-IN',
  gujarati: 'gu-IN',
  punjabi: 'pa-IN',
  odia: 'or-IN',
  assamese: 'as-IN',
  nepali: 'ne-NP',
  sinhala: 'si-LK',
  arabic: 'ar-SA',
  spanish: 'es-ES',
  french: 'fr-FR',
  german: 'de-DE',
  portuguese: 'pt-BR',
  italian: 'it-IT',
  russian: 'ru-RU',
  dutch: 'nl-NL',
  polish: 'pl-PL',
  turkish: 'tr-TR',
  vietnamese: 'vi-VN',
  thai: 'th-TH',
  indonesian: 'id-ID',
  malay: 'ms-MY',
  filipino: 'fil-PH',
  japanese: 'ja-JP',
  korean: 'ko-KR',
  'chinese (simplified)': 'cmn-CN',
  'chinese (traditional)': 'cmn-TW',
  greek: 'el-GR',
  ukrainian: 'uk-UA',
  swedish: 'sv-SE',
  norwegian: 'nb-NO',
  danish: 'da-DK',
  finnish: 'fi-FI',
  czech: 'cs-CZ',
  romanian: 'ro-RO',
  hungarian: 'hu-HU',
};

function resolveBcp47ForTts(language?: string): string {
  const clean = (language || 'English').trim().toLowerCase();
  if (TTS_LANGUAGE_BCP47[clean]) return TTS_LANGUAGE_BCP47[clean];
  const base = clean.replace(/\s*\([^)]*\)\s*$/, '').trim();
  if (TTS_LANGUAGE_BCP47[base]) return TTS_LANGUAGE_BCP47[base];
  return 'en-US';
}

function getConfiguredAlternativeTtsProviders(): Array<'google-cloud-tts' | 'openai-tts' | 'elevenlabs'> {
  const providers: Array<'google-cloud-tts' | 'openai-tts' | 'elevenlabs'> = [];
  const gcpKey = process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim();
  if (gcpKey && gcpKey !== 'MY_GOOGLE_CLOUD_TTS_API_KEY') providers.push('google-cloud-tts');
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiKey && openaiKey !== 'MY_OPENAI_API_KEY') providers.push('openai-tts');
  const elevenKey = process.env.ELEVENLABS_API_KEY?.trim();
  if (elevenKey && elevenKey !== 'MY_ELEVENLABS_API_KEY') providers.push('elevenlabs');
  return providers;
}

const ALL_GEMINI_TTS_CANDIDATES = [
  'gemini-3.8-flash-tts',
  'gemini-3.8-flash-lite-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
] as const;

const MODELS_WITHOUT_SPEECH_METADATA = new Set([
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
]);

export function getTtsProviderStatus() {
  const cfg = getModelConfig();
  const geminiModels = [
    cfg.TTS,
    cfg.TTS_FALLBACK,
    ...ALL_GEMINI_TTS_CANDIDATES,
  ].filter((m, idx, arr) => ALLOWED_TTS_MODELS.has(m) && arr.indexOf(m) === idx);
  const modelStatus = geminiModels.map((model) => ({
    model,
    inCooldown: isModelInCooldown(model),
    cooldownRemainingSeconds: getCooldownRemainingSec(model),
  }));
  const altProviders = getConfiguredAlternativeTtsProviders();
  const geminiAvailable = modelStatus.some((m) => !m.inCooldown);
  return {
    geminiAvailable,
    geminiModels: modelStatus,
    alternativeProvidersConfigured: altProviders,
    browserSpeechSupported: true,
    anyServerProviderAvailable: geminiAvailable || altProviders.length > 0,
  };
}

async function synthesizeViaGoogleCloudTts(opts: {
  text: string;
  language?: string;
  voiceName: string;
}): Promise<{ wavBuffer: Buffer; modelUsed: string; durationSeconds: number }> {
  const apiKey = process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim();
  if (!apiKey) throw new Error('GOOGLE_CLOUD_TTS_API_KEY not configured.');
  const langCode = resolveBcp47ForTts(opts.language);
  const isMale = opts.voiceName === 'Puck' || opts.voiceName === 'Charon' || opts.voiceName === 'Fenrir';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(
      `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          input: { text: opts.text },
          voice: {
            languageCode: langCode,
            ssmlGender: isMale ? 'MALE' : 'FEMALE',
          },
          audioConfig: {
            audioEncoding: 'LINEAR16',
            sampleRateHertz: PCM_SAMPLE_RATE,
          },
        }),
      }
    );
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new GeminiApiError({
        message: `Google Cloud TTS failed (HTTP ${res.status}): ${errTxt.slice(0, 140)}`,
        httpStatus: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? 'QUOTA_EXHAUSTED' : 'TTS_GENERATION_ERROR',
        retryable: res.status >= 500,
        isQuotaError: res.status === 429,
        model: 'google-cloud-tts',
      });
    }
    const json = (await res.json()) as { audioContent?: string };
    if (!json.audioContent) {
      throw new Error('Google Cloud TTS returned empty audio content.');
    }
    const decoded = Buffer.from(json.audioContent, 'base64');
    const parsed = parseWavAudio(decoded);
    if (!isAudiblePcm(parsed.pcmData, parsed.bitsPerSample)) {
      throw new Error('Google Cloud TTS returned silent audio.');
    }
    const wavBuffer =
      decoded.length > 44 &&
      decoded.toString('ascii', 0, 4) === 'RIFF' &&
      decoded.toString('ascii', 8, 12) === 'WAVE'
        ? decoded
        : buildCombinedWav([parsed.pcmData], parsed.sampleRate, parsed.channels, parsed.bitsPerSample);
    const durationSeconds = Number((parsed.pcmData.length / Math.max(parsed.byteRate, 1)).toFixed(2));
    return { wavBuffer, modelUsed: `google-cloud-tts:${langCode}`, durationSeconds };
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeViaOpenAiTts(opts: {
  text: string;
  language?: string;
  voiceName: string;
}): Promise<{ wavBuffer: Buffer; modelUsed: string; durationSeconds: number }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured.');
  const voiceMap: Record<string, string> = {
    Kore: 'nova',
    Zephyr: 'shimmer',
    Puck: 'alloy',
    Charon: 'onyx',
    Fenrir: 'echo',
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);
  try {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: controller.signal,
      body: JSON.stringify({
        model: process.env.OPENAI_TTS_MODEL?.trim() || 'gpt-4o-mini-tts',
        voice: voiceMap[opts.voiceName] || 'alloy',
        input: opts.text,
        instructions: `Speak strictly in natural, fluent ${opts.language || 'the provided language'} with native pronunciation.`,
        response_format: 'wav',
      }),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new GeminiApiError({
        message: `OpenAI TTS failed (HTTP ${res.status}): ${errTxt.slice(0, 140)}`,
        httpStatus: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? 'QUOTA_EXHAUSTED' : 'TTS_GENERATION_ERROR',
        retryable: res.status >= 500,
        isQuotaError: res.status === 429,
        model: 'openai-tts',
      });
    }
    const decoded = Buffer.from(await res.arrayBuffer());
    const parsed = parseWavAudio(decoded);
    if (!isAudiblePcm(parsed.pcmData, parsed.bitsPerSample)) {
      throw new Error('OpenAI TTS returned silent audio.');
    }
    const durationSeconds = Number((parsed.pcmData.length / Math.max(parsed.byteRate, 1)).toFixed(2));
    return { wavBuffer: decoded, modelUsed: 'openai-tts', durationSeconds };
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeViaElevenLabsTts(opts: {
  text: string;
}): Promise<{ wavBuffer: Buffer; modelUsed: string; durationSeconds: number }> {
  const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
  const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || '21m00Tcm4TlvDq8ikWAM';
  if (!apiKey) throw new Error('ELEVENLABS_API_KEY not configured.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35_000);
  try {
    const res = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=pcm_24000`,
      {
        method: 'POST',
        headers: {
          'xi-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
        body: JSON.stringify({
          text: opts.text,
          model_id: process.env.ELEVENLABS_MODEL_ID?.trim() || 'eleven_multilingual_v2',
        }),
      }
    );
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new GeminiApiError({
        message: `ElevenLabs TTS failed (HTTP ${res.status}): ${errTxt.slice(0, 140)}`,
        httpStatus: res.status === 429 ? 429 : 502,
        code: res.status === 429 ? 'QUOTA_EXHAUSTED' : 'TTS_GENERATION_ERROR',
        retryable: res.status >= 500,
        isQuotaError: res.status === 429,
        model: 'elevenlabs',
      });
    }
    const pcmData = Buffer.from(await res.arrayBuffer());
    if (!isAudiblePcm(pcmData, 16)) {
      throw new Error('ElevenLabs TTS returned silent audio.');
    }
    const wavBuffer = buildCombinedWav([pcmData], PCM_SAMPLE_RATE, 1, 16);
    const durationSeconds = Number((pcmData.length / PCM_BYTE_RATE).toFixed(2));
    return { wavBuffer, modelUsed: 'elevenlabs:eleven_multilingual_v2', durationSeconds };
  } finally {
    clearTimeout(timer);
  }
}

async function tryAlternativeTtsProviders(opts: {
  chunkText: string;
  voiceName: string;
  language?: string;
}): Promise<{ wavBuffer: Buffer; modelUsed: string; durationSeconds: number } | null> {
  const providers = getConfiguredAlternativeTtsProviders();
  for (const provider of providers) {
    try {
      if (provider === 'google-cloud-tts') {
        return await synthesizeViaGoogleCloudTts({
          text: opts.chunkText,
          language: opts.language,
          voiceName: opts.voiceName,
        });
      }
      if (provider === 'openai-tts') {
        return await synthesizeViaOpenAiTts({
          text: opts.chunkText,
          language: opts.language,
          voiceName: opts.voiceName,
        });
      }
      if (provider === 'elevenlabs') {
        return await synthesizeViaElevenLabsTts({ text: opts.chunkText });
      }
    } catch (altErr) {
      const msg = altErr instanceof Error ? altErr.message : String(altErr);
      console.info(`[TTS] Alternative provider ${provider} unavailable: ${msg.slice(0, 120)}`);
    }
  }
  return null;
}

export async function synthesizeSingleTtsChunk(opts: {
  chunkText: string;
  voiceName: string;
  style: string;
  primaryModel: string;
  fallbackModel?: string;
  language?: string;
}): Promise<{ wavBuffer: Buffer; modelUsed: string; durationSeconds: number }> {
  const ai = getGeminiBetaClient();

  const runAttempt = async (
    modelName: string
  ): Promise<{ wavBuffer: Buffer; durationSeconds: number }> => {
    const maxAttempts = 2;
    let lastErr: GeminiApiError | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const abortController = new AbortController();
        const timeoutTimer = setTimeout(() => abortController.abort(), 45_000);
        const supportsSpeechMetadata = !MODELS_WITHOUT_SPEECH_METADATA.has(modelName);
        const contentPart = supportsSpeechMetadata
          ? {
              text: opts.chunkText,
              speechMetadata: {
                style: opts.style,
              },
            }
          : {
              // Pure target-language text prevents HTTP 400 on preview TTS models and avoids reading any English prompt aloud
              text: opts.chunkText,
            };

        const response = await withTtsPacing(() =>
          ai.models
            .generateContent({
              model: modelName,
              contents: [
                {
                  role: 'user',
                  parts: [contentPart],
                },
              ],
              config: {
                abortSignal: abortController.signal,
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: opts.voiceName,
                    },
                  },
                },
              },
            })
            .finally(() => clearTimeout(timeoutTimer))
        );

        const parts = response.candidates?.[0]?.content?.parts || [];
        const audioPart = parts.find(
          (p) => typeof p.inlineData?.data === 'string' && p.inlineData.data.length > 0
        );
        const base64Audio = audioPart?.inlineData?.data;

        if (!base64Audio) {
          throw new GeminiApiError({
            message:
              'Gemini TTS returned a response without audio data. Please try a shorter passage or click Retry.',
            httpStatus: 502,
            code: 'TTS_GENERATION_ERROR',
            retryable: true,
            retryAfterSeconds: 2,
            model: modelName,
          });
        }

        const decoded = Buffer.from(base64Audio, 'base64');
        if (decoded.length < 200) {
          throw new GeminiApiError({
            message: 'Gemini TTS returned empty or corrupted audio bytes. Please click Retry.',
            httpStatus: 502,
            code: 'TTS_GENERATION_ERROR',
            retryable: true,
            retryAfterSeconds: 2,
            model: modelName,
          });
        }

        const isRiffWave =
          decoded.length > 44 &&
          decoded.toString('ascii', 0, 4) === 'RIFF' &&
          decoded.toString('ascii', 8, 12) === 'WAVE';

        const parsed = parseWavAudio(decoded);
        let sampleRate = parsed.sampleRate;
        let channels = parsed.channels;
        const bitsPerSample = parsed.bitsPerSample;

        // For headerless raw PCM (e.g. audio/l16; rate=24000; channels=1), read exact format from mimeType
        if (!isRiffWave && audioPart?.inlineData?.mimeType) {
          const mime = audioPart.inlineData.mimeType;
          const rateMatch = mime.match(/rate=(\d+)/i);
          const chMatch = mime.match(/channels=(\d+)/i);
          if (rateMatch) sampleRate = Number(rateMatch[1]) || PCM_SAMPLE_RATE;
          if (chMatch) channels = Number(chMatch[1]) || PCM_CHANNELS;
        }
        const byteRate = sampleRate * channels * (bitsPerSample / 8);

        if (!isAudiblePcm(parsed.pcmData, bitsPerSample)) {
          throw new GeminiApiError({
            message: 'Gemini TTS returned silent or invalid audio. Please click Retry.',
            httpStatus: 502,
            code: 'TTS_GENERATION_ERROR',
            retryable: true,
            retryAfterSeconds: 2,
            model: modelName,
          });
        }

        const wavBuffer = isRiffWave
          ? decoded
          : buildCombinedWav([parsed.pcmData], sampleRate, channels, bitsPerSample);

        const durationSeconds = Number(
          (parsed.pcmData.length / Math.max(byteRate, 1)).toFixed(2)
        );
        clearModelCooldown(modelName);
        return { wavBuffer, durationSeconds };
      } catch (err: unknown) {
        const classified = classifyGeminiError(err, modelName);
        lastErr = classified;
        markModelCooldown(modelName, classified);

        const skipRetry =
          !classified.retryable ||
          classified.isQuotaError ||
          classified.code === 'BILLING_REQUIRED' ||
          attempt === maxAttempts;

        if (skipRetry) {
          console.info(
            `[TTS] Skipping ${modelName} (${classified.code}) — entering cooldown`
          );
          throw classified;
        }
        console.info(
          `[TTS] Routing around ${modelName} (${classified.code}) — retrying once`
        );
        const waitMs = Math.min(
          classified.retryAfterSeconds && classified.retryAfterSeconds <= 10
            ? classified.retryAfterSeconds * 1000
            : 1800 * attempt + Math.floor(Math.random() * 400),
          8000
        );
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    throw (
      lastErr ||
      new GeminiApiError({
        message: 'Gemini TTS failed after retries.',
        httpStatus: 500,
        code: 'TTS_GENERATION_ERROR',
        retryable: true,
        model: modelName,
      })
    );
  };

  const candidates = [
    opts.primaryModel,
    opts.fallbackModel,
    'gemini-3.8-flash-tts',
    'gemini-3.8-flash-lite-tts',
    'gemini-3.1-flash-tts-preview',
    'gemini-2.5-flash-preview-tts',
  ].filter(
    (m, idx, arr): m is string =>
      Boolean(m) && ALLOWED_TTS_MODELS.has(m!) && arr.indexOf(m) === idx
  );

  // Skip TTS models currently in quota cooldown so we don't spam upstream 429s
  const healthyCandidates = candidates.filter((m) => !isModelInCooldown(m));
  if (healthyCandidates.length === 0 && candidates.length > 0) {
    // Check optional configured alternative TTS providers before returning quota error
    const altResult = await tryAlternativeTtsProviders({
      chunkText: opts.chunkText,
      voiceName: opts.voiceName,
      language: opts.language,
    });
    if (altResult) {
      return altResult;
    }

    const shortestWait = Math.min(...candidates.map((m) => getCooldownRemainingSec(m)));
    throw new GeminiApiError({
      message: `All configured server TTS voice models (${candidates.join(', ')}) have temporarily exhausted their quota. Original video audio remains available while you wait for quota reset or attach another server TTS key.`,
      httpStatus: 429,
      code: 'QUOTA_EXHAUSTED',
      retryable: false,
      retryAfterSeconds: Math.max(shortestWait, 60),
      model: opts.primaryModel,
      isQuotaError: true,
      suggestion:
        'Configure GOOGLE_CLOUD_TTS_API_KEY, OPENAI_API_KEY, or ELEVENLABS_API_KEY in server secrets for unlimited failover, or attach a higher-quota Gemini API key.',
    });
  }

  let firstErr: GeminiApiError | null = null;
  let lastErr: GeminiApiError | null = null;

  for (const modelName of healthyCandidates) {
    try {
      const { wavBuffer, durationSeconds } = await runAttempt(modelName);
      return { wavBuffer, modelUsed: modelName, durationSeconds };
    } catch (err: unknown) {
      const classified = classifyGeminiError(err, modelName);
      if (!firstErr) firstErr = classified;
      lastErr = classified;

      // Never fall back if API key itself is missing or invalid
      if (classified.code === 'MISSING_API_KEY' || classified.code === 'INVALID_API_KEY') {
        throw classified;
      }

      const canFallback =
        classified.code === 'RATE_LIMIT_429' ||
        classified.code === 'MODEL_QUOTA' ||
        classified.code === 'QUOTA_EXHAUSTED' ||
        classified.code === 'BILLING_REQUIRED' ||
        classified.code === 'PERMISSION_DENIED' ||
        classified.code === 'MODEL_UNAVAILABLE' ||
        classified.code === 'UPSTREAM_UNAVAILABLE' ||
        classified.code === 'TIMEOUT';

      if (!canFallback) {
        throw classified;
      }
      console.info(`[TTS] Falling back from ${modelName} due to ${classified.code}`);
    }
  }

  // If Gemini TTS failed due to quota/rate/availability, try any configured alternative backend provider
  const shouldTryAlt =
    lastErr &&
    (lastErr.isQuotaError ||
      lastErr.code === 'QUOTA_EXHAUSTED' ||
      lastErr.code === 'MODEL_QUOTA' ||
      lastErr.code === 'RATE_LIMIT_429' ||
      lastErr.code === 'UPSTREAM_UNAVAILABLE' ||
      lastErr.code === 'TIMEOUT');
  if (shouldTryAlt) {
    const altResult = await tryAlternativeTtsProviders({
      chunkText: opts.chunkText,
      voiceName: opts.voiceName,
      language: opts.language,
    });
    if (altResult) {
      return altResult;
    }
  }

  // Prefer reporting primary error if fallback only returned a billing/404 message
  if (
    lastErr &&
    firstErr &&
    (lastErr.code === 'MODEL_UNAVAILABLE' || lastErr.code === 'BILLING_REQUIRED') &&
    firstErr.code !== lastErr.code
  ) {
    throw firstErr;
  }
  throw lastErr || firstErr!;
}

/**
 * Fast single-segment speech synthesis for real-time YouTube dubbed audio playback.
 */
export async function synthesizeSingleSegmentAudio(opts: {
  text: string;
  voiceName?: string;
  language: string;
  requestedModel?: string;
}): Promise<{
  audioBase64: string;
  mimeType: 'audio/wav';
  durationSeconds: number;
  voiceName: string;
  modelUsed: string;
}> {
  const cfg = getModelConfig();
  const safeVoice =
    opts.voiceName && ALLOWED_TTS_VOICES.has(opts.voiceName) ? opts.voiceName : 'Kore';
  const primaryModel =
    opts.requestedModel && ALLOWED_TTS_MODELS.has(opts.requestedModel)
      ? opts.requestedModel
      : cfg.TTS;
  const fallbackModel =
    primaryModel === 'gemini-3.8-flash-tts'
      ? 'gemini-3.8-flash-lite-tts'
      : 'gemini-3.8-flash-tts';

  const cleaned = cleanTextForSpeech(opts.text).slice(0, TTS_CHUNK_CHAR_LIMIT);
  if (!cleaned) {
    throw new GeminiApiError({
      message: 'Segment contains no readable text to speak.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      model: primaryModel,
    });
  }

  const style = `Speak STRICTLY in native ${opts.language}. Natural, clear, expressive dubbing voice speaking fluently with authentic pronunciation.`;
  const { wavBuffer, modelUsed, durationSeconds } = await synthesizeSingleTtsChunk({
    chunkText: cleaned,
    voiceName: safeVoice,
    style,
    primaryModel,
    fallbackModel,
    language: opts.language,
  });

  return {
    audioBase64: wavBuffer.toString('base64'),
    mimeType: 'audio/wav',
    durationSeconds,
    voiceName: safeVoice,
    modelUsed,
  };
}

/**
 * Synthesize short or long text into one continuous, playable WAV audio file with
 * exact sequential chunk assembly and synchronized per-sentence timing metadata.
 */
export async function synthesizeGeminiTts(opts: {
  text: string;
  voiceName: string;
  language: string;
  teacherMode: boolean;
  requestedModel?: string;
  onProgress?: (event: TtsProgressEvent) => void;
}): Promise<TtsSynthesisResult> {
  const cfg = getModelConfig();
  const safeVoice = ALLOWED_TTS_VOICES.has(opts.voiceName) ? opts.voiceName : 'Kore';
  const primaryModel =
    opts.requestedModel && ALLOWED_TTS_MODELS.has(opts.requestedModel)
      ? opts.requestedModel
      : cfg.TTS;
  const fallbackModel =
    primaryModel === 'gemini-3.8-flash-tts'
      ? 'gemini-3.8-flash-lite-tts'
      : 'gemini-3.8-flash-tts';

  const cleaned = cleanTextForSpeech(opts.text);
  if (!cleaned) {
    throw new GeminiApiError({
      message: 'There is no readable text to synthesize into speech.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      model: primaryModel,
    });
  }

  const { chunks, truncated, fullSpokenText } = splitTextIntoTtsChunks(cleaned);
  if (chunks.length === 0) {
    throw new GeminiApiError({
      message: 'There is no readable text to synthesize into speech.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      model: primaryModel,
    });
  }

  const style = opts.teacherMode
    ? `Warm, patient, articulate educator speaking clearly in ${opts.language}`
    : `Clear, natural, engaging educational narrator speaking in ${opts.language}`;

  const pcmSegments: Buffer[] = [];
  const sentenceTimings: SentenceTiming[] = [];
  let sampleRate = PCM_SAMPLE_RATE;
  let channels = PCM_CHANNELS;
  let bitsPerSample = PCM_BITS_PER_SAMPLE;
  let finalModelUsed = primaryModel;
  let elapsedSec = 0;
  let sentenceCounter = 0;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    opts.onProgress?.({
      currentChunk: i + 1,
      totalChunks: chunks.length,
      status:
        chunks.length === 1
          ? `Synthesizing natural speech with ${finalModelUsed}...`
          : `Synthesizing audio segment ${i + 1} of ${chunks.length}...`,
    });

    const { wavBuffer, modelUsed } = await synthesizeSingleTtsChunk({
      chunkText: chunk.text,
      voiceName: safeVoice,
      style,
      primaryModel,
      fallbackModel,
      language: opts.language,
    });
    finalModelUsed = modelUsed;

    const parsed = parseWavAudio(wavBuffer);
    if (i === 0) {
      sampleRate = parsed.sampleRate;
      channels = parsed.channels;
      bitsPerSample = parsed.bitsPerSample;
    }

    pcmSegments.push(parsed.pcmData);
    const chunkDurationSec = parsed.pcmData.length / Math.max(parsed.byteRate, 1);

    const totalChars = Math.max(
      chunk.sentences.reduce((sum, s) => sum + s.length, 0),
      1
    );
    let localCursor = elapsedSec;
    for (let sIdx = 0; sIdx < chunk.sentences.length; sIdx++) {
      const sentenceText = chunk.sentences[sIdx];
      const share = (sentenceText.length / totalChars) * chunkDurationSec;
      const startSec = Number(localCursor.toFixed(2));
      const endSec = Number(
        (sIdx === chunk.sentences.length - 1
          ? elapsedSec + chunkDurationSec
          : localCursor + share
        ).toFixed(2)
      );
      sentenceTimings.push({
        index: sentenceCounter++,
        text: sentenceText,
        startSec,
        endSec,
        chunkIndex: i,
      });
      localCursor += share;
    }

    elapsedSec += chunkDurationSec;

    if (i < chunks.length - 1) {
      await new Promise((r) => setTimeout(r, 180));
    }
  }

  const finalWav = buildCombinedWav(pcmSegments, sampleRate, channels, bitsPerSample);

  return {
    audioBase64: finalWav.toString('base64'),
    mimeType: 'audio/wav',
    spokenScript: fullSpokenText,
    voiceName: safeVoice,
    modelUsed: finalModelUsed,
    chunkCount: chunks.length,
    durationSeconds: Number(elapsedSec.toFixed(2)),
    sentenceTimings,
    truncated,
  };
}
