import {
  GoogleGenAI,
  MediaResolution,
  ThinkingLevel,
  Type,
  VideoMetadataContentLayer,
} from '@google/genai';
import type { GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import { hashText, makeCacheKey, withCacheAndDedup } from './cache.ts';

export type GeminiErrorCode =
  | 'MISSING_API_KEY'
  | 'INVALID_API_KEY'
  | 'PERMISSION_DENIED'
  | 'BILLING_REQUIRED'
  | 'INVALID_REQUEST'
  | 'INVALID_YOUTUBE_URL'
  | 'UNSUPPORTED_VIDEO_SOURCE'
  | 'UNSUPPORTED_FILE_FORMAT'
  | 'MISSING_VIDEO_ACCESS'
  | 'MISSING_TRANSCRIPT'
  | 'TTS_GENERATION_ERROR'
  | 'UNSUPPORTED_LANGUAGE'
  | 'TRANSLATION_VALIDATION_ERROR'
  | 'TRANSLATION_LANGUAGE_MISMATCH'
  | 'AUDIO_SYNC_ERROR'
  | 'RATE_LIMIT_429'
  | 'QUOTA_EXHAUSTED'
  | 'MODEL_QUOTA'
  | 'MODEL_UNAVAILABLE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'TIMEOUT'
  | 'AI_ERROR';

export class GeminiApiError extends Error {
  httpStatus: number;
  code: GeminiErrorCode;
  retryable: boolean;
  retryAfterSeconds?: number;
  model?: string;
  suggestion?: string;
  isQuotaError: boolean;

  constructor(opts: {
    message: string;
    httpStatus: number;
    code: GeminiErrorCode;
    retryable: boolean;
    retryAfterSeconds?: number;
    model?: string;
    suggestion?: string;
    isQuotaError?: boolean;
  }) {
    super(opts.message);
    this.name = 'GeminiApiError';
    this.httpStatus = opts.httpStatus;
    this.code = opts.code;
    this.retryable = opts.retryable;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.model = opts.model;
    this.suggestion = opts.suggestion;
    this.isQuotaError = Boolean(opts.isQuotaError);
  }

  toResponsePayload() {
    return {
      error: this.message,
      code: this.code,
      retryable: this.retryable,
      retryAfterSeconds: this.retryAfterSeconds,
      model: this.model,
      suggestion: this.suggestion,
      isQuotaError: this.isQuotaError,
    };
  }
}

// Allowlists of currently supported active models from @google/genai
const SUPPORTED_TEXT_MODELS = new Set([
  'gemini-3.5-flash-lite',
  'gemini-helium',
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
]);

const SUPPORTED_TRANSCRIBE_MODELS = new Set(['gemini-3.5-transcribe']);
const SUPPORTED_TTS_MODELS = new Set([
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-3.1-flash-tts-preview',
  'gemini-2.5-flash-preview-tts',
]);

function resolveConfiguredModel(
  envValue: string | undefined,
  allowlist: Set<string>,
  fallback: string
): string {
  const candidate = (envValue || '').trim();
  if (candidate && allowlist.has(candidate)) {
    return candidate;
  }
  if (candidate && !allowlist.has(candidate)) {
    console.warn(
      `[Gemini Config] Ignoring unsupported model "${candidate}", using supported default "${fallback}".`
    );
  }
  return fallback;
}

export function getModelConfig() {
  return {
    PRIMARY: resolveConfiguredModel(
      process.env.GEMINI_MODEL,
      SUPPORTED_TEXT_MODELS,
      'gemini-helium'
    ),
    LITE: resolveConfiguredModel(
      process.env.GEMINI_LITE_MODEL,
      SUPPORTED_TEXT_MODELS,
      'gemini-3.5-flash-lite'
    ),
    TRANSCRIBE: resolveConfiguredModel(
      process.env.GEMINI_TRANSCRIBE_MODEL,
      SUPPORTED_TRANSCRIBE_MODELS,
      'gemini-3.5-transcribe'
    ),
    TTS: resolveConfiguredModel(
      process.env.GEMINI_TTS_MODEL,
      SUPPORTED_TTS_MODELS,
      'gemini-3.8-flash-tts'
    ),
    TTS_FALLBACK: resolveConfiguredModel(
      process.env.GEMINI_TTS_FALLBACK_MODEL,
      SUPPORTED_TTS_MODELS,
      'gemini-3.8-flash-lite-tts'
    ),
  };
}

export const MODELS = getModelConfig();
export const ALLOWED_TTS_MODELS = SUPPORTED_TTS_MODELS;

let cachedClient: GoogleGenAI | null = null;
let cachedBetaClient: GoogleGenAI | null = null;
let cachedKeyFingerprint = '';

export function isApiKeyConfigured(): boolean {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

function getValidatedApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiApiError({
      message:
        'Gemini API key is not configured on the server. Please configure GEMINI_API_KEY in Settings > Secrets.',
      httpStatus: 401,
      code: 'MISSING_API_KEY',
      retryable: false,
      suggestion: 'Open Settings > Secrets and attach a valid Gemini API key.',
    });
  }
  return apiKey;
}

export function getGeminiClient(): GoogleGenAI {
  const apiKey = getValidatedApiKey();
  const fingerprint = hashText(apiKey);
  if (!cachedClient || cachedKeyFingerprint !== fingerprint) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        timeout: 115_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedBetaClient = null;
    cachedKeyFingerprint = fingerprint;
  }
  return cachedClient;
}

/**
 * Gemini v1beta client required for Gemini 3.8 TTS and Gemini 3.5 Transcribe features
 * because @google/genai >= 3.x defaults to v1 where those endpoints/fields return 404/400.
 */
export function getGeminiBetaClient(): GoogleGenAI {
  const apiKey = getValidatedApiKey();
  const fingerprint = hashText(apiKey);
  if (!cachedBetaClient || cachedKeyFingerprint !== fingerprint) {
    cachedBetaClient = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        timeout: 115_000,
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    if (cachedKeyFingerprint !== fingerprint) {
      cachedClient = null;
      cachedKeyFingerprint = fingerprint;
    }
  }
  return cachedBetaClient;
}

export { MediaResolution, Type, ThinkingLevel, VideoMetadataContentLayer };

/**
 * Strictly validate an inline media attachment so empty `data` or `mimeType` objects
 * are NEVER forwarded to the Gemini API (prevents HTTP 400 "file data and URI are both empty").
 */
export function sanitizeMediaInline(
  mediaInline?: { mimeType?: string; data?: string } | null
): { mimeType: string; data: string } | undefined {
  if (!mediaInline || typeof mediaInline !== 'object') return undefined;
  const mime = typeof mediaInline.mimeType === 'string' ? mediaInline.mimeType.trim() : '';
  let data = typeof mediaInline.data === 'string' ? mediaInline.data.trim() : '';
  if (!mime || !data) return undefined;

  // Strip optional data-URL prefix if accidentally supplied by a client
  const commaIdx = data.indexOf(',');
  if (data.startsWith('data:') && commaIdx > 0) {
    data = data.slice(commaIdx + 1).trim();
  }

  // Must contain non-trivial base64 payload
  if (data.length < 16) return undefined;

  return { mimeType: mime, data };
}

function extractRetryAfterSeconds(raw: string): number | undefined {
  const patterns = [
    /retry(?:\s+again)?\s+in\s+(\d+(?:\.\d+)?)\s*s/i,
    /"?retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s"?/i,
    /retry-after[:\s]+(\d+)/i,
  ];
  for (const rx of patterns) {
    const m = raw.match(rx);
    if (m?.[1]) {
      const secs = Math.ceil(Number(m[1]));
      if (Number.isFinite(secs) && secs > 0 && secs <= 300) {
        return secs;
      }
    }
  }
  return undefined;
}

function extractRawErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') {
    const obj = err as {
      message?: unknown;
      error?: { message?: unknown; status?: unknown };
    };
    if (typeof obj.message === 'string' && obj.message.trim()) return obj.message;
    if (typeof obj.error?.message === 'string' && obj.error.message.trim()) {
      return obj.error.message;
    }
    try {
      return JSON.stringify(err);
    } catch {
      return String(err);
    }
  }
  return String(err || '');
}

export function classifyGeminiError(err: unknown, model?: string): GeminiApiError {
  if (err instanceof GeminiApiError) return err;

  const raw = extractRawErrorMessage(err);
  const lower = raw.toLowerCase();
  const errObj = err as { status?: unknown; code?: unknown; error?: { code?: unknown } };
  const status =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.code === 'number'
        ? errObj.code
        : typeof errObj?.error?.code === 'number'
          ? errObj.error.code
          : undefined;

  // 1. Invalid or unauthorized API key
  if (
    status === 401 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthenticated')
  ) {
    return new GeminiApiError({
      message:
        'Your Gemini API key was rejected as invalid. Please verify or replace it in Settings > Secrets.',
      httpStatus: 401,
      code: 'INVALID_API_KEY',
      retryable: false,
      model,
      suggestion: 'Check Settings > Secrets and confirm an active Gemini API key is selected.',
    });
  }

  // 2. Billing / paid-tier restriction (never misclassify standard HTTP 429 messages mentioning "check your plan and billing details")
  if (
    status !== 429 &&
    (lower.includes('billing_disabled') ||
      lower.includes('paid tier') ||
      (status === 403 && lower.includes('billing')) ||
      (status === 403 && lower.includes('permission_denied') && lower.includes('quota')))
  ) {
    const isTts = Boolean(model && model.includes('tts'));
    return new GeminiApiError({
      message:
        'This AI request is blocked by a billing or tier restriction on your Gemini API key.',
      httpStatus: 403,
      code: 'BILLING_REQUIRED',
      retryable: false,
      model,
      isQuotaError: true,
      suggestion: isTts
        ? 'Try switching TTS model to gemini-3.8-flash-tts or use the free Browser Voice backup.'
        : 'Select a billing-enabled API key in Settings > Secrets or retry with gemini-3.5-flash-lite.',
    });
  }

  if (status === 403 || lower.includes('permission_denied')) {
    return new GeminiApiError({
      message:
        'Permission or access denied by the Gemini API (HTTP 403). Verify that your API key has access to this model.',
      httpStatus: 403,
      code: 'PERMISSION_DENIED',
      retryable: false,
      model,
      suggestion: 'Verify your key permissions in Settings > Secrets, or use the free Browser Voice backup.',
    });
  }

  // 3. Quota / HTTP 429 differentiation
  if (
    status === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('429')
  ) {
    const retryAfter = extractRetryAfterSeconds(raw);

    const isZeroOrDailyQuota =
      lower.includes('limit: 0') ||
      lower.includes('perday') ||
      lower.includes('per_day') ||
      lower.includes('daily') ||
      lower.includes('requestsperday') ||
      lower.includes('exceeded your current quota');

    if (isZeroOrDailyQuota) {
      const resetMatch = raw.match(/retry(?:\s+again)?\s+in\s+((?:\d+h)?(?:\d+m)?(?:\d+(?:\.\d+)?s)?)/i);
      const resetHint = resetMatch?.[1] ? ` (provider suggests retrying in ${resetMatch[1]})` : '';
      const isFreeTierDaily = lower.includes('free_tier') || lower.includes('freetier') || lower.includes('requestsperday');
      const limitMatch = raw.match(/limit:\s*(\d+)/i);
      const limitHint = limitMatch?.[1] ? ` of ${limitMatch[1]} requests/day` : '';

      return new GeminiApiError({
        message: isFreeTierDaily
          ? `Daily Free Tier Gemini API quota${limitHint} has been exhausted for "${model || 'configured model'}"${resetHint}.`
          : `Gemini API quota for model "${model || 'configured model'}" has been exceeded (HTTP 429)${resetHint}.`,
        httpStatus: 429,
        code: 'QUOTA_EXHAUSTED',
        retryable: false,
        model,
        isQuotaError: true,
        suggestion: isFreeTierDaily
          ? 'Use the Browser Speech fallback for audio right now, wait for the daily quota reset, or attach a higher-quota/paid Gemini API key in Settings > Secrets.'
          : 'Retry with an alternate supported model or check your Gemini API plan and quota limits.',
      });
    }

    const isModelSpecific =
      lower.includes('model') && (lower.includes('quota') || lower.includes('limit'));

    return new GeminiApiError({
      message: retryAfter
        ? `Gemini API rate limit reached (HTTP 429) on ${model || 'the active model'}. Please wait about ${retryAfter} seconds and click Retry.`
        : `Gemini API rate limit reached temporarily (HTTP 429) on ${model || 'the active model'}. Please wait a few seconds and click Retry.`,
      httpStatus: 429,
      code: isModelSpecific ? 'MODEL_QUOTA' : 'RATE_LIMIT_429',
      retryable: true,
      retryAfterSeconds: retryAfter ?? 15,
      model,
      isQuotaError: true,
      suggestion:
        'Try again after the cooldown timer completes, or shorten very large inputs to reduce tokens per minute.',
    });
  }

  // 4. Unsupported or unavailable model / endpoint (HTTP 404)
  if (status === 404 || lower.includes('not_found') || lower.includes('not found')) {
    return new GeminiApiError({
      message: `The requested Gemini model or endpoint "${model || 'unknown'}" was not found (HTTP 404).`,
      httpStatus: 404,
      code: 'MODEL_UNAVAILABLE',
      retryable: false,
      model,
      suggestion: 'Check your backend model configuration or try an alternative supported model.',
    });
  }

  // 5. Invalid request payload / parameters (HTTP 400)
  if (
    lower.includes('input token count exceeds') ||
    lower.includes('exceeds the maximum number of tokens') ||
    lower.includes('maximum input token') ||
    lower.includes('token limit')
  ) {
    return new GeminiApiError({
      message:
        'This input exceeded the model’s maximum token limit (HTTP 400). Try a shorter video/audio clip, split the file, or trim the input text.',
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      model,
      suggestion:
        'For very long YouTube videos or large PDFs, split the content into smaller sections and process them one at a time.',
    });
  }

  if (
    status === 400 ||
    lower.includes('invalid_argument') ||
    lower.includes('invalid json payload') ||
    lower.includes('bad request') ||
    lower.includes('file data and uri are both empty')
  ) {
    return new GeminiApiError({
      message: `The Gemini API rejected the request parameters (HTTP 400): ${raw.slice(0, 220)}`,
      httpStatus: 400,
      code: 'INVALID_REQUEST',
      retryable: false,
      model,
      suggestion: 'Verify your uploaded file or URL is valid and non-empty, then try again.',
    });
  }

  // 6. Request timeout
  if (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted') ||
    lower.includes('aborterror')
  ) {
    return new GeminiApiError({
      message: 'The Gemini AI request timed out before completing. Please click Retry or use a shorter passage.',
      httpStatus: 504,
      code: 'TIMEOUT',
      retryable: true,
      retryAfterSeconds: 5,
      model,
      suggestion: 'Click Retry to try again.',
    });
  }

  // 7. Transient upstream server overload (HTTP 500 / 502 / 503 / 504)
  if (
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('deadline_exceeded') ||
    lower.includes('overloaded') ||
    lower.includes('internal')
  ) {
    const httpCode = status === 500 ? 500 : status === 502 ? 502 : 503;
    return new GeminiApiError({
      message: `The Gemini AI service experienced a temporary server issue (HTTP ${httpCode}). Please click Retry in a few seconds.`,
      httpStatus: httpCode,
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
      retryAfterSeconds: 4,
      model,
      suggestion: 'Click Retry to try the request again.',
    });
  }

  return new GeminiApiError({
    message: raw || 'An unexpected AI processing error occurred.',
    httpStatus: 500,
    code: 'AI_ERROR',
    retryable: true,
    retryAfterSeconds: 5,
    model,
  });
}

function applyOptimalThinkingConfig(
  model: string,
  config: GenerateContentParameters['config']
): GenerateContentParameters['config'] {
  // Never attach thinkingConfig to TTS or transcription models
  if (model.includes('tts') || model.includes('transcribe')) {
    return config;
  }
  const existing = config || {};
  if (existing.thinkingConfig) {
    return existing;
  }
  if (model === 'gemini-3.5-flash-lite' || model === 'gemini-3.1-flash-lite') {
    return {
      ...existing,
      thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
    };
  }
  if (model === 'gemini-helium' || model === 'gemini-4-hydrogen') {
    return {
      ...existing,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
    };
  }
  return existing;
}

// Per-model in-memory cooldown circuit breaker shared by text & TTS pipelines
// Prevents repeatedly hammering models that just returned 429/503/504/404.
const modelCooldownUntil = new Map<string, number>();

export function markModelCooldown(model: string, error: GeminiApiError): void {
  if (!model) return;
  let cooldownMs = 0;
  if (error.code === 'QUOTA_EXHAUSTED') {
    // Avoid spamming guaranteed 429s every 90s when a daily/zero quota is exhausted
    cooldownMs = 5 * 60_000;
  } else if (error.code === 'MODEL_QUOTA' || error.code === 'RATE_LIMIT_429') {
    const hinted = error.retryAfterSeconds ? error.retryAfterSeconds * 1000 : 90_000;
    cooldownMs = Math.max(25_000, Math.min(hinted, 120_000));
  } else if (error.code === 'UPSTREAM_UNAVAILABLE') {
    cooldownMs = 25_000;
  } else if (error.code === 'TIMEOUT') {
    // Route immediate subsequent requests to the healthy alternate while keeping recovery fast
    cooldownMs = 20_000;
  } else if (error.code === 'MODEL_UNAVAILABLE') {
    cooldownMs = 10 * 60_000;
  }
  if (cooldownMs > 0) {
    modelCooldownUntil.set(model, Date.now() + cooldownMs);
  }
}

export function clearModelCooldown(model: string): void {
  if (model) modelCooldownUntil.delete(model);
}

export function isModelInCooldown(model: string): boolean {
  const until = modelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

export function getCooldownRemainingSec(model: string): number {
  const until = modelCooldownUntil.get(model);
  if (!until) return 0;
  const rem = Math.ceil((until - Date.now()) / 1000);
  if (rem <= 0) {
    modelCooldownUntil.delete(model);
    return 0;
  }
  return rem;
}

async function callWithCleanTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return await promise;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Request timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
      }),
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export interface GenerateOptions {
  tier?: 'lite' | 'primary';
  allowSupportedFallback?: boolean;
  maxAttempts?: number;
  apiVersion?: 'v1' | 'v1beta';
  timeoutMs?: number;
}

export interface GenerateResultWithMeta {
  response: GenerateContentResponse;
  modelUsed: string;
  usedFallbackModel: boolean;
}

export async function generateWithRetry(
  params: Omit<GenerateContentParameters, 'model'> & { model?: string },
  options: GenerateOptions = {}
): Promise<GenerateResultWithMeta> {
  const cfg = getModelConfig();
  const requestedPrimary =
    params.model || (options.tier === 'lite' ? cfg.LITE : cfg.PRIMARY);
  const needsBeta =
    options.apiVersion === 'v1beta' ||
    requestedPrimary.includes('tts') ||
    requestedPrimary.includes('transcribe');
  const ai = needsBeta ? getGeminiBetaClient() : getGeminiClient();
  const canFallback =
    Boolean(options.allowSupportedFallback) &&
    !requestedPrimary.includes('tts') &&
    !requestedPrimary.includes('transcribe');
  const maxAttempts = options.maxAttempts ?? 2;
  const baseTimeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 50_000;

  // Build ordered candidate list, prioritizing healthy (non-cooled-down) models
  const rawCandidates = canFallback
    ? [requestedPrimary, cfg.LITE, 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', cfg.PRIMARY]
    : [requestedPrimary];
  const uniqueCandidates = rawCandidates.filter(
    (m, idx, arr) =>
      Boolean(m) &&
      (m === requestedPrimary || SUPPORTED_TEXT_MODELS.has(m)) &&
      arr.indexOf(m) === idx
  );

  const healthyCandidates = uniqueCandidates.filter((m) => !isModelInCooldown(m));
  const orderedCandidates =
    healthyCandidates.length > 0
      ? healthyCandidates
      : [...uniqueCandidates].sort(
          (a, b) => getCooldownRemainingSec(a) - getCooldownRemainingSec(b)
        );

  const runOnModel = async (
    targetModel: string,
    modelTimeoutMs: number,
    attemptsForModel: number
  ): Promise<GenerateContentResponse> => {
    const modelNeedsBeta =
      options.apiVersion === 'v1beta' ||
      targetModel.includes('tts') ||
      targetModel.includes('transcribe');
    const client = modelNeedsBeta ? getGeminiBetaClient() : ai;

    let lastClassified: GeminiApiError | null = null;
    let stripThinking = false;

    for (let attempt = 1; attempt <= attemptsForModel; attempt++) {
      const attemptController = new AbortController();
      const externalSignal = params.config?.abortSignal;
      const onExternalAbort = () => attemptController.abort(externalSignal?.reason);
      if (externalSignal) {
        if (externalSignal.aborted) {
          attemptController.abort(externalSignal.reason);
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
      const abortTimer =
        modelTimeoutMs > 0
          ? setTimeout(() => {
              attemptController.abort(new Error(`Request timed out after ${modelTimeoutMs}ms`));
            }, modelTimeoutMs)
          : null;

      try {
        const baseConfig = stripThinking
          ? (() => {
              const copy = { ...(params.config || {}) } as Record<string, unknown>;
              delete copy.thinkingConfig;
              return copy as GenerateContentParameters['config'];
            })()
          : applyOptimalThinkingConfig(targetModel, params.config);

        const effectiveConfig: GenerateContentParameters['config'] = {
          ...(baseConfig || {}),
          abortSignal: attemptController.signal,
          httpOptions: {
            ...(baseConfig?.httpOptions || {}),
            timeout: modelTimeoutMs,
          },
        };

        const requestPromise = client.models.generateContent({
          ...params,
          model: targetModel,
          config: effectiveConfig,
        });

        const res = await callWithCleanTimeout(requestPromise, modelTimeoutMs + 500);
        clearModelCooldown(targetModel);
        return res;
      } catch (err: unknown) {
        const classified = classifyGeminiError(err, targetModel);
        lastClassified = classified;

        // Auto-recover once if a model rejects thinkingConfig with HTTP 400
        if (
          classified.code === 'INVALID_REQUEST' &&
          !stripThinking &&
          !targetModel.includes('tts') &&
          !targetModel.includes('transcribe') &&
          classified.message.toLowerCase().includes('thinking')
        ) {
          stripThinking = true;
          console.info(`[Gemini] Retrying ${targetModel} without thinkingConfig after HTTP 400`);
          continue;
        }

        // Record cooldown immediately on transient overload/timeout/quota errors
        markModelCooldown(targetModel, classified);

        const willFailover =
          canFallback &&
          (classified.code === 'TIMEOUT' ||
            classified.code === 'UPSTREAM_UNAVAILABLE' ||
            classified.code === 'QUOTA_EXHAUSTED' ||
            classified.code === 'MODEL_QUOTA' ||
            classified.code === 'RATE_LIMIT_429' ||
            classified.code === 'MODEL_UNAVAILABLE');

        const extra =
          classified.code === 'INVALID_REQUEST'
            ? ` — ${classified.message.slice(0, 140)}`
            : '';
        if (willFailover) {
          console.info(
            `[Gemini] Routing around ${targetModel} (${classified.code}) to next healthy model`
          );
          throw classified;
        }
        console.warn(
          `[Gemini] ${targetModel} attempt ${attempt}/${attemptsForModel} failed: ${classified.code} (HTTP ${classified.httpStatus})${extra}`
        );

        if (!classified.retryable || attempt === attemptsForModel) {
          throw classified;
        }

        const hintedMs =
          classified.retryAfterSeconds && classified.retryAfterSeconds <= 8
            ? classified.retryAfterSeconds * 1000
            : undefined;
        const expMs = 1200 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 350);
        const delayMs = Math.min(hintedMs ?? expMs, 5000);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      } finally {
        if (abortTimer !== null) clearTimeout(abortTimer);
        if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    throw (
      lastClassified ||
      new GeminiApiError({
        message: 'AI request failed after retries.',
        httpStatus: 500,
        code: 'AI_ERROR',
        retryable: true,
        model: targetModel,
      })
    );
  };

  let lastErr: GeminiApiError | null = null;
  const maxToTry = canFallback ? Math.min(orderedCandidates.length, 3) : 1;

  for (let i = 0; i < maxToTry; i++) {
    const candidate = orderedCandidates[i];
    const isFallback = candidate !== requestedPrimary;
    // Give healthy fallback models the full requested timeout so heavy jobs (video/assignments) aren't prematurely aborted
    const candidateTimeout = baseTimeoutMs;
    const candidateAttempts = canFallback ? 1 : maxAttempts;

    if (i > 0) {
      console.info(
        `[Gemini] Routing fallback ${requestedPrimary} -> ${candidate} (${lastErr?.code || 'cooldown'})`
      );
    }

    try {
      const response = await runOnModel(candidate, candidateTimeout, candidateAttempts);
      return {
        response,
        modelUsed: candidate,
        usedFallbackModel: isFallback,
      };
    } catch (err: unknown) {
      const classified = classifyGeminiError(err, candidate);
      lastErr = classified;

      const shouldContinue =
        canFallback &&
        (classified.code === 'RATE_LIMIT_429' ||
          classified.code === 'MODEL_QUOTA' ||
          classified.code === 'QUOTA_EXHAUSTED' ||
          classified.code === 'BILLING_REQUIRED' ||
          classified.code === 'MODEL_UNAVAILABLE' ||
          classified.code === 'UPSTREAM_UNAVAILABLE' ||
          classified.code === 'TIMEOUT');

      if (!shouldContinue) {
        throw classified;
      }
    }
  }

  throw (
    lastErr ||
    new GeminiApiError({
      message: 'All configured Gemini models are temporarily unavailable. Please retry in a moment.',
      httpStatus: 503,
      code: 'UPSTREAM_UNAVAILABLE',
      retryable: true,
      retryAfterSeconds: 10,
      model: requestedPrimary,
    })
  );
}

// Large-document chunking to avoid free-tier TPM (tokens-per-minute) spikes
const SINGLE_PASS_CHAR_LIMIT = 18_000;
const CHUNK_SIZE_CHARS = 12_000;
const MAX_CHUNKS = 4;

export function splitIntoManageableChunks(text: string): string[] {
  const clean = text.trim();
  if (clean.length <= SINGLE_PASS_CHAR_LIMIT) return [clean];

  const paragraphs = clean.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    // Hard-slice any single giant paragraph without blank lines so chunks never blow up token limits
    if (para.length > CHUNK_SIZE_CHARS) {
      if (current.trim()) {
        chunks.push(current.trim());
        current = '';
        if (chunks.length >= MAX_CHUNKS) break;
      }
      for (let i = 0; i < para.length && chunks.length < MAX_CHUNKS; i += CHUNK_SIZE_CHARS) {
        chunks.push(para.slice(i, i + CHUNK_SIZE_CHARS).trim());
      }
      if (chunks.length >= MAX_CHUNKS) break;
      continue;
    }

    if (current.length + para.length + 2 > CHUNK_SIZE_CHARS && current.length > 0) {
      chunks.push(current.trim());
      current = para;
      if (chunks.length >= MAX_CHUNKS) break;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim() && chunks.length < MAX_CHUNKS) {
    chunks.push(current.trim());
  }

  return chunks;
}

export async function prepareOptimizedSourceText(
  sourceText: string,
  focusLabel = 'study summary'
): Promise<{
  preparedText: string;
  chunked: boolean;
  chunkCount: number;
  cachedDigest: boolean;
}> {
  const trimmed = sourceText.trim();
  if (trimmed.length <= SINGLE_PASS_CHAR_LIMIT) {
    return {
      preparedText: trimmed,
      chunked: false,
      chunkCount: 1,
      cachedDigest: false,
    };
  }

  const digestKey = makeCacheKey('chunk-digest', {
    digest: hashText(trimmed),
    len: trimmed.length,
  });

  const { value, cached } = await withCacheAndDedup(digestKey, {}, async () => {
    const chunks = splitIntoManageableChunks(trimmed);
    const digests = new Array<string>(chunks.length);

    // Process chunks in bounded parallel batches of 2 for faster large-doc summaries
    const concurrency = 2;
    for (let i = 0; i < chunks.length; i += concurrency) {
      const slice = chunks.slice(i, i + concurrency);
      await Promise.all(
        slice.map(async (chunkText, offset) => {
          const idx = i + offset;
          const { response } = await generateWithRetry(
            {
              contents: `Condense Part ${idx + 1} of ${chunks.length} for ${focusLabel}. Preserve all key facts, headings, definitions, formulas, dates, numbers, and page/slide/timestamp markers in concise bullets.\n\nPART ${idx + 1}:\n${chunkText}`,
            },
            { tier: 'lite', allowSupportedFallback: true, maxAttempts: 2 }
          );
          digests[idx] = `=== Condensed Section ${idx + 1}/${chunks.length} ===\n${(response.text || '').trim()}`;
        })
      );
    }

    return {
      preparedText: digests.join('\n\n'),
      chunkCount: chunks.length,
    };
  });

  return {
    preparedText: value.preparedText,
    chunked: true,
    chunkCount: value.chunkCount,
    cachedDigest: cached,
  };
}

export function safeParseJson<T>(rawText: string | undefined, fallback: T): T {
  if (!rawText) return fallback;
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Fallback: extract outermost JSON object or array if model wrapped output with prose
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        // continue
      }
    }
    const firstBracket = cleaned.indexOf('[');
    const lastBracket = cleaned.lastIndexOf(']');
    if (firstBracket >= 0 && lastBracket > firstBracket) {
      try {
        return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1)) as T;
      } catch {
        // fall through
      }
    }
    return fallback;
  }
}
