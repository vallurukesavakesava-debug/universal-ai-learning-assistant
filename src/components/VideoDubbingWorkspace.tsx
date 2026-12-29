import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  FileVideo,
  Globe,
  Info,
  Link2,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Sliders,
  Subtitles,
  Trash2,
  Upload,
  Users,
  Volume2,
  VolumeX,
  Youtube,
} from 'lucide-react';
import {
  checkVideoUrlApi,
  getTtsStatusApi,
  processUploadedVideo,
  processVideoUrl,
  synthesizeVideoTimelineWindowApi,
  toApiErrorDetails,
} from '../lib/api';
import { WORLDWIDE_LANGUAGES } from '../data/languages';
import { LanguagePicker } from './LanguagePicker';
import { ApiErrorBanner } from './ApiErrorBanner';
import {
  YouTubeOfficialPlayer,
  type YouTubePlaybackState,
  type YouTubePlayerHandle,
} from './YouTubeOfficialPlayer';
import type {
  ApiErrorDetails,
  VideoDubProgressEvent,
  VideoDubResult,
  VideoDubSegment,
  VideoUrlCheckResult,
} from '../types/learning';

interface VideoDubbingWorkspaceProps {
  defaultLanguage: string;
}

type InputTab = 'url' | 'upload';
type AudioTrackMode = 'translated' | 'original';
type SubtitleMode = 'off' | 'translated' | 'original' | 'bilingual';

const VOICE_OPTIONS = [
  { id: 'Kore', label: 'Kore (Female · Clear & Warm)' },
  { id: 'Zephyr', label: 'Zephyr (Female · Smooth Studio)' },
  { id: 'Puck', label: 'Puck (Male · Friendly & Crisp)' },
  { id: 'Charon', label: 'Charon (Male · Deep Academic)' },
  { id: 'Fenrir', label: 'Fenrir (Male · Expressive)' },
] as const;

const PLAYBACK_SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;
const ACCEPTED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v', '.avi'];
const MAX_UPLOAD_BYTES = 150 * 1024 * 1024;

function parseYouTubeUrlClient(raw: string): {
  isYouTubeHost: boolean;
  videoId: string | null;
  canonicalUrl: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { isYouTubeHost: false, videoId: null, canonicalUrl: null };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { isYouTubeHost: false, videoId: null, canonicalUrl: null };
  }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const isYouTubeHost =
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtu.be' ||
    host === 'youtube-nocookie.com';

  if (!isYouTubeHost) {
    return { isYouTubeHost: false, videoId: null, canonicalUrl: null };
  }

  let videoId: string | null = null;
  if (host === 'youtu.be') {
    const seg = parsed.pathname.split('/').filter(Boolean)[0];
    if (seg && /^[a-zA-Z0-9_-]{11}$/.test(seg)) videoId = seg;
  } else {
    const v = parsed.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) {
      videoId = v;
    } else {
      const segs = parsed.pathname.split('/').filter(Boolean);
      if (
        (segs[0] === 'embed' || segs[0] === 'shorts' || segs[0] === 'live' || segs[0] === 'v') &&
        segs[1] &&
        /^[a-zA-Z0-9_-]{11}$/.test(segs[1])
      ) {
        videoId = segs[1];
      }
    }
  }

  return {
    isYouTubeHost: true,
    videoId,
    canonicalUrl: videoId ? `https://www.youtube.com/watch?v=${videoId}` : null,
  };
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatSrtTimestamp(seconds: number): string {
  const msTotal = Math.max(0, Math.round(seconds * 1000));
  const hrs = Math.floor(msTotal / 3_600_000);
  const mins = Math.floor((msTotal % 3_600_000) / 60_000);
  const secs = Math.floor((msTotal % 60_000) / 1000);
  const ms = msTotal % 1000;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function buildSrtContent(segments: VideoDubSegment[], mode: SubtitleMode): string {
  const effectiveMode = mode === 'off' ? 'translated' : mode;
  return segments
    .map((seg, i) => {
      const start = formatSrtTimestamp(seg.alignedStartSec);
      const end = formatSrtTimestamp(Math.max(seg.alignedEndSec, seg.alignedStartSec + 0.5));
      const body =
        effectiveMode === 'original'
          ? seg.originalText
          : effectiveMode === 'bilingual'
            ? `${seg.translatedText}\n${seg.originalText}`
            : seg.translatedText;
      return `${i + 1}\n${start} --> ${end}\n${body}`;
    })
    .join('\n\n');
}

const YT_SESSION_KEY = 'uala_video_dub_session_v1';

interface VerifiedAudioResult {
  blobUrl: string;
  durationSeconds: number;
}

function normalizeLangKey(raw: string): string {
  const clean = (raw || '').trim().toLowerCase();
  if (!clean) return '';
  const stripped = clean.startsWith('chinese') || clean.startsWith('persian')
    ? clean
    : clean.replace(/\s*\([^)]*\)\s*$/, '').trim();
  return stripped || clean;
}

function isSameLanguageResult(res: VideoDubResult | null): boolean {
  if (!res) return false;
  if (typeof res.sameLanguage === 'boolean') return res.sameLanguage;
  const det = normalizeLangKey(res.detectedLanguage);
  const tgt = normalizeLangKey(res.targetLanguage);
  if (!det || !tgt || det === 'auto' || det === 'detected speech') return false;
  return det === tgt;
}

/**
 * Verifies a base64 audio payload is non-empty, has a valid WAV header (RIFF/WAVE),
 * is supported by the browser, and decodes to a measurable duration > 0 before playback.
 */
async function createAndVerifyWavBlobUrl(
  base64: string,
  mimeType = 'audio/wav',
  fallbackDurationSec = 0
): Promise<VerifiedAudioResult> {
  const clean = (base64 || '').trim();
  if (clean.length < 64) {
    throw new Error('Generated audio data is empty or too short to play.');
  }

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const binary = atob(clean);
    bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  } catch {
    throw new Error('Generated audio could not be base64-decoded.');
  }

  if (bytes.length <= 44) {
    throw new Error('Generated WAV file is missing audio samples.');
  }

  const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  const wave = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
  if (mimeType.includes('wav') && (riff !== 'RIFF' || wave !== 'WAVE')) {
    throw new Error('Generated audio does not have a valid WAV header.');
  }

  const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
  const blobUrl = URL.createObjectURL(blob);

  // Probe decoding & duration via an offscreen HTMLAudioElement before locking playback onto it
  const measuredDuration = await new Promise<number>((resolve, reject) => {
    const probe = new Audio();
    probe.preload = 'metadata';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.src = '';
      fn();
    };
    const timer = window.setTimeout(() => {
      finish(() => {
        if (fallbackDurationSec > 0) {
          resolve(fallbackDurationSec);
        } else {
          reject(new Error('Audio metadata loading timed out.'));
        }
      });
    }, 5000);
    probe.onloadedmetadata = () => {
      finish(() => {
        if (Number.isFinite(probe.duration) && probe.duration > 0) {
          resolve(probe.duration);
        } else if (fallbackDurationSec > 0) {
          resolve(fallbackDurationSec);
        } else {
          reject(new Error('Decoded audio duration is zero.'));
        }
      });
    };
    probe.onerror = () => {
      finish(() => reject(new Error('Browser could not decode the generated audio format.')));
    };
    probe.src = blobUrl;
    probe.load();
  }).catch((err) => {
    URL.revokeObjectURL(blobUrl);
    throw err;
  });

  return { blobUrl, durationSeconds: measuredDuration };
}

interface DubTimelineWindowSpec {
  index: number;
  startSec: number;
  endSec: number;
}

interface CachedDubWindow {
  index: number;
  startSec: number;
  endSec: number;
  hasSpeech: boolean;
  blobUrl?: string;
  durationSeconds: number;
  modelUsed: string;
}

/**
 * Partition ANY video timeline (YouTube or uploaded progressive video) into contiguous,
 * non-overlapping dubbing windows covering 100% of totalDurationSec (00:00 -> end).
 * - Short videos (<= 50s): one single continuous dubbed track [0, duration].
 * - Longer videos (e.g. 22:00): fast-start Window 0 [0, 30s] + rolling 50s windows
 *   (00:30–01:20, 01:20–02:10, ..., 21:10–22:00) so speech starts fast and covers the entire video.
 */
function buildDubTimelineWindows(totalDurationSec: number): DubTimelineWindowSpec[] {
  const safeTotal = Math.max(1, Number.isFinite(totalDurationSec) ? totalDurationSec : 50);
  if (safeTotal <= 50) {
    return [{ index: 0, startSec: 0, endSec: Number(safeTotal.toFixed(2)) }];
  }
  const firstEnd = Math.min(safeTotal, 30);
  const windows: DubTimelineWindowSpec[] = [{ index: 0, startSec: 0, endSec: firstEnd }];
  let cursor = firstEnd;
  let idx = 1;
  while (cursor < safeTotal - 0.5) {
    const next = Math.min(safeTotal, cursor + 50);
    windows.push({
      index: idx++,
      startSec: Number(cursor.toFixed(2)),
      endSec: Number(next.toFixed(2)),
    });
    cursor = next;
  }
  return windows;
}

interface DubQueueProgressState {
  status: 'idle' | 'running' | 'complete' | 'partial' | 'quota_paused';
  videoDurationSec: number;
  translatedSec: number;
  audioGeneratedSec: number;
  completedWindows: number;
  totalWindows: number;
  failedWindowIndices: number[];
  statusMessage: string | null;
}

const EMPTY_QUEUE_STATE: DubQueueProgressState = {
  status: 'idle',
  videoDurationSec: 0,
  translatedSec: 0,
  audioGeneratedSec: 0,
  completedWindows: 0,
  totalWindows: 0,
  failedWindowIndices: [],
  statusMessage: null,
};

interface ContinuousSpeechGroup {
  index: number;
  startSec: number;
  endSec: number;
  speakerId: string;
  text: string;
  firstSegId: number;
}

/**
 * Group consecutive same-speaker translated lines into natural, continuous utterances
 * for optional browser SpeechSynthesis fallback (avoids choppy caption-by-caption reading).
 */
function buildContinuousSpeechGroups(segments: VideoDubSegment[]): ContinuousSpeechGroup[] {
  const sorted = [...segments]
    .filter((s) => s.translatedText && s.translatedText.trim().length > 0)
    .sort((a, b) => a.startSec - b.startSec);

  const groups: ContinuousSpeechGroup[] = [];
  const MAX_GAP_SEC = 3.2;
  const MAX_CHARS = 420;

  for (const seg of sorted) {
    const line = seg.translatedText.trim();
    const speaker = (seg.speakerId || seg.speakerLabel || 'Speaker 1').trim();
    const prev = groups[groups.length - 1];
    const gap = prev ? seg.startSec - prev.endSec : Infinity;
    const nextLen = prev ? prev.text.length + 1 + line.length : Infinity;

    if (prev && prev.speakerId === speaker && gap <= MAX_GAP_SEC && nextLen <= MAX_CHARS) {
      prev.endSec = Math.max(prev.endSec, seg.endSec);
      const needsPunct = !/[.!?।\u061F\u3002\uFF01\uFF1F,;:\u2014-]$/.test(prev.text);
      prev.text = needsPunct ? `${prev.text}. ${line}` : `${prev.text} ${line}`;
    } else {
      groups.push({
        index: groups.length,
        startSec: Math.max(0, seg.startSec),
        endSec: Math.max(seg.startSec + 0.5, seg.endSec),
        speakerId: speaker,
        text: line,
        firstSegId: seg.id,
      });
    }
  }
  return groups;
}

function getWindowForTime(
  windows: DubTimelineWindowSpec[],
  timeSec: number
): DubTimelineWindowSpec | null {
  if (!windows.length) return null;
  const clamped = Math.max(0, timeSec);
  const found = windows.find((w) => clamped >= w.startSec && clamped < w.endSec);
  return found || windows[windows.length - 1];
}

export const VideoDubbingWorkspace: React.FC<VideoDubbingWorkspaceProps> = ({
  defaultLanguage,
}) => {
  // Strictly separated input mode state
  const [inputTab, setInputTab] = useState<InputTab>('url');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string>('');
  const [videoUrlInput, setVideoUrlInput] = useState<string>('');
  const [activeYouTubeId, setActiveYouTubeId] = useState<string>('');
  const [urlCheck, setUrlCheck] = useState<VideoUrlCheckResult | null>(null);
  const [checkingUrl, setCheckingUrl] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  // Conversion settings
  const [sourceLanguage, setSourceLanguage] = useState<string>('auto');
  const [targetLanguage, setTargetLanguage] = useState<string>(
    defaultLanguage === 'English' ? 'English' : defaultLanguage
  );
  const [translationQuality, setTranslationQuality] = useState<'fast' | 'high'>('fast');
  const [voiceMode, setVoiceMode] = useState<'auto-multi' | 'single'>('auto-multi');
  const [preferredVoice, setPreferredVoice] = useState<string>('Kore');
  const [ttsModel, setTtsModel] = useState<'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'>(
    'gemini-3.8-flash-tts'
  );

  // Processing & result state
  const [converting, setConverting] = useState(false);
  const [progress, setProgress] = useState<VideoDubProgressEvent | null>(null);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [result, setResult] = useState<VideoDubResult | null>(null);
  const [dubAudioUrl, setDubAudioUrl] = useState<string>('');

  // Unified Player state (for Authorised Upload / Direct Video URL) + YouTube clock
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [audioTrackMode, setAudioTrackMode] = useState<AudioTrackMode>('original');
  const [subtitleMode, setSubtitleMode] = useState<SubtitleMode>('translated');
  const [syncOffsetSec, setSyncOffsetSec] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [audioSyncError, setAudioSyncError] = useState<string | null>(null);

  // YouTube Continuous Synchronized Dubbing Timeline state
  const [ytPlayerState, setYtPlayerState] = useState<YouTubePlaybackState>('unstarted');
  const [ytAudioLoading, setYtAudioLoading] = useState(false);
  const [ytAudioReady, setYtAudioReady] = useState(false);
  const [ytAudioError, setYtAudioError] = useState<string | null>(null);
  const [ytBrowserFallback, setYtBrowserFallback] = useState(false);
  const [ytSpeakingSegId, setYtSpeakingSegId] = useState<number | null>(null);
  const [ytRetryNonce, setYtRetryNonce] = useState(0);
  const [dubAudioReady, setDubAudioReady] = useState(false);
  const [dubQueueState, setDubQueueState] = useState<DubQueueProgressState>(EMPTY_QUEUE_STATE);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dubAudioRef = useRef<HTMLAudioElement>(null);
  const ytDubAudioRef = useRef<HTMLAudioElement>(null);
  const ytPlayerRef = useRef<YouTubePlayerHandle>(null);

  // Refs for continuous, preloaded, non-overlapping dubbed audio timeline engine (YouTube + Uploaded videos)
  const ytWindowCacheRef = useRef<Map<string, CachedDubWindow>>(new Map());
  const ytWindowInFlightRef = useRef<Map<string, Promise<CachedDubWindow>>>(new Map());
  const ytLoadedWindowKeyRef = useRef<string | null>(null);
  const html5LoadedWindowKeyRef = useRef<string | null>(null);
  const html5BufferingKeyRef = useRef<string | null>(null);
  const ytAutoPausedForBufferRef = useRef<boolean>(false);
  const ytWaitingWindowKeyRef = useRef<string | null>(null);
  const ytLastTimeRef = useRef<number>(0);
  const ytLastSpokenIdRef = useRef<number | null>(null);
  const ytLastFallbackUtteranceRef = useRef<boolean>(false);
  const ytSpeechGroupIdxRef = useRef<number>(-1);
  const ytSpeechActiveRef = useRef<boolean>(false);
  const ytBufferReqIdRef = useRef<number>(0);
  const dubQueueRunIdRef = useRef<number>(0);
  const ytMountedRef = useRef<boolean>(true);
  const ytVoicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const processAbortRef = useRef<AbortController | null>(null);
  const windowAbortRef = useRef<AbortController | null>(null);

  // Restore lightweight YouTube URL session across page refresh in AUDIBLE Original Audio mode
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(YT_SESSION_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw) as {
        videoUrlInput?: string;
        activeYouTubeId?: string;
        sourceLanguage?: string;
        targetLanguage?: string;
      };
      if (saved.videoUrlInput) setVideoUrlInput(saved.videoUrlInput);
      if (saved.activeYouTubeId) setActiveYouTubeId(saved.activeYouTubeId);
      if (saved.sourceLanguage) setSourceLanguage(saved.sourceLanguage);
      if (saved.targetLanguage) setTargetLanguage(saved.targetLanguage);
      // Always start audible in original mode after refresh until dubbed audio is verified ready
      setAudioTrackMode('original');
      setMuted(false);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    try {
      if (activeYouTubeId || videoUrlInput.trim()) {
        sessionStorage.setItem(
          YT_SESSION_KEY,
          JSON.stringify({
            videoUrlInput,
            activeYouTubeId,
            sourceLanguage,
            targetLanguage,
          })
        );
      } else {
        sessionStorage.removeItem(YT_SESSION_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [videoUrlInput, activeYouTubeId, sourceLanguage, targetLanguage]);

  const parsedClientYt = useMemo(() => parseYouTubeUrlClient(videoUrlInput), [videoUrlInput]);
  const isYouTubeModeActive =
    inputTab === 'url' && (Boolean(activeYouTubeId) || Boolean(parsedClientYt.videoId));

  // Clean up object URLs on unmount or replacement
  useEffect(() => {
    return () => {
      if (videoPreviewUrl && videoPreviewUrl.startsWith('blob:')) {
        URL.revokeObjectURL(videoPreviewUrl);
      }
    };
  }, [videoPreviewUrl]);

  useEffect(() => {
    return () => {
      if (!dubAudioUrl || !dubAudioUrl.startsWith('blob:')) return;
      // Do not revoke blob URLs still owned by the progressive window cache; clearYtSegmentAudioCache revokes those.
      for (const win of ytWindowCacheRef.current.values()) {
        if (win.blobUrl === dubAudioUrl) return;
      }
      URL.revokeObjectURL(dubAudioUrl);
    };
  }, [dubAudioUrl]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const stopYtDubbedAudio = useCallback((resetSrc = false) => {
    const audio = ytDubAudioRef.current;
    if (audio) {
      try {
        audio.pause();
        if (resetSrc) {
          audio.removeAttribute('src');
          audio.load();
          ytLoadedWindowKeyRef.current = null;
        }
      } catch {
        // Ignore pause/reset errors
      }
    }
    if (ytLastFallbackUtteranceRef.current && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore cancel errors
      }
      ytLastFallbackUtteranceRef.current = false;
    }
    ytSpeechGroupIdxRef.current = -1;
    ytSpeechActiveRef.current = false;
    setYtSpeakingSegId(null);
  }, []);

  const clearYtSegmentAudioCache = useCallback(() => {
    windowAbortRef.current?.abort();
    windowAbortRef.current = null;
    stopYtDubbedAudio(true);
    for (const win of ytWindowCacheRef.current.values()) {
      if (win.blobUrl && win.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(win.blobUrl);
      }
    }
    ytWindowCacheRef.current.clear();
    ytWindowInFlightRef.current.clear();
    ytLoadedWindowKeyRef.current = null;
    html5LoadedWindowKeyRef.current = null;
    html5BufferingKeyRef.current = null;
    ytAutoPausedForBufferRef.current = false;
    ytWaitingWindowKeyRef.current = null;
    ytBufferReqIdRef.current += 1;
    dubQueueRunIdRef.current += 1;
    ytLastSpokenIdRef.current = null;
    setYtAudioLoading(false);
    setYtAudioReady(false);
    setDubQueueState(EMPTY_QUEUE_STATE);
  }, [stopYtDubbedAudio]);

  // Cleanup YouTube window blob URLs & cancel pending requests on unmount; preload OS/regional speech voices early
  useEffect(() => {
    ytMountedRef.current = true;
    let handleVoicesChanged: (() => void) | null = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      const syncVoices = () => {
        const list = synth.getVoices() || [];
        if (list.length > 0) ytVoicesRef.current = list;
      };
      syncVoices();
      handleVoicesChanged = syncVoices;
      synth.addEventListener?.('voiceschanged', syncVoices);
    }
    return () => {
      ytMountedRef.current = false;
      processAbortRef.current?.abort();
      windowAbortRef.current?.abort();
      if (handleVoicesChanged && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.removeEventListener?.('voiceschanged', handleVoicesChanged);
      }
      clearYtSegmentAudioCache();
    };
  }, [clearYtSegmentAudioCache]);

  const resolveBrowserSpeechVoice = useCallback((targetLangName: string) => {
    const langEntry = WORLDWIDE_LANGUAGES.find(
      (l) => l.name.toLowerCase() === targetLangName.trim().toLowerCase()
    );
    const bcpMap: Record<string, string> = {
      en: 'en-US',
      te: 'te-IN',
      hi: 'hi-IN',
      ta: 'ta-IN',
      kn: 'kn-IN',
      ml: 'ml-IN',
      bn: 'bn-IN',
      ur: 'ur-PK',
      mr: 'mr-IN',
      gu: 'gu-IN',
      pa: 'pa-IN',
      ne: 'ne-NP',
      si: 'si-LK',
      ar: 'ar-SA',
      es: 'es-ES',
      fr: 'fr-FR',
      de: 'de-DE',
      pt: 'pt-BR',
      it: 'it-IT',
      ru: 'ru-RU',
      ja: 'ja-JP',
      ko: 'ko-KR',
      'zh-CN': 'zh-CN',
      'zh-TW': 'zh-TW',
    };
    const targetCode = langEntry?.code || 'en';
    const targetBcp47 = bcpMap[targetCode] || targetCode;
    const baseLang = targetCode.split('-')[0].toLowerCase();
    const synthVoices =
      typeof window !== 'undefined' && 'speechSynthesis' in window
        ? window.speechSynthesis.getVoices() || []
        : [];
    const availableVoices = synthVoices.length > 0 ? synthVoices : ytVoicesRef.current;
    if (synthVoices.length > 0) ytVoicesRef.current = synthVoices;
    const matchedVoice =
      availableVoices.find((v) => v.lang.toLowerCase() === targetBcp47.toLowerCase()) ||
      availableVoices.find((v) => v.lang.toLowerCase().startsWith(baseLang));
    const hasUsableBrowserVoice = Boolean(matchedVoice) || baseLang === 'en';
    return {
      targetCode,
      baseLang,
      targetBcp47,
      matchedVoice,
      voicesLoaded: availableVoices.length > 0,
      hasUsableBrowserVoice,
    };
  }, []);

  // Restore audible original YouTube soundtrack cleanly whenever translated audio is unavailable
  const restoreOriginalYouTubeAudio = useCallback(
    (preserveErrorBanner = true) => {
      ytAutoPausedForBufferRef.current = false;
      ytWaitingWindowKeyRef.current = null;
      ytBufferReqIdRef.current += 1;
      setYtAudioLoading(false);
      stopYtDubbedAudio(false);
      setAudioTrackMode('original');
      setMuted(false);
      if (!preserveErrorBanner) setYtAudioError(null);
      const yt = ytPlayerRef.current;
      if (yt) {
        yt.unMute();
        yt.setVolume(Math.max(10, Math.round(volume * 100)));
        yt.setPlaybackRate(playbackRate);
      }
    },
    [playbackRate, stopYtDubbedAudio, volume]
  );

  const startBrowserSpeechAtTime = useCallback(
    (dubResult: VideoDubResult, startTimeSec: number, forceRestart = false): boolean => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
      const synth = window.speechSynthesis;
      const groups = buildContinuousSpeechGroups(dubResult.segments);
      if (!groups.length) return false;

      // Resume paused utterance instantaneously when not forcing a jump/restart
      if (!forceRestart && synth.paused && ytSpeechActiveRef.current) {
        try {
          synth.resume();
          return true;
        } catch {
          // Fall through to fresh speak
        }
      }

      const { baseLang, targetBcp47, matchedVoice, voicesLoaded } = resolveBrowserSpeechVoice(
        dubResult.targetLanguage
      );

      // Only fail on missing regional voice once browser voice list has actually finished populating
      if (!matchedVoice && baseLang !== 'en' && voicesLoaded) {
        setYtBrowserFallback(false);
        setYtAudioReady(false);
        restoreOriginalYouTubeAudio(true);
        setYtAudioError(
          `No installed ${dubResult.targetLanguage} (${targetBcp47}) browser voice is available on this device. Original ${dubResult.detectedLanguage} audio has been restored so the video stays audible.`
        );
        return false;
      }

      const speakFromGroup = (idx: number) => {
        if (idx < 0 || idx >= groups.length) {
          ytSpeechActiveRef.current = false;
          setYtSpeakingSegId(null);
          return;
        }
        const grp = groups[idx];
        ytSpeechGroupIdxRef.current = idx;
        ytLastSpokenIdRef.current = grp.firstSegId;
        ytSpeechActiveRef.current = true;
        ytLastFallbackUtteranceRef.current = true;
        setYtSpeakingSegId(grp.firstSegId);

        const utt = new SpeechSynthesisUtterance(grp.text);
        utt.lang = targetBcp47;
        if (matchedVoice) utt.voice = matchedVoice;
        utt.rate = Math.max(0.75, Math.min(2.0, playbackRate));
        utt.volume = muted ? 0 : volume;
        utt.onend = () => {
          const next = groups[idx + 1];
          const pState = ytPlayerRef.current?.getPlayerState();
          const nowT = ytPlayerRef.current?.getCurrentTime() ?? startTimeSec;
          if (
            next &&
            pState !== 'paused' &&
            pState !== 'ended' &&
            next.startSec <= nowT + 4.0
          ) {
            speakFromGroup(idx + 1);
          } else {
            ytSpeechActiveRef.current = false;
            setYtSpeakingSegId(null);
          }
        };
        utt.onerror = (ev) => {
          if (ev.error === 'canceled' || ev.error === 'interrupted') return;
          ytSpeechActiveRef.current = false;
          setYtSpeakingSegId(null);
        };
        synth.speak(utt);
      };

      if (forceRestart) {
        try {
          synth.cancel();
        } catch {
          // Ignore
        }
        ytSpeechActiveRef.current = false;
        ytSpeechGroupIdxRef.current = -1;
      }

      if (!ytSpeechActiveRef.current && !synth.speaking) {
        const matchIdx = groups.findIndex(
          (g) => startTimeSec >= g.startSec - 0.5 && startTimeSec <= g.endSec + 1.0
        );
        // At video start (< 2.5s), start group 0 immediately with zero dead intro delay
        const targetIdx =
          matchIdx >= 0
            ? matchIdx
            : startTimeSec < 2.5 && groups[0].startSec < 12
              ? 0
              : groups.findIndex((g) => g.startSec > startTimeSec);
        if (targetIdx >= 0 && (forceRestart || targetIdx !== ytSpeechGroupIdxRef.current)) {
          speakFromGroup(targetIdx);
          return true;
        }
      }
      return ytSpeechActiveRef.current;
    },
    [resolveBrowserSpeechVoice, playbackRate, muted, volume, restoreOriginalYouTubeAudio]
  );

  const ytTimelineWindows = useMemo(() => {
    if (!result || isSameLanguageResult(result)) return [];
    const usesRollingWindows =
      result.sourceMode === 'youtube' || Boolean(result.progressiveDubbing);
    if (!usesRollingWindows) return [];
    const total = Math.max(
      duration || 0,
      result.videoDurationSeconds || 0,
      result.segments[result.segments.length - 1]?.endSec || 0
    );
    return buildDubTimelineWindows(total);
  }, [result, duration]);

  const makeWindowCacheKey = useCallback(
    (
      dubResult: VideoDubResult,
      win: DubTimelineWindowSpec,
      vMode: 'auto-multi' | 'single',
      voice: string,
      model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'
    ) => {
      const sourceId =
        dubResult.youtubeVideoId ||
        `${dubResult.sourceMode}:${dubResult.videoTitle || 'video'}:${Math.round(dubResult.videoDurationSeconds || 0)}`;
      return `${sourceId}|${dubResult.targetLanguage}|${vMode}|${voice}|${model}|${win.index}|${win.startSec}-${win.endSec}`;
    },
    []
  );

  const ensureYtWindowLoaded = useCallback(
    async (
      dubResult: VideoDubResult,
      win: DubTimelineWindowSpec,
      vMode: 'auto-multi' | 'single',
      voice: string,
      model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts',
      totalDurationSec: number,
      bypassCache = false
    ): Promise<CachedDubWindow> => {
      const key = makeWindowCacheKey(dubResult, win, vMode, voice, model);
      if (!bypassCache) {
        const existing = ytWindowCacheRef.current.get(key);
        if (existing) return existing;
        const inflight = ytWindowInFlightRef.current.get(key);
        if (inflight) return inflight;
      }

      const signal = windowAbortRef.current?.signal;
      const promise = synthesizeVideoTimelineWindowApi(
        {
          segments: dubResult.segments.map((s) => ({
            id: s.id,
            startSec: s.startSec,
            endSec: s.endSec,
            speakerId: s.speakerId,
            voiceName: s.voiceName,
            translatedText: s.translatedText,
          })),
          language: dubResult.targetLanguage,
          voiceMode: vMode,
          preferredVoice: voice,
          ttsModel: model,
          windowStartSec: win.startSec,
          windowEndSec: win.endSec,
          videoDurationSeconds: Math.max(totalDurationSec, win.endSec),
          bypassCache,
        },
        signal
      )
        .then(async (res) => {
          let verifiedBlobUrl: string | undefined;
          let verifiedDuration = res.durationSeconds || win.endSec - win.startSec;

          if (res.hasSpeech && res.audioBase64) {
            const verified = await createAndVerifyWavBlobUrl(
              res.audioBase64,
              res.mimeType || 'audio/wav',
              res.durationSeconds || 0
            );
            verifiedBlobUrl = verified.blobUrl;
            verifiedDuration = verified.durationSeconds;
          }

          const entry: CachedDubWindow = {
            index: win.index,
            startSec: res.windowStartSec,
            endSec: res.windowEndSec,
            hasSpeech: Boolean(verifiedBlobUrl),
            blobUrl: verifiedBlobUrl,
            durationSeconds: verifiedDuration,
            modelUsed: res.modelUsed,
          };
          ytWindowCacheRef.current.set(key, entry);
          if (win.index === 0 || entry.hasSpeech) {
            setYtAudioReady(true);
          }
          return entry;
        })
        .finally(() => {
          ytWindowInFlightRef.current.delete(key);
        });

      ytWindowInFlightRef.current.set(key, promise);
      return promise;
    },
    [makeWindowCacheKey]
  );

  // Measure REAL completed audio coverage strictly from verified cached windows (never faked!)
  const computeRealQueueMetrics = useCallback(
    (
      dubResult: VideoDubResult,
      windows: DubTimelineWindowSpec[],
      vMode: 'auto-multi' | 'single',
      voice: string,
      model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'
    ) => {
      const videoDurationSec = Math.max(
        dubResult.videoDurationSeconds || 0,
        windows[windows.length - 1]?.endSec || 0
      );
      const translatedSec = Number(
        Math.min(
          videoDurationSec,
          dubResult.transcriptCoveredSeconds ||
            dubResult.segments[dubResult.segments.length - 1]?.endSec ||
            0
        ).toFixed(2)
      );
      let completedWindows = 0;
      let audioGeneratedSec = 0;
      for (const w of windows) {
        const k = makeWindowCacheKey(dubResult, w, vMode, voice, model);
        if (ytWindowCacheRef.current.has(k)) {
          completedWindows += 1;
          audioGeneratedSec += Math.max(0, w.endSec - w.startSec);
        }
      }
      return {
        videoDurationSec: Number(videoDurationSec.toFixed(2)),
        translatedSec,
        audioGeneratedSec: Number(Math.min(videoDurationSec, audioGeneratedSec).toFixed(2)),
        completedWindows,
        totalWindows: windows.length,
      };
    },
    [makeWindowCacheKey]
  );

  // Queue-based background processor: continuously generates ALL remaining windows across the
  // entire video (e.g. 00:00 -> 22:00), prioritizes the active/seeked timestamp, preserves every
  // completed window on partial failure, retries transient errors once, and pauses honestly on quota.
  const startFullVideoDubQueue = useCallback(
    (
      dubResult: VideoDubResult,
      windows: DubTimelineWindowSpec[],
      prioritySec = 0,
      overrideConfig?: {
        vMode?: 'auto-multi' | 'single';
        voice?: string;
        model?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
      }
    ) => {
      if (!windows.length || isSameLanguageResult(dubResult)) return;
      const vMode = overrideConfig?.vMode ?? voiceMode;
      const voice = overrideConfig?.voice ?? preferredVoice;
      const model = overrideConfig?.model ?? ttsModel;
      const runId = ++dubQueueRunIdRef.current;

      const totalDur = Math.max(
        dubResult.videoDurationSeconds || 0,
        windows[windows.length - 1]?.endSec || 0
      );

      // Build processing order: active/seeked window first, then upcoming windows to end, then earlier gaps
      const startWin = getWindowForTime(windows, Math.max(0, prioritySec));
      const startIdx = startWin ? startWin.index : 0;
      const ordered = [
        ...windows.slice(startIdx),
        ...windows.slice(0, startIdx),
      ];

      const pushState = (
        status: DubQueueProgressState['status'],
        failedIndices: number[],
        statusMessage: string | null
      ) => {
        if (!ytMountedRef.current || dubQueueRunIdRef.current !== runId) return;
        const m = computeRealQueueMetrics(dubResult, windows, vMode, voice, model);
        const isAllDone = m.totalWindows > 0 && m.completedWindows >= m.totalWindows;
        setDubQueueState({
          status: isAllDone ? 'complete' : status,
          ...m,
          failedWindowIndices: failedIndices,
          statusMessage: isAllDone
            ? `Complete ${dubResult.targetLanguage} audio ready (${formatClock(m.videoDurationSec)} / ${formatClock(m.videoDurationSec)}).`
            : statusMessage,
        });
      };

      void (async () => {
        const failedIndices: number[] = [];
        pushState('running', [], 'Generating remaining translated audio segments in background...');

        for (const win of ordered) {
          if (!ytMountedRef.current || dubQueueRunIdRef.current !== runId) return;
          const k = makeWindowCacheKey(dubResult, win, vMode, voice, model);
          if (ytWindowCacheRef.current.has(k)) {
            continue;
          }

          let succeeded = false;
          for (let attempt = 1; attempt <= 2; attempt++) {
            if (!ytMountedRef.current || dubQueueRunIdRef.current !== runId) return;
            try {
              await ensureYtWindowLoaded(dubResult, win, vMode, voice, model, totalDur);
              succeeded = true;
              break;
            } catch (err: unknown) {
              const errCode = (err as { code?: string; isQuotaError?: boolean } | null)?.code;
              const isQuota =
                Boolean((err as { isQuotaError?: boolean } | null)?.isQuotaError) ||
                errCode === 'QUOTA_EXHAUSTED' ||
                errCode === 'BILLING_REQUIRED';
              if (errCode === 'CANCELLED') return;
              if (isQuota) {
                const m = computeRealQueueMetrics(dubResult, windows, vMode, voice, model);
                pushState(
                  'quota_paused',
                  windows
                    .filter((w) => !ytWindowCacheRef.current.has(makeWindowCacheKey(dubResult, w, vMode, voice, model)))
                    .map((w) => w.index),
                  `Server TTS quota reached after generating ${formatClock(m.audioGeneratedSec)} of ${formatClock(m.videoDurationSec)}. Completed segments are preserved — click Resume Remaining when quota resets.`
                );
                return;
              }
              if (attempt === 1) {
                await new Promise((r) => setTimeout(r, 1500));
              } else {
                failedIndices.push(win.index);
              }
            }
          }

          if (succeeded) {
            pushState(
              'running',
              failedIndices,
              'Generating remaining translated audio segments in background...'
            );
          }
          // Gentle pacing between background windows so playback stays smooth and API limits stay happy
          if (ytMountedRef.current && dubQueueRunIdRef.current === runId) {
            await new Promise((r) => setTimeout(r, 250));
          }
        }

        if (failedIndices.length > 0) {
          const m = computeRealQueueMetrics(dubResult, windows, vMode, voice, model);
          pushState(
            'partial',
            failedIndices,
            `Generated ${formatClock(m.audioGeneratedSec)} of ${formatClock(m.videoDurationSec)} (${failedIndices.length} segment${failedIndices.length === 1 ? '' : 's'} failed). Completed audio is preserved — click Resume Remaining to retry.`
          );
        } else {
          pushState('complete', [], null);
        }
      })();
    },
    [voiceMode, preferredVoice, ttsModel, makeWindowCacheKey, ensureYtWindowLoaded, computeRealQueueMetrics]
  );

  // SINGLE UNIFIED MUTE/UNMUTE AUTHORITY for official YouTube IFrame player.
  // - Case A (sameLanguage === true OR Original Audio Mode): ALWAYS audible unless user clicked Mute.
  // - Case B (Translated Audio Mode, different language): mute original YouTube audio ONLY once
  //   verified translated audio is ready (or active browser voice fallback is running) and error-free.
  useEffect(() => {
    const yt = ytPlayerRef.current;
    if (!yt) return;

    const sameLang = isSameLanguageResult(result);
    const shouldMuteOriginalForDub =
      result?.sourceMode === 'youtube' &&
      !sameLang &&
      audioTrackMode === 'translated' &&
      (ytAudioReady || ytBrowserFallback) &&
      !ytAudioError;

    if (shouldMuteOriginalForDub) {
      yt.mute();
      yt.setPlaybackRate(playbackRate);
    } else {
      if (audioTrackMode === 'original' || sameLang) {
        ytAutoPausedForBufferRef.current = false;
        ytWaitingWindowKeyRef.current = null;
        stopYtDubbedAudio(false);
      }
      if (muted) {
        yt.mute();
      } else {
        yt.unMute();
        yt.setVolume(Math.max(0, Math.min(100, Math.round(volume * 100))));
      }
      yt.setPlaybackRate(playbackRate);
    }
  }, [
    audioTrackMode,
    ytAudioReady,
    ytBrowserFallback,
    ytAudioError,
    result,
    playbackRate,
    muted,
    volume,
    stopYtDubbedAudio,
  ]);

  // Update dedicated YouTube dubbed audio element volume/mute/speed immediately
  useEffect(() => {
    const audio = ytDubAudioRef.current;
    if (audio) {
      audio.volume = muted ? 0 : volume;
      audio.muted = muted;
      audio.playbackRate = playbackRate;
    }
  }, [muted, volume, playbackRate]);

  // Continuous Windowed Timeline Dubbing Synchronization Engine for YouTube Mode
  useEffect(() => {
    if (
      result?.sourceMode !== 'youtube' ||
      isSameLanguageResult(result) ||
      audioTrackMode !== 'translated' ||
      !result.segments.length ||
      !ytTimelineWindows.length
    ) {
      return;
    }

    const yt = ytPlayerRef.current;
    // Mute original YouTube audio only once translated audio is verified ready & error-free
    if ((ytAudioReady || ytBrowserFallback) && !ytAudioError) {
      yt?.mute();
    } else if (!muted) {
      yt?.unMute();
      yt?.setVolume(Math.max(0, Math.min(100, Math.round(volume * 100))));
    }

    const totalDur = Math.max(
      duration || 0,
      result.videoDurationSeconds || 0,
      result.segments[result.segments.length - 1]?.endSec || 0
    );

    const activeWin = getWindowForTime(ytTimelineWindows, currentTime);
    if (!activeWin) return;

    const activeKey = makeWindowCacheKey(
      result,
      activeWin,
      voiceMode,
      preferredVoice,
      ttsModel
    );

    // Continuous, ordered Browser Speech fallback queue (groups sentences smoothly instead of reading choppy captions)
    if (ytBrowserFallback && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      const groups = buildContinuousSpeechGroups(result.segments);
      if (!groups.length) return;

      const delta = Math.abs(currentTime - ytLastTimeRef.current);
      const isSeek = delta > 1.3;
      ytLastTimeRef.current = currentTime;

      if (ytPlayerState === 'paused' || ytPlayerState === 'ended') {
        if (ytPlayerState === 'ended') {
          try {
            synth.cancel();
          } catch {
            // Ignore
          }
          ytSpeechActiveRef.current = false;
          ytSpeechGroupIdxRef.current = -1;
          setYtSpeakingSegId(null);
        } else {
          try {
            if (synth.speaking && !synth.paused) synth.pause();
          } catch {
            // Ignore
          }
        }
        return;
      }

      if (ytPlayerState !== 'playing') return;

      startBrowserSpeechAtTime(result, currentTime, isSeek);
      return;
    }

    // Track active segment strictly for subtle visual highlight (never triggers separate speech!)
    const matchedSeg = result.segments.find(
      (s) => currentTime >= s.startSec - 0.15 && currentTime <= s.endSec + 0.2
    );
    setYtSpeakingSegId(matchedSeg && ytPlayerState === 'playing' ? matchedSeg.id : null);

    // Look-ahead background prefetch: always prepare next window before playback arrives
    const nextWin = ytTimelineWindows[activeWin.index + 1];
    if (nextWin) {
      const nextKey = makeWindowCacheKey(result, nextWin, voiceMode, preferredVoice, ttsModel);
      if (!ytWindowCacheRef.current.has(nextKey) && !ytWindowInFlightRef.current.has(nextKey)) {
        void ensureYtWindowLoaded(
          result,
          nextWin,
          voiceMode,
          preferredVoice,
          ttsModel,
          totalDur
        ).catch(() => {});
      }
    }

    const audio = ytDubAudioRef.current;
    const seekJump = Math.abs(currentTime - ytLastTimeRef.current) > 1.0;
    ytLastTimeRef.current = currentTime;

    const cached = ytWindowCacheRef.current.get(activeKey);

    // If user paused manually (not our buffer-wait pause), keep audio frozen in lockstep
    if (ytPlayerState === 'paused' || ytPlayerState === 'ended') {
      if (!ytAutoPausedForBufferRef.current) {
        if (audio && !audio.paused) {
          audio.pause();
        }
        if (ytPlayerState === 'ended' && audio) {
          audio.currentTime = 0;
        }
      }
      return;
    }

    if (ytPlayerState === 'buffering') {
      if (audio && !audio.paused) {
        audio.pause();
      }
      return;
    }

    // If user is on unstarted state before clicking Play, keep audio ready on Window 0 without auto-playing
    if (ytPlayerState === 'unstarted') {
      if (audio && cached?.hasSpeech && cached.blobUrl && ytLoadedWindowKeyRef.current !== activeKey) {
        audio.src = cached.blobUrl;
        audio.preload = 'auto';
        audio.load();
        audio.playbackRate = playbackRate;
        audio.volume = muted ? 0 : volume;
        audio.muted = muted;
        ytLoadedWindowKeyRef.current = activeKey;
      }
      return;
    }

    // ytPlayerState === 'playing' from here down
    if (cached) {
      ytWaitingWindowKeyRef.current = null;
      ytAutoPausedForBufferRef.current = false;
      setYtAudioLoading(false);

      if (!cached.hasSpeech || !cached.blobUrl) {
        if (audio && !audio.paused) audio.pause();
        return;
      }
      if (!audio) return;

      const switchingWindow = ytLoadedWindowKeyRef.current !== activeKey;
      const expectedLocal = Math.max(0, currentTime - cached.startSec);
      const maxLocal =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : cached.durationSeconds;
      const targetLocal = Math.min(expectedLocal, Math.max(0, maxLocal - 0.05));

      if (switchingWindow) {
        audio.src = cached.blobUrl;
        audio.preload = 'auto';
        audio.load();
        ytLoadedWindowKeyRef.current = activeKey;
        // Apply seek once metadata is ready so browsers never silently drop the seek to 0:00
        const applyInitialSeek = () => {
          try {
            const safeMax =
              Number.isFinite(audio.duration) && audio.duration > 0
                ? audio.duration
                : cached.durationSeconds;
            audio.currentTime = Math.min(expectedLocal, Math.max(0, safeMax - 0.05));
          } catch {
            // Will align cleanly on next tick
          }
        };
        if (audio.readyState >= 1) {
          applyInitialSeek();
        } else {
          audio.addEventListener('loadedmetadata', applyInitialSeek, { once: true });
        }
      } else if (
        audio.readyState >= 1 &&
        (seekJump || Math.abs(audio.currentTime - expectedLocal) > 0.14)
      ) {
        try {
          audio.currentTime = targetLocal;
        } catch {
          // Audio metadata may still be initializing; will sync next tick
        }
      }

      audio.volume = muted ? 0 : volume;
      audio.muted = muted;
      audio.playbackRate = playbackRate;

      if (audio.paused && expectedLocal < maxLocal - 0.08) {
        yt?.mute();
        audio.play().catch((playErr: unknown) => {
          const isNotAllowed =
            playErr instanceof DOMException && playErr.name === 'NotAllowedError';
          yt?.pause();
          yt?.mute();
          setYtAudioError(
            isNotAllowed
              ? `Browser blocked autoplay of ${result.targetLanguage} audio. Click Play ${result.targetLanguage} below to start synchronized playback, or choose Original Audio.`
              : `Could not play the ${result.targetLanguage} audio track. Original ${result.detectedLanguage} audio was NOT automatically enabled — click Retry Buffering, Use Continuous Browser Voice, or Play Original Audio.`
          );
        });
      }
      return;
    }

    // Window is NOT yet buffered.
    // CRITICAL FIX: Do NOT tie cancellation to `ytPlayerState`! Calling `yt?.pause()` fires
    // YouTube's `onStateChange('paused')`, which previously triggered cleanup `cancelled = true`
    // and silently discarded both success & 429 error callbacks — leaving `ytAudioLoading = true`
    // stuck on "Buffering English dubbing track..." forever.
    if (audio && !audio.paused) {
      audio.pause();
    }
    if (ytWaitingWindowKeyRef.current === activeKey || ytAudioError) {
      return;
    }

    const reqId = ++ytBufferReqIdRef.current;
    ytWaitingWindowKeyRef.current = activeKey;
    ytAutoPausedForBufferRef.current = true;
    setYtAudioLoading(true);
    setYtAudioError(null);
    yt?.pause();

    const bufferTimeout = window.setTimeout(() => {
      if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
      ytBufferReqIdRef.current += 1;
      ytWaitingWindowKeyRef.current = null;
      ytAutoPausedForBufferRef.current = false;
      setYtAudioLoading(false);
      setYtAudioReady(false);
      restoreOriginalYouTubeAudio(true);
      setYtAudioError(
        `${result.targetLanguage} audio timed out while loading. Original ${result.detectedLanguage} audio has been restored — click Retry Buffering to try again.`
      );
    }, 20_000);

    ensureYtWindowLoaded(result, activeWin, voiceMode, preferredVoice, ttsModel, totalDur)
      .then((loaded) => {
        window.clearTimeout(bufferTimeout);
        if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
        ytWaitingWindowKeyRef.current = null;
        setYtAudioLoading(false);

        const shouldAutoResume = ytAutoPausedForBufferRef.current;
        ytAutoPausedForBufferRef.current = false;

        if (audio && loaded.hasSpeech && loaded.blobUrl) {
          audio.src = loaded.blobUrl;
          audio.preload = 'auto';
          audio.load();
          audio.volume = muted ? 0 : volume;
          audio.muted = muted;
          audio.playbackRate = playbackRate;
          ytLoadedWindowKeyRef.current = activeKey;
          const nowTime = yt?.getCurrentTime() ?? currentTime;
          const applySeek = () => {
            try {
              const safeMax =
                Number.isFinite(audio.duration) && audio.duration > 0
                  ? audio.duration
                  : loaded.durationSeconds;
              audio.currentTime = Math.min(
                Math.max(0, nowTime - loaded.startSec),
                Math.max(0, safeMax - 0.05)
              );
            } catch {
              // Aligns cleanly on next tick
            }
          };
          if (audio.readyState >= 1) applySeek();
          else audio.addEventListener('loadedmetadata', applySeek, { once: true });

          if (shouldAutoResume) {
            yt?.mute();
            audio
              .play()
              .then(() => {
                if (ytMountedRef.current && ytBufferReqIdRef.current === reqId) {
                  yt?.play();
                }
              })
              .catch(() => {
                if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                yt?.pause();
                setYtAudioError(
                  `Browser blocked autoplay of ${result.targetLanguage} audio. Click Play ${result.targetLanguage} below to start synchronized playback.`
                );
              });
          }
        } else if (shouldAutoResume) {
          yt?.mute();
          yt?.play();
        }
      })
      .catch((err: unknown) => {
        window.clearTimeout(bufferTimeout);
        if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
        ytWaitingWindowKeyRef.current = null;
        ytAutoPausedForBufferRef.current = false;
        setYtAudioLoading(false);
        setYtAudioReady(false);
        restoreOriginalYouTubeAudio(true);
        const msg =
          err instanceof Error
            ? err.message
            : `Could not synthesize ${result.targetLanguage} audio for this section.`;
        setYtAudioError(
          `${msg} Original ${result.detectedLanguage} audio has been restored so the video stays audible.`
        );
      });
  }, [
    currentTime,
    duration,
    ytPlayerState,
    audioTrackMode,
    ytAudioReady,
    ytAudioError,
    result,
    ytTimelineWindows,
    voiceMode,
    preferredVoice,
    ttsModel,
    playbackRate,
    volume,
    muted,
    ytBrowserFallback,
    ytRetryNonce,
    makeWindowCacheKey,
    ensureYtWindowLoaded,
    stopYtDubbedAudio,
    startBrowserSpeechAtTime,
    restoreOriginalYouTubeAudio,
  ]);

  // Keep HTML5 original video & translated WAV track muting, volume, and playbackRate synchronized
  // Never mute original video audio unless translated WAV is verified ready and error-free!
  useEffect(() => {
    const video = videoRef.current;
    const audio = dubAudioRef.current;
    const useTranslated =
      Boolean(result?.audioReplacementSupported) &&
      audioTrackMode === 'translated' &&
      Boolean(dubAudioUrl) &&
      !audioSyncError;

    if (video) {
      video.playbackRate = playbackRate;
      video.muted = useTranslated ? true : muted;
      video.volume = useTranslated ? 0 : volume;
    }

    if (audio) {
      audio.playbackRate = playbackRate;
      audio.muted = useTranslated ? muted : true;
      audio.volume = useTranslated ? volume : 0;

      if (!useTranslated && !audio.paused) {
        audio.pause();
      } else if (useTranslated && video && !video.paused && dubAudioReady) {
        // In progressive multi-window mode, <audio> holds a single 30–50s window clip starting at 0,
        // so syncAudioPosition owns window-local seeking (video.currentTime - window.startSec).
        if (result?.progressiveDubbing) {
          return;
        }
        const applySeek = () => {
          try {
            const safeMax = Number.isFinite(audio.duration) ? audio.duration : video.currentTime + syncOffsetSec;
            const nextT = Math.max(0, Math.min(video.currentTime + syncOffsetSec, safeMax));
            if (Math.abs(audio.currentTime - nextT) > 0.1) {
              audio.currentTime = nextT;
            }
          } catch {
            // Audio not yet seekable; will sync on next timeupdate
          }
        };
        if (audio.readyState >= 1) {
          applySeek();
        } else {
          audio.addEventListener('loadedmetadata', applySeek, { once: true });
        }
        audio.play().catch((err: unknown) => {
          const isNotAllowed =
            err instanceof DOMException && err.name === 'NotAllowedError';
          videoRef.current?.pause();
          if (videoRef.current) videoRef.current.muted = true;
          setAudioSyncError(
            isNotAllowed
              ? 'Browser blocked dubbed audio playback. Click Play to hear translated audio, or switch to Original Audio.'
              : 'Could not play translated audio track. Original audio was NOT automatically enabled — click Original Audio or Regenerate.'
          );
        });
      }
    }
  }, [audioTrackMode, dubAudioUrl, dubAudioReady, audioSyncError, muted, volume, playbackRate, syncOffsetSec, result]);

  useEffect(() => {
    const video = videoRef.current;
    const audio = dubAudioRef.current;
    if (!video || !audio || audioTrackMode !== 'translated' || !dubAudioUrl) return;
    let desired = 0;
    if (result?.progressiveDubbing && ytTimelineWindows.length > 0) {
      const activeWin = getWindowForTime(ytTimelineWindows, video.currentTime);
      if (!activeWin) return;
      const activeKey = makeWindowCacheKey(result, activeWin, voiceMode, preferredVoice, ttsModel);
      const cached = ytWindowCacheRef.current.get(activeKey);
      if (!cached || !cached.hasSpeech || html5LoadedWindowKeyRef.current !== activeKey) return;
      const maxWin = Number.isFinite(audio.duration) ? audio.duration : cached.durationSeconds;
      desired = Math.max(0, Math.min(video.currentTime - cached.startSec + syncOffsetSec, maxWin));
    } else {
      const maxTime = Number.isFinite(audio.duration) ? audio.duration : duration || 0;
      desired = Math.max(0, Math.min(video.currentTime + syncOffsetSec, maxTime));
    }
    if (Math.abs(audio.currentTime - desired) > 0.04) {
      try {
        audio.currentTime = desired;
      } catch {
        // Ignore if audio metadata is still loading
      }
    }
  }, [
    syncOffsetSec,
    audioTrackMode,
    dubAudioUrl,
    duration,
    result,
    ytTimelineWindows,
    makeWindowCacheKey,
    voiceMode,
    preferredVoice,
    ttsModel,
  ]);

  // Separate handler for URL text change — NEVER touches file upload validation!
  const handleUrlInputChange = (nextVal: string) => {
    setVideoUrlInput(nextVal);
    setUrlCheck(null);
    setError(null);

    const parsed = parseYouTubeUrlClient(nextVal);
    if (parsed.videoId) {
      // Immediately switch cleanly into YouTube preview without file validation
      setSelectedFile(null);
      setVideoPreviewUrl((prev) => {
        if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
        return '';
      });
      setActiveYouTubeId(parsed.videoId);
      if (result && result.youtubeVideoId !== parsed.videoId) {
        setResult(null);
      }
    } else if (!nextVal.trim()) {
      setActiveYouTubeId('');
    }
  };

  // Separate handler for uploaded video file selection ONLY
  const handleSelectVideoFile = useCallback((file: File | null) => {
    if (!file) return;
    setError(null);
    setUrlCheck(null);

    const dotIdx = file.name.lastIndexOf('.');
    const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : '';
    const isVideo = ACCEPTED_VIDEO_EXTENSIONS.includes(ext) || file.type.startsWith('video/');
    if (!isVideo) {
      setError({
        message:
          'Unsupported uploaded file format. Please upload an MP4, MOV, WebM, MKV, M4V, or AVI file.',
        code: 'UNSUPPORTED_FILE_FORMAT',
        retryable: false,
        suggestion:
          'If you want to translate a YouTube video link instead of a local file, switch to the YouTube / Video Link tab.',
      });
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      setError({
        message: `This video is ${(file.size / (1024 * 1024)).toFixed(1)} MB, exceeding the 150 MB upload limit. Please compress or trim the file.`,
        code: 'INVALID_REQUEST',
        retryable: false,
      });
      return;
    }

    // Clear URL/YouTube state when entering Authorised Upload Mode
    setActiveYouTubeId('');
    setVideoUrlInput('');
    setResult(null);
    html5LoadedWindowKeyRef.current = null;
    html5BufferingKeyRef.current = null;
    clearYtSegmentAudioCache();
    setDubAudioUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return '';
    });
    setAudioTrackMode('original');
    setSyncOffsetSec(0);
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
    setAudioSyncError(null);

    const nextUrl = URL.createObjectURL(file);
    setVideoPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return nextUrl;
    });
    setSelectedFile(file);
    setInputTab('upload');
  }, []);

  const handleClearAll = () => {
    videoRef.current?.pause();
    dubAudioRef.current?.pause();
    html5LoadedWindowKeyRef.current = null;
    html5BufferingKeyRef.current = null;
    clearYtSegmentAudioCache();

    setSelectedFile(null);
    setVideoUrlInput('');
    setActiveYouTubeId('');
    setUrlCheck(null);
    setResult(null);
    setProgress(null);
    setError(null);
    setAudioSyncError(null);
    setDubAudioReady(false);
    setYtAudioError(null);
    setYtBrowserFallback(false);
    setYtPlayerState('unstarted');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setSyncOffsetSec(0);
    setAudioTrackMode('original');
    setMuted(false);

    setVideoPreviewUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return '';
    });
    setDubAudioUrl((prev) => {
      if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
      return '';
    });
    if (fileInputRef.current) fileInputRef.current.value = '';
    try {
      sessionStorage.removeItem(YT_SESSION_KEY);
    } catch {
      // Ignore storage error
    }
  };

  const handleCheckUrl = async () => {
    const trimmed = videoUrlInput.trim();
    if (!trimmed) {
      setError({
        message: 'Please paste a YouTube link or direct video URL first.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
      return;
    }
    setCheckingUrl(true);
    setError(null);
    setUrlCheck(null);
    try {
      const check = await checkVideoUrlApi(trimmed);
      setUrlCheck(check);
      if (check.allowed && check.mode === 'youtube' && check.youtubeVideoId) {
        setSelectedFile(null);
        setVideoPreviewUrl('');
        setActiveYouTubeId(check.youtubeVideoId);
      } else if (check.allowed && check.mode === 'direct-url') {
        setSelectedFile(null);
        setActiveYouTubeId('');
        setResult(null);
        setDubAudioUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return '';
        });
        setAudioTrackMode('original');
        setVideoPreviewUrl(trimmed);
      }
    } catch (err) {
      setError(toApiErrorDetails(err, 'Could not validate the video link.'));
    } finally {
      setCheckingUrl(false);
    }
  };

  /**
   * DEDICATED ACTION 1: Process Video URL (YouTube Link Mode or Direct Playable Video URL)
   * Strictly calls /api/video/process-url — NEVER invokes file-upload validation!
   */
  const handleProcessUrlSubmit = async (bypassCache = false) => {
    const trimmed = videoUrlInput.trim();
    if (!trimmed) {
      setError({
        message: 'Please paste a YouTube video link or direct playable video URL first.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
      return;
    }

    // Immediate client-side YouTube validation (gives clean INVALID_YOUTUBE_URL instead of file errors)
    const ytParsed = parseYouTubeUrlClient(trimmed);
    if (ytParsed.isYouTubeHost && !ytParsed.videoId) {
      setError({
        message:
          'Invalid YouTube URL: no valid 11-character YouTube video ID was found in this link.',
        code: 'INVALID_YOUTUBE_URL',
        retryable: false,
        suggestion:
          'Paste a full link like https://www.youtube.com/watch?v=VIDEO_ID or https://youtu.be/VIDEO_ID.',
      });
      return;
    }

    // Cancel any previous in-flight video processing or TTS window request immediately
    processAbortRef.current?.abort();
    const runController = new AbortController();
    processAbortRef.current = runController;
    clearYtSegmentAudioCache();
    windowAbortRef.current = new AbortController();

    setConverting(true);
    setError(null);
    setYtAudioError(null);
    setAudioSyncError(null);
    setProgress({
      stage: 'validating',
      stepNumber: 1,
      totalSteps: ytParsed.videoId ? 4 : 6,
      percent: 8,
      message: ytParsed.videoId
        ? 'Detecting original language...'
        : 'Validating video URL and preparing processing...',
    });

    try {
      const response = await processVideoUrl(
        {
          url: trimmed,
          sourceLanguage: sourceLanguage.trim() || 'auto',
          targetLanguage: targetLanguage.trim(),
          translationQuality,
          voiceMode,
          preferredVoice,
          ttsModel,
          bypassCache,
        },
        (evt) => {
          if (!runController.signal.aborted) setProgress(evt);
        },
        runController.signal
      );

      if (runController.signal.aborted) return;
      setResult(response);

      if (response.sourceMode === 'youtube' && response.youtubeVideoId) {
        setYtAudioError(null);
        setYtBrowserFallback(false);
        setActiveYouTubeId(response.youtubeVideoId);
        setVideoPreviewUrl('');
        setDubAudioUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return '';
        });

        // CASE A: Detected spoken language === Selected target language -> Original audio, zero TTS calls!
        const sameLanguage = isSameLanguageResult(response);
        setCurrentTime(0);
        setMuted(false);

        if (sameLanguage) {
          setYtAudioLoading(false);
          setYtAudioReady(false);
          setAudioTrackMode('original');
          ytPlayerRef.current?.unMute();
          ytPlayerRef.current?.setVolume(Math.max(10, Math.round(volume * 100)));
          setProgress({
            stage: 'complete',
            stepNumber: 4,
            totalSteps: 4,
            percent: 100,
            message: 'Original and selected languages match.',
          });
          return;
        }

        // CASE B: Translation required -> Fast-check TTS provider availability before attempting Window 0
        const estTotal = Math.max(
          duration || 0,
          response.videoDurationSeconds || 0,
          response.segments[response.segments.length - 1]?.endSec || 0
        );
        const windows = buildDubTimelineWindows(estTotal);
        if (windows.length > 0 && response.segments.length > 0) {
          setProgress({
            stage: 'synthesizing',
            stepNumber: 4,
            totalSteps: 4,
            percent: 88,
            message: 'Generating AI voice...',
            detail: 'Preparing first audio segment...',
          });

          const ttsStatus = await getTtsStatusApi();
          if (runController.signal.aborted) return;

          if (ttsStatus && !ttsStatus.anyServerProviderAvailable) {
            setYtAudioLoading(false);
            setYtAudioReady(false);
            restoreOriginalYouTubeAudio(true);
            const cooldowns = ttsStatus.geminiModels
              .map((m) => m.cooldownRemainingSeconds)
              .filter((s) => Number.isFinite(s) && s > 0);
            const waitSec = cooldowns.length > 0 ? Math.min(...cooldowns) : 0;
            const waitHint = waitSec > 0 ? ` (quota cooldown ~${Math.ceil(waitSec / 60)} min)` : '';
            setYtAudioError(
              `Server AI voice quota is exhausted right now${waitHint} and no backup TTS key is configured. Original ${response.detectedLanguage} audio has been kept active so the video stays audible.`
            );
            setProgress({
              stage: 'complete',
              stepNumber: 4,
              totalSteps: 4,
              percent: 100,
              message: 'Translation unavailable – original audio available.',
            });
            return;
          }

          setYtAudioLoading(true);
          try {
            const win0 = await ensureYtWindowLoaded(
              response,
              windows[0],
              voiceMode,
              preferredVoice,
              ttsModel,
              estTotal,
              bypassCache
            );
            if (runController.signal.aborted) return;
            setYtAudioLoading(false);
            if (ytDubAudioRef.current && win0.hasSpeech && win0.blobUrl) {
              const key0 = makeWindowCacheKey(
                response,
                windows[0],
                voiceMode,
                preferredVoice,
                ttsModel
              );
              const audioEl = ytDubAudioRef.current;
              audioEl.src = win0.blobUrl;
              audioEl.preload = 'auto';
              audioEl.load();
              ytLoadedWindowKeyRef.current = key0;
              ytPlayerRef.current?.seekTo(0, false);
              try {
                audioEl.currentTime = 0;
              } catch {
                // Will align on loadedmetadata
              }
            }
            // Verified playable! Safe to switch to Translated Audio Mode and mute original speech
            setAudioTrackMode('translated');
            setYtAudioReady(true);
            ytPlayerRef.current?.mute();
            const isSingleWindow = windows.length === 1;
            setProgress({
              stage: isSingleWindow ? 'complete' : 'synthesizing',
              stepNumber: 4,
              totalSteps: 4,
              percent: isSingleWindow ? 100 : Math.max(5, Math.round((windows[0].endSec / Math.max(estTotal, 1)) * 100)),
              message: isSingleWindow
                ? 'Complete translated audio ready.'
                : `First segment ready (00:00–${formatClock(windows[0].endSec)}). Generating remaining ${formatClock(Math.max(0, estTotal - windows[0].endSec))} in background...`,
            });
            // Continuously queue ALL remaining windows across the full video duration in the background!
            if (windows.length > 1) {
              startFullVideoDubQueue(response, windows, windows[1].startSec);
            } else {
              const m = computeRealQueueMetrics(response, windows, voiceMode, preferredVoice, ttsModel);
              setDubQueueState({
                status: 'complete',
                ...m,
                failedWindowIndices: [],
                statusMessage: `Complete ${response.targetLanguage} audio ready.`,
              });
            }
          } catch (preloadErr: unknown) {
            if (runController.signal.aborted) return;
            setYtAudioLoading(false);
            const errCode = (preloadErr as { code?: string } | null)?.code;
            if (errCode === 'CANCELLED') return;
            const msg =
              preloadErr instanceof Error
                ? preloadErr.message
                : 'Could not prepare initial dubbed audio track.';
            setYtAudioReady(false);
            restoreOriginalYouTubeAudio(true);
            setYtAudioError(
              `${msg} Original ${response.detectedLanguage} audio has been restored so the video stays audible.`
            );
            setProgress({
              stage: 'complete',
              stepNumber: 4,
              totalSteps: 4,
              percent: 100,
              message: 'Translation unavailable – original audio available.',
            });
          }
        } else {
          setAudioTrackMode('original');
          ytPlayerRef.current?.unMute();
          ytPlayerRef.current?.setVolume(Math.max(10, Math.round(volume * 100)));
          setProgress({
            stage: 'complete',
            stepNumber: 4,
            totalSteps: 4,
            percent: 100,
            message: 'Original audio playing.',
          });
        }
      } else if (isSameLanguageResult(response)) {
        // Direct URL where original language matches target -> play original video audio!
        setDubAudioUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return '';
        });
        setDubAudioReady(false);
        setVideoPreviewUrl(trimmed);
        setAudioTrackMode('original');
        setMuted(false);
        setSyncOffsetSec(0);
        if (videoRef.current) {
          videoRef.current.currentTime = 0;
          videoRef.current.muted = false;
          videoRef.current.volume = volume;
        }
        setCurrentTime(0);
        setProgress({
          stage: 'complete',
          stepNumber: 6,
          totalSteps: 6,
          percent: 100,
          message: 'Original and selected languages match.',
        });
      } else if (response.audioReplacementSupported && response.audioBase64) {
        const verified = await createAndVerifyWavBlobUrl(
          response.audioBase64,
          response.mimeType || 'audio/wav',
          response.videoDurationSeconds || 0
        );
        if (runController.signal.aborted) {
          URL.revokeObjectURL(verified.blobUrl);
          return;
        }
        setDubAudioUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return verified.blobUrl;
        });
        setDubAudioReady(true);
        setVideoPreviewUrl(trimmed);
        setAudioTrackMode('translated');
        setMuted(false);
        setSyncOffsetSec(0);
        if (videoRef.current) {
          videoRef.current.currentTime = 0;
          videoRef.current.muted = true;
        }
        setCurrentTime(0);
        setProgress({
          stage: 'complete',
          stepNumber: 6,
          totalSteps: 6,
          percent: 100,
          message: 'Translated audio ready.',
        });
      }
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (runController.signal.aborted || code === 'CANCELLED') return;
      setError(toApiErrorDetails(err, 'Could not process the video URL.'));
    } finally {
      if (processAbortRef.current === runController) {
        setConverting(false);
      }
    }
  };

  /**
   * DEDICATED ACTION 2: Process Authorised Uploaded Video File
   * Strictly calls /api/video/process-upload for full audio-only replacement!
   */
  const handleProcessUploadSubmit = async (bypassCache = false) => {
    if (!selectedFile) {
      setError({
        message: 'Please select an authorised video file (MP4, MOV, WebM, MKV, M4V, or AVI) first.',
        code: 'INVALID_REQUEST',
        retryable: false,
      });
      return;
    }

    videoRef.current?.pause();
    dubAudioRef.current?.pause();
    setIsPlaying(false);
    setConverting(true);
    setError(null);
    setAudioSyncError(null);
    processAbortRef.current?.abort();
    const uploadController = new AbortController();
    processAbortRef.current = uploadController;

    setResult(null);
    setProgress({
      stage: 'validating',
      stepNumber: 1,
      totalSteps: 6,
      percent: 5,
      message: 'Detecting original language...',
    });

    try {
      const dubResult = await processUploadedVideo(
        {
          file: selectedFile,
          sourceLanguage: sourceLanguage.trim() || 'auto',
          targetLanguage: targetLanguage.trim(),
          translationQuality,
          voiceMode,
          preferredVoice,
          ttsModel,
          bypassCache,
        },
        (evt) => {
          if (!uploadController.signal.aborted) setProgress(evt);
        }
      );
      if (uploadController.signal.aborted) return;

      const sameLang = isSameLanguageResult(dubResult);
      setDubAudioReady(false);
      html5LoadedWindowKeyRef.current = null;
      html5BufferingKeyRef.current = null;

      if (sameLang) {
        setDubAudioUrl((prev) => {
          if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
          return '';
        });
        setResult(dubResult);
        setAudioTrackMode('original');
        setMuted(false);
        setSyncOffsetSec(0);
        if (videoRef.current) {
          videoRef.current.currentTime = 0;
          videoRef.current.muted = false;
          videoRef.current.volume = volume;
        }
        setCurrentTime(0);
        setProgress({
          stage: 'complete',
          stepNumber: 6,
          totalSteps: 6,
          percent: 100,
          message: 'Original and selected languages match.',
        });
        return;
      }

      // Progressive Full-Video Queue Mode (handles 22+ min uploads without 50s truncation or timeouts!)
      if (dubResult.progressiveDubbing && dubResult.segments.length > 0) {
        clearYtSegmentAudioCache();
        setResult(dubResult);
        setAudioTrackMode('original'); // Keep original audio audible until Window 0 is verified playable!
        setMuted(false);
        setSyncOffsetSec(0);
        setCurrentTime(0);
        if (videoRef.current) {
          videoRef.current.currentTime = 0;
          videoRef.current.muted = false;
          videoRef.current.volume = volume;
        }

        const totalDur = Math.max(
          dubResult.videoDurationSeconds || 0,
          dubResult.segments[dubResult.segments.length - 1]?.endSec || 0
        );
        const windows = buildDubTimelineWindows(totalDur);
        const win0 = windows[0];
        const key0 = makeWindowCacheKey(dubResult, win0, voiceMode, preferredVoice, ttsModel);

        setDubQueueState({
          status: 'running',
          videoDurationSec: Number(totalDur.toFixed(2)),
          translatedSec: Number(
            Math.min(
              totalDur,
              dubResult.transcriptCoveredSeconds ||
                dubResult.segments[dubResult.segments.length - 1]?.endSec ||
                0
            ).toFixed(2)
          ),
          audioGeneratedSec: 0,
          completedWindows: 0,
          totalWindows: windows.length,
          failedWindowIndices: [],
          statusMessage: `Preparing first ${dubResult.targetLanguage} segment (00:00–${formatClock(win0.endSec)})...`,
        });

        setProgress({
          stage: 'synthesizing',
          stepNumber: 4,
          totalSteps: 6,
          percent: 65,
          message: `Generating first ${dubResult.targetLanguage} audio segment (00:00–${formatClock(win0.endSec)})...`,
        });

        try {
          const loaded0 = await ensureYtWindowLoaded(
            dubResult,
            win0,
            voiceMode,
            preferredVoice,
            ttsModel,
            totalDur,
            bypassCache
          );
          if (uploadController.signal.aborted) return;

          if (loaded0.hasSpeech && loaded0.blobUrl) {
            setDubAudioUrl(loaded0.blobUrl);
            html5LoadedWindowKeyRef.current = key0;
            setDubAudioReady(true);
            setAudioTrackMode('translated');
            if (videoRef.current) {
              videoRef.current.currentTime = 0;
              videoRef.current.muted = true;
              videoRef.current.volume = 0;
            }
          }
          const isSingle = windows.length === 1;
          setProgress({
            stage: isSingle ? 'complete' : 'synthesizing',
            stepNumber: isSingle ? 6 : 5,
            totalSteps: 6,
            percent: isSingle
              ? 100
              : Math.max(66, Math.round(65 + (win0.endSec / Math.max(totalDur, 1)) * 35)),
            message: isSingle
              ? `Complete ${dubResult.targetLanguage} audio ready.`
              : `First segment ready (00:00–${formatClock(win0.endSec)}). Generating remaining ${formatClock(Math.max(0, totalDur - win0.endSec))} in background...`,
          });
          // Continuously queue ALL remaining 50s windows until the entire video duration is complete!
          if (windows.length > 1) {
            startFullVideoDubQueue(dubResult, windows, windows[1].startSec);
          } else {
            const m = computeRealQueueMetrics(dubResult, windows, voiceMode, preferredVoice, ttsModel);
            setDubQueueState({
              status: 'complete',
              ...m,
              failedWindowIndices: [],
              statusMessage: `Complete ${dubResult.targetLanguage} audio ready.`,
            });
          }
        } catch (win0Err: unknown) {
          if (uploadController.signal.aborted) return;
          const errMsg =
            win0Err instanceof Error
              ? win0Err.message
              : `Could not generate ${dubResult.targetLanguage} audio.`;
          setDubAudioReady(false);
          setAudioTrackMode('original');
          if (videoRef.current) {
            videoRef.current.muted = false;
            videoRef.current.volume = volume;
          }
          setAudioSyncError(`${errMsg} Original ${dubResult.detectedLanguage} audio remains active.`);
          setDubQueueState({
            status: 'quota_paused',
            videoDurationSec: Number(totalDur.toFixed(2)),
            translatedSec: Number(
              Math.min(
                totalDur,
                dubResult.transcriptCoveredSeconds ||
                  dubResult.segments[dubResult.segments.length - 1]?.endSec ||
                  0
              ).toFixed(2)
            ),
            audioGeneratedSec: 0,
            completedWindows: 0,
            totalWindows: windows.length,
            failedWindowIndices: windows.map((w) => w.index),
            statusMessage: `${errMsg} Click Resume Remaining when ready.`,
          });
        }
        return;
      }

      // Legacy single-WAV upload fallback
      let verifiedOk = false;
      if (dubResult.audioBase64) {
        try {
          const verified = await createAndVerifyWavBlobUrl(
            dubResult.audioBase64,
            dubResult.mimeType || 'audio/wav',
            dubResult.videoDurationSeconds || 0
          );
          setDubAudioUrl((prev) => {
            if (prev && prev.startsWith('blob:')) URL.revokeObjectURL(prev);
            return verified.blobUrl;
          });
          setDubAudioReady(true);
          verifiedOk = true;
        } catch (audioErr: unknown) {
          setDubAudioUrl('');
          setAudioSyncError(
            audioErr instanceof Error
              ? `${audioErr.message} Playing original audio instead.`
              : 'Translated audio could not be decoded. Playing original audio instead.'
          );
        }
      }

      setResult(dubResult);
      setAudioTrackMode(verifiedOk ? 'translated' : 'original');
      setMuted(false);
      setSyncOffsetSec(0);

      if (videoRef.current) {
        videoRef.current.currentTime = 0;
        videoRef.current.muted = verifiedOk;
        videoRef.current.volume = verifiedOk ? 0 : volume;
      }
      setCurrentTime(0);
    } catch (err) {
      if (uploadController.signal.aborted) return;
      setError(toApiErrorDetails(err, 'Failed to convert uploaded video audio.'));
    } finally {
      if (processAbortRef.current === uploadController) {
        setConverting(false);
      }
    }
  };

  const handlePrimaryAction = (bypassCache = false) => {
    if (inputTab === 'url') {
      void handleProcessUrlSubmit(bypassCache);
    } else {
      void handleProcessUploadSubmit(bypassCache);
    }
  };

  // HTML5 Unified Player Sync Engine (handles BOTH progressive multi-window uploads AND single-WAV uploads)
  const syncAudioPosition = useCallback(
    (shouldPlay: boolean) => {
      const video = videoRef.current;
      const audio = dubAudioRef.current;
      if (!video || !audio || audioTrackMode !== 'translated') return;

      // Progressive multi-window upload mode (supports full 22+ minute videos cleanly!)
      if (result?.progressiveDubbing && ytTimelineWindows.length > 0) {
        const activeWin = getWindowForTime(ytTimelineWindows, video.currentTime);
        if (!activeWin) return;
        const activeKey = makeWindowCacheKey(result, activeWin, voiceMode, preferredVoice, ttsModel);
        const cached = ytWindowCacheRef.current.get(activeKey);

        if (!cached) {
          // Prioritize this seeked/active window immediately in the background queue!
          if (!audio.paused) audio.pause();
          if (html5BufferingKeyRef.current !== activeKey) {
            html5BufferingKeyRef.current = activeKey;
            const totalDur = Math.max(
              video.duration || 0,
              result.videoDurationSeconds || 0,
              ytTimelineWindows[ytTimelineWindows.length - 1]?.endSec || 0
            );
            setAudioSyncError(null);
            if (!video.paused) video.pause();
            void ensureYtWindowLoaded(result, activeWin, voiceMode, preferredVoice, ttsModel, totalDur)
              .then((loaded) => {
                if (html5BufferingKeyRef.current !== activeKey) return;
                html5BufferingKeyRef.current = null;
                if (loaded.hasSpeech && loaded.blobUrl && dubAudioRef.current) {
                  setDubAudioUrl(loaded.blobUrl);
                  dubAudioRef.current.src = loaded.blobUrl;
                  dubAudioRef.current.preload = 'auto';
                  dubAudioRef.current.load();
                  html5LoadedWindowKeyRef.current = activeKey;
                  setDubAudioReady(true);
                  const localT = Math.max(0, (videoRef.current?.currentTime ?? 0) - loaded.startSec + syncOffsetSec);
                  const applyWinSeek = () => {
                    const el = dubAudioRef.current;
                    if (!el) return;
                    try {
                      const safeMax = Number.isFinite(el.duration)
                        ? el.duration
                        : loaded.durationSeconds;
                      el.currentTime = Math.min(localT, Math.max(0, safeMax - 0.05));
                    } catch {
                      // Syncs on next timeupdate
                    }
                  };
                  if (dubAudioRef.current.readyState >= 1) applyWinSeek();
                  else dubAudioRef.current.addEventListener('loadedmetadata', applyWinSeek, { once: true });
                  dubAudioRef.current.volume = muted ? 0 : volume;
                  dubAudioRef.current.muted = muted;
                  dubAudioRef.current.playbackRate = playbackRate;
                  if (videoRef.current) {
                    videoRef.current.muted = true;
                    dubAudioRef.current
                      .play()
                      .then(() => videoRef.current?.play().catch(() => {}))
                      .catch(() => {});
                  }
                } else if (videoRef.current) {
                  videoRef.current.play().catch(() => {});
                }
                startFullVideoDubQueue(result, ytTimelineWindows, activeWin.endSec);
              })
              .catch((err: unknown) => {
                if (html5BufferingKeyRef.current !== activeKey) return;
                html5BufferingKeyRef.current = null;
                setAudioTrackMode('original');
                if (videoRef.current) {
                  videoRef.current.muted = false;
                  videoRef.current.volume = volume;
                }
                setAudioSyncError(
                  `${err instanceof Error ? err.message : 'Could not load this translated audio segment.'} Original audio restored.`
                );
              });
          }
          return;
        }

        if (!cached.hasSpeech || !cached.blobUrl) {
          if (!audio.paused) audio.pause();
          return;
        }

        const localTarget = Math.max(0, video.currentTime - cached.startSec + syncOffsetSec);
        if (html5LoadedWindowKeyRef.current !== activeKey) {
          setDubAudioUrl(cached.blobUrl);
          audio.src = cached.blobUrl;
          audio.preload = 'auto';
          audio.load();
          html5LoadedWindowKeyRef.current = activeKey;
          setDubAudioReady(true);
          const applyWinSeek = () => {
            try {
              const safeMax = Number.isFinite(audio.duration) ? audio.duration : cached.durationSeconds;
              audio.currentTime = Math.min(localTarget, Math.max(0, safeMax - 0.05));
            } catch {
              // Syncs next tick
            }
          };
          if (audio.readyState >= 1) applyWinSeek();
          else audio.addEventListener('loadedmetadata', applyWinSeek, { once: true });
        } else if (audio.readyState >= 1 && Math.abs(audio.currentTime - localTarget) > 0.12) {
          try {
            const safeMax = Number.isFinite(audio.duration) ? audio.duration : cached.durationSeconds;
            audio.currentTime = Math.min(localTarget, Math.max(0, safeMax - 0.05));
          } catch {
            // Buffer still settling
          }
        }

        audio.volume = muted ? 0 : volume;
        audio.muted = muted;
        audio.playbackRate = playbackRate;
        if (shouldPlay && audio.paused && localTarget < cached.durationSeconds - 0.08) {
          audio.play().catch(() => {});
        } else if (!shouldPlay && !audio.paused) {
          audio.pause();
        }
        return;
      }

      if (!dubAudioUrl) return;
      const maxAudio = Number.isFinite(audio.duration) ? audio.duration : video.duration || 0;
      const desired = Math.max(0, Math.min(video.currentTime + syncOffsetSec, maxAudio));

      const applySeek = () => {
        try {
          const safeMax = Number.isFinite(audio.duration) ? audio.duration : video.duration || 0;
          const nextT = Math.max(0, Math.min(video.currentTime + syncOffsetSec, safeMax));
          if (Math.abs(audio.currentTime - nextT) > 0.08) {
            audio.currentTime = nextT;
          }
        } catch {
          // Ignore while audio buffer initializes
        }
      };

      if (audio.readyState >= 1) {
        applySeek();
      } else {
        audio.addEventListener('loadedmetadata', applySeek, { once: true });
      }

      if (shouldPlay && audio.paused && (audio.readyState < 1 || desired < maxAudio - 0.05)) {
        audio.play().catch(() => {});
      } else if (!shouldPlay && !audio.paused) {
        audio.pause();
      }
    },
    [
      audioTrackMode,
      dubAudioUrl,
      syncOffsetSec,
      result,
      ytTimelineWindows,
      makeWindowCacheKey,
      voiceMode,
      preferredVoice,
      ttsModel,
      ensureYtWindowLoaded,
      muted,
      volume,
      playbackRate,
      startFullVideoDubQueue,
    ]
  );

  const handleVideoPlay = () => {
    setIsPlaying(true);
    if (audioTrackMode === 'translated' && (dubAudioUrl || result?.progressiveDubbing)) {
      if (videoRef.current) videoRef.current.muted = true;
      syncAudioPosition(true);
    }
  };

  const handleVideoPause = () => {
    setIsPlaying(false);
    if (dubAudioRef.current && !dubAudioRef.current.paused) {
      dubAudioRef.current.pause();
    }
  };

  const handleVideoSeeking = () => {
    if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
    syncAudioPosition(!videoRef.current?.paused);
  };

  const handleVideoSeeked = () => {
    if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
    syncAudioPosition(!videoRef.current?.paused);
  };

  const handleVideoTimeUpdate = () => {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);

    if (audioTrackMode === 'translated' && result?.progressiveDubbing && !video.paused) {
      syncAudioPosition(true);
      return;
    }

    const audio = dubAudioRef.current;
    if (audio && audioTrackMode === 'translated' && dubAudioUrl && !video.paused) {
      const maxAudio = Number.isFinite(audio.duration) ? audio.duration : video.duration || 0;
      const expected = Math.max(0, Math.min(video.currentTime + syncOffsetSec, maxAudio));
      if (Math.abs(audio.currentTime - expected) > 0.12) {
        try {
          audio.currentTime = expected;
        } catch {
          // Audio still buffering
        }
      }
      if (audio.paused && expected < maxAudio - 0.1) {
        audio.play().catch(() => {});
      }
    }
  };

  const handleVideoEnded = () => {
    setIsPlaying(false);
    if (dubAudioRef.current) dubAudioRef.current.pause();
  };

  const togglePlayPause = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  };

  const seekTo = (nextSec: number) => {
    const clamped = Math.max(0, nextSec);
    if (result?.sourceMode === 'youtube' || activeYouTubeId) {
      if (ytDubAudioRef.current && ytDubAudioRef.current.paused === false) {
        ytDubAudioRef.current.pause();
      }
      if (ytBrowserFallback && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
        ytSpeechActiveRef.current = false;
        ytSpeechGroupIdxRef.current = -1;
        ytLastTimeRef.current = -999;
      }
      ytLastSpokenIdRef.current = null;
      ytPlayerRef.current?.seekTo(clamped, true);
      setCurrentTime(clamped);
      if (ytBrowserFallback && result && ytPlayerState === 'playing') {
        startBrowserSpeechAtTime(result, clamped, true);
      }
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : duration;
    const finalClamped = Math.max(0, Math.min(clamped, maxDur || 0));
    video.currentTime = finalClamped;
    setCurrentTime(finalClamped);
    syncAudioPosition(!video.paused);
  };

  const handleJumpToSegment = (seg: VideoDubSegment) => {
    seekTo(seg.alignedStartSec);
    if (!activeYouTubeId && videoRef.current && videoRef.current.paused) {
      videoRef.current.play().catch(() => {});
    }
  };

  const toggleFullscreen = async () => {
    const container = playerContainerRef.current;
    if (!container) return;
    try {
      if (!document.fullscreenElement) {
        await container.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen rejected by browser policy
    }
  };

  const handleDownloadTranslatedAudio = () => {
    if (!dubAudioUrl || !result) return;
    const baseName = (selectedFile?.name || result.videoTitle || 'video').replace(/\.[^.]+$/, '');
    const safeLang = result.targetLanguage.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = dubAudioUrl;
    a.download = `${baseName}-${safeLang}-dubbed-audio.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDownloadSubtitles = () => {
    if (!result || result.segments.length === 0) return;
    const srt = buildSrtContent(result.segments, subtitleMode);
    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const baseName = (selectedFile?.name || result.videoTitle || 'video')
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .slice(0, 50);
    const safeLang = result.targetLanguage.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}-${safeLang}-subtitles.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDownloadTranscriptText = () => {
    if (!result) return;
    const content = `Video: ${result.videoTitle || selectedFile?.name || result.canonicalUrl || 'Video'}\nOriginal Language: ${result.detectedLanguage}\nTarget Language: ${result.targetLanguage}\n\n=== TRANSLATED TRANSCRIPT (${result.targetLanguage}) ===\n${result.translatedTranscript}\n\n=== ORIGINAL TRANSCRIPT (${result.detectedLanguage}) ===\n${result.originalTranscript}\n`;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const safeLang = result.targetLanguage.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const a = document.createElement('a');
    a.href = url;
    a.download = `video-transcript-${safeLang}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  // Active segment matching current video/YouTube playback timestamp
  const activeSegment = useMemo(() => {
    if (!result?.segments.length) return null;
    const offset =
      result.audioReplacementSupported && audioTrackMode === 'translated' ? syncOffsetSec : 0;
    const lookupTime = currentTime + offset;
    return (
      result.segments.find(
        (seg) => lookupTime >= seg.alignedStartSec - 0.15 && lookupTime <= seg.alignedEndSec + 0.25
      ) || null
    );
  }, [result, currentTime, audioTrackMode, syncOffsetSec]);

  const showYouTubePlayer = Boolean(activeYouTubeId || result?.youtubeVideoId);
  const showHtml5Player = Boolean(videoPreviewUrl) && !showYouTubePlayer;
  const hasAnySource = showYouTubePlayer || showHtml5Player || Boolean(videoUrlInput.trim());

  const resolvedYouTubeId = result?.youtubeVideoId || activeYouTubeId;

  return (
    <div className="space-y-6">
      {/* Workspace Header & Input Configuration */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-3xl">
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white tracking-tight">
              AI Video Language Converter
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Watch your original video with visuals completely unchanged. Paste a{' '}
              <strong className="text-slate-800 dark:text-slate-100">YouTube link</strong> for
              official playback with synchronized translated subtitles and transcripts, or upload an{' '}
              <strong className="text-slate-800 dark:text-slate-100">authorised video file</strong>{' '}
              for full AI voice audio replacement.
            </p>
          </div>
          {hasAnySource && (
            <button
              type="button"
              onClick={handleClearAll}
              disabled={converting}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-red-400 hover:text-red-700 dark:hover:text-red-400 transition-colors whitespace-nowrap shrink-0 self-start disabled:opacity-50"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Video
            </button>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left 7 cols: Strictly Separated Mode Tabs (YouTube/URL vs Authorised File Upload) */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
              <button
                type="button"
                onClick={() => {
                  setInputTab('url');
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                  inputTab === 'url'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Youtube className="w-3.5 h-3.5" />
                YouTube / Video Link
              </button>
              <button
                type="button"
                onClick={() => {
                  setInputTab('upload');
                  setError(null);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                  inputTab === 'upload'
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                Authorised Video Upload (Full Voice Dubbing)
              </button>
            </div>

            {inputTab === 'url' ? (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="url"
                    value={videoUrlInput}
                    onChange={(e) => handleUrlInputChange(e.target.value)}
                    placeholder="Paste a YouTube link (https://youtube.com/watch?v=...) or direct .mp4 URL..."
                    className="flex-1 px-3.5 py-2.5 text-xs sm:text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                  />
                  <button
                    type="button"
                    onClick={handleCheckUrl}
                    disabled={checkingUrl || converting || !videoUrlInput.trim()}
                    className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 hover:border-blue-600 disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    {checkingUrl ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Verifying...
                      </>
                    ) : (
                      <>
                        <Link2 className="w-3.5 h-3.5" />
                        Verify Link
                      </>
                    )}
                  </button>
                </div>

                {/* Live YouTube Link Detection Feedback */}
                {parsedClientYt.videoId && !urlCheck && (
                  <div className="rounded-lg border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 text-xs text-blue-950 dark:text-blue-100 flex items-start gap-2.5">
                    <Youtube className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-semibold">
                        YouTube Video Detected ({parsedClientYt.videoId}) — Official YouTube Link Mode
                      </p>
                      <p className="opacity-90 leading-relaxed">
                        Original YouTube playback is loaded below using the official YouTube Player.
                        Select your target language and click{' '}
                        <strong>Translate YouTube Speech</strong> for synchronized translated
                        subtitles and timestamped transcripts.
                      </p>
                    </div>
                  </div>
                )}

                {parsedClientYt.isYouTubeHost && !parsedClientYt.videoId && (
                  <div className="rounded-lg border border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/30 p-3.5 text-xs text-amber-950 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <p>
                      That looks like a YouTube address, but it is missing a valid 11-character
                      video ID. Paste a full video link like{' '}
                      <span className="font-mono">https://www.youtube.com/watch?v=VIDEO_ID</span>.
                    </p>
                  </div>
                )}

                {urlCheck && (
                  <div
                    className={`rounded-lg border p-3.5 text-xs space-y-2 ${
                      urlCheck.allowed
                        ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
                        : 'border-amber-200 dark:border-amber-900/70 bg-amber-50/80 dark:bg-amber-950/30 text-amber-950 dark:text-amber-200'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      {urlCheck.allowed ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                      )}
                      <div className="space-y-1">
                        <p className="font-semibold">
                          {urlCheck.status === 'YOUTUBE_LINK'
                            ? `YouTube Video Ready${urlCheck.videoTitle ? ` · ${urlCheck.videoTitle}` : ''}`
                            : urlCheck.status === 'DIRECT_VIDEO'
                              ? 'Direct Video Verified (Full Audio Replacement Supported)'
                              : urlCheck.status === 'INVALID_YOUTUBE_URL'
                                ? 'Invalid YouTube URL'
                                : urlCheck.status === 'PLATFORM_RESTRICTED'
                                  ? `${urlCheck.platformName || 'Platform'} Restricts Direct Access`
                                  : 'Unsupported Video Link'}
                        </p>
                        <p className="leading-relaxed opacity-90">{urlCheck.message}</p>
                        <p className="leading-relaxed opacity-80">{urlCheck.suggestion}</p>
                      </div>
                    </div>

                    {(!urlCheck.allowed || !urlCheck.audioReplacementSupported) && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setInputTab('upload');
                            setTimeout(() => fileInputRef.current?.click(), 50);
                          }}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 hover:border-blue-600 transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          Switch to Authorised Video Upload
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 text-[11px] text-slate-600 dark:text-slate-400 flex items-start gap-2">
                  <Info className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    <strong>YouTube Links</strong> play using the official YouTube Player with
                    AI-translated subtitles and timestamped transcripts (respecting YouTube audio
                    policies). <strong>Authorised Uploaded Videos</strong> replace only the spoken
                    audio track with synchronized AI speech while keeping the original visuals
                    untouched.
                  </span>
                </div>
              </div>
            ) : (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const droppedFile = e.dataTransfer.files?.[0] || null;
                  if (droppedFile) {
                    handleSelectVideoFile(droppedFile);
                    return;
                  }
                  // If user dragged a YouTube URL onto the dropzone, switch smoothly to URL tab!
                  const droppedUrl =
                    e.dataTransfer.getData('text/uri-list') ||
                    e.dataTransfer.getData('text/plain') ||
                    '';
                  if (/^https?:\/\//i.test(droppedUrl.trim())) {
                    setInputTab('url');
                    handleUrlInputChange(droppedUrl.trim());
                  }
                }}
                className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
                  dragActive
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                    : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/50 hover:border-blue-500'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v,.avi"
                  onChange={(e) => handleSelectVideoFile(e.target.files?.[0] || null)}
                  className="hidden"
                />
                <FileVideo className="w-8 h-8 text-blue-700 dark:text-blue-400 mx-auto mb-2" />
                {selectedFile ? (
                  <div className="space-y-1">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {selectedFile.name}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                      {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · Audio-only replacement
                      mode (visuals unchanged)
                    </p>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                    >
                      Choose Different Video
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                      Drag &amp; drop an authorised video file, or browse
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Supports MP4, MOV, WebM, MKV, M4V, AVI up to 150 MB · Replaces only the spoken
                      audio track
                    </p>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      Browse Video File
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right 5 cols: Language, Quality & Voice Configuration */}
          <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="video-source-lang"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
                >
                  Original Spoken Language
                </label>
                <select
                  id="video-source-lang"
                  value={sourceLanguage}
                  onChange={(e) => setSourceLanguage(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value="auto">Auto-detect (Recommended)</option>
                  {WORLDWIDE_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.name}>
                      {l.name} ({l.nativeName})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <LanguagePicker
                  label="Target Language"
                  value={targetLanguage}
                  onChange={(nextLang) => {
                    const cleaned = nextLang.trim();
                    setTargetLanguage(cleaned);
                    processAbortRef.current?.abort();
                    setConverting(false);
                    if (
                      result &&
                      result.targetLanguage.trim().toLowerCase() !== cleaned.toLowerCase()
                    ) {
                      clearYtSegmentAudioCache();
                      setYtBrowserFallback(false);
                      setYtAudioError(null);
                      if (audioTrackMode === 'translated') {
                        restoreOriginalYouTubeAudio(false);
                      }
                    }
                  }}
                  compact
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="video-voice-mode"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
                >
                  Speaker Voices
                </label>
                <select
                  id="video-voice-mode"
                  value={voiceMode}
                  onChange={(e) => {
                    setVoiceMode(e.target.value as 'auto-multi' | 'single');
                    clearYtSegmentAudioCache();
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value="auto-multi">Auto Multi-Speaker (Distinct Voices)</option>
                  <option value="single">Single Voice for All Speakers</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="video-lead-voice"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
                >
                  {voiceMode === 'single' || isYouTubeModeActive ? 'Dubbing Voice' : 'Preferred Lead Voice'}
                </label>
                <select
                  id="video-lead-voice"
                  value={preferredVoice}
                  onChange={(e) => {
                    setPreferredVoice(e.target.value);
                    clearYtSegmentAudioCache();
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  {VOICE_OPTIONS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="video-translation-quality"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
                >
                  Translation Quality
                </label>
                <select
                  id="video-translation-quality"
                  value={translationQuality}
                  onChange={(e) => setTranslationQuality(e.target.value as 'fast' | 'high')}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value="fast">Standard Fast (Quota Friendly)</option>
                  <option value="high">High-Accuracy Academic</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="video-tts-model"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5"
                >
                  AI Voice Model
                </label>
                <select
                  id="video-tts-model"
                  value={ttsModel}
                  onChange={(e) => {
                    setTtsModel(
                      e.target.value as 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'
                    );
                    clearYtSegmentAudioCache();
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value="gemini-3.8-flash-tts">
                    gemini-3.8-flash-tts (Recommended)
                  </option>
                  <option value="gemini-3.8-flash-lite-tts">
                    gemini-3.8-flash-lite-tts (Alternative)
                  </option>
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handlePrimaryAction(false)}
              disabled={
                converting ||
                checkingUrl ||
                (inputTab === 'url' ? !videoUrlInput.trim() : !selectedFile)
              }
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-50 transition-colors"
            >
              {converting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  {isYouTubeModeActive
                    ? `Translating YouTube Speech to ${targetLanguage}...`
                    : `Converting Audio to ${targetLanguage}...`}
                </>
              ) : (
                <>
                  <Globe className="w-4 h-4" />
                  {isYouTubeModeActive
                    ? `Translate YouTube Speech to ${targetLanguage}`
                    : `Convert Video Audio to ${targetLanguage}`}
                </>
              )}
            </button>
          </div>
        </div>

        {/* Live Step-by-Step Progress Indicator */}
        {converting && progress && (
          <div className="mt-5 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 font-semibold text-blue-900 dark:text-blue-200">
                <Loader2 className="w-4 h-4 animate-spin text-blue-700 dark:text-blue-400 shrink-0" />
                <span>
                  Step {progress.stepNumber} of {progress.totalSteps}: {progress.message}
                </span>
              </div>
              <span className="font-mono font-semibold text-blue-800 dark:text-blue-300 tabular-nums shrink-0">
                {progress.percent}%
              </span>
            </div>
            <div className="h-2 rounded-full bg-blue-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-blue-700 dark:bg-blue-500 transition-all duration-300"
                style={{ width: `${Math.max(4, Math.min(100, progress.percent))}%` }}
              />
            </div>
            {progress.detail && (
              <p className="text-[11px] text-blue-800/80 dark:text-blue-300/80 font-mono tabular-nums">
                {progress.detail}
              </p>
            )}
          </div>
        )}

        {/* Structured Error Handling with Retry & Mode Switch */}
        {error && (
          <div className="mt-4">
            <ApiErrorBanner
              error={error}
              onRetry={error.retryable ? () => handlePrimaryAction(true) : undefined}
              retryDisabled={converting}
              extraContent={
                (error.code === 'UNSUPPORTED_VIDEO_SOURCE' ||
                  error.code === 'MISSING_VIDEO_ACCESS') && (
                  <button
                    type="button"
                    onClick={() => {
                      setInputTab('upload');
                      setError(null);
                      setTimeout(() => fileInputRef.current?.click(), 50);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload Authorised Video Instead
                  </button>
                )
              }
            />
          </div>
        )}
      </section>

      {/* MODE A: OFFICIAL YOUTUBE PLAYER (Original Visuals & Standard Playback + Live Translated Subtitles) */}
      {showYouTubePlayer && resolvedYouTubeId && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {result?.videoTitle || urlCheck?.videoTitle || `YouTube Video (${resolvedYouTubeId})`}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {result
                  ? `Official YouTube Player · Detected: ${result.detectedLanguage} -> Translated Subtitles: ${result.targetLanguage} · ${result.segments.length} synced segments${result._meta?.cached ? ' · Cached' : ''}`
                  : 'Official YouTube Player loaded · Click "Translate YouTube Speech" above to generate synced translated subtitles and transcripts.'}
              </p>
            </div>

            {result && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <div
                  role="group"
                  aria-label="YouTube audio track selection"
                  className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-semibold"
                >
                  <button
                    type="button"
                    disabled={isSameLanguageResult(result)}
                    title={
                      isSameLanguageResult(result)
                        ? 'Original and selected languages match – playing original audio directly.'
                        : undefined
                    }
                    onClick={() => {
                      if (isSameLanguageResult(result)) return;
                      setYtAudioError(null);
                      setAudioTrackMode('translated');
                    }}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                      isSameLanguageResult(result)
                        ? 'text-slate-400 cursor-not-allowed opacity-60'
                        : audioTrackMode === 'translated'
                          ? 'bg-blue-700 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Translated Audio ({result.targetLanguage})
                  </button>
                  <button
                    type="button"
                    onClick={() => setAudioTrackMode('original')}
                    className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                      audioTrackMode === 'original'
                        ? 'bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900 shadow-xs'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    Original Audio ({result.detectedLanguage})
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <Subtitles className="w-3.5 h-3.5 text-slate-400" />
                  <select
                    aria-label="YouTube subtitle display mode"
                    value={subtitleMode}
                    onChange={(e) => setSubtitleMode(e.target.value as SubtitleMode)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 text-xs font-medium focus:outline-none focus:border-blue-600"
                  >
                    <option value="translated">Live Captions: {result.targetLanguage}</option>
                    <option value="bilingual">Live Captions: Bilingual</option>
                    <option value="original">Live Captions: {result.detectedLanguage}</option>
                    <option value="off">Live Captions: Off</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* Official Unmodified YouTube IFrame Player */}
          <div className="bg-black">
            <YouTubeOfficialPlayer
              ref={ytPlayerRef}
              videoId={resolvedYouTubeId}
              onTimeUpdate={(sec) => setCurrentTime(sec)}
              onDurationReady={(dur) => setDuration(dur)}
              onStateChange={(st) => {
                setYtPlayerState(st);
                const shouldMute =
                  result?.sourceMode === 'youtube' &&
                  !isSameLanguageResult(result) &&
                  audioTrackMode === 'translated' &&
                  (ytAudioReady || ytBrowserFallback) &&
                  !ytAudioError;
                if (shouldMute) {
                  ytPlayerRef.current?.mute();
                } else if (!muted) {
                  ytPlayerRef.current?.unMute();
                  ytPlayerRef.current?.setVolume(Math.max(0, Math.min(100, Math.round(volume * 100))));
                }
              }}
              onPlaybackRateChange={(rate) => {
                setPlaybackRate(rate);
                if (ytDubAudioRef.current) {
                  ytDubAudioRef.current.playbackRate = rate;
                }
              }}
              onReady={() => {
                const shouldMute =
                  result?.sourceMode === 'youtube' &&
                  !isSameLanguageResult(result) &&
                  audioTrackMode === 'translated' &&
                  (ytAudioReady || ytBrowserFallback) &&
                  !ytAudioError;
                if (shouldMute) {
                  ytPlayerRef.current?.mute();
                } else if (!muted) {
                  ytPlayerRef.current?.unMute();
                  ytPlayerRef.current?.setVolume(Math.max(0, Math.min(100, Math.round(volume * 100))));
                }
              }}
            />
            {/* Dedicated Continuous Synchronized Dubbed Audio Timeline Track */}
            <audio
              ref={ytDubAudioRef}
              preload="auto"
              onError={() => {
                if (audioTrackMode === 'translated' && ytLoadedWindowKeyRef.current) {
                  setYtAudioError(
                    'Audio decoding error on the dubbed track. Click Retry Buffering to regenerate this section.'
                  );
                }
              }}
            />
          </div>

          {/* Synchronized Translated Audio Controls Bar for YouTube Mode */}
          {result && (
            <div className="px-5 py-2.5 bg-slate-900 text-slate-100 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    if (ytPlayerState === 'playing') {
                      ytAutoPausedForBufferRef.current = false;
                      ytDubAudioRef.current?.pause();
                      ytPlayerRef.current?.pause();
                    } else {
                      if (audioTrackMode === 'translated') {
                        const audio = ytDubAudioRef.current;
                        const activeWin = getWindowForTime(ytTimelineWindows, currentTime);
                        const activeKey =
                          result && activeWin
                            ? makeWindowCacheKey(result, activeWin, voiceMode, preferredVoice, ttsModel)
                            : null;
                        const cached = activeKey ? ytWindowCacheRef.current.get(activeKey) : undefined;
                        if (ytBrowserFallback || (cached?.hasSpeech && cached.blobUrl)) {
                          ytPlayerRef.current?.mute();
                        }

                        // If already running browser speech fallback, start/resume synchronously inside click gesture
                        if (ytBrowserFallback) {
                          setYtAudioError(null);
                          ytPlayerRef.current?.mute();
                          startBrowserSpeechAtTime(result, currentTime, false);
                          ytPlayerRef.current?.play();
                          return;
                        }

                        // Start preloaded dubbed WAV synchronously inside click gesture to avoid autoplay blocks & delay
                        if (audio && cached?.hasSpeech && cached.blobUrl) {
                          setYtAudioError(null);
                          if (ytLoadedWindowKeyRef.current !== activeKey) {
                            audio.src = cached.blobUrl;
                            audio.preload = 'auto';
                            audio.load();
                            ytLoadedWindowKeyRef.current = activeKey;
                          }
                          audio.volume = muted ? 0 : volume;
                          audio.muted = muted;
                          audio.playbackRate = playbackRate;
                          const localTarget = Math.max(0, currentTime - cached.startSec);
                          const applySeek = () => {
                            try {
                              const safeMax =
                                Number.isFinite(audio.duration) && audio.duration > 0
                                  ? audio.duration
                                  : cached.durationSeconds;
                              audio.currentTime = Math.min(localTarget, Math.max(0, safeMax - 0.05));
                            } catch {
                              // Will align on next tick
                            }
                          };
                          if (audio.readyState >= 1) applySeek();
                          else audio.addEventListener('loadedmetadata', applySeek, { once: true });

                          audio
                            .play()
                            .then(() => {
                              ytPlayerRef.current?.play();
                            })
                            .catch(() => {
                              ytPlayerRef.current?.pause();
                              setYtAudioError(
                                `Could not play the ${result.targetLanguage} audio track. Click Retry Buffering, Use Continuous Browser Voice, or Play Original Audio.`
                              );
                            });
                          return;
                        }

                        if (result && activeWin && !ytAudioLoading) {
                          // Trigger one clean, deadlock-free load with monotonic reqId + 20s timeout
                          setYtAudioError(null);
                          const reqId = ++ytBufferReqIdRef.current;
                          ytAutoPausedForBufferRef.current = true;
                          ytWaitingWindowKeyRef.current = activeKey;
                          setYtAudioLoading(true);
                          const totalDur = Math.max(
                            duration || 0,
                            result.videoDurationSeconds || 0,
                            result.segments[result.segments.length - 1]?.endSec || 0
                          );
                          const timeoutId = window.setTimeout(() => {
                            if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                            ytBufferReqIdRef.current += 1;
                            ytWaitingWindowKeyRef.current = null;
                            ytAutoPausedForBufferRef.current = false;
                            setYtAudioLoading(false);
                            setYtAudioReady(false);
                            restoreOriginalYouTubeAudio(true);
                            setYtAudioError(
                              `${result.targetLanguage} audio timed out while loading. Original ${result.detectedLanguage} audio has been restored — click Retry Buffering to try again.`
                            );
                          }, 20_000);

                          void ensureYtWindowLoaded(
                            result,
                            activeWin,
                            voiceMode,
                            preferredVoice,
                            ttsModel,
                            totalDur
                          )
                            .then((loaded) => {
                              window.clearTimeout(timeoutId);
                              if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                              setYtAudioLoading(false);
                              ytWaitingWindowKeyRef.current = null;
                              const resume = ytAutoPausedForBufferRef.current;
                              ytAutoPausedForBufferRef.current = false;
                              if (audio && loaded.hasSpeech && loaded.blobUrl && activeKey) {
                                audio.src = loaded.blobUrl;
                                audio.preload = 'auto';
                                audio.load();
                                audio.volume = muted ? 0 : volume;
                                audio.muted = muted;
                                audio.playbackRate = playbackRate;
                                ytLoadedWindowKeyRef.current = activeKey;
                                const targetLocal = Math.max(
                                  0,
                                  (ytPlayerRef.current?.getCurrentTime() ?? currentTime) - loaded.startSec
                                );
                                const applySeek = () => {
                                  try {
                                    audio.currentTime = targetLocal;
                                  } catch {
                                    // Syncs on next tick
                                  }
                                };
                                if (audio.readyState >= 1) applySeek();
                                else audio.addEventListener('loadedmetadata', applySeek, { once: true });

                                if (resume) {
                                  ytPlayerRef.current?.mute();
                                  audio
                                    .play()
                                    .then(() => ytPlayerRef.current?.play())
                                    .catch(() => {
                                      ytPlayerRef.current?.pause();
                                      setYtAudioError(
                                        `Browser blocked autoplay of ${result.targetLanguage} audio. Click Play ${result.targetLanguage} again to start playback.`
                                      );
                                    });
                                }
                              } else if (resume) {
                                ytPlayerRef.current?.mute();
                                ytPlayerRef.current?.play();
                              }
                            })
                            .catch((err: unknown) => {
                              window.clearTimeout(timeoutId);
                              if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                              setYtAudioLoading(false);
                              setYtAudioReady(false);
                              ytWaitingWindowKeyRef.current = null;
                              ytAutoPausedForBufferRef.current = false;
                              restoreOriginalYouTubeAudio(true);
                              setYtAudioError(
                                `${err instanceof Error ? err.message : `Could not prepare ${result.targetLanguage} audio.`} Original ${result.detectedLanguage} audio has been restored so the video stays audible.`
                              );
                            });
                          return;
                        }
                        return;
                      }
                      setYtAudioError(null);
                      ytPlayerRef.current?.play();
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold"
                >
                  {ytPlayerState === 'playing' ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      Pause
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      Play {audioTrackMode === 'translated' ? result.targetLanguage : 'Original'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
                  aria-label={muted ? 'Unmute audio' : 'Mute audio'}
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="w-4 h-4 text-slate-400" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Translated audio volume"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setVolume(next);
                    if (next > 0 && muted) setMuted(false);
                  }}
                  className="w-20 h-1.5 accent-blue-500 cursor-pointer"
                />
                <span className="text-[11px] text-slate-300 tabular-nums">
                  {isSameLanguageResult(result)
                    ? 'Original audio playing – selected language matches.'
                    : audioTrackMode === 'translated'
                      ? ytAudioLoading
                        ? 'Preparing first audio segment...'
                        : ytBrowserFallback
                          ? ytPlayerState === 'playing'
                            ? `Playing translated ${result.targetLanguage} audio.`
                            : 'Translated audio ready.'
                          : ytAudioReady
                            ? ytPlayerState === 'playing'
                              ? `Playing translated ${result.targetLanguage} audio.`
                              : 'Translated audio ready.'
                            : 'Translation unavailable – original audio available.'
                      : 'Original audio playing.'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-slate-400">Speed</span>
                <select
                  aria-label="Playback speed"
                  value={playbackRate}
                  onChange={(e) => setPlaybackRate(Number(e.target.value))}
                  className="px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 text-xs font-mono tabular-nums focus:outline-none focus:border-blue-500"
                >
                  {PLAYBACK_SPEEDS.map((spd) => (
                    <option key={spd} value={spd}>
                      {spd}x
                    </option>
                  ))}
                </select>
                {ytBrowserFallback && (
                  <button
                    type="button"
                    onClick={() => {
                      stopYtDubbedAudio(false);
                      setYtBrowserFallback(false);
                      setYtAudioError(null);
                      setYtRetryNonce((n) => n + 1);
                    }}
                    className="px-2.5 py-1 rounded-md border border-blue-500/60 text-blue-300 hover:bg-blue-950/50 text-[11px] font-medium"
                  >
                    Switch Back to Gemini Voice
                  </button>
                )}
              </div>
            </div>
          )}

          {ytAudioError && (
            <div className="px-5 py-2.5 bg-amber-50 dark:bg-amber-950/40 border-t border-amber-200 dark:border-amber-900/60 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <span>{ytAudioError}</span>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    restoreOriginalYouTubeAudio(false);
                    ytPlayerRef.current?.play();
                  }}
                  className="px-3 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white font-semibold"
                >
                  Play Original Audio
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const win = getWindowForTime(ytTimelineWindows, currentTime);
                    if (!result || !win || ytAudioLoading) return;
                    const reqId = ++ytBufferReqIdRef.current;
                    setYtAudioLoading(true);
                    void getTtsStatusApi()
                      .then((status) => {
                        if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                        if (status && !status.anyServerProviderAvailable) {
                          setYtAudioLoading(false);
                          setYtAudioReady(false);
                          const cooldowns = status.geminiModels
                            .map((m) => m.cooldownRemainingSeconds)
                            .filter((s) => Number.isFinite(s) && s > 0);
                          const waitSec = cooldowns.length > 0 ? Math.min(...cooldowns) : 0;
                          const waitHint = waitSec > 0 ? ` (~${Math.ceil(waitSec / 60)} min remaining)` : '';
                          restoreOriginalYouTubeAudio(true);
                          setYtAudioError(
                            `All server TTS providers are currently in quota cooldown${waitHint}. Original ${result.detectedLanguage} audio remains active.`
                          );
                          return;
                        }
                        const k = makeWindowCacheKey(result, win, voiceMode, preferredVoice, ttsModel);
                        ytWindowCacheRef.current.delete(k);
                        ytWaitingWindowKeyRef.current = null;
                        setYtAudioError(null);
                        const totalDur = Math.max(
                          duration || 0,
                          result.videoDurationSeconds || 0,
                          result.segments[result.segments.length - 1]?.endSec || 0
                        );
                        return ensureYtWindowLoaded(
                          result,
                          win,
                          voiceMode,
                          preferredVoice,
                          ttsModel,
                          totalDur,
                          true
                        ).then((loaded) => {
                          if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                          setYtAudioLoading(false);
                          if (ytDubAudioRef.current && loaded.hasSpeech && loaded.blobUrl) {
                            ytDubAudioRef.current.src = loaded.blobUrl;
                            ytDubAudioRef.current.preload = 'auto';
                            ytDubAudioRef.current.load();
                            ytLoadedWindowKeyRef.current = k;
                          }
                          setAudioTrackMode('translated');
                          setYtAudioReady(true);
                          setYtRetryNonce((n) => n + 1);
                        });
                      })
                      .catch((err: unknown) => {
                        if (!ytMountedRef.current || ytBufferReqIdRef.current !== reqId) return;
                        setYtAudioLoading(false);
                        setYtAudioReady(false);
                        restoreOriginalYouTubeAudio(true);
                        setYtAudioError(
                          `${err instanceof Error ? err.message : `Could not generate ${result.targetLanguage} audio.`} Original ${result.detectedLanguage} audio has been restored.`
                        );
                      });
                  }}
                  className="px-3 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white font-semibold"
                >
                  Retry Buffering
                </button>
                {!ytBrowserFallback &&
                  typeof window !== 'undefined' &&
                  'speechSynthesis' in window &&
                  result &&
                  (() => {
                    const vInfo = resolveBrowserSpeechVoice(result.targetLanguage);
                    if (!vInfo.hasUsableBrowserVoice && vInfo.voicesLoaded) {
                      return (
                        <span className="text-[11px] text-amber-800 dark:text-amber-300 px-1">
                          (No local {result.targetLanguage} browser voice installed on this device; server-side AI voice is used when available.)
                        </span>
                      );
                    }
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          const startAt = currentTime < 2.5 ? 0 : currentTime;
                          setYtAudioError(null);
                          ytSpeechGroupIdxRef.current = -1;
                          ytSpeechActiveRef.current = false;
                          ytLastSpokenIdRef.current = null;
                          ytLastTimeRef.current = startAt;
                          const started = startBrowserSpeechAtTime(result, startAt, true);
                          if (!started) return;
                          setAudioTrackMode('translated');
                          setYtBrowserFallback(true);
                          ytPlayerRef.current?.mute();
                          if (currentTime < 2.5) {
                            ytPlayerRef.current?.seekTo(0, true);
                            ytPlayerRef.current?.play();
                          } else {
                            ytPlayerRef.current?.play();
                          }
                        }}
                        className="px-3 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                      >
                        Use Continuous Browser Voice ({result.targetLanguage})
                      </button>
                    );
                  })()}
              </div>
            </div>
          )}

          {/* Live Synchronized Translated Caption Strip (Directly Below YouTube Player — Never Obstructs Controls) */}
          {result && subtitleMode !== 'off' && (
            <div className="px-5 py-4 bg-slate-950 text-white border-t border-slate-800 min-h-[76px] flex flex-col justify-center">
              <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 mb-1 font-mono tabular-nums">
                <span>
                  {activeSegment
                    ? `${formatClock(activeSegment.startSec)} – ${formatClock(activeSegment.endSec)} · ${activeSegment.speakerLabel}`
                    : `Playback: ${formatClock(currentTime)}`}
                </span>
                <span>
                  {subtitleMode === 'bilingual'
                    ? `${result.targetLanguage} + ${result.detectedLanguage}`
                    : subtitleMode === 'original'
                      ? result.detectedLanguage
                      : result.targetLanguage}
                </span>
              </div>
              {activeSegment ? (
                <div className="space-y-1">
                  {(subtitleMode === 'translated' || subtitleMode === 'bilingual') && (
                    <p className="text-sm sm:text-base font-medium text-white leading-snug">
                      {activeSegment.translatedText}
                    </p>
                  )}
                  {(subtitleMode === 'original' || subtitleMode === 'bilingual') && (
                    <p
                      className={
                        subtitleMode === 'bilingual'
                          ? 'text-xs text-slate-300 leading-snug'
                          : 'text-sm sm:text-base font-medium text-white leading-snug'
                      }
                    >
                      {activeSegment.originalText}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Play the YouTube video or click any timestamped segment below to view synchronized{' '}
                  {result.targetLanguage} captions.
                </p>
              )}
            </div>
          )}

          {/* Real Full-Video Dubbing Queue Coverage Progress Strip (YouTube Mode) */}
          {result && !isSameLanguageResult(result) && dubQueueState.totalWindows > 0 && (
            <div className="px-5 py-2.5 bg-slate-900/95 border-t border-slate-800 text-[11px] text-slate-200 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums font-mono">
                <span>
                  Video duration: {formatClock(dubQueueState.videoDurationSec)} · Translated:{' '}
                  {formatClock(dubQueueState.translatedSec)} / {formatClock(dubQueueState.videoDurationSec)} · Audio generated:{' '}
                  {formatClock(dubQueueState.audioGeneratedSec)} / {formatClock(dubQueueState.videoDurationSec)} · Remaining:{' '}
                  {formatClock(Math.max(0, dubQueueState.videoDurationSec - dubQueueState.audioGeneratedSec))} · Progress:{' '}
                  {Math.min(100, Math.round((dubQueueState.audioGeneratedSec / Math.max(dubQueueState.videoDurationSec, 1)) * 100))}%
                </span>
                {(dubQueueState.status === 'partial' || dubQueueState.status === 'quota_paused') && (
                  <button
                    type="button"
                    onClick={() => startFullVideoDubQueue(result, ytTimelineWindows, currentTime)}
                    className="px-2.5 py-0.5 rounded bg-blue-600 hover:bg-blue-700 text-white font-sans font-semibold"
                  >
                    Resume Remaining
                  </button>
                )}
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    dubQueueState.status === 'complete'
                      ? 'bg-emerald-500'
                      : dubQueueState.status === 'quota_paused' || dubQueueState.status === 'partial'
                        ? 'bg-amber-500'
                        : 'bg-blue-500'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.round((dubQueueState.audioGeneratedSec / Math.max(dubQueueState.videoDurationSec, 1)) * 100))}%`,
                  }}
                />
              </div>
              {(dubQueueState.statusMessage || result.coverageComplete === false) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                  {dubQueueState.statusMessage && <span>{dubQueueState.statusMessage}</span>}
                  {result.coverageComplete === false && (
                    <span className="text-amber-300">
                      Transcript covered {formatClock(result.transcriptCoveredSeconds || 0)} of{' '}
                      {formatClock(result.videoDurationSeconds)} — incomplete source transcript.
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Honest YouTube Policy Notice + Exports */}
          {result && (
            <div className="px-5 py-4 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-200 dark:border-slate-800 space-y-3">
              {result.summaryInTargetLanguage && (
                <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                  <strong className="text-slate-900 dark:text-white">
                    Overview ({result.targetLanguage}):
                  </strong>{' '}
                  {result.summaryInTargetLanguage}
                </p>
              )}

              {result.platformRestrictionNotice && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/25 p-3 text-xs text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2">
                    <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{result.platformRestrictionNotice}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setInputTab('upload');
                      setTimeout(() => fileInputRef.current?.click(), 50);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-amber-300 dark:border-amber-800 bg-white dark:bg-slate-900 text-amber-900 dark:text-amber-200 hover:border-blue-600 whitespace-nowrap shrink-0"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Upload Video for Voice Dubbing
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadSubtitles}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors"
                >
                  <Subtitles className="w-3.5 h-3.5" />
                  Download Translated Subtitles (.srt)
                </button>
                <button
                  type="button"
                  onClick={handleDownloadTranscriptText}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Download Transcript (.txt)
                </button>
                <button
                  type="button"
                  onClick={() => handleProcessUrlSubmit(true)}
                  disabled={converting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-blue-500 disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Re-analyze
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* MODE B: AUTHORISED VIDEO PLAYER (Original Visuals Untouched + Synchronized Replaced Audio) */}
      {showHtml5Player && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {selectedFile?.name || result?.videoTitle || 'Authorised Video Player'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {result?.audioReplacementSupported
                  ? `Original Visuals Unchanged · Detected: ${result.detectedLanguage} -> Translated Audio: ${result.targetLanguage} · ${result.segments.length} synced segments${result._meta?.cached ? ' · Cached' : ''}`
                  : 'Original video loaded · Click "Convert Video Audio" above to generate synchronized translated speech.'}
              </p>
            </div>

            {result?.audioReplacementSupported && dubAudioUrl && (
              <div
                role="group"
                aria-label="Audio track selection"
                className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 p-0.5 text-xs font-semibold"
              >
                <button
                  type="button"
                  onClick={() => setAudioTrackMode('translated')}
                  className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                    audioTrackMode === 'translated'
                      ? 'bg-blue-700 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Translated Audio ({result.targetLanguage})
                </button>
                <button
                  type="button"
                  onClick={() => setAudioTrackMode('original')}
                  className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap ${
                    audioTrackMode === 'original'
                      ? 'bg-slate-900 dark:bg-slate-200 text-white dark:text-slate-900 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  Original Audio ({result.detectedLanguage})
                </button>
              </div>
            )}
          </div>

          {/* Real Full-Video Dubbing Queue Coverage Progress Strip (Uploaded / Progressive Video Mode) */}
          {result && !isSameLanguageResult(result) && dubQueueState.totalWindows > 0 && (
            <div className="px-5 py-2.5 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-700 dark:text-slate-200 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 tabular-nums font-mono">
                <span>
                  Video duration: {formatClock(dubQueueState.videoDurationSec)} · Translated:{' '}
                  {formatClock(dubQueueState.translatedSec)} / {formatClock(dubQueueState.videoDurationSec)} · Audio generated:{' '}
                  {formatClock(dubQueueState.audioGeneratedSec)} / {formatClock(dubQueueState.videoDurationSec)} · Remaining:{' '}
                  {formatClock(Math.max(0, dubQueueState.videoDurationSec - dubQueueState.audioGeneratedSec))} · Progress:{' '}
                  {Math.min(100, Math.round((dubQueueState.audioGeneratedSec / Math.max(dubQueueState.videoDurationSec, 1)) * 100))}%
                </span>
                {(dubQueueState.status === 'partial' || dubQueueState.status === 'quota_paused') && (
                  <button
                    type="button"
                    onClick={() => startFullVideoDubQueue(result, ytTimelineWindows, currentTime)}
                    className="px-2.5 py-0.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-sans font-semibold"
                  >
                    Resume Remaining
                  </button>
                )}
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    dubQueueState.status === 'complete'
                      ? 'bg-emerald-500'
                      : dubQueueState.status === 'quota_paused' || dubQueueState.status === 'partial'
                        ? 'bg-amber-500'
                        : 'bg-blue-600'
                  }`}
                  style={{
                    width: `${Math.min(100, Math.round((dubQueueState.audioGeneratedSec / Math.max(dubQueueState.videoDurationSec, 1)) * 100))}%`,
                  }}
                />
              </div>
              {(dubQueueState.statusMessage || result.coverageComplete === false) && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  {dubQueueState.statusMessage && <span>{dubQueueState.statusMessage}</span>}
                  {result.coverageComplete === false && (
                    <span className="text-amber-700 dark:text-amber-300">
                      Transcript covered {formatClock(result.transcriptCoveredSeconds || 0)} of{' '}
                      {formatClock(result.videoDurationSeconds)} — incomplete source transcript.
                    </span>
                  )}
                </div>
              )}
            </div>
          )}

          <div
            ref={playerContainerRef}
            className={`bg-slate-950 flex flex-col ${isFullscreen ? 'h-screen justify-between' : ''}`}
          >
            <div className="relative w-full bg-black flex items-center justify-center overflow-hidden">
              <video
                ref={videoRef}
                src={videoPreviewUrl}
                playsInline
                preload="metadata"
                onClick={togglePlayPause}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (Number.isFinite(v.duration) && v.duration > 0) {
                    setDuration(v.duration);
                  }
                }}
                onPlay={handleVideoPlay}
                onPause={handleVideoPause}
                onSeeking={handleVideoSeeking}
                onSeeked={handleVideoSeeked}
                onTimeUpdate={handleVideoTimeUpdate}
                onEnded={handleVideoEnded}
                className={`w-full cursor-pointer object-contain ${
                  isFullscreen ? 'max-h-[calc(100vh-116px)]' : 'max-h-[520px]'
                }`}
              />

              {dubAudioUrl && (
                <audio
                  ref={dubAudioRef}
                  src={dubAudioUrl}
                  preload="auto"
                  onError={() => {
                    if (!dubAudioUrl || html5BufferingKeyRef.current) return;
                    setDubAudioReady(false);
                    setAudioTrackMode('original');
                    if (videoRef.current && !muted) {
                      videoRef.current.muted = false;
                      videoRef.current.volume = volume;
                    }
                    setAudioSyncError(
                      'Audio synchronization error: the browser could not decode the translated audio track. Original audio has been restored.'
                    );
                  }}
                  onCanPlay={() => {
                    setDubAudioReady(true);
                    setAudioSyncError(null);
                  }}
                />
              )}

              {result && subtitleMode !== 'off' && activeSegment && (
                <div className="pointer-events-none absolute inset-x-4 bottom-4 flex justify-center">
                  <div className="max-w-3xl rounded-lg bg-slate-950/85 px-4 py-2 text-center shadow-lg border border-white/10 space-y-0.5">
                    {(subtitleMode === 'translated' || subtitleMode === 'bilingual') && (
                      <p className="text-sm sm:text-base font-medium text-white leading-snug">
                        {activeSegment.translatedText}
                      </p>
                    )}
                    {(subtitleMode === 'original' || subtitleMode === 'bilingual') && (
                      <p
                        className={`leading-snug ${
                          subtitleMode === 'bilingual'
                            ? 'text-xs text-slate-300'
                            : 'text-sm sm:text-base font-medium text-white'
                        }`}
                      >
                        {activeSegment.originalText}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Unified Playback Control Bar */}
            <div className="bg-slate-900 text-slate-100 px-4 py-3 space-y-2.5 border-t border-slate-800">
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono tabular-nums text-slate-300 w-11 text-right shrink-0">
                  {formatClock(currentTime)}
                </span>
                <input
                  type="range"
                  aria-label="Video timeline"
                  min={0}
                  max={duration || result?.videoDurationSeconds || 1}
                  step={0.05}
                  value={Math.min(currentTime, duration || result?.videoDurationSeconds || 1)}
                  onChange={(e) => seekTo(Number(e.target.value))}
                  className="flex-1 h-1.5 accent-blue-500 cursor-pointer"
                />
                <span className="text-[11px] font-mono tabular-nums text-slate-300 w-11 shrink-0">
                  {formatClock(duration || result?.videoDurationSeconds || 0)}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={togglePlayPause}
                    className="inline-flex items-center justify-center w-9 h-9 rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                    aria-label={isPlaying ? 'Pause video' : 'Play video'}
                  >
                    {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                  </button>

                  <button
                    type="button"
                    onClick={() => seekTo(currentTime - 10)}
                    className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded-lg hover:bg-slate-800 text-slate-200 tabular-nums"
                    title="Back 10 seconds"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    10s
                  </button>

                  <button
                    type="button"
                    onClick={() => seekTo(currentTime + 10)}
                    className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium rounded-lg hover:bg-slate-800 text-slate-200 tabular-nums"
                    title="Forward 10 seconds"
                  >
                    10s
                    <RotateCw className="w-3.5 h-3.5" />
                  </button>

                  <div className="flex items-center gap-1.5 pl-1">
                    <button
                      type="button"
                      onClick={() => setMuted((m) => !m)}
                      className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
                      aria-label={muted ? 'Unmute audio' : 'Mute audio'}
                    >
                      {muted || volume === 0 ? (
                        <VolumeX className="w-4 h-4 text-slate-400" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>
                    <input
                      type="range"
                      aria-label="Audio volume"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setVolume(next);
                        if (next > 0 && muted) setMuted(false);
                      }}
                      className="w-20 h-1.5 accent-blue-500 cursor-pointer"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-slate-400">Speed</span>
                    <select
                      aria-label="Playback speed"
                      value={playbackRate}
                      onChange={(e) => setPlaybackRate(Number(e.target.value))}
                      className="px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 text-xs font-mono tabular-nums focus:outline-none focus:border-blue-500"
                    >
                      {PLAYBACK_SPEEDS.map((spd) => (
                        <option key={spd} value={spd}>
                          {spd}x
                        </option>
                      ))}
                    </select>
                  </div>

                  {result && (
                    <div className="flex items-center gap-1.5">
                      <Subtitles className="w-3.5 h-3.5 text-slate-400" />
                      <select
                        aria-label="Subtitle display mode"
                        value={subtitleMode}
                        onChange={(e) => setSubtitleMode(e.target.value as SubtitleMode)}
                        className="px-2 py-1 rounded-md bg-slate-800 border border-slate-700 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
                      >
                        <option value="off">Subtitles: Off</option>
                        <option value="translated">Subtitles: {result.targetLanguage}</option>
                        <option value="original">Subtitles: {result.detectedLanguage}</option>
                        <option value="bilingual">Subtitles: Bilingual</option>
                      </select>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={toggleFullscreen}
                    className="p-1.5 rounded-lg hover:bg-slate-800 text-slate-200"
                    aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                  >
                    {isFullscreen ? (
                      <Minimize2 className="w-4 h-4" />
                    ) : (
                      <Maximize2 className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {result?.audioReplacementSupported && (
            <div className="px-5 py-3.5 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                  <Sliders className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                  <span>Audio Sync Offset</span>
                </div>
                <input
                  type="range"
                  aria-label="Audio synchronization offset in seconds"
                  min={-1.5}
                  max={1.5}
                  step={0.05}
                  value={syncOffsetSec}
                  onChange={(e) => setSyncOffsetSec(Number(e.target.value))}
                  className="w-36 sm:w-44 h-1.5 accent-blue-700 cursor-pointer"
                />
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 tabular-nums w-14">
                  {syncOffsetSec >= 0 ? `+${syncOffsetSec.toFixed(2)}s` : `${syncOffsetSec.toFixed(2)}s`}
                </span>
                {syncOffsetSec !== 0 && (
                  <button
                    type="button"
                    onClick={() => setSyncOffsetSec(0)}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDownloadTranslatedAudio}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Translated Audio (.wav)
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSubtitles}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors"
                >
                  <Subtitles className="w-3.5 h-3.5" />
                  Download Subtitles (.srt)
                </button>
                <button
                  type="button"
                  onClick={() => handlePrimaryAction(true)}
                  disabled={converting}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-blue-500 disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Regenerate
                </button>
              </div>
            </div>
          )}

          {audioSyncError && (
            <div className="px-5 py-3 bg-red-50 dark:bg-red-950/30 border-t border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-200 flex flex-wrap items-center justify-between gap-2">
              <span>{audioSyncError}</span>
              <button
                type="button"
                onClick={() => {
                  setAudioSyncError(null);
                  setAudioTrackMode('original');
                  setMuted(false);
                  if (videoRef.current) {
                    videoRef.current.muted = false;
                    videoRef.current.volume = Math.max(0.1, volume);
                    videoRef.current.play().catch(() => {});
                  }
                }}
                className="px-3 py-1 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white font-semibold shrink-0"
              >
                Play Original Audio
              </button>
            </div>
          )}
        </section>
      )}

      {/* Interactive Dual Transcripts (Works for BOTH YouTube Link Mode & Authorised Upload Mode) */}
      {result && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-700 dark:text-blue-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Synchronized Transcripts &amp; Speaker Map
                </h3>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Click any timestamped segment to seek the{' '}
                {result.sourceMode === 'youtube' ? 'YouTube player' : 'video player'} directly to
                that moment.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
              {result.speakers.map((sp) => (
                <span key={sp.speakerId} className="whitespace-nowrap">
                  <strong className="text-slate-900 dark:text-white">{sp.label}</strong>:{' '}
                  {sp.voiceName} <span className="text-slate-400">({sp.segmentCount} lines)</span>
                </span>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 px-1">
                <span>Original Transcript ({result.detectedLanguage})</span>
                <span className="text-slate-400 font-normal tabular-nums">
                  {result.segments.length} segments
                </span>
              </div>
              <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1">
                {result.segments.map((seg) => {
                  const isActive = activeSegment?.id === seg.id;
                  return (
                    <button
                      key={`orig-${seg.id}`}
                      type="button"
                      onClick={() => handleJumpToSegment(seg)}
                      className={`w-full text-left rounded-lg border px-3.5 py-2.5 transition-colors ${
                        isActive
                          ? 'border-blue-600 bg-blue-50/80 dark:bg-blue-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-700 bg-slate-50/50 dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400 font-semibold">
                          {formatClock(seg.startSec)} – {formatClock(seg.endSec)}
                        </span>
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {seg.speakerLabel}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                        {seg.originalText}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200 px-1">
                <span>Translated Transcript ({result.targetLanguage})</span>
                <span className="text-slate-400 font-normal tabular-nums">
                  {result.modelsUsed.tts
                    ? `Voice: ${result.modelsUsed.tts}`
                    : `AI: ${result.modelsUsed.translation}`}
                </span>
              </div>
              <div className="max-h-96 overflow-y-auto space-y-1.5 pr-1">
                {result.segments.map((seg) => {
                  const isActive = activeSegment?.id === seg.id;
                  return (
                    <button
                      key={`trans-${seg.id}`}
                      type="button"
                      onClick={() => handleJumpToSegment(seg)}
                      className={`w-full text-left rounded-lg border px-3.5 py-2.5 transition-colors ${
                        isActive
                          ? 'border-blue-600 bg-blue-50/80 dark:bg-blue-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:border-blue-400 dark:hover:border-blue-700 bg-slate-50/50 dark:bg-slate-950/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                        <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400 font-semibold">
                          {formatClock(seg.alignedStartSec)} – {formatClock(seg.alignedEndSec)}
                        </span>
                        <span className="font-medium text-slate-600 dark:text-slate-300 tabular-nums">
                          {seg.speakerLabel}
                          {result.audioReplacementSupported ? ` · ${seg.voiceName}` : ''}
                          {seg.speedFactor > 1.02 ? ` · ${seg.speedFactor.toFixed(2)}x fit` : ''}
                        </span>
                      </div>
                      <p className="text-xs sm:text-sm text-slate-900 dark:text-white leading-relaxed">
                        {seg.translatedText}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
