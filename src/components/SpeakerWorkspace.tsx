import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Volume2,
  Play,
  Pause,
  Square,
  Download,
  Loader2,
  GraduationCap,
  RotateCcw,
  RotateCw,
  BookmarkPlus,
  Headphones,
  RefreshCw,
} from 'lucide-react';
import { generateSpeechApi, toApiErrorDetails } from '../lib/api';
import { exportAudioWav } from '../lib/exporters';
import { ApiErrorBanner } from './ApiErrorBanner';
import { LanguagePicker } from './LanguagePicker';
import type {
  ApiErrorDetails,
  ResponseMeta,
  SentenceTiming,
  SpeechProgressEvent,
} from '../types/learning';

interface SpeakerWorkspaceProps {
  initialTitle: string;
  initialText: string;
  defaultLanguage: string;
  sourceDocText?: string;
  sourceDocLabel?: string;
  summaryText?: string;
  assignmentText?: string;
  studyNotesText?: string;
  onSaveAudioHistory: (payload: {
    title: string;
    voiceName: string;
    language: string;
    script: string;
    teacherMode: boolean;
  }) => Promise<void>;
}

const VOICES: { id: string; label: string; gender: 'Female' | 'Male'; tone: string }[] = [
  { id: 'Kore', label: 'Kore', gender: 'Female', tone: 'Clear & articulate educator' },
  { id: 'Zephyr', label: 'Zephyr', gender: 'Female', tone: 'Warm & calm narrator' },
  { id: 'Puck', label: 'Puck', gender: 'Male', tone: 'Engaging & energetic tutor' },
  { id: 'Charon', label: 'Charon', gender: 'Male', tone: 'Deep & measured lecturer' },
  { id: 'Fenrir', label: 'Fenrir', gender: 'Male', tone: 'Expressive storyteller' },
];

const TTS_MODELS: {
  id: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
  label: string;
  description: string;
}[] = [
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Flash TTS (Recommended)',
    description: 'Expressive studio-grade multilingual narration',
  },
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Flash-Lite TTS (Alternative)',
    description: 'Fast, low-latency multilingual reading (auto-falls back if quota limited)',
  },
];

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

const LANGUAGE_BCP47: Record<string, string> = {
  English: 'en',
  Telugu: 'te',
  Hindi: 'hi',
  Tamil: 'ta',
  Kannada: 'kn',
  Malayalam: 'ml',
  Bengali: 'bn',
  Urdu: 'ur',
  Arabic: 'ar',
  Chinese: 'zh',
  'Chinese (Simplified)': 'zh-CN',
  Japanese: 'ja',
  Korean: 'ko',
  Spanish: 'es',
  French: 'fr',
  German: 'de',
  Portuguese: 'pt',
  Russian: 'ru',
  Italian: 'it',
  Marathi: 'mr',
  Gujarati: 'gu',
  Punjabi: 'pa',
  Turkish: 'tr',
  Vietnamese: 'vi',
  Indonesian: 'id',
  Thai: 'th',
};

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function splitSentencesClient(raw: string): string[] {
  const clean = raw
    .replace(/```[\s\S]*?```/g, ' Code snippet omitted. ')
    .replace(/[#*_`>~|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];
  const matches = clean.match(
    /[^.!?।\u061F\u3002\uFF01\uFF1F]+(?:[.!?।\u061F\u3002\uFF01\uFF1F]+["')\]]*)?/g
  );
  return (matches || [clean]).map((s) => s.trim()).filter(Boolean);
}

export const SpeakerWorkspace: React.FC<SpeakerWorkspaceProps> = ({
  initialTitle,
  initialText,
  defaultLanguage,
  sourceDocText,
  sourceDocLabel,
  summaryText,
  assignmentText,
  studyNotesText,
  onSaveAudioHistory,
}) => {
  const [engineMode, setEngineMode] = useState<'gemini' | 'browser'>('gemini');
  const [title, setTitle] = useState(initialTitle || 'Audio Study Session');
  const [text, setText] = useState(initialText || '');
  const [language, setLanguage] = useState(defaultLanguage);
  const [voiceName, setVoiceName] = useState('Kore');
  const [ttsModel, setTtsModel] = useState<'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts'>(
    'gemini-3.8-flash-tts'
  );
  const [teacherMode, setTeacherMode] = useState(false);
  const [simplifyFirst, setSimplifyFirst] = useState(false);
  const [speed, setSpeed] = useState(1);

  // Gemini TTS state
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<SpeechProgressEvent | null>(null);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [audioBase64, setAudioBase64] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [spokenScript, setSpokenScript] = useState<string>('');
  const [sentenceTimings, setSentenceTimings] = useState<SentenceTiming[]>([]);
  const [responseMeta, setResponseMeta] = useState<ResponseMeta | null>(null);
  const [truncatedNote, setTruncatedNote] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Browser Web Speech API Fallback state
  const speechSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [browserVoices, setBrowserVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [selectedBrowserVoiceURI, setSelectedBrowserVoiceURI] = useState<string>('');
  const [browserSpeaking, setBrowserSpeaking] = useState(false);
  const [browserPaused, setBrowserPaused] = useState(false);
  const [browserSentenceIdx, setBrowserSentenceIdx] = useState<number>(-1);
  const browserSentencesRef = useRef<string[]>([]);
  const browserCancelledRef = useRef(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (initialText) {
      setText(initialText);
    }
    if (initialTitle) {
      setTitle(initialTitle);
    }
  }, [initialTitle, initialText]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = speed;
    }
  }, [speed, audioUrl]);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // Load real Browser Web Speech API voices
  useEffect(() => {
    if (!speechSupported) return;
    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      setBrowserVoices(list);
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
      window.speechSynthesis.cancel();
    };
  }, [speechSupported]);

  // Prioritize browser voices matching the chosen language
  const sortedBrowserVoices = useMemo(() => {
    const langPrefix = (LANGUAGE_BCP47[language] || language.slice(0, 2)).toLowerCase();
    return [...browserVoices].sort((a, b) => {
      const aMatch = a.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
      const bMatch = b.lang.toLowerCase().startsWith(langPrefix) ? 0 : 1;
      if (aMatch !== bMatch) return aMatch - bMatch;
      return a.name.localeCompare(b.name);
    });
  }, [browserVoices, language]);

  // Auto-select best matching browser voice when language changes
  useEffect(() => {
    if (sortedBrowserVoices.length === 0) return;
    const stillExists = sortedBrowserVoices.some((v) => v.voiceURI === selectedBrowserVoiceURI);
    const langPrefix = (LANGUAGE_BCP47[language] || language.slice(0, 2)).toLowerCase();
    const langMatch = sortedBrowserVoices.find((v) => v.lang.toLowerCase().startsWith(langPrefix));
    if (langMatch) {
      setSelectedBrowserVoiceURI(langMatch.voiceURI);
    } else if (!stillExists) {
      setSelectedBrowserVoiceURI(sortedBrowserVoices[0].voiceURI);
    }
  }, [language, sortedBrowserVoices]);

  // Active sentence index synchronized with Gemini WAV playback
  const activeGeminiSentenceIndex = useMemo(() => {
    if (sentenceTimings.length === 0 || (!isPlaying && currentTime === 0)) return -1;
    const idx = sentenceTimings.findIndex(
      (s) => currentTime >= s.startSec && currentTime < s.endSec + 0.05
    );
    if (idx >= 0) return idx;
    if (currentTime > 0 && currentTime >= sentenceTimings[sentenceTimings.length - 1].startSec) {
      return sentenceTimings.length - 1;
    }
    return -1;
  }, [sentenceTimings, currentTime, isPlaying]);

  const stopBrowserSpeech = () => {
    if (!speechSupported) return;
    browserCancelledRef.current = true;
    window.speechSynthesis.cancel();
    setBrowserSpeaking(false);
    setBrowserPaused(false);
    setBrowserSentenceIdx(-1);
  };

  const speakBrowserFromIndex = (sentences: string[], startIndex: number) => {
    if (!speechSupported || startIndex >= sentences.length) {
      setBrowserSpeaking(false);
      setBrowserPaused(false);
      setBrowserSentenceIdx(-1);
      return;
    }

    browserCancelledRef.current = false;
    const utterance = new SpeechSynthesisUtterance(sentences[startIndex]);
    const voice = browserVoices.find((v) => v.voiceURI === selectedBrowserVoiceURI);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = LANGUAGE_BCP47[language] || 'en-US';
    }
    utterance.rate = speed;

    utterance.onstart = () => {
      setBrowserSpeaking(true);
      setBrowserPaused(false);
      setBrowserSentenceIdx(startIndex);
    };

    utterance.onend = () => {
      if (browserCancelledRef.current) return;
      if (startIndex + 1 < sentences.length) {
        speakBrowserFromIndex(sentences, startIndex + 1);
      } else {
        setBrowserSpeaking(false);
        setBrowserPaused(false);
        setBrowserSentenceIdx(-1);
      }
    };

    utterance.onerror = () => {
      if (!browserCancelledRef.current) {
        setBrowserSpeaking(false);
        setBrowserPaused(false);
        setBrowserSentenceIdx(-1);
      }
    };

    window.speechSynthesis.speak(utterance);
  };

  const handleBrowserPlay = (fromIndex = 0) => {
    if (!speechSupported || !text.trim()) return;
    if (browserPaused && fromIndex === 0) {
      window.speechSynthesis.resume();
      setBrowserPaused(false);
      setBrowserSpeaking(true);
      return;
    }
    window.speechSynthesis.cancel();
    const sentences = splitSentencesClient(text);
    browserSentencesRef.current = sentences;
    if (sentences.length === 0) return;
    speakBrowserFromIndex(sentences, fromIndex);
  };

  const handleBrowserPause = () => {
    if (!speechSupported) return;
    if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
      window.speechSynthesis.pause();
      setBrowserPaused(true);
      setBrowserSpeaking(false);
    }
  };

  const handleGenerateSpeech = async (bypassCache = false) => {
    if (loading) return;
    if (!text.trim()) {
      setError({
        message: 'Enter or load study text first so the AI Speaker can read it aloud.',
        retryable: false,
      });
      return;
    }

    stopBrowserSpeech();
    setError(null);
    setLoading(true);
    setSavedNotice(false);
    setProgress({
      currentChunk: 1,
      totalChunks: 1,
      status: 'Connecting to Gemini Text-to-Speech...',
    });

    try {
      const res = await generateSpeechApi(
        {
          text,
          voiceName,
          language,
          teacherMode,
          simplifyFirst,
          ttsModel,
          bypassCache,
        },
        (evt) => setProgress(evt)
      );

      if (audioUrl) URL.revokeObjectURL(audioUrl);

      const binary = atob(res.audioBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: res.mimeType || 'audio/wav' });
      const url = URL.createObjectURL(blob);

      setAudioBase64(res.audioBase64);
      setAudioUrl(url);
      setSpokenScript(res.spokenScript);
      setSentenceTimings(res.sentenceTimings || []);
      setResponseMeta(res._meta || null);
      setTruncatedNote(res.truncated);
      setCurrentTime(0);
      setDuration(res.durationSeconds || 0);
      setIsPlaying(false);
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Unable to generate speech right now.'));
    } finally {
      setLoading(false);
      setProgress(null);
    }
  };

  const togglePlayPause = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.playbackRate = speed;
      el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const stopPlayback = () => {
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    el.currentTime = 0;
    setCurrentTime(0);
    setIsPlaying(false);
  };

  const skipBy = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(el.duration || 0, el.currentTime + delta));
  };

  const jumpToSentence = (startSec: number) => {
    const el = audioRef.current;
    if (!el) return;
    el.currentTime = startSec;
    setCurrentTime(startSec);
    if (el.paused) {
      el.playbackRate = speed;
      el.play().catch(() => {});
    }
  };

  const handleSave = async () => {
    if (!spokenScript) return;
    setSaving(true);
    try {
      await onSaveAudioHistory({
        title: title || 'AI Speaker Session',
        voiceName,
        language,
        script: spokenScript,
        teacherMode,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  const browserSentences = useMemo(() => splitSentencesClient(text), [text]);
  const progressPct =
    progress && progress.totalChunks > 0
      ? Math.max(10, Math.min(100, Math.round((progress.currentChunk / progress.totalChunks) * 100)))
      : 0;

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              AI Speaker &amp; Voice Assistant
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Natural neural speech synthesis for summaries, PDFs, assignments, study notes, and step-by-step AI Teacher Mode explanations
            </p>
          </div>

          {/* Speech Engine Switcher */}
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 self-start">
            <button
              type="button"
              onClick={() => {
                stopBrowserSpeech();
                setEngineMode('gemini');
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                engineMode === 'gemini'
                  ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Gemini AI Voice
            </button>
            <button
              type="button"
              onClick={() => {
                stopPlayback();
                setEngineMode('browser');
              }}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                engineMode === 'browser'
                  ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Browser Voice (Free Backup)
            </button>
          </div>
        </div>

        {/* Quick Source Load Buttons (Summaries, PDFs, Assignments, Study Notes) */}
        {(summaryText || sourceDocText || assignmentText || studyNotesText) && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-xs text-slate-500 dark:text-slate-400 mr-1">Load content:</span>
            {summaryText && (
              <button
                type="button"
                onClick={() => setText(summaryText)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
              >
                Load Current Summary
              </button>
            )}
            {sourceDocText && (
              <button
                type="button"
                onClick={() => setText(sourceDocText.slice(0, 14_000))}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
              >
                {sourceDocLabel ? `Load ${sourceDocLabel}` : 'Load Uploaded Document'}
              </button>
            )}
            {assignmentText && (
              <button
                type="button"
                onClick={() => setText(assignmentText)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
              >
                Load Assignment
              </button>
            )}
            {studyNotesText && (
              <button
                type="button"
                onClick={() => setText(studyNotesText)}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
              >
                Load Study Notes
              </button>
            )}
          </div>
        )}

        {/* Gemini Neural Voices & Model Selector */}
        {engineMode === 'gemini' ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              {VOICES.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setVoiceName(v.id)}
                  className={`text-left p-3 rounded-lg border transition-colors ${
                    voiceName === v.id
                      ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/50'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950 hover:border-blue-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-sm font-semibold text-slate-900 dark:text-white">
                      {v.label}
                    </span>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {v.gender}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                    {v.tone}
                  </p>
                </button>
              ))}
            </div>

            {/* TTS Model Selector */}
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-medium text-slate-700 dark:text-slate-300">TTS Model:</span>
              <div className="flex flex-wrap items-center gap-2">
                {TTS_MODELS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setTtsModel(m.id)}
                    className={`px-3 py-1.5 rounded-lg border text-xs transition-colors whitespace-nowrap shrink-0 ${
                      ttsModel === m.id
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 font-semibold'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-400'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <span className="text-slate-500 dark:text-slate-400 font-mono text-[11px]">
                {ttsModel}
              </span>
            </div>
          </>
        ) : (
          /* Browser Voice (Web Speech API) Configuration */
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                <Headphones className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                Browser Voice (Free Local Web Speech API Backup)
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Runs locally in your browser · Not Gemini-generated audio
              </span>
            </div>

            {!speechSupported ? (
              <p className="text-xs text-red-600 dark:text-red-400">
                Your current browser does not support the Web Speech API. Please use Gemini AI Voice above.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Browser Voice ({sortedBrowserVoices.length} available)
                  </label>
                  <select
                    value={selectedBrowserVoiceURI}
                    onChange={(e) => setSelectedBrowserVoiceURI(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                  >
                    {sortedBrowserVoices.length === 0 ? (
                      <option value="">Default System Voice</option>
                    ) : (
                      sortedBrowserVoices.map((v) => (
                        <option key={v.voiceURI} value={v.voiceURI}>
                          {v.name} ({v.lang})
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div className="flex items-end text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  Browser Voice works completely free with zero API quota usage. Audio file (.wav) download requires Gemini AI Voice.
                </div>
              </div>
            )}
          </div>
        )}

        {/* Controls Row */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Audio Session Title
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
          </div>

          <LanguagePicker label="Spoken Language" value={language} onChange={setLanguage} />

          {engineMode === 'gemini' ? (
            <div className="flex flex-col gap-2 pb-1">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={teacherMode}
                  onChange={(e) => setTeacherMode(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <GraduationCap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                AI Teacher Mode (step-by-step spoken lesson)
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer">
                <input
                  type="checkbox"
                  checked={simplifyFirst}
                  onChange={(e) => setSimplifyFirst(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Explain difficult concepts in simple spoken language first
              </label>
            </div>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400 pb-2">
              Change language above to filter matching local browser voices automatically.
            </div>
          )}
        </div>

        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Text to Speak or Teach Aloud
            </label>
            <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
              {text.length.toLocaleString()} chars · {text.trim() ? text.trim().split(/\s+/).length.toLocaleString() : 0} words
            </span>
          </div>
          <textarea
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste a summary, PDF excerpt, assignment, study notes, or any paragraph you want the AI Speaker to read aloud..."
            className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 leading-relaxed focus:outline-none focus:border-blue-600"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
            <span>Speaking Speed:</span>
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
              {SPEEDS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSpeed(s)}
                  className={`px-2 py-1 text-xs font-mono tabular-nums rounded-md transition-colors ${
                    speed === s
                      ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 font-semibold'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>

          {engineMode === 'gemini' ? (
            <div className="flex flex-wrap items-center gap-2">
              {audioUrl && (
                <button
                  type="button"
                  disabled={loading || !text.trim()}
                  onClick={() => handleGenerateSpeech(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Regenerate
                </button>
              )}
              <button
                type="button"
                disabled={loading || !text.trim()}
                onClick={() => handleGenerateSpeech(false)}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Volume2 className="w-4 h-4" />}
                {loading
                  ? progress?.status || 'Synthesizing Natural Speech...'
                  : teacherMode
                    ? 'Generate AI Teacher Audio'
                    : 'Generate Natural Speech'}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!speechSupported || !text.trim()}
                onClick={() => (browserSpeaking ? handleBrowserPause() : handleBrowserPlay(0))}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
              >
                {browserSpeaking ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {browserSpeaking
                  ? 'Pause Browser Voice'
                  : browserPaused
                    ? 'Resume Browser Voice'
                    : 'Play with Browser Voice'}
              </button>
              {(browserSpeaking || browserPaused) && (
                <button
                  type="button"
                  onClick={stopBrowserSpeech}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-red-400 hover:text-red-600 whitespace-nowrap shrink-0"
                >
                  <Square className="w-3.5 h-3.5" />
                  Stop
                </button>
              )}
            </div>
          )}
        </div>

        {/* Multi-Chunk Audio Generation Progress Indicator */}
        {loading && progress && (
          <div className="rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-3.5 space-y-2">
            <div className="flex items-center justify-between text-xs text-blue-900 dark:text-blue-200">
              <span className="font-medium">{progress.status}</span>
              <span className="font-mono tabular-nums">
                {progress.totalChunks > 1
                  ? `Part ${Math.max(progress.currentChunk, 1)} / ${progress.totalChunks}`
                  : 'Processing'}
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-blue-100 dark:bg-blue-900/60 overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-300"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Error Banner with Retry + Free Browser Voice Fallback Action */}
        {error && (
          <ApiErrorBanner
            error={error}
            onRetry={() => handleGenerateSpeech(false)}
            retryDisabled={loading}
            extraContent={
              speechSupported ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Need instant audio right now? You can switch to your device&apos;s free Browser Voice (Web Speech API) while Gemini TTS is unavailable.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setEngineMode('browser');
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 whitespace-nowrap shrink-0"
                  >
                    <Headphones className="w-3.5 h-3.5" />
                    Switch to Browser Voice (Free Backup)
                  </button>
                </div>
              ) : undefined
            }
          />
        )}
      </section>

      {/* Browser Voice Synchronized Reading View */}
      {engineMode === 'browser' && browserSentences.length > 0 && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Browser Voice Reader · {title}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Browser Voice (Web Speech API) · Language: {language} · Speed: {speed}x · Click any sentence to start reading there
              </p>
            </div>
          </div>

          <div className="text-sm text-slate-700 dark:text-slate-300 leading-8 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            {browserSentences.map((sentence, idx) => {
              const active = idx === browserSentenceIdx;
              return (
                <span
                  key={idx}
                  onClick={() => handleBrowserPlay(idx)}
                  className={`inline cursor-pointer rounded px-1 py-0.5 transition-colors ${
                    active
                      ? 'bg-blue-100 dark:bg-blue-900/70 text-blue-950 dark:text-white font-medium'
                      : 'hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                  }`}
                >
                  {sentence}{' '}
                </span>
              );
            })}
          </div>
        </section>
      )}

      {/* Gemini Neural Audio Playback Studio */}
      {engineMode === 'gemini' && audioUrl && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
          <audio
            ref={audioRef}
            src={audioUrl}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration);
              e.currentTarget.playbackRate = speed;
            }}
          />

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">{title}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Gemini Neural Audio · Voice: {voiceName} · Language: {language} · Speed: {speed}x
                {responseMeta?.modelUsed ? ` · ${responseMeta.modelUsed}` : ''}
                {responseMeta?.chunkCount && responseMeta.chunkCount > 1
                  ? ` · ${responseMeta.chunkCount} chunks combined`
                  : ''}
                {responseMeta?.cached ? ' · Loaded from cache (0 AI calls)' : ''}
                {teacherMode ? ' · AI Teacher Mode' : ''}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 whitespace-nowrap shrink-0"
              >
                <BookmarkPlus className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : savedNotice ? 'Saved to Audio History' : 'Save to Audio History'}
              </button>
              {audioBase64 && (
                <button
                  type="button"
                  onClick={() => exportAudioWav(audioBase64, title)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Audio (.wav)
                </button>
              )}
            </div>
          </div>

          {/* Scrubber & Transport Controls */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
            <div className="flex items-center gap-3">
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10">
                {formatTime(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={0.1}
                value={currentTime}
                aria-label="Audio playback position"
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (audioRef.current) audioRef.current.currentTime = val;
                  setCurrentTime(val);
                }}
                className="flex-1 accent-blue-700 cursor-pointer"
              />
              <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 w-10 text-right">
                {formatTime(duration)}
              </span>
            </div>

            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => skipBy(-10)}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                -10s
              </button>

              <button
                type="button"
                onClick={togglePlayPause}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {isPlaying ? 'Pause' : currentTime > 0 ? 'Resume' : 'Play'}
              </button>

              <button
                type="button"
                onClick={stopPlayback}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-red-400 hover:text-red-600"
              >
                <Square className="w-3.5 h-3.5" />
                Stop
              </button>

              <button
                type="button"
                onClick={() => skipBy(10)}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
              >
                +10s
                <RotateCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {truncatedNote && (
            <p className="text-xs text-amber-700 dark:text-amber-300">
              Note: Very long passages are automatically split into up to 12 sequential audio segments (~15,000 characters) and merged into one WAV file. For longer books, synthesize chapter by chapter.
            </p>
          )}

          {/* Synchronized Spoken Transcript with Sentence Highlighting */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Synchronized Spoken Script
              </h4>
              {sentenceTimings.length > 0 && (
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Click any sentence to jump playback
                </span>
              )}
            </div>

            {sentenceTimings.length > 0 ? (
              <div className="text-sm text-slate-700 dark:text-slate-300 leading-8 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 p-4">
                {sentenceTimings.map((item) => {
                  const isActive = item.index === activeGeminiSentenceIndex;
                  return (
                    <span
                      key={item.index}
                      onClick={() => jumpToSentence(item.startSec)}
                      title={`Jump to ${formatTime(item.startSec)}`}
                      className={`inline cursor-pointer rounded px-1 py-0.5 transition-colors ${
                        isActive
                          ? 'bg-blue-100 dark:bg-blue-900/70 text-blue-950 dark:text-white font-medium'
                          : 'hover:bg-slate-200/70 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      {item.text}{' '}
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-7 whitespace-pre-line bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 p-4">
                {spokenScript}
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  );
};
