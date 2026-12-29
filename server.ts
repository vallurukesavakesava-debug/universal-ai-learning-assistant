import 'dotenv/config';
import express, { type Response } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import {
  ALLOWED_TTS_MODELS,
  GeminiApiError,
  classifyGeminiError,
  generateWithRetry,
  getModelConfig,
  isApiKeyConfigured,
  prepareOptimizedSourceText,
  sanitizeMediaInline,
  Type,
  safeParseJson,
} from './server/gemini.ts';
import { getCacheStats, hashText, makeCacheKey, withCacheAndDedup } from './server/cache.ts';
import {
  MAX_FILE_BYTES,
  processUploadedFile,
  processUrlInput,
  detectLanguageLocally,
  countWords,
  truncateSafely,
} from './server/extractors.ts';
import {
  ALLOWED_TTS_VOICES,
  cleanTextForSpeech,
  getTtsProviderStatus,
  synthesizeGeminiTts,
  synthesizeSingleSegmentAudio,
  type TtsProgressEvent,
} from './server/tts.ts';
import {
  ALLOWED_VIDEO_EXTENSIONS,
  MAX_VIDEO_UPLOAD_BYTES,
  processUploadedVideo,
  processVideoUrl,
  synthesizeYouTubeDubTimelineWindow,
  validateVideoUrlForDubbing,
  type TimelineDubInputSegment,
  type VideoDubProgressEvent,
} from './server/videoDubbing.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;
const RATE_LIMIT_WINDOW_MIN = 15;
const RATE_LIMIT_MAX = 180;

app.set('trust proxy', 1);
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Rate limiting on AI and ingest endpoints
const apiLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MIN * 60 * 1000,
  max: RATE_LIMIT_MAX,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({
      error: `Local server request limit reached (${RATE_LIMIT_MAX} requests per ${RATE_LIMIT_WINDOW_MIN} minutes). Please wait briefly and try again.`,
      code: 'RATE_LIMIT_429',
      retryable: true,
      retryAfterSeconds: 30,
      isQuotaError: true,
      suggestion: 'Wait briefly before submitting additional requests.',
    });
  },
});

app.use('/api/', apiLimiter);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: 1,
  },
});

const videoUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, os.tmpdir());
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ALLOWED_VIDEO_EXTENSIONS.has(ext) ? ext : '.mp4';
      cb(null, `uala-video-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${safeExt}`);
    },
  }),
  limits: {
    fileSize: MAX_VIDEO_UPLOAD_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ALLOWED_VIDEO_EXTENSIONS.has(ext) || mime.startsWith('video/')) {
      cb(null, true);
    } else {
      cb(
        new Error(
          'Unsupported uploaded file format. Please upload an MP4, MOV, WebM, MKV, M4V, or AVI video file.'
        )
      );
    }
  },
});

function sendErrorResponse(res: Response, err: unknown, fallbackStatus = 500) {
  if (err instanceof GeminiApiError) {
    return res.status(err.httpStatus).json(err.toResponsePayload());
  }
  const msg = err instanceof Error ? err.message : 'An unexpected error occurred.';
  return res.status(fallbackStatus).json({
    error: msg,
    code: fallbackStatus === 400 ? 'BAD_REQUEST' : 'AI_ERROR',
    retryable: fallbackStatus >= 500,
    isQuotaError: false,
  });
}

// Helper to build multimodal contents when a valid non-empty mediaInline is supplied
function buildSourceParts(
  sourceText: string,
  instruction: string,
  mediaInline?: { mimeType: string; data: string }
) {
  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  const cleanMedia = sanitizeMediaInline(mediaInline);
  if (cleanMedia) {
    parts.push({ inlineData: cleanMedia });
  }
  const clipped = String(sourceText || '').slice(0, 28_000);
  parts.push({
    text: `${instruction}\n\n=== SOURCE MATERIAL ===\n${clipped}`,
  });
  return { parts };
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => String(item ?? '').trim()).filter(Boolean)
    : [];
}

function asObjectArray<T extends Record<string, unknown>>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value.filter((item) => item && typeof item === 'object') as T[])
    : [];
}

// Health & non-sensitive backend configuration status
app.get('/api/health', (_req, res) => {
  const models = getModelConfig();
  res.json({
    ok: true,
    service: 'Universal AI Learning Assistant',
    apiKeyConfigured: isApiKeyConfigured(),
    models,
    cache: getCacheStats(),
  });
});

// 1. Ingest uploaded file (DOCX, PPTX, TXT use 0 Gemini calls; PDF/Image/Audio use single cached call)
app.post('/api/ingest/file', (req, res) => {
  upload.single('file')(req, res, async (uploadErr: unknown) => {
    if (uploadErr) {
      const msg =
        uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE'
          ? 'File exceeds the 18 MB maximum upload limit. Please compress or split your file.'
          : uploadErr instanceof Error
            ? uploadErr.message
            : 'File upload failed.';
      return res.status(400).json({ error: msg, code: 'FILE_LIMIT', retryable: false });
    }
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a file to upload.', code: 'BAD_REQUEST', retryable: false });
    }
    try {
      const ingested = await processUploadedFile(req.file);
      return res.json(ingested);
    } catch (err: unknown) {
      return sendErrorResponse(res, err, 400);
    }
  });
});

// 2. Ingest URL (YouTube, Video URL, Website)
app.post('/api/ingest/url', async (req, res) => {
  try {
    const { url, sourceType, bypassCache = false } = req.body as {
      url?: string;
      sourceType?: 'youtube' | 'video_url' | 'website';
      bypassCache?: boolean;
    };
    if (!url || typeof url !== 'string' || !url.trim()) {
      return res.status(400).json({ error: 'Please provide a valid URL.', code: 'BAD_REQUEST', retryable: false });
    }
    const validType =
      sourceType === 'youtube' || sourceType === 'video_url' || sourceType === 'website'
        ? sourceType
        : 'website';
    const ingested = await processUrlInput(url, validType, Boolean(bypassCache));
    return res.json(ingested);
  } catch (err: unknown) {
    return sendErrorResponse(res, err, 400);
  }
});

// 3. Ingest direct text, transcript, or topic — ZERO Gemini API calls!
app.post('/api/ingest/text', async (req, res) => {
  try {
    const { text, title, mode } = req.body as {
      text?: string;
      title?: string;
      mode?: 'text' | 'topic';
    };
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({
        error: 'Please enter some text, a transcript, a paragraph, or a learning topic.',
        code: 'BAD_REQUEST',
        retryable: false,
      });
    }
    const { text: cleanText, truncated } = truncateSafely(text.trim());
    const detectedLanguage = detectLanguageLocally(cleanText);
    const derivedTitle =
      (title && title.trim()) ||
      cleanText.split('\n')[0].slice(0, 80).trim() ||
      'Study Material';

    return res.json({
      sourceType: mode === 'topic' ? 'topic' : 'text',
      title: derivedTitle,
      sourceLabel: mode === 'topic' ? `Topic: ${derivedTitle}` : 'Pasted Text / Transcript',
      detectedLanguage,
      text: cleanText,
      wordCount: countWords(cleanText),
      truncated,
      extractedVisuals: [],
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, err, 500);
  }
});

// 4. AI Text Summary Generator + Smart Content Highlighting + Optional Visual Diagram
app.post('/api/ai/summarize', async (req, res) => {
  try {
    const {
      sourceText,
      sourceType,
      title,
      language = 'English',
      format = 'detailed',
      level = 'intermediate',
      includeDiagram = false,
      bypassCache = false,
      mediaInline,
    } = req.body as {
      sourceText?: string;
      sourceType?: string;
      title?: string;
      language?: string;
      format?: string;
      level?: 'simple' | 'intermediate' | 'advanced';
      includeDiagram?: boolean;
      bypassCache?: boolean;
      mediaInline?: { mimeType: string; data: string };
    };

    const startedAt = Date.now();
    const safeMedia = sanitizeMediaInline(mediaInline);

    if (!sourceText || typeof sourceText !== 'string' || !sourceText.trim()) {
      return res.status(400).json({ error: 'No source content provided to summarize.', code: 'BAD_REQUEST', retryable: false });
    }

    const cacheKey = makeCacheKey('summarize-v2', {
      sourceHash: hashText(sourceText),
      sourceType,
      language,
      format,
      level,
      includeDiagram,
      hasMedia: Boolean(safeMedia),
    });

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        const { preparedText, chunked, chunkCount } = await prepareOptimizedSourceText(
          sourceText,
          `${format} summary`
        );

        const formatInstructions: Record<string, string> = {
          short: 'Produce a crisp, high-impact short summary (120–180 words) capturing the core essence.',
          medium: 'Produce a balanced medium summary (280–420 words) with clear sections and takeaways.',
          detailed: 'Produce a thorough, comprehensive detailed summary covering every major argument, mechanism, example, and nuance.',
          paragraph: 'Produce cohesive, flowing well-structured paragraphs without bullet lists.',
          bullet: 'Produce a clean, scannable hierarchical bullet-point summary.',
          'topic-wise': 'Organize the entire summary into clearly titled Topic-wise sections covering each distinct theme.',
          'chapter-wise': 'Organize the summary into sequential Chapter-wise / Part-wise sections with progression.',
          'important-points': 'Extract and clearly explain the single most important points, facts, and takeaways.',
          'key-concepts': 'Break down every core concept with clear definitions, mental models, and how concepts connect.',
          conclusion: 'Synthesize the overarching thesis, main evidence, implications, and a strong final conclusion.',
        };

        const levelInstructions: Record<string, string> = {
          simple: 'Explain in warm, simple, everyday language suitable for beginners or school students. Define every technical term.',
          intermediate: 'Explain clearly at a college/professional level with accurate terminology and practical context.',
          advanced: 'Explain with deep academic/expert rigor, analytical precision, and technical depth.',
        };

        const isLightFormat =
          !includeDiagram &&
          !safeMedia &&
          (
            ['short', 'medium', 'bullet', 'paragraph', 'important-points', 'conclusion', 'key-concepts'].includes(format) ||
            (format === 'topic-wise' && sourceText.length < 10_000)
          );

        const prompt = `You are the Universal AI Learning Assistant.
Output Language: ${language} (Write ALL titles, summaries, headings, highlights, captions, and diagram labels strictly in ${language}, preserving original meaning accurately.)
Source Title: ${title || 'Study Material'} (${sourceType || 'text'})
Requested Format: ${formatInstructions[format] || formatInstructions.detailed}
Explanation Level: ${levelInstructions[level] || levelInstructions.intermediate}

Return a single JSON object matching the schema:
1. "title": Clear translated/adapted title in ${language}.
2. "detectedLanguage": Original source language.
3. "summaryMarkdown": Rich, well-structured Markdown summary in ${language}.
4. "highlights": Categorized concise arrays (leave empty if none exist — never fabricate dates or formulas).
5. "visualExplanations": 1–3 key visual concepts found in the source.
${
  includeDiagram
    ? `6. "diagramSvg": Clean standalone inline <svg viewBox="0 0 760 400" xmlns="http://www.w3.org/2000/svg"> diagram specifically illustrating this source's core concept (white/slate-50 bg, cobalt #1d4ed8, sky #0284c7, slate #0f172a, non-overlapping labels, no scripts). Also set "diagramTitle" and "diagramCaption".`
    : `6. "diagramSvg": "", "diagramTitle": "", "diagramCaption": "".`
}`;

        const { response, modelUsed } = await generateWithRetry(
          {
            contents: buildSourceParts(preparedText, prompt, safeMedia),
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  detectedLanguage: { type: Type.STRING },
                  summaryMarkdown: { type: Type.STRING },
                  highlights: {
                    type: Type.OBJECT,
                    properties: {
                      definitions: {
                        type: Type.ARRAY,
                        items: {
                          type: Type.OBJECT,
                          properties: {
                            term: { type: Type.STRING },
                            meaning: { type: Type.STRING },
                          },
                          required: ['term', 'meaning'],
                        },
                      },
                      mainTopics: { type: Type.ARRAY, items: { type: Type.STRING } },
                      keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                      formulas: { type: Type.ARRAY, items: { type: Type.STRING } },
                      datesAndNumbers: { type: Type.ARRAY, items: { type: Type.STRING } },
                      technicalTerms: { type: Type.ARRAY, items: { type: Type.STRING } },
                      importantExamples: { type: Type.ARRAY, items: { type: Type.STRING } },
                      examFocusedPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                      conclusions: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: [
                      'definitions',
                      'mainTopics',
                      'keyPoints',
                      'formulas',
                      'datesAndNumbers',
                      'technicalTerms',
                      'importantExamples',
                      'examFocusedPoints',
                      'conclusions',
                    ],
                  },
                  visualExplanations: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        subject: { type: Type.STRING },
                        location: { type: Type.STRING },
                        highlightedElements: { type: Type.ARRAY, items: { type: Type.STRING } },
                        caption: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: ['subject', 'location', 'highlightedElements', 'caption', 'explanation'],
                    },
                  },
                  diagramTitle: { type: Type.STRING },
                  diagramCaption: { type: Type.STRING },
                  diagramSvg: { type: Type.STRING },
                },
                required: [
                  'title',
                  'detectedLanguage',
                  'summaryMarkdown',
                  'highlights',
                  'visualExplanations',
                  'diagramTitle',
                  'diagramCaption',
                  'diagramSvg',
                ],
              },
            },
          },
          {
            tier: isLightFormat ? 'lite' : 'primary',
            allowSupportedFallback: true,
          }
        );

        const parsed = safeParseJson<Record<string, unknown> | null>(response.text, null);
        if (!parsed || typeof parsed.summaryMarkdown !== 'string' || !parsed.summaryMarkdown.trim()) {
          throw new GeminiApiError({
            message: 'The AI returned an incomplete summary response. Please click Retry.',
            httpStatus: 502,
            code: 'AI_ERROR',
            retryable: true,
            model: modelUsed,
          });
        }
        const rawHighlights = (parsed.highlights && typeof parsed.highlights === 'object'
          ? parsed.highlights
          : {}) as Record<string, unknown>;
        const normalizedHighlights = {
          definitions: asObjectArray<{ term: string; meaning: string }>(rawHighlights.definitions),
          mainTopics: asStringArray(rawHighlights.mainTopics),
          keyPoints: asStringArray(rawHighlights.keyPoints),
          formulas: asStringArray(rawHighlights.formulas),
          datesAndNumbers: asStringArray(rawHighlights.datesAndNumbers),
          technicalTerms: asStringArray(rawHighlights.technicalTerms),
          importantExamples: asStringArray(rawHighlights.importantExamples),
          examFocusedPoints: asStringArray(rawHighlights.examFocusedPoints),
          conclusions: asStringArray(rawHighlights.conclusions),
        };
        return {
          ...parsed,
          highlights: normalizedHighlights,
          visualExplanations: asObjectArray(parsed.visualExplanations),
          _meta: { modelUsed, chunked, chunkCount },
        };
      }
    );

    return res.json({
      ...value,
      _meta: {
        ...(value._meta as Record<string, unknown>),
        cached,
        elapsedMs: Date.now() - startedAt,
      },
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 5. Dedicated Visual Explanations & Educational Diagram Generator (cached)
app.post('/api/ai/visuals', async (req, res) => {
  try {
    const {
      sourceText = '',
      title,
      language = 'English',
      bypassCache = false,
      mediaInline,
    } = req.body as {
      sourceText?: string;
      title?: string;
      language?: string;
      bypassCache?: boolean;
      mediaInline?: { mimeType: string; data: string };
    };
    const startedAt = Date.now();
    const safeMedia = sanitizeMediaInline(mediaInline);
    if (!sourceText.trim() && !safeMedia) {
      return res.status(400).json({
        error: 'Please load content or upload an image/document first.',
        code: 'BAD_REQUEST',
        retryable: false,
      });
    }

    const cacheKey = makeCacheKey('visuals-v2', {
      sourceHash: hashText(sourceText),
      title,
      language,
      hasMedia: Boolean(safeMedia),
    });

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        const { preparedText } = await prepareOptimizedSourceText(sourceText, 'visual concept diagram');
        const prompt = `Analyze the visual and conceptual content of "${title || 'Study Material'}" in ${language}.
1. Identify 1–4 main visual subjects, key objects, diagrams, charts, or scene concepts (with timestamps or page/slide numbers if applicable). Avoid irrelevant or duplicate entries.
2. Generate a crisp standalone educational SVG diagram (<svg viewBox="0 0 800 440" xmlns="http://www.w3.org/2000/svg">) illustrating the EXACT primary concept flow of "${title || 'this topic'}" cleanly with cobalt blue (#1d4ed8), slate (#0f172a), soft blue fills (#eff6ff), and non-overlapping text labels in ${language}. No scripts or external links.
Return JSON only.`;

        const { response, modelUsed } = await generateWithRetry(
          {
            contents: buildSourceParts(preparedText, prompt, safeMedia),
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  visualExplanations: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        subject: { type: Type.STRING },
                        location: { type: Type.STRING },
                        highlightedElements: { type: Type.ARRAY, items: { type: Type.STRING } },
                        caption: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: ['subject', 'location', 'highlightedElements', 'caption', 'explanation'],
                    },
                  },
                  diagramTitle: { type: Type.STRING },
                  diagramCaption: { type: Type.STRING },
                  diagramSvg: { type: Type.STRING },
                },
                required: ['visualExplanations', 'diagramTitle', 'diagramCaption', 'diagramSvg'],
              },
            },
          },
          { tier: 'primary', allowSupportedFallback: true }
        );

        const parsed = safeParseJson<Record<string, unknown> | null>(response.text, null);
        if (!parsed) {
          throw new GeminiApiError({
            message: 'Could not generate visual analysis. Please click Retry.',
            httpStatus: 502,
            code: 'AI_ERROR',
            retryable: true,
            model: modelUsed,
          });
        }
        return { ...parsed, _meta: { modelUsed } };
      }
    );

    return res.json({
      ...value,
      _meta: {
        ...(value._meta as Record<string, unknown>),
        cached,
        elapsedMs: Date.now() - startedAt,
      },
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 6. AI Assignment Generator (cached + chunked reference context + hybrid fallback)
app.post('/api/ai/assignment', async (req, res) => {
  try {
    const {
      topic,
      subject,
      educationLevel,
      language = 'English',
      pages = 3,
      wordCount = 900,
      assignmentType = 'Academic Essay & Analysis',
      referenceContext = '',
      bypassCache = false,
    } = req.body as {
      topic?: string;
      subject?: string;
      educationLevel?: string;
      language?: string;
      pages?: number;
      wordCount?: number;
      assignmentType?: string;
      referenceContext?: string;
      bypassCache?: boolean;
    };

    const startedAt = Date.now();
    const cleanTopic = typeof topic === 'string' ? topic.trim() : '';
    if (!cleanTopic) {
      return res.status(400).json({ error: 'Please enter an assignment topic.', code: 'BAD_REQUEST', retryable: false });
    }

    const cacheKey = makeCacheKey('assignment-v2', {
      topic: cleanTopic.toLowerCase(),
      subject,
      educationLevel,
      language,
      pages,
      wordCount,
      assignmentType,
      refHash: referenceContext ? hashText(referenceContext) : '',
    });

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        let preparedRef = '';
        if (referenceContext && referenceContext.trim()) {
          const opt = await prepareOptimizedSourceText(referenceContext, 'assignment reference');
          preparedRef = opt.preparedText.slice(0, 18_000);
        }

        const isNlpDeepLearning = /\b(rnn|cnn|lstm|gru|transformer|nlp|natural language processing|neural network)\b/i.test(
          `${cleanTopic} ${subject || ''}`
        );

        const prompt = `You are an expert academic tutor creating a complete, thorough, exam-ready assignment draft.
Topic: ${cleanTopic}
Subject: ${subject || 'General Studies'}
Education Level: ${educationLevel || 'Undergraduate'}
Assignment Type: ${assignmentType}
Target Length: approximately ${Math.min(Math.max(Number(pages) || 3, 1), 20)} pages (~${Math.min(Math.max(Number(wordCount) || 900, 200), 6000)} words)
Required Language: ${language} (Write ALL sections cleanly in ${language}.)
${preparedRef ? `Additional Reference Material Provided by Student:\n${preparedRef}` : ''}

Required content depth & accuracy:
- Provide a clear "introduction", measurable "objectives", key "definitions" (term + concise meaning), thorough "detailedExplanation", structured "mainContentSections", concrete "examples", "advantages", "disadvantages", "realWorldApplications", and strong "conclusion".
- Include 4–6 "examQuestions" EACH WITH A COMPLETE, WELL-WRITTEN MODEL "answer".
- Include 3–5 "interviewQuestions" (where relevant to the topic/field) EACH WITH A CLEAR "answer".
${
  isNlpDeepLearning
    ? '- Because this topic involves NLP / Deep Learning (e.g., RNN, CNN, LSTM, Transformer), explicitly explain the exact layer-by-layer architecture, mathematical intuition/equations, sequential vs spatial processing differences (e.g. comparing RNN and CNN in NLP where relevant), vanishing gradient / receptive field tradeoffs, and real NLP tasks (sentiment analysis, text classification, machine translation, NER).'
    : ''
}
- Distinguish clearly between "suggestedReferences" (recommended textbooks, papers, and search topics for independent verification) and "verifiedSources" (ONLY sources explicitly present in the student's reference material, or [] if none — never invent fake verified URLs or fabricated DOIs).
- Include a clear "personalizationReminder" encouraging the student to review, verify facts, and personalize in their own words.
- CRITICAL DIAGRAM RULE: Generate a neat, accurate, standalone inline SVG diagram (<svg viewBox="0 0 820 400" xmlns="http://www.w3.org/2000/svg">) whose boxes, arrows, labels, and structure DIRECTLY depict "${cleanTopic}" specifically (for RNN show input tokens -> recurrent hidden state loop -> unrolled time steps h_t-1, h_t, h_t+1 -> output; for CNN show text/embedding matrix -> convolution filters/kernels -> activation/ReLU -> max pooling -> fully connected output; never output generic unrelated diagrams!). Use white/slate-50 background, cobalt blue (#1d4ed8), sky (#0284c7), slate (#0f172a), crisp spacing, zero overlapping text, no scripts or external links.

Return JSON matching the schema.`;

        const { response, modelUsed } = await generateWithRetry(
          {
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  subject: { type: Type.STRING },
                  educationLevel: { type: Type.STRING },
                  assignmentType: { type: Type.STRING },
                  introduction: { type: Type.STRING },
                  objectives: { type: Type.ARRAY, items: { type: Type.STRING } },
                  definitions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        term: { type: Type.STRING },
                        meaning: { type: Type.STRING },
                      },
                      required: ['term', 'meaning'],
                    },
                  },
                  detailedExplanation: { type: Type.STRING },
                  mainContentSections: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        heading: { type: Type.STRING },
                        body: { type: Type.STRING },
                      },
                      required: ['heading', 'body'],
                    },
                  },
                  examples: { type: Type.ARRAY, items: { type: Type.STRING } },
                  diagramTitle: { type: Type.STRING },
                  diagramCaption: { type: Type.STRING },
                  diagramSvg: { type: Type.STRING },
                  advantages: { type: Type.ARRAY, items: { type: Type.STRING } },
                  disadvantages: { type: Type.ARRAY, items: { type: Type.STRING } },
                  realWorldApplications: { type: Type.ARRAY, items: { type: Type.STRING } },
                  conclusion: { type: Type.STRING },
                  examQuestions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        answer: { type: Type.STRING },
                      },
                      required: ['question', 'answer'],
                    },
                  },
                  interviewQuestions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        question: { type: Type.STRING },
                        answer: { type: Type.STRING },
                      },
                      required: ['question', 'answer'],
                    },
                  },
                  verifiedSources: { type: Type.ARRAY, items: { type: Type.STRING } },
                  suggestedReferences: { type: Type.ARRAY, items: { type: Type.STRING } },
                  personalizationReminder: { type: Type.STRING },
                },
                required: [
                  'title',
                  'subject',
                  'educationLevel',
                  'assignmentType',
                  'introduction',
                  'objectives',
                  'definitions',
                  'detailedExplanation',
                  'mainContentSections',
                  'examples',
                  'diagramTitle',
                  'diagramCaption',
                  'diagramSvg',
                  'advantages',
                  'disadvantages',
                  'realWorldApplications',
                  'conclusion',
                  'examQuestions',
                  'interviewQuestions',
                  'verifiedSources',
                  'suggestedReferences',
                  'personalizationReminder',
                ],
              },
            },
          },
          { tier: 'primary', allowSupportedFallback: true, timeoutMs: 85_000 }
        );

        const parsed = safeParseJson<Record<string, unknown> | null>(response.text, null);
        if (!parsed || typeof parsed.title !== 'string' || !parsed.title.trim()) {
          throw new GeminiApiError({
            message: 'Assignment generation returned an unexpected format. Please click Retry.',
            httpStatus: 502,
            code: 'AI_ERROR',
            retryable: true,
            model: modelUsed,
          });
        }
        return {
          title: String(parsed.title || cleanTopic),
          subject: String(parsed.subject || subject || 'General Studies'),
          educationLevel: String(parsed.educationLevel || educationLevel || 'Undergraduate'),
          assignmentType: String(parsed.assignmentType || assignmentType),
          introduction: String(parsed.introduction || ''),
          objectives: asStringArray(parsed.objectives),
          definitions: asObjectArray<{ term: string; meaning: string }>(parsed.definitions),
          detailedExplanation: String(parsed.detailedExplanation || ''),
          mainContentSections: asObjectArray<{ heading: string; body: string }>(
            parsed.mainContentSections
          ),
          examples: asStringArray(parsed.examples),
          diagramTitle: String(parsed.diagramTitle || `${cleanTopic} Diagram`),
          diagramCaption: String(parsed.diagramCaption || ''),
          diagramSvg: typeof parsed.diagramSvg === 'string' ? parsed.diagramSvg : '',
          advantages: asStringArray(parsed.advantages),
          disadvantages: asStringArray(parsed.disadvantages),
          realWorldApplications: asStringArray(parsed.realWorldApplications),
          conclusion: String(parsed.conclusion || ''),
          examQuestions: asObjectArray<{ question: string; answer: string }>(parsed.examQuestions),
          interviewQuestions: asObjectArray<{ question: string; answer: string }>(
            parsed.interviewQuestions
          ),
          verifiedSources: asStringArray(parsed.verifiedSources),
          suggestedReferences: asStringArray(parsed.suggestedReferences),
          personalizationReminder:
            String(parsed.personalizationReminder || '').trim() ||
            'Always review, verify key facts against your textbook or instructor guidelines, and personalize this draft in your own words.',
          _meta: { modelUsed },
        };
      }
    );

    return res.json({
      ...value,
      _meta: {
        ...(value._meta as Record<string, unknown>),
        cached,
        elapsedMs: Date.now() - startedAt,
      },
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 7. Advanced AI Study Features (All 15 Tools + AI Teacher Mode) — Hybrid Routing + Cache + Chunking
const LITE_STUDY_TOOLS = new Set([
  'qa',
  'flashcards',
  'vocabulary',
  'grammar',
  'translate',
  'important-questions',
  'learning-planner',
]);

app.post('/api/ai/study-tool', async (req, res) => {
  try {
    const {
      tool,
      sourceText = '',
      language = 'English',
      extraInput = '',
      secondaryText = '',
      level = 'intermediate',
      bypassCache = false,
      mediaInline,
    } = req.body as {
      tool?: string;
      sourceText?: string;
      language?: string;
      extraInput?: string;
      secondaryText?: string;
      level?: string;
      bypassCache?: boolean;
      mediaInline?: { mimeType: string; data: string };
    };

    const startedAt = Date.now();
    const safeMedia = sanitizeMediaInline(mediaInline);

    if (!tool || typeof tool !== 'string') {
      return res.status(400).json({ error: 'Please select a study tool.', code: 'BAD_REQUEST', retryable: false });
    }

    const rawMaterial = String(sourceText || '').trim() || String(extraInput || '').trim();
    if (!rawMaterial && !safeMedia) {
      return res.status(400).json({
        error: 'Please load study material or enter text before running this study tool.',
        code: 'BAD_REQUEST',
        retryable: false,
      });
    }
    if (tool === 'topic-comparison' && !String(secondaryText || '').trim() && !String(extraInput || '').trim()) {
      return res.status(400).json({
        error: 'Please enter a second topic or concept to compare against.',
        code: 'BAD_REQUEST',
        retryable: false,
      });
    }

    const cacheKey = makeCacheKey('study-tool-v2', {
      tool,
      sourceHash: hashText(sourceText),
      extraHash: hashText(extraInput),
      secHash: hashText(secondaryText),
      language,
      level,
      hasMedia: Boolean(safeMedia),
    });

    const tier: 'lite' | 'primary' =
      !safeMedia && LITE_STUDY_TOOLS.has(tool) ? 'lite' : 'primary';

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        const { preparedText } =
          tool === 'topic-comparison' || tool === 'code-explainer' || tool === 'grammar'
            ? { preparedText: rawMaterial.slice(0, 26_000) }
            : await prepareOptimizedSourceText(rawMaterial, tool);

        if (tool === 'quiz') {
          const prompt = `Create a thorough study quiz in ${language} based on the source material (${level} level).
Include:
- 5 Multiple-Choice Questions (mcq) with 4 options each, exact correctAnswer string matching one option, and concise explanation
- 3 Fill-in-the-Blank questions (fill) with exact answer and explanation
- 3 True/False questions (tf) with options ["True", "False"], correctAnswer string, and explanation
Return JSON only.`;

          const { response, modelUsed } = await generateWithRetry(
            {
              contents: buildSourceParts(preparedText, prompt, safeMedia),
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    questions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          kind: { type: Type.STRING },
                          question: { type: Type.STRING },
                          options: { type: Type.ARRAY, items: { type: Type.STRING } },
                          correctAnswer: { type: Type.STRING },
                          explanation: { type: Type.STRING },
                        },
                        required: ['id', 'kind', 'question', 'options', 'correctAnswer', 'explanation'],
                      },
                    },
                  },
                  required: ['title', 'questions'],
                },
              },
            },
            { tier, allowSupportedFallback: true }
          );
          const parsedQuiz = safeParseJson<{ title?: string; questions?: Record<string, unknown>[] } | null>(
            response.text,
            null
          );
          if (!parsedQuiz || !Array.isArray(parsedQuiz.questions) || parsedQuiz.questions.length === 0) {
            throw new GeminiApiError({
              message: 'Quiz generation returned an incomplete response. Please click Retry.',
              httpStatus: 502,
              code: 'AI_ERROR',
              retryable: true,
              model: modelUsed,
            });
          }
          return {
            tool,
            structured: {
              title: String(parsedQuiz.title || 'Study Quiz'),
              questions: parsedQuiz.questions.map((q, idx) => ({
                id: String(q.id || `q${idx + 1}`),
                kind: q.kind === 'fill' || q.kind === 'tf' ? q.kind : 'mcq',
                question: String(q.question || ''),
                options: asStringArray(q.options),
                correctAnswer: String(q.correctAnswer || ''),
                explanation: String(q.explanation || ''),
              })),
            },
            _meta: { modelUsed },
          };
        }

        if (tool === 'flashcards') {
          const prompt = `Generate 10 high-retention study flashcards (front question/concept, back concise answer, memory hint, category) in ${language} from the material. Return JSON only.`;
          const { response, modelUsed } = await generateWithRetry(
            {
              contents: buildSourceParts(preparedText, prompt, safeMedia),
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    cards: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          category: { type: Type.STRING },
                          front: { type: Type.STRING },
                          back: { type: Type.STRING },
                          hint: { type: Type.STRING },
                        },
                        required: ['id', 'category', 'front', 'back', 'hint'],
                      },
                    },
                  },
                  required: ['title', 'cards'],
                },
              },
            },
            { tier, allowSupportedFallback: true }
          );
          const parsedCards = safeParseJson<{ title?: string; cards?: Record<string, unknown>[] } | null>(
            response.text,
            null
          );
          if (!parsedCards || !Array.isArray(parsedCards.cards) || parsedCards.cards.length === 0) {
            throw new GeminiApiError({
              message: 'Flashcards generation returned an incomplete response. Please click Retry.',
              httpStatus: 502,
              code: 'AI_ERROR',
              retryable: true,
              model: modelUsed,
            });
          }
          return {
            tool,
            structured: {
              title: String(parsedCards.title || 'Flashcards'),
              cards: parsedCards.cards.map((c, idx) => ({
                id: String(c.id || `c${idx + 1}`),
                category: String(c.category || 'Concept'),
                front: String(c.front || ''),
                back: String(c.back || ''),
                hint: String(c.hint || ''),
              })),
            },
            _meta: { modelUsed },
          };
        }

        if (tool === 'mindmap') {
          const prompt = `Create a structured visual Mind Map in ${language} from the content. Include a central root topic, 4 to 6 primary branches, and 2 to 4 concise child nodes under each branch, plus a one-line summary per branch. Return JSON only.`;
          const { response, modelUsed } = await generateWithRetry(
            {
              contents: buildSourceParts(preparedText, prompt, safeMedia),
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    centralTopic: { type: Type.STRING },
                    branches: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          label: { type: Type.STRING },
                          summary: { type: Type.STRING },
                          children: { type: Type.ARRAY, items: { type: Type.STRING } },
                        },
                        required: ['id', 'label', 'summary', 'children'],
                      },
                    },
                  },
                  required: ['centralTopic', 'branches'],
                },
              },
            },
            { tier, allowSupportedFallback: true }
          );
          const parsedMap = safeParseJson<{
            centralTopic?: string;
            branches?: Record<string, unknown>[];
          } | null>(response.text, null);
          if (!parsedMap || !Array.isArray(parsedMap.branches) || parsedMap.branches.length === 0) {
            throw new GeminiApiError({
              message: 'Mind map generation returned an incomplete response. Please click Retry.',
              httpStatus: 502,
              code: 'AI_ERROR',
              retryable: true,
              model: modelUsed,
            });
          }
          return {
            tool,
            structured: {
              centralTopic: String(parsedMap.centralTopic || 'Mind Map'),
              branches: parsedMap.branches.map((b, idx) => ({
                id: String(b.id || `b${idx + 1}`),
                label: String(b.label || ''),
                summary: String(b.summary || ''),
                children: asStringArray(b.children),
              })),
            },
            _meta: { modelUsed },
          };
        }

        if (tool === 'presentation') {
          const prompt = `Convert this content into a polished 7-to-9 slide presentation deck in ${language}. Each slide needs a punchy title, 3–5 concise bullet points, a visual suggestion, and clear presenter speaker notes. Return JSON only.`;
          const { response, modelUsed } = await generateWithRetry(
            {
              contents: buildSourceParts(preparedText, prompt, safeMedia),
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    deckTitle: { type: Type.STRING },
                    subtitle: { type: Type.STRING },
                    slides: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          slideNumber: { type: Type.INTEGER },
                          title: { type: Type.STRING },
                          bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                          speakerNotes: { type: Type.STRING },
                          visualIdea: { type: Type.STRING },
                        },
                        required: ['slideNumber', 'title', 'bullets', 'speakerNotes', 'visualIdea'],
                      },
                    },
                  },
                  required: ['deckTitle', 'subtitle', 'slides'],
                },
              },
            },
            { tier, allowSupportedFallback: true }
          );
          const parsedDeck = safeParseJson<{
            deckTitle?: string;
            subtitle?: string;
            slides?: Record<string, unknown>[];
          } | null>(response.text, null);
          if (!parsedDeck || !Array.isArray(parsedDeck.slides) || parsedDeck.slides.length === 0) {
            throw new GeminiApiError({
              message: 'Presentation generation returned an incomplete response. Please click Retry.',
              httpStatus: 502,
              code: 'AI_ERROR',
              retryable: true,
              model: modelUsed,
            });
          }
          return {
            tool,
            structured: {
              deckTitle: String(parsedDeck.deckTitle || 'Presentation'),
              subtitle: String(parsedDeck.subtitle || ''),
              slides: parsedDeck.slides.map((s, idx) => ({
                slideNumber: Number(s.slideNumber) || idx + 1,
                title: String(s.title || `Slide ${idx + 1}`),
                bullets: asStringArray(s.bullets),
                speakerNotes: String(s.speakerNotes || ''),
                visualIdea: String(s.visualIdea || ''),
              })),
            },
            _meta: { modelUsed },
          };
        }

        const toolPrompts: Record<string, string> = {
          qa: `Answer the learner's question accurately in ${language} grounded in the provided source material. Quote or reference relevant parts where helpful.\n\nQuestion: ${extraInput || 'What are the core takeaways of this material?'}`,
          notes: `Generate clean, deeply organized study notes in ${language} (${level} level). Include: Topic Overview, Structured Section Notes, Key Definitions, Formulas/Facts, Quick Revision Checklist, and Mnemonics where helpful.`,
          translate: `Translate the complete content accurately into ${language}, preserving every heading, nuance, technical term, and paragraph structure without losing original meaning.`,
          grammar: `Act as a precision editor in ${language}. Analyze the provided text, then return:\n1. **Corrected & Polished Version**\n2. **Key Grammar, Spelling & Clarity Fixes** (table showing Original -> Improved -> Reason)\n3. **Style & Tone Suggestions**`,
          'assignment-checker': `Act as a constructive academic reviewer in ${language}. Evaluate this student assignment for:\n1. **Spelling & Grammar Review**\n2. **Structure & Flow Assessment**\n3. **Missing Points & Conceptual Gaps**\n4. **Actionable Improvement Checklist**`,
          'code-explainer': `Explain the following programming code line by line in ${language} (${level} level). Include:\n1. **High-Level Purpose**\n2. **Line-by-Line Walkthrough**\n3. **Time/Space Complexity & Edge Cases**\n4. **Suggested Improvements or Best Practices**`,
          'important-questions': `Identify high-probability examination questions from this study material in ${language}. Organize into:\n- **Short-Answer Questions (2–3 Marks)** with crisp model answers\n- **Long-Answer / Analytical Questions (5–10 Marks)** with structured answer outlines\n- **Viva / Conceptual Rapid-Fire Questions**`,
          vocabulary: `Extract 10–15 difficult, domain-specific, or high-value vocabulary terms from the content and explain each in ${language} with:\n- Term & pronunciation guide\n- Simple clear meaning\n- Context in the material\n- 2 practical example sentences`,
          'learning-planner': `Create a realistic, structured Study Timetable & Learning Plan in ${language} tailored to the user's goal and schedule.\nGoal & Constraints: ${extraInput || 'Master the loaded material thoroughly in 7 days with 2 hours/day.'}\nInclude a clear Markdown day-by-day schedule table, daily milestones, active recall checkpoints, and revision strategy.`,
          'topic-comparison': `Create a thorough, objective side-by-side comparison in ${language} between Topic A and Topic B.\nInclude:\n1. **Executive Overview**\n2. **Side-by-Side Comparison Table** (Core Concept, Mechanism, Strengths, Limitations, Best Use Cases)\n3. **Key Similarities**\n4. **Critical Differences**\n5. **When to Choose Which**\n\nTOPIC A:\n${(sourceText || extraInput).slice(0, 14_000)}\n\nTOPIC B:\n${(secondaryText || 'Compare against standard alternative approach').slice(0, 14_000)}`,
          'teacher-mode': `Act as a patient, encouraging AI Teacher explaining this topic step by step in ${language} using simple, crystal-clear language and relatable analogies. Break the lesson into:\n- **Step 1: The Big Picture (Why it matters)**\n- **Step 2: Building Blocks (Core ideas made simple)**\n- **Step 3: How It Works Step by Step**\n- **Step 4: Real-World Analogy & Worked Example**\n- **Step 5: Quick Check-In Questions**`,
        };

        const chosenPrompt = toolPrompts[tool];
        if (!chosenPrompt) {
          throw new GeminiApiError({
            message: `Unknown study tool: ${tool}`,
            httpStatus: 400,
            code: 'INVALID_REQUEST',
            retryable: false,
          });
        }

        const contentPayload =
          tool === 'topic-comparison'
            ? chosenPrompt
            : buildSourceParts(preparedText || 'General learning request', chosenPrompt, safeMedia);

        const { response, modelUsed } = await generateWithRetry(
          { contents: contentPayload },
          { tier, allowSupportedFallback: true }
        );

        const markdown = (response.text || '').trim();
        if (!markdown) {
          throw new GeminiApiError({
            message: 'The AI returned an empty response for this study tool. Please click Retry.',
            httpStatus: 502,
            code: 'AI_ERROR',
            retryable: true,
            model: modelUsed,
          });
        }

        return {
          tool,
          markdown,
          _meta: { modelUsed },
        };
      }
    );

    return res.json({
      ...value,
      _meta: {
        ...(value._meta as Record<string, unknown>),
        cached,
        elapsedMs: Date.now() - startedAt,
      },
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 8. AI Chat With Documents (Multi-turn grounded Q&A using optimized lite model for fast turns)
app.post('/api/ai/chat', async (req, res) => {
  try {
    const {
      sourceText = '',
      title = 'Document',
      language = 'English',
      teacherMode = false,
      messages = [],
      mediaInline,
    } = req.body as {
      sourceText?: string;
      title?: string;
      language?: string;
      teacherMode?: boolean;
      messages?: { role: 'user' | 'model'; text: string }[];
      mediaInline?: { mimeType: string; data: string };
    };

    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Please enter a message to ask.', code: 'BAD_REQUEST', retryable: false });
    }

    const { preparedText } = await prepareOptimizedSourceText(sourceText, 'document Q&A');

    const systemInstruction = `You are the Universal AI Learning Assistant chatting with the learner about "${title}".
Respond strictly in ${language}.
${
  teacherMode
    ? 'AI Teacher Mode is ON: explain concepts step by step using simple language, analogies, and check-for-understanding prompts.'
    : 'Be clear, accurate, concise, and helpful.'
}
Base your answers primarily on the provided document/source material. If the user asks something outside the document, clearly note that and still help accurately.`;

    const contents: Array<{
      role: 'user' | 'model';
      parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>;
    }> = [];

    const safeMedia = sanitizeMediaInline(mediaInline);
    const firstParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (safeMedia) {
      firstParts.push({ inlineData: safeMedia });
    }
    firstParts.push({
      text: `Reference Study Material ("${title}"):\n${preparedText.slice(0, 24_000)}\n\nUser Question: ${messages[0].text}`,
    });
    contents.push({ role: 'user', parts: firstParts });

    // Keep last 12 turns to prevent unbounded context growth
    const recentFollowUps = messages.slice(1).slice(-12);
    for (const m of recentFollowUps) {
      contents.push({
        role: m.role === 'model' ? 'model' : 'user',
        parts: [{ text: String(m.text || '').slice(0, 4000) }],
      });
    }

    const { response, modelUsed } = await generateWithRetry(
      {
        contents,
        config: { systemInstruction },
      },
      { tier: safeMedia ? 'primary' : 'lite', allowSupportedFallback: true }
    );

    return res.json({ reply: response.text || '', _meta: { modelUsed } });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 8b. Dedicated Isolated AI Learning Assistant (independent from Document Chat & Video Dubbing)
app.post('/api/ai/assistant', async (req, res) => {
  const startedAt = Date.now();
  const reqAbort = new AbortController();
  const onResClose = () => {
    if (!res.writableEnded) {
      reqAbort.abort();
    }
  };
  res.on('close', onResClose);

  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      messages?: Array<{ role?: string; text?: string }>;
      language?: string;
      sourceContext?: { title?: string; text?: string } | null;
    };

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const cleanedMessages = rawMessages
      .filter((m) => m && typeof m.text === 'string' && m.text.trim().length > 0)
      .slice(-14)
      .map((m) => ({
        role: (m.role === 'model' ? 'model' : 'user') as 'user' | 'model',
        text: m.text!.trim().slice(0, 4000),
      }));

    if (cleanedMessages.length === 0) {
      return res.status(400).json({
        error: 'Please enter a question for the AI Assistant.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const lastMessage = cleanedMessages[cleanedMessages.length - 1];
    if (lastMessage.role !== 'user') {
      return res.status(400).json({
        error: 'The latest message must be a user question.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const languagePref =
      typeof body.language === 'string' && body.language.trim()
        ? body.language.trim().slice(0, 40)
        : 'Auto';

    const sourceTitle =
      body.sourceContext && typeof body.sourceContext.title === 'string'
        ? body.sourceContext.title.trim().slice(0, 140)
        : '';
    const sourceTextRaw =
      body.sourceContext && typeof body.sourceContext.text === 'string'
        ? body.sourceContext.text.trim()
        : '';
    const boundedSource = sourceTextRaw ? sourceTextRaw.slice(0, 14_000) : '';

    const languageRule =
      languagePref.toLowerCase() === 'auto'
        ? 'Reply in the same language as the student’s latest message (for example, Telugu if asked in Telugu, English if asked in English, or clear bilingual Telugu-English only when helpful).'
        : `Respond clearly in ${languagePref}. Keep standard technical acronyms/terms (e.g., NLP, RNN, CNN, LLM, Python) and code snippets accurate.`;

    const systemInstruction = `You are the dedicated AI Learning Assistant inside the Universal AI Learning Assistant app.
Your job is to help students learn accurately and clearly across:
- Difficult technical concepts (NLP, RNN, CNN, Transformers, LLMs, AI, ML, Deep Learning, Data Structures, Algorithms, Math)
- Python & programming help with clean, runnable code examples
- Assignment explanations, structured study notes, summaries, and exam/interview preparation
- Diagram explanations: when the student asks for a diagram or architecture flow, include a clean, well-aligned ASCII/box-drawing diagram inside a fenced \`\`\`text code block followed by concise step-by-step explanation (do NOT output raw HTML/SVG markup)
- Questions grounded in the student’s attached study source (when provided)

Rules:
1. ${languageRule}
2. Explain step by step with practical examples and clear Markdown formatting.
3. Stay focused on the student’s question and learning goals.
4. Never invent citations, facts, or claim content is in the attached study source when it is not. If you are uncertain or the source does not contain the answer, say so plainly.
5. Maintain full context across follow-up turns in this conversation.`;

    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    if (boundedSource) {
      contents.push({
        role: 'user',
        parts: [
          {
            text: `Attached Study Source ("${sourceTitle || 'Uploaded Material'}"):\n"""\n${boundedSource}\n"""\n\nPlease use this source when answering relevant questions in this chat.`,
          },
        ],
      });
      contents.push({
        role: 'model',
        parts: [{ text: 'Understood. I have reviewed the attached study source and will ground my answers in it accurately.' }],
      });
    }

    // Ensure valid alternating start from user role
    let startIdx = 0;
    while (startIdx < cleanedMessages.length && cleanedMessages[startIdx].role !== 'user') {
      startIdx++;
    }
    for (let i = startIdx; i < cleanedMessages.length; i++) {
      const m = cleanedMessages[i];
      if (contents.length > 0 && contents[contents.length - 1].role === m.role) {
        contents[contents.length - 1].parts[0].text += `\n\n${m.text}`;
      } else {
        contents.push({ role: m.role, parts: [{ text: m.text }] });
      }
    }

    const { response, modelUsed } = await generateWithRetry(
      {
        contents,
        config: {
          systemInstruction,
          maxOutputTokens: 2048,
          abortSignal: reqAbort.signal,
        },
      },
      {
        tier: 'lite',
        allowSupportedFallback: true,
        timeoutMs: 45_000,
      }
    );

    const reply = (response.text || '').trim();
    if (!reply) {
      return res.status(502).json({
        error: 'The AI Assistant returned an empty response. Please click Retry.',
        code: 'AI_ERROR',
        model: modelUsed,
        retryable: true,
      });
    }

    return res.json({
      reply,
      _meta: {
        modelUsed,
        elapsedMs: Date.now() - startedAt,
      },
    });
  } catch (err: unknown) {
    if (res.writableEnded || reqAbort.signal.aborted) {
      return;
    }
    return sendErrorResponse(res, classifyGeminiError(err));
  } finally {
    res.off('close', onResClose);
  }
});

// 9. AI Speaker & Voice Assistant (Gemini v1beta TTS -> sequential multi-chunk WAV + sentence timings + SSE progress)
app.post('/api/ai/speak', async (req, res) => {
  const {
    text,
    voiceName = 'Kore',
    language = 'English',
    teacherMode = false,
    simplifyFirst = false,
    ttsModel,
    bypassCache = false,
    streamProgress = false,
  } = req.body as {
    text?: string;
    voiceName?: string;
    language?: string;
    teacherMode?: boolean;
    simplifyFirst?: boolean;
    ttsModel?: string;
    bypassCache?: boolean;
    streamProgress?: boolean;
  };

  if (!text || typeof text !== 'string' || !text.trim()) {
    return res.status(400).json({
      error: 'Please provide text for the AI Speaker to read.',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  const safeVoice = ALLOWED_TTS_VOICES.has(voiceName) ? voiceName : 'Kore';
  const cfg = getModelConfig();
  const chosenModel =
    ttsModel === 'gemini-3.8-flash-tts' || ttsModel === 'gemini-3.8-flash-lite-tts'
      ? ttsModel
      : cfg.TTS;

  const useSse = Boolean(streamProgress);
  const sendSse = (event: Record<string, unknown>) => {
    if (useSse && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };

  if (useSse) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
  }

  try {
    const cacheKey = makeCacheKey('speak-v2', {
      textHash: hashText(text),
      safeVoice,
      language,
      teacherMode,
      simplifyFirst,
      chosenModel,
    });

    const onProgress = (evt: TtsProgressEvent) => {
      sendSse({ type: 'progress', ...evt });
    };

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        let speechText = cleanTextForSpeech(text);

        if (simplifyFirst || teacherMode) {
          sendSse({
            type: 'progress',
            currentChunk: 0,
            totalChunks: 1,
            status: teacherMode
              ? 'Preparing AI Teacher Mode spoken lesson...'
              : 'Simplifying text for clear spoken narration...',
          });
          const { response: scriptRes } = await generateWithRetry(
            {
              contents: `Rewrite the following study content as a clear, warm, natural spoken lesson in ${language} (around 220–360 words, plain spoken sentences without markdown symbols). ${
                teacherMode
                  ? 'Adopt AI Teacher Mode: walk the learner step by step through the main idea, a concrete example, and a memorable recap.'
                  : 'Keep it crisp, natural, and easy to listen to.'
              }\n\nCONTENT:\n${speechText.slice(0, 12_000)}`,
            },
            { tier: 'lite', maxAttempts: 2 }
          );
          speechText = cleanTextForSpeech(scriptRes.text || speechText);
        }

        const result = await synthesizeGeminiTts({
          text: speechText,
          voiceName: safeVoice,
          language,
          teacherMode: Boolean(teacherMode),
          requestedModel: chosenModel,
          onProgress,
        });

        return {
          audioBase64: result.audioBase64,
          mimeType: result.mimeType,
          spokenScript: result.spokenScript,
          voiceName: result.voiceName,
          chunkCount: result.chunkCount,
          durationSeconds: result.durationSeconds,
          sentenceTimings: result.sentenceTimings,
          truncated: result.truncated,
          _meta: {
            modelUsed: result.modelUsed,
            chunked: result.chunkCount > 1,
            chunkCount: result.chunkCount,
          },
        };
      }
    );

    const payload = {
      ...value,
      _meta: { ...(value._meta as Record<string, unknown>), cached },
    };

    if (useSse) {
      sendSse({ type: 'complete', payload });
      res.end();
      return;
    }

    return res.json(payload);
  } catch (err: unknown) {
    const classified = classifyGeminiError(err, chosenModel);
    if (useSse) {
      sendSse({
        type: 'error',
        status: classified.httpStatus,
        error: classified.toResponsePayload(),
      });
      res.end();
      return;
    }
    return sendErrorResponse(res, classified);
  }
});

// 10. AI Video Language Converter — Validate URL capability (YouTube Link Mode or Direct Video URL)
app.post('/api/video/check-url', async (req, res) => {
  try {
    const { url } = req.body as { url?: string };
    if (!url || typeof url !== 'string' || !url.trim()) {
      return res.status(400).json({
        allowed: false,
        mode: 'unsupported',
        status: 'INVALID_URL',
        audioReplacementSupported: false,
        message: 'Please enter a YouTube link or direct video URL to validate.',
        suggestion: 'Paste a YouTube link or upload an authorised video file.',
      });
    }
    const result = await validateVideoUrlForDubbing(url);
    return res.json(result);
  } catch (err: unknown) {
    return sendErrorResponse(res, err, 400);
  }
});

// Helper: shared handler for URL-only video processing (NEVER validates as a file upload!)
async function handleProcessVideoUrlRequest(req: express.Request, res: Response) {
  const body = (req.body || {}) as Record<string, unknown>;
  const rawUrl =
    typeof body.url === 'string' && body.url.trim()
      ? body.url.trim()
      : typeof body.directVideoUrl === 'string' && body.directVideoUrl.trim()
        ? body.directVideoUrl.trim()
        : '';
  const targetLanguage =
    typeof body.targetLanguage === 'string' && body.targetLanguage.trim()
      ? body.targetLanguage.trim()
      : '';
  const sourceLanguage =
    typeof body.sourceLanguage === 'string' && body.sourceLanguage.trim()
      ? body.sourceLanguage.trim()
      : 'auto';
  const translationQuality: 'fast' | 'high' =
    body.translationQuality === 'high' ? 'high' : 'fast';
  const voiceMode: 'auto-multi' | 'single' =
    body.voiceMode === 'single' ? 'single' : 'auto-multi';
  const preferredVoice =
    typeof body.preferredVoice === 'string' && ALLOWED_TTS_VOICES.has(body.preferredVoice)
      ? body.preferredVoice
      : 'Kore';
  const ttsModel =
    body.ttsModel === 'gemini-3.8-flash-tts' || body.ttsModel === 'gemini-3.8-flash-lite-tts'
      ? body.ttsModel
      : undefined;
  const bypassCache = body.bypassCache === true || body.bypassCache === 'true';
  const useSse = body.streamProgress === true || body.streamProgress === 'true';
  const requestedChunkSec = Number(body.chunkSeconds);
  const chunkSeconds =
    Number.isFinite(requestedChunkSec) && requestedChunkSec >= 20 && requestedChunkSec <= 240
      ? requestedChunkSec
      : undefined;

  if (!rawUrl) {
    return res.status(400).json({
      error: 'Please paste a YouTube video link or direct playable video URL.',
      code: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  if (!targetLanguage) {
    return res.status(400).json({
      error: 'Please select a target language.',
      code: 'UNSUPPORTED_LANGUAGE',
      retryable: false,
    });
  }

  const sendSse = (event: Record<string, unknown>) => {
    if (useSse && !res.writableEnded) {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
  };

  if (useSse) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
  }

  try {
    const cacheKey = makeCacheKey('video-url-v6', {
      urlHash: hashText(rawUrl),
      sourceLanguage,
      targetLanguage,
      translationQuality,
      voiceMode,
      preferredVoice,
      ttsModel: ttsModel || 'default',
      chunkSeconds: chunkSeconds || 'default',
    });

    const onProgress = (evt: VideoDubProgressEvent) => {
      sendSse({ type: 'progress', ...evt });
    };

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache, persist: true, ttlMs: 24 * 60 * 60 * 1000 },
      async () => {
        const result = await processVideoUrl({
          url: rawUrl,
          sourceLanguage,
          targetLanguage,
          translationQuality,
          voiceMode,
          preferredVoice,
          ttsModel,
          chunkSeconds,
          onProgress,
        });

        return {
          ...result,
          _meta: {
            modelUsed: result.modelsUsed.tts || result.modelsUsed.translation,
            chunked: result.chunkCount > 1,
            chunkCount: result.chunkCount,
          },
        };
      }
    );

    const payload = {
      ...value,
      _meta: { ...(value._meta as Record<string, unknown>), cached },
    };

    if (useSse) {
      sendSse({ type: 'complete', payload });
      res.end();
      return;
    }

    return res.json(payload);
  } catch (err: unknown) {
    const classified = classifyGeminiError(err, ttsModel);
    if (useSse) {
      sendSse({
        type: 'error',
        status: classified.httpStatus,
        error: classified.toResponsePayload(),
      });
      res.end();
      return;
    }
    return sendErrorResponse(res, classified);
  }
}

// Helper: shared handler for uploaded video files ONLY (NEVER handles URLs!)
function handleProcessUploadedVideoRequest(req: express.Request, res: Response) {
  videoUpload.single('video')(req, res, async (uploadErr: unknown) => {
    if (uploadErr) {
      const isSizeLimit =
        uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE';
      const msg = isSizeLimit
        ? 'Video file exceeds the 150 MB upload limit. Please compress or trim the video and try again.'
        : uploadErr instanceof Error
          ? uploadErr.message
          : 'Unsupported uploaded file format. Please upload an MP4, MOV, WebM, MKV, M4V, or AVI file.';
      return res.status(400).json({
        error: msg,
        code: isSizeLimit ? 'INVALID_REQUEST' : 'UNSUPPORTED_FILE_FORMAT',
        retryable: false,
        suggestion: isSizeLimit
          ? 'Compress the video under 150 MB or upload a shorter clip.'
          : 'Upload an MP4, MOV, WebM, MKV, M4V, or AVI file, or switch to the YouTube / Video Link tab for online links.',
      });
    }

    const uploadedFile = req.file;
    const cleanupUpload = async () => {
      if (uploadedFile?.path) {
        await fs.unlink(uploadedFile.path).catch(() => {});
      }
    };

    if (!uploadedFile) {
      return res.status(400).json({
        error: 'No video file was received. Please select an authorised video file to upload.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const targetLanguage =
      typeof body.targetLanguage === 'string' && body.targetLanguage.trim()
        ? body.targetLanguage.trim()
        : '';
    const sourceLanguage =
      typeof body.sourceLanguage === 'string' && body.sourceLanguage.trim()
        ? body.sourceLanguage.trim()
        : 'auto';
    const translationQuality: 'fast' | 'high' =
      body.translationQuality === 'high' ? 'high' : 'fast';
    const voiceMode: 'auto-multi' | 'single' =
      body.voiceMode === 'single' ? 'single' : 'auto-multi';
    const preferredVoice =
      typeof body.preferredVoice === 'string' && ALLOWED_TTS_VOICES.has(body.preferredVoice)
        ? body.preferredVoice
        : 'Kore';
    const ttsModel =
      typeof body.ttsModel === 'string' && ALLOWED_TTS_MODELS.has(body.ttsModel)
        ? body.ttsModel
        : undefined;
    const bypassCache = body.bypassCache === true || body.bypassCache === 'true';
    const progressiveMode = body.progressiveMode === true || body.progressiveMode === 'true';
    const useSse = body.streamProgress === true || body.streamProgress === 'true';
    const requestedChunkSec = Number(body.chunkSeconds);
    const chunkSeconds =
      Number.isFinite(requestedChunkSec) && requestedChunkSec >= 20 && requestedChunkSec <= 240
        ? requestedChunkSec
        : undefined;

    if (!targetLanguage) {
      await cleanupUpload();
      return res.status(400).json({
        error: 'Please select a target language for the translated audio track.',
        code: 'UNSUPPORTED_LANGUAGE',
        retryable: false,
      });
    }

    const sendSse = (event: Record<string, unknown>) => {
      if (useSse && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };

    if (useSse) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
    }

    try {
      const fileBuf = await fs.readFile(uploadedFile.path);
      const sourceFingerprint = crypto
        .createHash('sha256')
        .update(fileBuf)
        .digest('hex')
        .slice(0, 32);

      const cacheKey = makeCacheKey('video-upload-v5', {
        sourceFingerprint,
        sourceLanguage,
        targetLanguage,
        translationQuality,
        voiceMode,
        preferredVoice,
        ttsModel: ttsModel || 'default',
        chunkSeconds: chunkSeconds || 'default',
        progressiveMode,
      });

      const onProgress = (evt: VideoDubProgressEvent) => {
        sendSse({ type: 'progress', ...evt });
      };

      const { value, cached } = await withCacheAndDedup(
        cacheKey,
        { bypassCache, persist: true, ttlMs: 24 * 60 * 60 * 1000 },
        async () => {
          const dubbed = await processUploadedVideo({
            inputFilePath: uploadedFile.path,
            originalFileName: uploadedFile.originalname,
            mimeType: uploadedFile.mimetype,
            sourceLanguage,
            targetLanguage,
            translationQuality,
            voiceMode,
            preferredVoice,
            ttsModel,
            chunkSeconds,
            progressiveMode,
            onProgress,
          });

          return {
            ...dubbed,
            _meta: {
              modelUsed: dubbed.modelsUsed.tts || dubbed.modelsUsed.translation,
              chunked: dubbed.chunkCount > 1,
              chunkCount: dubbed.chunkCount,
            },
          };
        }
      );

      const payload = {
        ...value,
        _meta: { ...(value._meta as Record<string, unknown>), cached },
      };

      if (useSse) {
        sendSse({ type: 'complete', payload });
        res.end();
        return;
      }

      return res.json(payload);
    } catch (err: unknown) {
      const classified = classifyGeminiError(err, ttsModel);
      if (useSse) {
        sendSse({
          type: 'error',
          status: classified.httpStatus,
          error: classified.toResponsePayload(),
        });
        res.end();
        return;
      }
      return sendErrorResponse(res, classified);
    } finally {
      await cleanupUpload();
    }
  });
}

// 11A. Dedicated YouTube & Video URL Processing Endpoint (JSON only — NEVER runs file-upload validation)
app.post('/api/video/process-url', (req, res) => {
  void handleProcessVideoUrlRequest(req, res);
});

// 11B. Dedicated Authorised Uploaded Video Audio-Replacement Endpoint (Multipart file upload ONLY)
app.post('/api/video/process-upload', (req, res) => {
  handleProcessUploadedVideoRequest(req, res);
});

// 11C. Backward-compatible dispatcher (cleanly separates multipart uploads from JSON URLs)
app.post('/api/video/dub', (req, res) => {
  const isMultipart = (req.headers['content-type'] || '').includes('multipart/form-data');
  if (isMultipart) {
    handleProcessUploadedVideoRequest(req, res);
  } else {
    void handleProcessVideoUrlRequest(req, res);
  }
});

// 11D. Fast Single-Segment Gemini TTS for Synchronized YouTube Translated Audio Track
app.post('/api/video/synthesize-segment', async (req, res) => {
  try {
    const {
      text,
      language = 'English',
      voiceName = 'Kore',
      ttsModel,
      bypassCache = false,
    } = (req.body || {}) as {
      text?: string;
      language?: string;
      voiceName?: string;
      ttsModel?: string;
      bypassCache?: boolean;
    };

    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({
        error: 'Segment text is required for translated audio synthesis.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const safeVoice = ALLOWED_TTS_VOICES.has(voiceName) ? voiceName : 'Kore';
    const safeModel =
      typeof ttsModel === 'string' && ALLOWED_TTS_MODELS.has(ttsModel)
        ? ttsModel
        : getModelConfig().TTS;

    const cacheKey = makeCacheKey('yt-dub-seg-v1', {
      textHash: hashText(text.trim()),
      language,
      safeVoice,
      safeModel,
    });

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(bypassCache) },
      async () => {
        return await synthesizeSingleSegmentAudio({
          text: text.trim(),
          language,
          voiceName: safeVoice,
          requestedModel: safeModel,
        });
      }
    );

    return res.json({
      ...value,
      cached,
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// 11E. Continuous Synchronized Dubbing Timeline Window Synthesizer (YouTube Mode)
app.post('/api/video/synthesize-timeline', async (req, res) => {
  try {
    const body = (req.body || {}) as {
      segments?: TimelineDubInputSegment[];
      language?: string;
      voiceMode?: 'auto-multi' | 'single';
      preferredVoice?: string;
      ttsModel?: string;
      windowStartSec?: number;
      windowEndSec?: number;
      videoDurationSeconds?: number;
      bypassCache?: boolean;
    };

    const rawSegments = Array.isArray(body.segments) ? body.segments : [];
    const language =
      typeof body.language === 'string' && body.language.trim() ? body.language.trim() : '';
    if (!language) {
      return res.status(400).json({
        error: 'Target language is required for synchronized dubbing synthesis.',
        code: 'UNSUPPORTED_LANGUAGE',
        retryable: false,
      });
    }

    const windowStartSec = Number(body.windowStartSec);
    const windowEndSec = Number(body.windowEndSec);
    if (
      !Number.isFinite(windowStartSec) ||
      !Number.isFinite(windowEndSec) ||
      windowStartSec < 0 ||
      windowEndSec <= windowStartSec
    ) {
      return res.status(400).json({
        error: 'Invalid dubbing timeline window range.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const videoDurationSeconds = Number.isFinite(Number(body.videoDurationSeconds))
      ? Math.max(windowEndSec, Number(body.videoDurationSeconds))
      : windowEndSec;

    const voiceMode: 'auto-multi' | 'single' =
      body.voiceMode === 'single' ? 'single' : 'auto-multi';
    const preferredVoice =
      typeof body.preferredVoice === 'string' && ALLOWED_TTS_VOICES.has(body.preferredVoice)
        ? body.preferredVoice
        : 'Kore';
    const safeModel =
      typeof body.ttsModel === 'string' && ALLOWED_TTS_MODELS.has(body.ttsModel)
        ? body.ttsModel
        : getModelConfig().TTS;

    // Limit cache key strictly to segments owned by this window + voice/language/model config
    const isFinalWindow = windowEndSec >= videoDurationSeconds - 0.5;
    const ownedSegs = rawSegments.filter((seg) => {
      if (!seg || typeof seg.translatedText !== 'string' || !seg.translatedText.trim()) return false;
      const s = Number(seg.startSec);
      if (!Number.isFinite(s)) return false;
      return isFinalWindow
        ? s >= windowStartSec && s <= windowEndSec + 0.5
        : s >= windowStartSec && s < windowEndSec;
    });

    const cacheKey = makeCacheKey('yt-dub-win-v2', {
      language,
      voiceMode,
      preferredVoice,
      safeModel,
      windowStartSec: Number(windowStartSec.toFixed(2)),
      windowEndSec: Number(windowEndSec.toFixed(2)),
      segsHash: hashText(
        JSON.stringify(
          ownedSegs.map((s) => ({
            id: s.id,
            s: s.startSec,
            e: s.endSec,
            sp: s.speakerId,
            v: s.voiceName,
            t: s.translatedText.trim(),
          }))
        )
      ),
    });

    const { value, cached } = await withCacheAndDedup(
      cacheKey,
      { bypassCache: Boolean(body.bypassCache), persist: true, ttlMs: 7 * 24 * 60 * 60 * 1000 },
      async () => {
        return await synthesizeYouTubeDubTimelineWindow({
          segments: rawSegments,
          language,
          voiceMode,
          preferredVoice,
          ttsModel: safeModel,
          windowStartSec,
          windowEndSec,
          videoDurationSeconds,
        });
      }
    );

    return res.json({
      ...value,
      cached,
    });
  } catch (err: unknown) {
    return sendErrorResponse(res, classifyGeminiError(err));
  }
});

// Safe non-secret TTS provider & quota cooldown status for Video Debugging UI
app.get('/api/video/tts-status', (_req, res) => {
  return res.json(getTtsProviderStatus());
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    const models = getModelConfig();
    console.log(
      `Universal AI Learning Assistant server listening on http://0.0.0.0:${PORT} (primary=${models.PRIMARY}, lite=${models.LITE})`
    );
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
