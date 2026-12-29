import React, { useState, useRef } from 'react';
import {
  UploadCloud,
  Youtube,
  Globe,
  FileText,
  HelpCircle,
  ClipboardPaste,
  Trash2,
  Loader2,
  CheckCircle2,
  File,
  Video,
} from 'lucide-react';
import { ingestFileApi, ingestTextApi, ingestUrlApi, toApiErrorDetails } from '../lib/api';
import { ApiErrorBanner } from './ApiErrorBanner';
import type { ApiErrorDetails, IngestedContent } from '../types/learning';

type InputTab = 'file' | 'video' | 'website' | 'text' | 'topic';

interface ContentInputPanelProps {
  activeSource: IngestedContent | null;
  onSourceLoaded: (content: IngestedContent) => void;
  onClearSource: () => void;
}

const SAMPLE_TOPICS = [
  'Photosynthesis light-dependent and Calvin cycle reactions',
  'How Transformer attention works in modern AI systems',
  'Key causes and global outcomes of the Industrial Revolution',
  'Compound interest, inflation, and personal investing basics',
];

export const ContentInputPanel: React.FC<ContentInputPanelProps> = ({
  activeSource,
  onSourceLoaded,
  onClearSource,
}) => {
  const [tab, setTab] = useState<InputTab>('file');
  const [urlInput, setUrlInput] = useState('');
  const [videoKind, setVideoKind] = useState<'youtube' | 'video_url'>('youtube');
  const [textInput, setTextInput] = useState('');
  const [titleInput, setTitleInput] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [loading, setLoading] = useState(false);
  const [progressStage, setProgressStage] = useState('');
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [lastFile, setLastFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (file: File) => {
    if (loading) return;
    setLastFile(file);
    setError(null);
    setLoading(true);
    setProgressStage(`Reading & analyzing "${file.name}"...`);
    try {
      const data = await ingestFileApi(file);
      onSourceLoaded(data);
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Unable to process this file.'));
    } finally {
      setLoading(false);
      setProgressStage('');
    }
  };

  const handleUrlSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (loading || !urlInput.trim()) return;
    setError(null);
    setLoading(true);
    setProgressStage(
      tab === 'video'
        ? 'Inspecting video stream, captions, and visual timeline...'
        : 'Fetching and reading web article content...'
    );
    try {
      const kind = tab === 'video' ? videoKind : 'website';
      const data = await ingestUrlApi(urlInput.trim(), kind);
      onSourceLoaded(data);
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Could not access that URL.'));
    } finally {
      setLoading(false);
      setProgressStage('');
    }
  };

  const handleTextSubmit = async (overrideText?: string, overrideMode?: 'text' | 'topic') => {
    if (loading) return;
    const contentToUse = (overrideText ?? textInput).trim();
    if (!contentToUse) {
      setError({ message: 'Please enter text, a video transcript, an article, or a topic first.' });
      return;
    }
    setError(null);
    setLoading(true);
    setProgressStage('Detecting language locally and preparing study context...');
    try {
      const mode = overrideMode ?? (tab === 'topic' ? 'topic' : 'text');
      const data = await ingestTextApi(contentToUse, mode, titleInput.trim() || undefined);
      onSourceLoaded(data);
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Unable to process text input.'));
    } finally {
      setLoading(false);
      setProgressStage('');
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) {
        if (tab === 'video' || tab === 'website') {
          setUrlInput(clip.trim());
        } else {
          setTextInput(clip);
        }
        setError(null);
      }
    } catch {
      setError({
        message: 'Clipboard read was blocked by the browser. Use Ctrl+V / Cmd+V to paste directly.',
        retryable: false,
      });
    }
  };

  const handleRetryLast = () => {
    if (tab === 'file' && lastFile) {
      handleFile(lastFile);
    } else if (tab === 'video' || tab === 'website') {
      handleUrlSubmit();
    } else {
      handleTextSubmit();
    }
  };

  const tabs: { id: InputTab; label: string; icon: React.ReactNode }[] = [
    { id: 'file', label: 'Upload File', icon: <UploadCloud className="w-4 h-4" /> },
    { id: 'video', label: 'YouTube & Video', icon: <Youtube className="w-4 h-4" /> },
    { id: 'website', label: 'Website URL', icon: <Globe className="w-4 h-4" /> },
    { id: 'text', label: 'Paste Text', icon: <FileText className="w-4 h-4" /> },
    { id: 'topic', label: 'Topic / Question', icon: <HelpCircle className="w-4 h-4" /> },
  ];

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            01. Add Study Source
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            PDF, DOCX, PPTX, TXT, Images, Audio, YouTube, Web Articles, Long Text, or Direct Topic
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handlePasteFromClipboard}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors whitespace-nowrap shrink-0"
          >
            <ClipboardPaste className="w-3.5 h-3.5" />
            Paste
          </button>
          {(activeSource || textInput || urlInput) && (
            <button
              type="button"
              onClick={() => {
                setUrlInput('');
                setTextInput('');
                setTitleInput('');
                setError(null);
                onClearSource();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-red-400 hover:text-red-600 dark:hover:text-red-400 transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear Input
            </button>
          )}
        </div>
      </div>

      {/* Input Mode Segmented Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 mb-5">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => {
              setTab(t.id);
              setError(null);
            }}
            className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              tab === t.id
                ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Active Tab Content */}
      {tab === 'file' && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) handleFile(dropped);
          }}
          className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors ${
            dragOver
              ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
              : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/50 hover:border-blue-400'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".pdf,.docx,.pptx,.ppt,.txt,.md,.csv,.json,.js,.ts,.py,.java,.cpp,.html,.css,.jpg,.jpeg,.png,.webp,.mp3,.wav,.m4a,.ogg,.webm"
            onChange={(e) => {
              const selected = e.target.files?.[0];
              if (selected) handleFile(selected);
              e.target.value = '';
            }}
          />
          <UploadCloud className="w-9 h-9 text-blue-600 dark:text-blue-400 mx-auto mb-3" />
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            Drag and drop your file here, or browse from your device
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 max-w-xl mx-auto">
            Documents: PDF, DOCX, PPTX, TXT · Images: JPG, PNG, WEBP · Audio: MP3, WAV, M4A (Max 18 MB)
          </p>
          <button
            type="button"
            disabled={loading}
            onClick={() => fileInputRef.current?.click()}
            className="mt-4 inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors"
          >
            <File className="w-3.5 h-3.5" />
            Browse Files
          </button>
        </div>
      )}

      {(tab === 'video' || tab === 'website') && (
        <form onSubmit={handleUrlSubmit} className="space-y-3">
          {tab === 'video' && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setVideoKind('youtube')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium border transition-colors ${
                  videoKind === 'youtube'
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                <Youtube className="w-3.5 h-3.5" />
                YouTube URL
              </button>
              <button
                type="button"
                onClick={() => setVideoKind('video_url')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium border transition-colors ${
                  videoKind === 'video_url'
                    ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                <Video className="w-3.5 h-3.5" />
                Other Video URL
              </button>
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="url"
              required
              value={urlInput}
              onChange={(e) => setUrlInput(e.target.value)}
              placeholder={
                tab === 'video'
                  ? 'https://www.youtube.com/watch?v=... or supported public video URL'
                  : 'https://en.wikipedia.org/wiki/... or any public article URL'
              }
              className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
            <button
              type="submit"
              disabled={loading || !urlInput.trim()}
              className="px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {loading ? 'Analyzing...' : 'Load & Analyze'}
            </button>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Public links are analyzed directly. If a page or video is private or paywalled, we will notify you and you can upload a file or paste text instead.
          </p>
        </form>
      )}

      {(tab === 'text' || tab === 'topic') && (
        <div className="space-y-3">
          {tab === 'text' && (
            <input
              type="text"
              value={titleInput}
              onChange={(e) => setTitleInput(e.target.value)}
              placeholder="Optional title (e.g., Chapter 4: Cell Biology Notes)"
              className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
            />
          )}

          <textarea
            rows={tab === 'topic' ? 3 : 6}
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            placeholder={
              tab === 'topic'
                ? 'Enter any topic, chapter name, or question you want to learn deeply...'
                : 'Paste paragraphs, articles, video transcripts, lecture notes, or code here...'
            }
            className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600 leading-relaxed"
          />

          {tab === 'topic' && (
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Try a sample topic:
              </p>
              <div className="flex flex-wrap gap-2">
                {SAMPLE_TOPICS.map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => {
                      setTextInput(sample);
                      handleTextSubmit(sample, 'topic');
                    }}
                    className="text-left text-xs px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 transition-colors"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {textInput.trim() ? `${textInput.trim().split(/\s+/).length.toLocaleString()} words ready` : '0 words'}
            </span>
            <button
              type="button"
              disabled={loading || !textInput.trim()}
              onClick={() => handleTextSubmit()}
              className="px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {loading ? 'Processing...' : tab === 'topic' ? 'Load Topic' : 'Load Content'}
            </button>
          </div>
        </div>
      )}

      {/* Real Processing Indicator */}
      {loading && (
        <div className="mt-4 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/40 p-3.5 flex items-center gap-3">
          <Loader2 className="w-4 h-4 text-blue-700 dark:text-blue-400 animate-spin shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium text-blue-900 dark:text-blue-200">{progressStage}</p>
            <div className="mt-1.5 h-1.5 w-full rounded-full bg-blue-200/80 dark:bg-blue-900 overflow-hidden">
              <div className="h-full w-2/3 bg-blue-600 rounded-full animate-pulse" />
            </div>
          </div>
        </div>
      )}

      {/* Honest Structured Error, Retry & Alternative Upload Fallback Notice */}
      {error && (
        <div className="mt-4">
          <ApiErrorBanner
            error={error}
            onRetry={handleRetryLast}
            retryDisabled={loading}
            extraContent={
              (tab === 'video' || tab === 'website') ? (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-semibold">Alternative fallback inputs:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('file');
                        setError(null);
                      }}
                      className="underline font-semibold hover:text-red-950 dark:hover:text-white"
                    >
                      Upload PDF, DOCX, PPTX, Image, or Audio
                    </button>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTab('text');
                        setError(null);
                      }}
                      className="underline font-semibold hover:text-red-950 dark:hover:text-white"
                    >
                      Paste Text or Video Transcript
                    </button>
                  </div>
                  <p className="text-[11px] opacity-90">
                    Important: Fallback upload and paste methods load your content without video-link access, though AI summarization still requires an available Gemini AI service.
                  </p>
                </div>
              ) : undefined
            }
          />
        </div>
      )}

      {/* Active Loaded Source Summary Bar (Zero-Pill Unboxed Metadata) */}
      {activeSource && !loading && (
        <div className="mt-4 rounded-lg border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/60 dark:bg-emerald-950/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start gap-2.5 min-w-0">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                {activeSource.title}
              </p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                <span>Source: {activeSource.sourceType.toUpperCase()}</span>
                <span aria-hidden="true">·</span>
                <span>Detected Language: {activeSource.detectedLanguage}</span>
                <span aria-hidden="true">·</span>
                <span>{activeSource.wordCount.toLocaleString()} words</span>
                {activeSource.pageOrSlideCount && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{activeSource.pageOrSlideCount} pages/slides</span>
                  </>
                )}
                {activeSource.extractedVisuals.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{activeSource.extractedVisuals.length} visual(s)</span>
                  </>
                )}
              </div>
              {activeSource.truncated && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300 mt-1">
                  Large document safely trimmed to the first 120,000 characters for reliable processing.
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
