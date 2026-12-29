import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MessageSquareText,
  X,
  Send,
  RotateCcw,
  Square,
  Copy,
  Check,
  BookOpen,
  Loader2,
} from 'lucide-react';
import { sendAssistantMessageApi, toApiErrorDetails } from '../lib/api';
import { ApiErrorBanner } from './ApiErrorBanner';
import { MarkdownRenderer } from './MarkdownRenderer';
import type { ApiErrorDetails, IngestedContent } from '../types/learning';

interface AssistantMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  modelUsed?: string;
}

interface AiAssistantWidgetProps {
  activeSource: IngestedContent | null;
  defaultLanguage: string;
}

const QUICK_PROMPTS = [
  {
    label: 'RNN vs CNN',
    prompt: 'Explain the difference between RNN and CNN step by step with an ASCII architecture diagram and real-world examples.',
  },
  {
    label: 'LLM & NLP Basics',
    prompt: 'Explain how NLP pipelines and Large Language Models (LLMs) work simply, with one practical example.',
  },
  {
    label: 'Python Example',
    prompt: 'Write a clean Python example demonstrating gradient descent on a simple linear equation and explain each line.',
  },
  {
    label: 'తెలుగులో ML',
    prompt: 'Machine Learning మరియు Deep Learning మధ్య తేడాను సులభమైన తెలుగులో ఉదాహరణలతో వివరించండి.',
  },
  {
    label: 'Interview Prep',
    prompt: 'Give me 5 common AI/ML interview questions with concise, strong answers.',
  },
];

function makeId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const AiAssistantWidget: React.FC<AiAssistantWidgetProps> = ({
  activeSource,
  defaultLanguage,
}) => {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [input, setInput] = useState('');
  const [assistantLang, setAssistantLang] = useState<string>('Auto');
  const [useSourceContext, setUseSourceContext] = useState<boolean>(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [pendingRetryMessages, setPendingRetryMessages] = useState<AssistantMessage[] | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const languageOptions = useMemo(() => {
    const base = ['Auto', 'English', 'Telugu'];
    if (defaultLanguage && !base.includes(defaultLanguage)) {
      base.push(defaultLanguage);
    }
    return base;
  }, [defaultLanguage]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, loading, error, open]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }, [open]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const hasUsableSource = Boolean(activeSource?.text && activeSource.text.trim().length > 0);

  const submitConversation = async (
    historyForRequest: AssistantMessage[],
    originalUserQuestion: string
  ) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const sourceContext =
        useSourceContext && hasUsableSource && activeSource
          ? {
              title: activeSource.title || activeSource.sourceLabel || 'Uploaded Study Source',
              text: activeSource.text,
            }
          : null;

      const data = await sendAssistantMessageApi(
        {
          messages: historyForRequest.map((m) => ({ role: m.role, text: m.text })),
          language: assistantLang,
          sourceContext,
        },
        controller.signal
      );

      const replyText = (data.reply || '').trim();
      if (!replyText) {
        throw new Error('The AI Assistant returned an empty answer. Please click Retry.');
      }

      setMessages((prev) => [
        ...prev,
        {
          id: makeId(),
          role: 'model',
          text: replyText,
          modelUsed: data._meta?.modelUsed,
        },
      ]);
      setPendingRetryMessages(null);
      setInput('');
    } catch (err: unknown) {
      const details = toApiErrorDetails(
        err,
        'Unable to reach the AI Assistant right now. Your question has been preserved.'
      );
      setError(details);
      setPendingRetryMessages(historyForRequest);
      // Preserve the user's question in the input box so they can edit or resend anytime
      setInput((curr) => (curr.trim() ? curr : originalUserQuestion));
    } finally {
      inFlightRef.current = false;
      abortControllerRef.current = null;
      setLoading(false);
    }
  };

  const handleSend = async (promptOverride?: string) => {
    const trimmed = (promptOverride ?? input).trim();
    if (!trimmed || loading || inFlightRef.current) return;

    const userMsg: AssistantMessage = {
      id: makeId(),
      role: 'user',
      text: trimmed,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput(trimmed);
    await submitConversation(nextHistory, trimmed);
  };

  const handleRetry = async () => {
    if (loading || inFlightRef.current || !pendingRetryMessages?.length) return;
    const lastUser = [...pendingRetryMessages].reverse().find((m) => m.role === 'user');
    await submitConversation(pendingRetryMessages, lastUser?.text || input.trim());
  };

  const handleCancel = () => {
    abortControllerRef.current?.abort();
  };

  const handleReset = () => {
    if (loading) {
      abortControllerRef.current?.abort();
    }
    setMessages([]);
    setError(null);
    setPendingRetryMessages(null);
    setInput('');
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // Clipboard API may be unavailable in restricted frames
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className="no-print">
      {/* Floating Launcher Button */}
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open AI Learning Assistant"
          className="fixed bottom-5 right-5 z-40 inline-flex items-center gap-2 rounded-full bg-blue-700 hover:bg-blue-800 text-white px-4 py-3 text-sm font-semibold shadow-lg transition-colors cursor-pointer"
        >
          <MessageSquareText className="w-4 h-4 shrink-0" />
          <span>AI Assistant</span>
        </button>
      )}

      {/* Slide-Over Assistant Drawer */}
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="absolute inset-0 bg-slate-900/35 backdrop-blur-[1px]"
            onClick={() => setOpen(false)}
            aria-hidden="true"
          />

          <aside
            role="dialog"
            aria-modal="true"
            aria-label="AI Learning Assistant"
            className="relative z-10 w-full max-w-lg h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-blue-700 text-white flex items-center justify-center shrink-0">
                  <MessageSquareText className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    AI Learning Assistant
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                    Isolated study chat · Telugu &amp; English · Concepts, code &amp; notes
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleReset}
                  title="New chat"
                  className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close AI Learning Assistant"
                  className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Context & Language Bar */}
            <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs bg-white dark:bg-slate-900">
              <div className="flex items-center gap-1.5">
                <label htmlFor="assistant-lang-select" className="text-slate-500 dark:text-slate-400 font-medium">
                  Language:
                </label>
                <select
                  id="assistant-lang-select"
                  value={assistantLang}
                  onChange={(e) => setAssistantLang(e.target.value)}
                  className="rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-xs font-medium text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  {languageOptions.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>

              {hasUsableSource && activeSource && (
                <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer max-w-[240px]">
                  <input
                    type="checkbox"
                    checked={useSourceContext}
                    onChange={(e) => setUseSourceContext(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <BookOpen className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400 shrink-0" />
                  <span className="truncate" title={activeSource.title}>
                    Use source: {activeSource.title}
                  </span>
                </label>
              )}
            </div>

            {/* Messages Area */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
              {messages.length === 0 && !error && (
                <div className="space-y-4 py-3">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-4 space-y-1.5">
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Ask any study or technical question
                    </p>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                      Get step-by-step explanations for NLP, RNN, CNN, LLMs, AI/ML, Python, assignments, interview prep, summaries, or diagrams in Telugu or English. This chat stays separate from video dubbing and other tools.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Quick starters
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {QUICK_PROMPTS.map((item) => (
                        <button
                          key={item.label}
                          type="button"
                          onClick={() => void handleSend(item.prompt)}
                          className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-400 dark:hover:border-blue-600 hover:bg-blue-50/50 dark:hover:bg-blue-950/30 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors cursor-pointer"
                        >
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {messages.map((msg) => (
                <div
                  key={msg.id}
                  className={msg.role === 'user' ? 'flex justify-end' : 'flex justify-start'}
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-blue-700 text-white px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words">
                      {msg.text}
                    </div>
                  ) : (
                    <div className="max-w-[96%] rounded-2xl rounded-bl-sm border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 px-3.5 py-2.5 space-y-2">
                      <MarkdownRenderer content={msg.text} className="!text-sm !space-y-2.5" />
                      <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                        <button
                          type="button"
                          onClick={() => void handleCopy(msg.id, msg.text)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                        >
                          {copiedId === msg.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              Copy
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {loading && (
                <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 px-1">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-700 dark:text-blue-400" />
                  <span>Thinking through your answer…</span>
                </div>
              )}

              {error && (
                <ApiErrorBanner
                  error={error}
                  onRetry={pendingRetryMessages ? () => void handleRetry() : undefined}
                  retryDisabled={loading}
                />
              )}
            </div>

            {/* Composer */}
            <div className="border-t border-slate-200 dark:border-slate-800 p-3 bg-white dark:bg-slate-900">
              <div className="flex items-end gap-2">
                <textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  rows={2}
                  placeholder="Ask in English or Telugu… (Shift+Enter for new line)"
                  className="flex-1 resize-none rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                {loading ? (
                  <button
                    type="button"
                    onClick={handleCancel}
                    title="Stop request"
                    className="inline-flex items-center justify-center rounded-xl bg-slate-800 hover:bg-slate-900 dark:bg-slate-700 dark:hover:bg-slate-600 text-white px-3.5 py-2.5 text-xs font-semibold shrink-0 transition-colors cursor-pointer"
                  >
                    <Square className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSend()}
                    disabled={!input.trim()}
                    title="Send question"
                    className="inline-flex items-center justify-center rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-45 text-white px-3.5 py-2.5 text-xs font-semibold shrink-0 transition-colors cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};
