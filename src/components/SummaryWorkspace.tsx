import React, { useState, useMemo } from 'react';
import {
  FileText,
  Sparkles,
  Image as ImageIcon,
  Highlighter,
  Edit3,
  Eye,
  ZoomIn,
  Download,
  Loader2,
  X,
  RefreshCw,
} from 'lucide-react';
import { generateSummaryApi, generateVisualsApi, toApiErrorDetails } from '../lib/api';
import {
  exportDataUrlImage,
  exportSvgDiagram,
  sanitizeSvg,
} from '../lib/exporters';
import { ApiErrorBanner } from './ApiErrorBanner';
import { MarkdownRenderer } from './MarkdownRenderer';
import { SmartHighlightView } from './SmartHighlightView';
import { ExportToolbar } from './ExportToolbar';
import type {
  ApiErrorDetails,
  ExplanationLevel,
  IngestedContent,
  SummaryFormat,
  SummaryResult,
} from '../types/learning';

interface SummaryWorkspaceProps {
  activeSource: IngestedContent | null;
  language: string;
  level: ExplanationLevel;
  onLevelChange: (level: ExplanationLevel) => void;
  summaryResult: SummaryResult | null;
  onSummaryChange: (result: SummaryResult | null) => void;
  onSendToSpeaker: (title: string, text: string) => void;
  onSaveToLibrary: (payload: {
    category: 'summary';
    title: string;
    subtitle: string;
    content: string;
    toolType: string;
    tags: string[];
  }) => Promise<void>;
}

const SUMMARY_FORMATS: { id: SummaryFormat; label: string }[] = [
  { id: 'short', label: 'Short Summary' },
  { id: 'medium', label: 'Medium Summary' },
  { id: 'detailed', label: 'Detailed Summary' },
  { id: 'paragraph', label: 'Paragraph' },
  { id: 'bullet', label: 'Bullet Points' },
  { id: 'topic-wise', label: 'Topic-Wise' },
  { id: 'chapter-wise', label: 'Chapter-Wise' },
  { id: 'important-points', label: 'Important Points' },
  { id: 'key-concepts', label: 'Key Concepts' },
  { id: 'conclusion', label: 'Final Conclusion' },
];

function svgToSafeDataUrl(rawSvg: string | undefined): string {
  const clean = sanitizeSvg(rawSvg);
  if (!clean) return '';
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}`;
}

export const SummaryWorkspace: React.FC<SummaryWorkspaceProps> = ({
  activeSource,
  language,
  level,
  onLevelChange,
  summaryResult,
  onSummaryChange,
  onSendToSpeaker,
  onSaveToLibrary,
}) => {
  const [format, setFormat] = useState<SummaryFormat>('detailed');
  const [includeDiagram, setIncludeDiagram] = useState(false);
  const [activeTab, setActiveTab] = useState<'summary' | 'highlights' | 'visuals'>('summary');
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [visualLoading, setVisualLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [lastAction, setLastAction] = useState<'summary' | 'visuals'>('summary');
  const [zoomedVisual, setZoomedVisual] = useState<{
    src: string;
    title: string;
    caption?: string;
    isSvg?: boolean;
    rawSvg?: string;
  } | null>(null);

  const diagramSrc = useMemo(
    () => svgToSafeDataUrl(summaryResult?.diagramSvg),
    [summaryResult?.diagramSvg]
  );

  const handleGenerate = async (bypassCache = false) => {
    if (loading) return;
    if (!activeSource) {
      setError({ message: 'Add a file, URL, pasted text, or topic above first.', retryable: false });
      return;
    }
    setLastAction('summary');
    setError(null);
    setLoading(true);
    setSavedNotice(false);
    setEditing(false);
    try {
      const res = await generateSummaryApi({
        sourceText: activeSource.text,
        sourceType: activeSource.sourceType,
        title: activeSource.title,
        language,
        format,
        level,
        includeDiagram,
        bypassCache,
        mediaInline: activeSource.mediaInline,
      });
      onSummaryChange(res);
      setActiveTab('summary');
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Failed to generate summary.'));
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateVisualsOnly = async (bypassCache = false) => {
    if (visualLoading || !activeSource) return;
    setLastAction('visuals');
    setError(null);
    setVisualLoading(true);
    try {
      const vis = await generateVisualsApi({
        sourceText: activeSource.text,
        title: activeSource.title,
        language,
        bypassCache,
        mediaInline: activeSource.mediaInline,
      });
      if (summaryResult) {
        onSummaryChange({
          ...summaryResult,
          visualExplanations: vis.visualExplanations,
          diagramTitle: vis.diagramTitle,
          diagramCaption: vis.diagramCaption,
          diagramSvg: vis.diagramSvg,
          _meta: vis._meta || summaryResult._meta,
        });
      } else {
        onSummaryChange({
          title: activeSource.title,
          detectedLanguage: activeSource.detectedLanguage,
          summaryMarkdown: '',
          highlights: {
            definitions: [],
            mainTopics: [],
            keyPoints: [],
            formulas: [],
            datesAndNumbers: [],
            technicalTerms: [],
            importantExamples: [],
            examFocusedPoints: [],
            conclusions: [],
          },
          visualExplanations: vis.visualExplanations,
          diagramTitle: vis.diagramTitle,
          diagramCaption: vis.diagramCaption,
          diagramSvg: vis.diagramSvg,
          _meta: vis._meta,
        });
      }
      setActiveTab('visuals');
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Visual explanation generation failed.'));
    } finally {
      setVisualLoading(false);
    }
  };

  const handleSave = async () => {
    if (!summaryResult) return;
    setSaving(true);
    try {
      await onSaveToLibrary({
        category: 'summary',
        title: summaryResult.title || activeSource?.title || 'Study Summary',
        subtitle: `${SUMMARY_FORMATS.find((f) => f.id === format)?.label || format} · ${level} · ${language}`,
        content: summaryResult.summaryMarkdown || activeSource?.text.slice(0, 4000) || '',
        toolType: `summary-${format}`,
        tags: [format, level, language, activeSource?.sourceType || 'text'],
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Step 2: Summary Configuration */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              02. Summary Format &amp; Explanation Depth
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Output Language: {language} · Choose one of 10 summary styles and your preferred reading level
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 shrink-0">
            {(['simple', 'intermediate', 'advanced'] as ExplanationLevel[]).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => onLevelChange(lvl)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors whitespace-nowrap shrink-0 ${
                  level === lvl
                    ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mb-5">
          {SUMMARY_FORMATS.map((fmt) => (
            <button
              key={fmt.id}
              type="button"
              onClick={() => setFormat(fmt.id)}
              className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                format === fmt.id
                  ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-blue-400'
              }`}
            >
              {fmt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
          <label className="inline-flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeDiagram}
              onChange={(e) => setIncludeDiagram(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            Generate illustrative concept diagram &amp; visual explanations
          </label>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!activeSource || visualLoading || loading}
              onClick={() => handleGenerateVisualsOnly(false)}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {visualLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ImageIcon className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              )}
              Analyze Visuals / Diagram
            </button>

            <button
              type="button"
              disabled={!activeSource || loading || visualLoading}
              onClick={() => handleGenerate(false)}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {loading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              {loading ? 'Generating Summary...' : 'Generate Summary & Highlights'}
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4">
            <ApiErrorBanner
              error={error}
              onRetry={() =>
                lastAction === 'visuals' ? handleGenerateVisualsOnly(false) : handleGenerate(false)
              }
              retryDisabled={loading || visualLoading}
            />
          </div>
        )}
      </section>

      {/* Step 3: Output Area */}
      {loading && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
          <Loader2 className="w-7 h-7 text-blue-700 dark:text-blue-400 animate-spin mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Synthesizing {format} summary in {language}...
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Extracting smart highlights, definitions, formulas, and visual explanations
          </p>
        </section>
      )}

      {!loading && !summaryResult && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
            <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center">
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400 mb-2">
                Universal Study Workflow
              </p>
              <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white leading-snug">
                Turn any document, video, slide deck, or audio into crystal-clear knowledge
              </h3>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-3 leading-relaxed">
                Upload a PDF, DOCX, PPTX, image, or audio file — or paste a YouTube link, web article, or topic above. Then choose your language and summary format to unlock structured explanations, smart highlights, visual diagrams, and natural AI voice narration.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span>50+ Worldwide Languages</span>
                <span aria-hidden="true">·</span>
                <span>10 Summary Formats</span>
                <span aria-hidden="true">·</span>
                <span>PDF, DOCX, PPTX &amp; WAV Export</span>
              </div>
            </div>
            <div className="lg:col-span-5 relative min-h-[220px] bg-slate-100 dark:bg-slate-800">
              <img
                src="/src/assets/images/hero_study_workspace_1795874048335.jpg"
                alt="Bright minimalist academic study desk with notebook and prism"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </section>
      )}

      {!loading && summaryResult && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7 space-y-5">
          {/* Output Header & Tabs */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div className="min-w-0">
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">
                {summaryResult.title}
              </h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-1">
                <span>Format: {SUMMARY_FORMATS.find((f) => f.id === format)?.label}</span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">Level: {level}</span>
                <span aria-hidden="true">·</span>
                <span>Output: {language}</span>
                {summaryResult.detectedLanguage && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Original: {summaryResult.detectedLanguage}</span>
                  </>
                )}
                {summaryResult._meta?.cached && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                      Loaded from cache (0 AI calls)
                    </span>
                  </>
                )}
                {typeof summaryResult._meta?.elapsedMs === 'number' &&
                  summaryResult._meta.elapsedMs > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {(summaryResult._meta.elapsedMs / 1000).toFixed(1)}s
                      </span>
                    </>
                  )}
                {summaryResult._meta?.chunked && summaryResult._meta.chunkCount && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>Processed in {summaryResult._meta.chunkCount} chunks</span>
                  </>
                )}
                {typeof summaryResult._meta?.rateLimitRemaining === 'number' &&
                  typeof summaryResult._meta?.rateLimitLimit === 'number' && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        Server window: {summaryResult._meta.rateLimitRemaining}/{summaryResult._meta.rateLimitLimit} left
                      </span>
                    </>
                  )}
              </div>
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab('summary')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'summary'
                    ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <FileText className="w-3.5 h-3.5" />
                Summary
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('highlights')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'highlights'
                    ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Highlighter className="w-3.5 h-3.5" />
                Smart Highlights
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('visuals')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'visuals'
                    ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                Visuals &amp; Diagrams
              </button>
            </div>
          </div>

          {/* Tab 1: Summary + Inline Edit */}
          {activeTab === 'summary' && (
            <div className="space-y-4">
              <div className="flex items-center justify-end gap-2 no-print">
                <button
                  type="button"
                  onClick={() => setEditing((e) => !e)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors"
                >
                  {editing ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                  {editing ? 'Preview Formatted' : 'Edit Summary'}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleGenerate(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 disabled:opacity-50 transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Regenerate
                </button>
              </div>

              {editing ? (
                <textarea
                  rows={16}
                  value={summaryResult.summaryMarkdown}
                  onChange={(e) =>
                    onSummaryChange({
                      ...summaryResult,
                      summaryMarkdown: e.target.value,
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 text-sm font-mono text-slate-800 dark:text-slate-100 leading-relaxed focus:outline-none focus:border-blue-600"
                />
              ) : (
                <div className="max-w-4xl">
                  <MarkdownRenderer
                    content={
                      summaryResult.summaryMarkdown ||
                      'Click **Generate Summary & Highlights** above to create the text summary.'
                    }
                  />
                </div>
              )}

              {activeSource?.groundingSources && activeSource.groundingSources.length > 0 && (
                <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                    Verified Web Sources Accessed
                  </p>
                  <ul className="space-y-1 text-xs">
                    {activeSource.groundingSources.slice(0, 6).map((src, i) => (
                      <li key={i}>
                        <a
                          href={src.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-700 dark:text-blue-400 hover:underline break-all"
                        >
                          {src.title}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Smart Content Highlighting */}
          {activeTab === 'highlights' && (
            <SmartHighlightView highlights={summaryResult.highlights} />
          )}

          {/* Tab 3: Important Images & Visual Explanations */}
          {activeTab === 'visuals' && (
            <div className="space-y-6">
              {/* YouTube Video Embed Preview if YouTube source */}
              {activeSource?.youtubeVideoId && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-slate-950">
                  <div className="aspect-video w-full">
                    <iframe
                      title={activeSource.title}
                      src={`https://www.youtube-nocookie.com/embed/${activeSource.youtubeVideoId}`}
                      className="w-full h-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                  <p className="px-4 py-2.5 text-xs text-slate-300 bg-slate-900">
                    Video Source Reference · Use the visual timestamps below to jump to key concepts
                  </p>
                </div>
              )}

              {/* Extracted Images from Uploaded DOCX / PPTX / Image */}
              {activeSource && activeSource.extractedVisuals.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Extracted Images &amp; Figures from Source
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {activeSource.extractedVisuals.map((vis) => (
                      <figure
                        key={vis.id}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden flex flex-col"
                      >
                        <div className="relative h-56 bg-white dark:bg-slate-900 flex items-center justify-center p-2">
                          <img
                            src={vis.dataUrl}
                            alt={vis.label}
                            referrerPolicy="no-referrer"
                            className="max-h-full max-w-full object-contain"
                          />
                        </div>
                        <figcaption className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-white">
                              {vis.label}
                            </span>
                            <span className="text-xs text-slate-500 dark:text-slate-400">
                              {vis.location}
                            </span>
                          </div>
                          {vis.caption && (
                            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                              {vis.caption}
                            </p>
                          )}
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() =>
                                setZoomedVisual({
                                  src: vis.dataUrl,
                                  title: vis.label,
                                  caption: vis.caption,
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                            >
                              <ZoomIn className="w-3.5 h-3.5" />
                              Zoom
                            </button>
                            <button
                              type="button"
                              onClick={() => exportDataUrlImage(vis.dataUrl, vis.label)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                            >
                              <Download className="w-3.5 h-3.5" />
                              Download
                            </button>
                          </div>
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                </div>
              )}

              {/* Generated Illustrative Educational Diagram */}
              {diagramSrc && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                        {summaryResult.diagramTitle || 'Illustrative Concept Diagram'}
                      </h4>
                      {summaryResult.diagramCaption && (
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {summaryResult.diagramCaption}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setZoomedVisual({
                            src: diagramSrc,
                            title: summaryResult.diagramTitle || 'Concept Diagram',
                            caption: summaryResult.diagramCaption,
                            isSvg: true,
                            rawSvg: summaryResult.diagramSvg,
                          })
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                        Zoom
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          exportSvgDiagram(
                            summaryResult.diagramSvg,
                            summaryResult.diagramTitle || summaryResult.title
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download SVG
                      </button>
                    </div>
                  </div>
                  <div className="p-4 bg-white flex items-center justify-center">
                    <img
                      src={diagramSrc}
                      alt={summaryResult.diagramTitle || 'Illustrative educational diagram'}
                      referrerPolicy="no-referrer"
                      className="w-full max-w-3xl h-auto rounded-lg"
                    />
                  </div>
                </div>
              )}

              {/* Visual Breakdown Cards */}
              {summaryResult.visualExplanations && summaryResult.visualExplanations.length > 0 && (
                <div className="space-y-3">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Key Visual Concepts, Subjects &amp; Reference Locations
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {summaryResult.visualExplanations.map((item, idx) => (
                      <article
                        key={idx}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-5 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <h5 className="text-sm font-semibold text-slate-900 dark:text-white">
                            {idx + 1}. {item.subject}
                          </h5>
                          <span className="text-xs font-mono text-blue-700 dark:text-blue-400 shrink-0 tabular-nums">
                            {item.location}
                          </span>
                        </div>
                        <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
                          {item.caption}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                          {item.explanation}
                        </p>
                        {Array.isArray(item.highlightedElements) && item.highlightedElements.length > 0 && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                            <span className="font-medium text-slate-700 dark:text-slate-300">
                              Highlighted elements:{' '}
                            </span>
                            {item.highlightedElements.join(' · ')}
                          </p>
                        )}
                      </article>
                    ))}
                  </div>
                </div>
              )}

              {!diagramSrc &&
                (!summaryResult.visualExplanations ||
                  summaryResult.visualExplanations.length === 0) && (
                  <div className="text-center py-8 space-y-3">
                    <p className="text-sm text-slate-500 dark:text-slate-400">
                      No diagram generated yet for this content.
                    </p>
                    <button
                      type="button"
                      disabled={visualLoading}
                      onClick={() => handleGenerateVisualsOnly(false)}
                      className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                    >
                      {visualLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <ImageIcon className="w-4 h-4" />
                      )}
                      Generate Illustrative Diagram
                    </button>
                  </div>
                )}
            </div>
          )}

          {/* Export & Action Bar */}
          <ExportToolbar
            title={summaryResult.title}
            subtitle={`${SUMMARY_FORMATS.find((f) => f.id === format)?.label} · ${level} · ${language}`}
            content={summaryResult.summaryMarkdown}
            onListen={() => onSendToSpeaker(summaryResult.title, summaryResult.summaryMarkdown)}
            onSave={handleSave}
            isSaving={saving}
            savedLabel={savedNotice ? 'Saved to Dashboard' : 'Save to Library'}
          />
        </section>
      )}

      {/* Image / Diagram Zoom Modal */}
      {zoomedVisual && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setZoomedVisual(null)}
        >
          <div
            className="max-w-5xl w-full rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                  {zoomedVisual.title}
                </h4>
                {zoomedVisual.caption && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {zoomedVisual.caption}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    zoomedVisual.isSvg && zoomedVisual.rawSvg
                      ? exportSvgDiagram(zoomedVisual.rawSvg, zoomedVisual.title)
                      : exportDataUrlImage(zoomedVisual.src, zoomedVisual.title)
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </button>
                <button
                  type="button"
                  onClick={() => setZoomedVisual(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close zoom preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-6 bg-white max-h-[78vh] overflow-auto flex items-center justify-center">
              <img
                src={zoomedVisual.src}
                alt={zoomedVisual.title}
                referrerPolicy="no-referrer"
                className="max-w-full h-auto"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
