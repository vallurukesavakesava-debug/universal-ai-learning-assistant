import type {
  ApiErrorDetails,
  AssignmentResult,
  ExplanationLevel,
  IngestedContent,
  ResponseMeta,
  SpeechProgressEvent,
  SpeechSynthesisResponse,
  StudyToolId,
  SummaryFormat,
  SummaryResult,
  VideoDubProgressEvent,
  VideoDubResult,
  VideoUrlCheckResult,
  VisualExplanationItem,
} from '../types/learning';

export class ApiClientError extends Error {
  details: ApiErrorDetails;

  constructor(details: ApiErrorDetails) {
    super(details.message);
    this.name = 'ApiClientError';
    this.details = details;
  }
}

export function toApiErrorDetails(err: unknown, fallbackMessage: string): ApiErrorDetails {
  if (err instanceof ApiClientError) {
    return err.details;
  }
  if (err instanceof Error) {
    return {
      message: err.message || fallbackMessage,
      retryable: true,
    };
  }
  return {
    message: fallbackMessage,
    retryable: true,
  };
}

// Client-side in-flight request deduplicator to prevent accidental duplicate API calls
const clientInFlight = new Map<string, Promise<unknown>>();

function dedupFetch<T>(key: string, runner: () => Promise<T>): Promise<T> {
  const existing = clientInFlight.get(key) as Promise<T> | undefined;
  if (existing) {
    return existing;
  }
  const promise = runner().finally(() => {
    clientInFlight.delete(key);
  });
  clientInFlight.set(key, promise);
  return promise;
}

async function parseApiResponse<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const rlRemainingRaw = res.headers.get('RateLimit-Remaining');
  const rlLimitRaw = res.headers.get('RateLimit-Limit');
  const rateLimitRemaining =
    rlRemainingRaw !== null && Number.isFinite(Number(rlRemainingRaw))
      ? Number(rlRemainingRaw)
      : undefined;
  const rateLimitLimit =
    rlLimitRaw !== null && Number.isFinite(Number(rlLimitRaw))
      ? Number(rlLimitRaw)
      : undefined;

  if (!res.ok) {
    const errMsg =
      typeof data.error === 'string'
        ? data.error
        : `Request failed with status ${res.status}`;
    throw new ApiClientError({
      message: errMsg,
      status: res.status,
      code: typeof data.code === 'string' ? data.code : undefined,
      retryable:
        typeof data.retryable === 'boolean' ? data.retryable : res.status >= 500 || res.status === 429,
      retryAfterSeconds:
        typeof data.retryAfterSeconds === 'number' ? data.retryAfterSeconds : undefined,
      model: typeof data.model === 'string' ? data.model : undefined,
      suggestion: typeof data.suggestion === 'string' ? data.suggestion : undefined,
      isQuotaError: Boolean(data.isQuotaError) || res.status === 429,
    });
  }

  // Attach reliable server rate-limit headers only when present
  if (
    data &&
    typeof data === 'object' &&
    (rateLimitRemaining !== undefined || rateLimitLimit !== undefined)
  ) {
    const existingMeta = (data._meta as ResponseMeta | undefined) || {};
    data._meta = {
      ...existingMeta,
      ...(rateLimitRemaining !== undefined ? { rateLimitRemaining } : {}),
      ...(rateLimitLimit !== undefined ? { rateLimitLimit } : {}),
    };
  }

  return data as T;
}

export async function ingestFileApi(file: File): Promise<IngestedContent> {
  const key = `file:${file.name}:${file.size}:${file.lastModified}`;
  return dedupFetch(key, async () => {
    const form = new FormData();
    form.append('file', file);
    const res = await fetch('/api/ingest/file', {
      method: 'POST',
      body: form,
    });
    return parseApiResponse<IngestedContent>(res);
  });
}

export async function ingestUrlApi(
  url: string,
  sourceType: 'youtube' | 'video_url' | 'website',
  bypassCache = false
): Promise<IngestedContent> {
  const key = `url:${sourceType}:${url.trim()}:${bypassCache}`;
  return dedupFetch(key, async () => {
    const res = await fetch('/api/ingest/url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, sourceType, bypassCache }),
    });
    return parseApiResponse<IngestedContent>(res);
  });
}

export async function ingestTextApi(
  text: string,
  mode: 'text' | 'topic',
  title?: string
): Promise<IngestedContent> {
  const res = await fetch('/api/ingest/text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, mode, title }),
  });
  return parseApiResponse<IngestedContent>(res);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  timeoutMessage: string,
  externalSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      throw new ApiClientError({
        message: 'Request cancelled.',
        status: 499,
        code: 'CANCELLED',
        retryable: false,
      });
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted && !timedOut) {
        throw new ApiClientError({
          message: 'Request cancelled.',
          status: 499,
          code: 'CANCELLED',
          retryable: false,
        });
      }
      throw new ApiClientError({
        message: timeoutMessage,
        status: 504,
        code: 'TIMEOUT',
        retryable: true,
        retryAfterSeconds: 4,
      });
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

export async function generateSummaryApi(payload: {
  sourceText: string;
  sourceType: string;
  title: string;
  language: string;
  format: SummaryFormat;
  level: ExplanationLevel;
  includeDiagram: boolean;
  bypassCache?: boolean;
  mediaInline?: { mimeType: string; data: string };
}): Promise<SummaryResult> {
  const key = `summarize:${payload.title}:${payload.format}:${payload.level}:${payload.language}:${payload.includeDiagram}:${payload.sourceText.length}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const res = await fetchWithTimeout(
      '/api/ai/summarize',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      90_000,
      'Summary generation timed out. Please click Retry or select a shorter summary format.'
    );
    return parseApiResponse<SummaryResult>(res);
  });
}

export async function generateVisualsApi(payload: {
  sourceText: string;
  title: string;
  language: string;
  bypassCache?: boolean;
  mediaInline?: { mimeType: string; data: string };
}): Promise<{
  visualExplanations: VisualExplanationItem[];
  diagramTitle: string;
  diagramCaption: string;
  diagramSvg: string;
  _meta?: ResponseMeta;
}> {
  const key = `visuals:${payload.title}:${payload.language}:${payload.sourceText.length}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const res = await fetchWithTimeout(
      '/api/ai/visuals',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      90_000,
      'Visual diagram generation timed out. Please click Retry.'
    );
    return parseApiResponse(res);
  });
}

export async function generateAssignmentApi(payload: {
  topic: string;
  subject: string;
  educationLevel: string;
  language: string;
  pages: number;
  wordCount: number;
  assignmentType: string;
  referenceContext?: string;
  bypassCache?: boolean;
}): Promise<AssignmentResult> {
  const key = `assignment:${payload.topic}:${payload.subject}:${payload.language}:${payload.pages}:${payload.wordCount}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const res = await fetchWithTimeout(
      '/api/ai/assignment',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      120_000,
      'Assignment generation timed out. Please click Retry or reduce the requested page count.'
    );
    return parseApiResponse<AssignmentResult>(res);
  });
}

export async function runStudyToolApi<T = unknown>(payload: {
  tool: StudyToolId;
  sourceText: string;
  language: string;
  extraInput?: string;
  secondaryText?: string;
  level?: ExplanationLevel;
  bypassCache?: boolean;
  mediaInline?: { mimeType: string; data: string };
}): Promise<{ tool: string; markdown?: string; structured?: T; _meta?: ResponseMeta }> {
  const key = `tool:${payload.tool}:${payload.language}:${payload.level}:${payload.sourceText.length}:${(payload.extraInput || '').slice(0, 60)}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const res = await fetchWithTimeout(
      '/api/ai/study-tool',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      95_000,
      'Study tool request timed out. Please click Retry.'
    );
    return parseApiResponse(res);
  });
}

export async function sendDocumentChatApi(payload: {
  sourceText: string;
  title: string;
  language: string;
  teacherMode: boolean;
  messages: { role: 'user' | 'model'; text: string }[];
  mediaInline?: { mimeType: string; data: string };
}): Promise<{ reply: string; _meta?: ResponseMeta }> {
  const res = await fetch('/api/ai/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseApiResponse(res);
}

export async function sendAssistantMessageApi(
  payload: {
    messages: { role: 'user' | 'model'; text: string }[];
    language: string;
    sourceContext?: { title: string; text: string } | null;
  },
  externalSignal?: AbortSignal
): Promise<{ reply: string; _meta?: ResponseMeta }> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort('timeout'), 60_000);
  const onExternalAbort = () => controller.abort('user_cancelled');
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timer);
      throw new ApiClientError({
        message: 'Request cancelled.',
        code: 'CANCELLED',
        retryable: true,
      });
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch('/api/ai/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return await parseApiResponse<{ reply: string; _meta?: ResponseMeta }>(res);
  } catch (err: unknown) {
    if (err instanceof ApiClientError) {
      throw err;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted) {
        throw new ApiClientError({
          message: 'Request cancelled. Your question is preserved below.',
          code: 'CANCELLED',
          retryable: true,
        });
      }
      throw new ApiClientError({
        message: 'The AI Assistant request timed out before completing. Your question is preserved — click Retry.',
        status: 504,
        code: 'TIMEOUT',
        retryable: true,
        retryAfterSeconds: 4,
      });
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function generateSpeechApi(
  payload: {
    text: string;
    voiceName: string;
    language: string;
    teacherMode: boolean;
    simplifyFirst: boolean;
    ttsModel?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
    bypassCache?: boolean;
  },
  onProgress?: (event: SpeechProgressEvent) => void
): Promise<SpeechSynthesisResponse> {
  const key = `speak:${payload.voiceName}:${payload.language}:${payload.teacherMode}:${payload.simplifyFirst}:${payload.ttsModel || 'default'}:${payload.text.length}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 180_000);

    try {
      const res = await fetch('/api/ai/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, streamProgress: Boolean(onProgress) }),
        signal: controller.signal,
      });

      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('text/event-stream')) {
        return await parseApiResponse<SpeechSynthesisResponse>(res);
      }

      const rlRemainingRaw = res.headers.get('RateLimit-Remaining');
      const rlLimitRaw = res.headers.get('RateLimit-Limit');
      const rateLimitRemaining =
        rlRemainingRaw !== null && Number.isFinite(Number(rlRemainingRaw))
          ? Number(rlRemainingRaw)
          : undefined;
      const rateLimitLimit =
        rlLimitRaw !== null && Number.isFinite(Number(rlLimitRaw))
          ? Number(rlLimitRaw)
          : undefined;

      const reader = res.body?.getReader();
      if (!reader) {
        throw new ApiClientError({
          message: 'Unable to read audio synthesis progress stream.',
          retryable: true,
        });
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let finalPayload: SpeechSynthesisResponse | null = null;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const dataLine = frame
            .split('\n')
            .find((l) => l.startsWith('data: '))
            ?.slice(6)
            .trim();
          if (!dataLine) continue;

          const evt = JSON.parse(dataLine) as {
            type?: string;
            currentChunk?: number;
            totalChunks?: number;
            status?: string | number;
            payload?: SpeechSynthesisResponse;
            error?: Record<string, unknown>;
          };

          if (evt.type === 'progress' && onProgress) {
            onProgress({
              currentChunk: evt.currentChunk ?? 1,
              totalChunks: evt.totalChunks ?? 1,
              status: typeof evt.status === 'string' ? evt.status : 'Synthesizing speech...',
            });
          } else if (evt.type === 'error') {
            const errObj = evt.error || {};
            const httpStatus = typeof evt.status === 'number' ? evt.status : 500;
            throw new ApiClientError({
              message:
                typeof errObj.error === 'string'
                  ? errObj.error
                  : 'AI Speaker could not generate audio.',
              status: httpStatus,
              code: typeof errObj.code === 'string' ? errObj.code : 'AI_ERROR',
              retryable:
                typeof errObj.retryable === 'boolean' ? errObj.retryable : httpStatus >= 500 || httpStatus === 429,
              retryAfterSeconds:
                typeof errObj.retryAfterSeconds === 'number' ? errObj.retryAfterSeconds : undefined,
              model: typeof errObj.model === 'string' ? errObj.model : undefined,
              suggestion: typeof errObj.suggestion === 'string' ? errObj.suggestion : undefined,
              isQuotaError: Boolean(errObj.isQuotaError) || httpStatus === 429,
            });
          } else if (evt.type === 'complete' && evt.payload) {
            finalPayload = evt.payload;
          }
        }
      }

      if (!finalPayload) {
        throw new ApiClientError({
          message: 'Audio synthesis stream ended before returning audio data. Please click Retry.',
          status: 502,
          code: 'AI_ERROR',
          retryable: true,
        });
      }

      if (rateLimitRemaining !== undefined || rateLimitLimit !== undefined) {
        finalPayload._meta = {
          ...(finalPayload._meta || {}),
          ...(rateLimitRemaining !== undefined ? { rateLimitRemaining } : {}),
          ...(rateLimitLimit !== undefined ? { rateLimitLimit } : {}),
        };
      }

      return finalPayload;
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ApiClientError({
          message: 'Audio generation timed out. Please try a shorter passage or click Retry.',
          status: 504,
          code: 'TIMEOUT',
          retryable: true,
          retryAfterSeconds: 5,
        });
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
    }
  });
}

export async function checkVideoUrlApi(url: string): Promise<VideoUrlCheckResult> {
  const res = await fetch('/api/video/check-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return parseApiResponse<VideoUrlCheckResult>(res);
}

async function readVideoDubSseStream(
  res: Response,
  onProgress?: (event: VideoDubProgressEvent) => void
): Promise<VideoDubResult> {
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    return await parseApiResponse<VideoDubResult>(res);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new ApiClientError({
      message: 'Unable to read video processing progress stream.',
      retryable: true,
    });
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let finalPayload: VideoDubResult | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const frames = buffer.split('\n\n');
    buffer = frames.pop() || '';

    for (const frame of frames) {
      const dataLine = frame
        .split('\n')
        .find((l) => l.startsWith('data: '))
        ?.slice(6)
        .trim();
      if (!dataLine) continue;

      const evt = JSON.parse(dataLine) as {
        type?: string;
        stage?: VideoDubProgressEvent['stage'];
        stepNumber?: number;
        totalSteps?: number;
        percent?: number;
        message?: string;
        detail?: string;
        status?: number;
        payload?: VideoDubResult;
        error?: Record<string, unknown>;
      };

      if (evt.type === 'progress' && onProgress) {
        onProgress({
          stage: evt.stage || 'extracting',
          stepNumber: evt.stepNumber ?? 1,
          totalSteps: evt.totalSteps ?? 4,
          percent: evt.percent ?? 10,
          message: evt.message || 'Processing video...',
          detail: evt.detail,
        });
      } else if (evt.type === 'error') {
        const errObj = evt.error || {};
        const httpStatus = typeof evt.status === 'number' ? evt.status : 500;
        throw new ApiClientError({
          message:
            typeof errObj.error === 'string'
              ? errObj.error
              : 'Video language processing could not complete.',
          status: httpStatus,
          code: typeof errObj.code === 'string' ? errObj.code : 'AI_ERROR',
          retryable:
            typeof errObj.retryable === 'boolean'
              ? errObj.retryable
              : httpStatus >= 500 || httpStatus === 429,
          retryAfterSeconds:
            typeof errObj.retryAfterSeconds === 'number' ? errObj.retryAfterSeconds : undefined,
          model: typeof errObj.model === 'string' ? errObj.model : undefined,
          suggestion: typeof errObj.suggestion === 'string' ? errObj.suggestion : undefined,
          isQuotaError: Boolean(errObj.isQuotaError) || httpStatus === 429,
        });
      } else if (evt.type === 'complete' && evt.payload) {
        finalPayload = evt.payload;
      }
    }
  }

  if (!finalPayload) {
    throw new ApiClientError({
      message: 'Video processing stream ended unexpectedly. Please click Retry.',
      status: 502,
      code: 'AI_ERROR',
      retryable: true,
    });
  }

  return finalPayload;
}

/**
 * Dedicated client handler for YouTube URLs & direct playable video URLs.
 * Sends JSON strictly to /api/video/process-url (NEVER to a file-upload endpoint).
 */
export async function processVideoUrl(
  payload: {
    url: string;
    sourceLanguage?: string;
    targetLanguage: string;
    translationQuality?: 'fast' | 'high';
    voiceMode?: 'auto-multi' | 'single';
    preferredVoice?: string;
    ttsModel?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
    bypassCache?: boolean;
  },
  onProgress?: (event: VideoDubProgressEvent) => void,
  signal?: AbortSignal
): Promise<VideoDubResult> {
  const dedupKey = `video-url:${payload.url.trim()}:${payload.sourceLanguage || 'auto'}:${payload.targetLanguage}:${payload.translationQuality || 'fast'}:${payload.voiceMode || 'auto-multi'}:${payload.preferredVoice || 'Kore'}:${payload.ttsModel || 'default'}:${Boolean(payload.bypassCache)}`;

  const run = async () => {
    const controller = new AbortController();
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 360_000);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        window.clearTimeout(timeoutId);
        throw new ApiClientError({ message: 'Request cancelled.', status: 499, code: 'CANCELLED', retryable: false });
      }
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const res = await fetch('/api/video/process-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: payload.url.trim(),
          sourceLanguage: payload.sourceLanguage || 'auto',
          targetLanguage: payload.targetLanguage,
          translationQuality: payload.translationQuality || 'fast',
          voiceMode: payload.voiceMode || 'auto-multi',
          preferredVoice: payload.preferredVoice || 'Kore',
          ttsModel: payload.ttsModel,
          bypassCache: Boolean(payload.bypassCache),
          streamProgress: Boolean(onProgress),
        }),
        signal: controller.signal,
      });

      return await readVideoDubSseStream(res, onProgress);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (signal?.aborted && !timedOut) {
          throw new ApiClientError({ message: 'Request cancelled.', status: 499, code: 'CANCELLED', retryable: false });
        }
        throw new ApiClientError({
          message: 'Video URL analysis timed out. Please try again or use a shorter video.',
          status: 504,
          code: 'TIMEOUT',
          retryable: true,
          retryAfterSeconds: 5,
        });
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  };

  return signal ? run() : dedupFetch(dedupKey, run);
}

/**
 * Dedicated client handler for authorised uploaded video files ONLY.
 * Sends multipart FormData strictly to /api/video/process-upload.
 */
export async function processUploadedVideo(
  payload: {
    file: File;
    sourceLanguage?: string;
    targetLanguage: string;
    translationQuality?: 'fast' | 'high';
    voiceMode?: 'auto-multi' | 'single';
    preferredVoice?: string;
    ttsModel?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
    bypassCache?: boolean;
    progressiveMode?: boolean;
  },
  onProgress?: (event: VideoDubProgressEvent) => void
): Promise<VideoDubResult> {
  const useProgressive = payload.progressiveMode !== false;
  const dedupKey = `video-upload:${payload.file.name}:${payload.file.size}:${payload.file.lastModified}:${payload.sourceLanguage || 'auto'}:${payload.targetLanguage}:${payload.translationQuality || 'fast'}:${payload.voiceMode || 'auto-multi'}:${payload.preferredVoice || 'Kore'}:${payload.ttsModel || 'default'}:${useProgressive}:${Boolean(payload.bypassCache)}`;

  return dedupFetch(dedupKey, async () => {
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 900_000);

    try {
      const form = new FormData();
      form.append('video', payload.file);
      form.append('targetLanguage', payload.targetLanguage);
      form.append('sourceLanguage', payload.sourceLanguage || 'auto');
      form.append('translationQuality', payload.translationQuality || 'fast');
      form.append('voiceMode', payload.voiceMode || 'auto-multi');
      form.append('preferredVoice', payload.preferredVoice || 'Kore');
      if (payload.ttsModel) form.append('ttsModel', payload.ttsModel);
      if (payload.bypassCache) form.append('bypassCache', 'true');
      if (useProgressive) form.append('progressiveMode', 'true');
      if (onProgress) form.append('streamProgress', 'true');

      const res = await fetch('/api/video/process-upload', {
        method: 'POST',
        body: form,
        signal: controller.signal,
      });

      return await readVideoDubSseStream(res, onProgress);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new ApiClientError({
          message:
            'Uploaded video audio conversion timed out. Please try a shorter video clip or click Retry.',
          status: 504,
          code: 'TIMEOUT',
          retryable: true,
          retryAfterSeconds: 5,
        });
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
    }
  });
}

export async function synthesizeVideoSegmentApi(payload: {
  text: string;
  language: string;
  voiceName?: string;
  ttsModel?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
  bypassCache?: boolean;
}): Promise<{
  audioBase64: string;
  mimeType: string;
  durationSeconds: number;
  modelUsed: string;
  cached?: boolean;
}> {
  const key = `yt-seg:${payload.language}:${payload.voiceName || 'Kore'}:${payload.ttsModel || 'default'}:${payload.text.trim()}:${Boolean(payload.bypassCache)}`;
  return dedupFetch(key, async () => {
    const res = await fetchWithTimeout(
      '/api/video/synthesize-segment',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      45_000,
      'Translated audio segment synthesis timed out.'
    );
    return parseApiResponse(res);
  });
}

export interface TimelineDubWindowResponse {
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
  cached?: boolean;
}

export interface TtsProviderStatusResponse {
  geminiAvailable: boolean;
  geminiModels: Array<{
    model: string;
    inCooldown: boolean;
    cooldownRemainingSeconds: number;
  }>;
  alternativeProvidersConfigured: string[];
  browserSpeechSupported: boolean;
  anyServerProviderAvailable: boolean;
}

export async function getTtsStatusApi(): Promise<TtsProviderStatusResponse | null> {
  try {
    const res = await fetchWithTimeout(
      '/api/video/tts-status',
      { method: 'GET' },
      5_000,
      'TTS status check timed out.'
    );
    if (!res.ok) return null;
    return (await res.json()) as TtsProviderStatusResponse;
  } catch {
    return null;
  }
}

export async function synthesizeVideoTimelineWindowApi(
  payload: {
    segments: Array<{
      id: number;
      startSec: number;
      endSec: number;
      speakerId?: string;
      voiceName?: string;
      translatedText: string;
    }>;
    language: string;
    voiceMode?: 'auto-multi' | 'single';
    preferredVoice?: string;
    ttsModel?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
    windowStartSec: number;
    windowEndSec: number;
    videoDurationSeconds: number;
    bypassCache?: boolean;
  },
  signal?: AbortSignal
): Promise<TimelineDubWindowResponse> {
  const owned = payload.segments.filter(
    (s) => s.startSec >= payload.windowStartSec && s.startSec <= payload.windowEndSec + 0.5
  );
  const contentSample = owned.map((s) => `${s.id}:${s.translatedText.slice(0, 24)}:${s.translatedText.length}`).join('|');
  const key = `yt-win:${payload.language}:${payload.voiceMode || 'auto-multi'}:${payload.preferredVoice || 'Kore'}:${payload.ttsModel || 'default'}:${payload.windowStartSec}:${payload.windowEndSec}:${contentSample}:${Boolean(payload.bypassCache)}`;
  const run = async () => {
    const res = await fetchWithTimeout(
      '/api/video/synthesize-timeline',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      60_000,
      'Synchronized dubbing track synthesis timed out. Click Retry to try again.',
      signal
    );
    return parseApiResponse<TimelineDubWindowResponse>(res);
  };
  return signal ? run() : dedupFetch(key, run);
}


