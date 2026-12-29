import React, { useState, useMemo } from 'react';
import {
  HelpCircle,
  MessageSquare,
  NotebookPen,
  ListChecks,
  Layers,
  GitBranch,
  Presentation,
  Languages,
  SpellCheck,
  ClipboardCheck,
  Code2,
  BookOpenCheck,
  BookA,
  CalendarClock,
  Scale,
  GraduationCap,
  Send,
  Loader2,
  ChevronLeft,
  ChevronRight,
  RotateCw,
  Shuffle,
  Download,
  CheckCircle2,
  XCircle,
  Search,
  Sparkles,
} from 'lucide-react';
import { runStudyToolApi, sendDocumentChatApi, toApiErrorDetails } from '../lib/api';
import {
  exportPresentationToPPTX,
  exportSvgDiagram,
} from '../lib/exporters';
import { ApiErrorBanner } from './ApiErrorBanner';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExportToolbar } from './ExportToolbar';
import type {
  ApiErrorDetails,
  ExplanationLevel,
  FlashcardsData,
  IngestedContent,
  MindMapData,
  PresentationData,
  QuizData,
  SavedCategory,
  StudyToolId,
} from '../types/learning';

interface StudyToolsWorkspaceProps {
  activeSource: IngestedContent | null;
  language: string;
  level: ExplanationLevel;
  onSendToSpeaker: (title: string, text: string) => void;
  onSaveToLibrary: (payload: {
    category: SavedCategory;
    title: string;
    subtitle: string;
    content: string;
    toolType: string;
    tags: string[];
  }) => Promise<void>;
}

interface ToolDef {
  id: StudyToolId;
  code: string;
  label: string;
  desc: string;
  icon: React.ReactNode;
  saveCategory: SavedCategory;
}

const TOOLS: ToolDef[] = [
  { id: 'qa', code: 'A', label: 'AI Question Answer', desc: 'Ask any question about uploaded content', icon: <HelpCircle className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'chat', code: 'B', label: 'AI Chat With Documents', desc: 'Multi-turn chat grounded in PDFs, videos & docs', icon: <MessageSquare className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'notes', code: 'C', label: 'AI Notes Maker', desc: 'Generate organized revision study notes', icon: <NotebookPen className="w-4 h-4" />, saveCategory: 'note' },
  { id: 'quiz', code: 'D', label: 'AI Quiz Generator', desc: 'Interactive MCQs, fill-in-the-blanks & true/false', icon: <ListChecks className="w-4 h-4" />, saveCategory: 'quiz' },
  { id: 'flashcards', code: 'E', label: 'AI Flashcards', desc: 'Interactive flip cards for active recall', icon: <Layers className="w-4 h-4" />, saveCategory: 'flashcards' },
  { id: 'mindmap', code: 'F', label: 'AI Mind Map', desc: 'Visual concept map & structured branch tree', icon: <GitBranch className="w-4 h-4" />, saveCategory: 'mindmap' },
  { id: 'presentation', code: 'G', label: 'AI Presentation Maker', desc: 'Convert topics & documents into PPTX slides', icon: <Presentation className="w-4 h-4" />, saveCategory: 'presentation' },
  { id: 'translate', code: 'H', label: 'AI Translation', desc: 'Translate complete documents preserving meaning', icon: <Languages className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'grammar', code: 'I', label: 'AI Grammar Checker', desc: 'Fix grammar, clarity, and sentence polish', icon: <SpellCheck className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'assignment-checker', code: 'J', label: 'AI Assignment Checker', desc: 'Check spelling, structure, and missing points', icon: <ClipboardCheck className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'code-explainer', code: 'K', label: 'AI Code Explainer', desc: 'Explain programming code line by line', icon: <Code2 className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'important-questions', code: 'L', label: 'AI Important Questions', desc: 'Predict likely exam & viva questions', icon: <BookOpenCheck className="w-4 h-4" />, saveCategory: 'quiz' },
  { id: 'vocabulary', code: 'M', label: 'AI Vocabulary', desc: 'Explain difficult words with examples', icon: <BookA className="w-4 h-4" />, saveCategory: 'note' },
  { id: 'learning-planner', code: 'N', label: 'AI Learning Planner', desc: 'Build a personalized study timetable', icon: <CalendarClock className="w-4 h-4" />, saveCategory: 'note' },
  { id: 'topic-comparison', code: 'O', label: 'AI Topic Comparison', desc: 'Compare two topics, documents, or concepts', icon: <Scale className="w-4 h-4" />, saveCategory: 'tool' },
  { id: 'teacher-mode', code: 'T', label: 'AI Teacher Mode', desc: 'Step-by-step simple explanation with analogies', icon: <GraduationCap className="w-4 h-4" />, saveCategory: 'note' },
];

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildMindMapSvg(data: MindMapData): string {
  const branches = data.branches.slice(0, 6);
  const height = Math.max(460, branches.length * 110 + 80);
  const width = 920;
  const centerX = 160;
  const centerY = height / 2;

  const nodesSvg: string[] = [];
  branches.forEach((b, idx) => {
    const y = 60 + idx * ((height - 120) / Math.max(branches.length - 1, 1));
    const branchX = 430;
    nodesSvg.push(
      `<path d="M ${centerX + 115} ${centerY} C 290 ${centerY}, 310 ${y}, ${branchX - 10} ${y}" fill="none" stroke="#2563EB" stroke-width="2" stroke-opacity="0.7" />`
    );
    nodesSvg.push(
      `<rect x="${branchX - 10}" y="${y - 22}" width="210" height="44" rx="10" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.5" />`
    );
    nodesSvg.push(
      `<text x="${branchX + 95}" y="${y + 4}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" font-weight="600" fill="#0F172A">${escapeXml(
        b.label.slice(0, 26)
      )}</text>`
    );

    const children = b.children.slice(0, 3);
    children.forEach((child, cIdx) => {
      const cy = y + (cIdx - (children.length - 1) / 2) * 28;
      const cx = 680;
      nodesSvg.push(
        `<path d="M ${branchX + 200} ${y} C 640 ${y}, 650 ${cy}, ${cx} ${cy}" fill="none" stroke="#94A3B8" stroke-width="1.4" />`
      );
      nodesSvg.push(
        `<rect x="${cx}" y="${cy - 11}" width="220" height="22" rx="6" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1" />`
      );
      nodesSvg.push(
        `<text x="${cx + 10}" y="${cy + 4}" font-family="system-ui, sans-serif" font-size="11" fill="#334155">${escapeXml(
          child.slice(0, 32)
        )}</text>`
      );
    });
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#F8FAFC" rx="12" />
    ${nodesSvg.join('\n')}
    <rect x="25" y="${centerY - 34}" width="245" height="68" rx="14" fill="#1D4ED8" />
    <text x="147" y="${centerY + 5}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="700" fill="#FFFFFF">${escapeXml(
      data.centralTopic.slice(0, 28)
    )}</text>
  </svg>`;
}

export const StudyToolsWorkspace: React.FC<StudyToolsWorkspaceProps> = ({
  activeSource,
  language,
  level,
  onSendToSpeaker,
  onSaveToLibrary,
}) => {
  const [selectedTool, setSelectedTool] = useState<StudyToolId>('notes');
  const [toolSearch, setToolSearch] = useState('');
  const [extraInput, setExtraInput] = useState('');
  const [secondaryText, setSecondaryText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  // Outputs
  const [markdownOut, setMarkdownOut] = useState('');
  const [quizData, setQuizData] = useState<QuizData | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [quizChecked, setQuizChecked] = useState(false);

  const [flashcardsData, setFlashcardsData] = useState<FlashcardsData | null>(null);
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);
  const [showHint, setShowHint] = useState(false);

  const [mindMapData, setMindMapData] = useState<MindMapData | null>(null);
  const [presentationData, setPresentationData] = useState<PresentationData | null>(null);
  const [slideIndex, setSlideIndex] = useState(0);

  // Chat state
  const [chatMessages, setChatMessages] = useState<{ role: 'user' | 'model'; text: string }[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatTeacherMode, setChatTeacherMode] = useState(false);
  const [chatLoading, setChatLoading] = useState(false);

  const currentDef = TOOLS.find((t) => t.id === selectedTool) || TOOLS[0];
  const filteredTools = TOOLS.filter(
    (t) =>
      t.label.toLowerCase().includes(toolSearch.trim().toLowerCase()) ||
      t.desc.toLowerCase().includes(toolSearch.trim().toLowerCase())
  );

  const mindMapSvg = useMemo(
    () => (mindMapData ? buildMindMapSvg(mindMapData) : ''),
    [mindMapData]
  );

  const mindMapImgSrc = useMemo(
    () =>
      mindMapSvg
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(mindMapSvg)}`
        : '',
    [mindMapSvg]
  );

  const handleRunTool = async (bypassCache = false) => {
    if (loading) return;
    const needsCustomInputOnly = [
      'grammar',
      'assignment-checker',
      'code-explainer',
      'learning-planner',
      'topic-comparison',
    ].includes(selectedTool);

    const primaryText =
      needsCustomInputOnly && extraInput.trim()
        ? extraInput.trim()
        : activeSource?.text || extraInput.trim();

    if (!primaryText) {
      setError({
        message: 'Please load study material in the Studio or enter text in the field below.',
        retryable: false,
      });
      return;
    }

    if (selectedTool === 'topic-comparison' && !secondaryText.trim()) {
      setError({
        message: 'Please enter Topic B to compare against Topic A.',
        retryable: false,
      });
      return;
    }

    setError(null);
    setLoading(true);
    setSavedNotice(false);
    try {
      const res = await runStudyToolApi({
        tool: selectedTool,
        sourceText: activeSource?.text || primaryText,
        language,
        extraInput: extraInput.trim(),
        secondaryText: secondaryText.trim(),
        level,
        bypassCache,
        mediaInline: activeSource?.mediaInline,
      });

      if (selectedTool === 'quiz' && res.structured) {
        const qd = res.structured as QuizData;
        setQuizData({
          title: qd.title || 'Study Quiz',
          questions: Array.isArray(qd.questions) ? qd.questions : [],
        });
        setQuizAnswers({});
        setQuizChecked(false);
      } else if (selectedTool === 'flashcards' && res.structured) {
        const fd = res.structured as FlashcardsData;
        setFlashcardsData({
          title: fd.title || 'Flashcards',
          cards: Array.isArray(fd.cards) ? fd.cards : [],
        });
        setCardIndex(0);
        setCardFlipped(false);
        setShowHint(false);
      } else if (selectedTool === 'mindmap' && res.structured) {
        const md = res.structured as MindMapData;
        setMindMapData({
          centralTopic: md.centralTopic || 'Mind Map',
          branches: Array.isArray(md.branches) ? md.branches : [],
        });
      } else if (selectedTool === 'presentation' && res.structured) {
        const pd = res.structured as PresentationData;
        setPresentationData({
          deckTitle: pd.deckTitle || 'Presentation',
          subtitle: pd.subtitle || '',
          slides: Array.isArray(pd.slides) ? pd.slides : [],
        });
        setSlideIndex(0);
      } else {
        setMarkdownOut(res.markdown || '');
      }
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Unable to run this study tool.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (chatLoading || !chatInput.trim()) return;
    if (!activeSource && !extraInput.trim()) {
      setError({
        message: 'Load a PDF, video, website, or paste document text first to chat with it.',
        retryable: false,
      });
      return;
    }
    const nextMessages: { role: 'user' | 'model'; text: string }[] = [
      ...chatMessages,
      { role: 'user', text: chatInput.trim() },
    ];
    setChatMessages(nextMessages);
    setChatInput('');
    setError(null);
    setChatLoading(true);
    try {
      const res = await sendDocumentChatApi({
        sourceText: activeSource?.text || extraInput,
        title: activeSource?.title || 'Loaded Document',
        language,
        teacherMode: chatTeacherMode,
        messages: nextMessages,
        mediaInline: activeSource?.mediaInline,
      });
      setChatMessages([...nextMessages, { role: 'model', text: res.reply }]);
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Chat response failed.'));
    } finally {
      setChatLoading(false);
    }
  };

  const buildSerializableOutput = (): { title: string; content: string } => {
    const baseTitle = activeSource?.title
      ? `${currentDef.label}: ${activeSource.title}`
      : currentDef.label;

    if (selectedTool === 'quiz' && quizData) {
      const md = [
        `# ${quizData.title}`,
        ...quizData.questions.map(
          (q, i) =>
            `### ${i + 1}. ${q.question}\n${
              q.options.length ? q.options.map((o) => `- ${o}`).join('\n') + '\n' : ''
            }**Answer:** ${q.correctAnswer}\n\n*Explanation:* ${q.explanation}`
        ),
      ].join('\n\n');
      return { title: quizData.title, content: md };
    }

    if (selectedTool === 'flashcards' && flashcardsData) {
      const md = [
        `# ${flashcardsData.title}`,
        ...flashcardsData.cards.map(
          (c, i) => `### Card ${i + 1} (${c.category})\n**Q:** ${c.front}\n\n**A:** ${c.back}`
        ),
      ].join('\n\n');
      return { title: flashcardsData.title, content: md };
    }

    if (selectedTool === 'mindmap' && mindMapData) {
      const md = [
        `# Mind Map: ${mindMapData.centralTopic}`,
        ...mindMapData.branches.map(
          (b) =>
            `## ${b.label}\n${b.summary}\n${b.children.map((ch) => `- ${ch}`).join('\n')}`
        ),
      ].join('\n\n');
      return { title: `Mind Map: ${mindMapData.centralTopic}`, content: md };
    }

    if (selectedTool === 'presentation' && presentationData) {
      const md = [
        `# ${presentationData.deckTitle}`,
        presentationData.subtitle,
        ...presentationData.slides.map(
          (s) =>
            `## Slide ${s.slideNumber}: ${s.title}\n${s.bullets
              .map((b) => `- ${b}`)
              .join('\n')}\n\n*Speaker Notes:* ${s.speakerNotes}`
        ),
      ].join('\n\n');
      return { title: presentationData.deckTitle, content: md };
    }

    if (selectedTool === 'chat' && chatMessages.length > 0) {
      const md = chatMessages
        .map((m) => `**${m.role === 'user' ? 'Learner' : 'AI Assistant'}:** ${m.text}`)
        .join('\n\n');
      return { title: `Document Chat: ${activeSource?.title || 'Session'}`, content: md };
    }

    return { title: baseTitle, content: markdownOut };
  };

  const handleSave = async () => {
    const { title, content } = buildSerializableOutput();
    if (!content.trim()) return;
    setSaving(true);
    try {
      await onSaveToLibrary({
        category: currentDef.saveCategory,
        title,
        subtitle: `${currentDef.label} · ${language}`,
        content,
        toolType: selectedTool,
        tags: [selectedTool, language, level],
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  const quizScore = useMemo(() => {
    if (!quizData || !quizChecked) return null;
    let correct = 0;
    for (const q of quizData.questions) {
      const userAns = (quizAnswers[q.id] || '').trim().toLowerCase();
      const target = q.correctAnswer.trim().toLowerCase();
      if (userAns && (userAns === target || target.includes(userAns) || userAns.includes(target))) {
        correct++;
      }
    }
    return { correct, total: quizData.questions.length };
  }, [quizData, quizChecked, quizAnswers]);

  const outputReady =
    (selectedTool === 'quiz' && Boolean(quizData)) ||
    (selectedTool === 'flashcards' && Boolean(flashcardsData)) ||
    (selectedTool === 'mindmap' && Boolean(mindMapData)) ||
    (selectedTool === 'presentation' && Boolean(presentationData)) ||
    (selectedTool === 'chat' && chatMessages.length > 0) ||
    Boolean(markdownOut);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Tool Directory */}
      <aside className="lg:col-span-4 xl:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 dark:text-white">
            Advanced Study Tools
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            15 study utilities + AI Teacher Mode
          </p>
        </div>

        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={toolSearch}
            onChange={(e) => setToolSearch(e.target.value)}
            placeholder="Filter study tools..."
            className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
          />
        </div>

        <nav className="space-y-1 max-h-[540px] overflow-y-auto pr-0.5">
          {filteredTools.map((tool) => {
            const active = tool.id === selectedTool;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => {
                  setSelectedTool(tool.id);
                  setError(null);
                  setSavedNotice(false);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition-colors flex items-start gap-2.5 ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-800'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 border border-transparent'
                }`}
              >
                <span
                  className={`mt-0.5 shrink-0 ${
                    active ? 'text-blue-700 dark:text-blue-300' : 'text-slate-400'
                  }`}
                >
                  {tool.icon}
                </span>
                <div className="min-w-0">
                  <span className="block text-xs font-semibold truncate">{tool.label}</span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 leading-snug mt-0.5">
                    {tool.desc}
                  </span>
                </div>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Active Tool Workbench */}
      <div className="lg:col-span-8 xl:col-span-9 space-y-5">
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                {currentDef.label}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {currentDef.desc} · Language: {language}
                {activeSource ? ` · Source: ${activeSource.title}` : ''}
              </p>
            </div>
          </div>

          {/* Dedicated Chat With Documents Interface */}
          {selectedTool === 'chat' ? (
            <div className="space-y-4">
              {!activeSource && (
                <textarea
                  rows={3}
                  value={extraInput}
                  onChange={(e) => setExtraInput(e.target.value)}
                  placeholder="No document loaded in Studio yet — paste document text here to chat with it, or upload a PDF/DOCX/video in Studio."
                  className="w-full px-3.5 py-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              )}

              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={chatTeacherMode}
                    onChange={(e) => setChatTeacherMode(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  AI Teacher Mode (step-by-step simple guidance)
                </label>
                {chatMessages.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setChatMessages([])}
                    className="text-xs text-slate-500 hover:text-red-600"
                  >
                    Clear Conversation
                  </button>
                )}
              </div>

              <div className="min-h-[260px] max-h-[420px] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 space-y-3">
                {chatMessages.length === 0 ? (
                  <div className="text-center py-10 space-y-2">
                    <MessageSquare className="w-7 h-7 text-blue-600 dark:text-blue-400 mx-auto" />
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      Ask anything about your loaded PDF, video, slides, or notes
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Try: &ldquo;Explain the main concept simply&rdquo;, &ldquo;Give me 3 real-world examples&rdquo;, or &ldquo;What could appear on an exam?&rdquo;
                    </p>
                  </div>
                ) : (
                  chatMessages.map((msg, idx) => (
                    <div
                      key={idx}
                      className={`rounded-xl p-3.5 text-sm ${
                        msg.role === 'user'
                          ? 'bg-blue-700 text-white ml-8'
                          : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 mr-6'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <p className="leading-relaxed">{msg.text}</p>
                      ) : (
                        <MarkdownRenderer content={msg.text} />
                      )}
                    </div>
                  ))
                )}
                {chatLoading && (
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 px-2">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                    Thinking in {language}...
                  </div>
                )}
              </div>

              <form onSubmit={handleSendChat} className="flex gap-2">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder={`Ask a question in ${language}...`}
                  className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
                <button
                  type="submit"
                  disabled={chatLoading || !chatInput.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white whitespace-nowrap shrink-0"
                >
                  <Send className="w-4 h-4" />
                  Send
                </button>
              </form>
            </div>
          ) : (
            /* Standard & Specialized Tool Input Controls */
            <div className="space-y-4">
              {selectedTool === 'topic-comparison' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Topic or Concept A {activeSource ? '(leave blank to use loaded source)' : ''}
                    </label>
                    <textarea
                      rows={4}
                      value={extraInput}
                      onChange={(e) => setExtraInput(e.target.value)}
                      placeholder="e.g., Mitosis, or SQL Relational Databases..."
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                      Topic or Concept B
                    </label>
                    <textarea
                      rows={4}
                      value={secondaryText}
                      onChange={(e) => setSecondaryText(e.target.value)}
                      placeholder="e.g., Meiosis, or NoSQL Document Databases..."
                      className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    {selectedTool === 'qa'
                      ? 'Your Question About the Content'
                      : selectedTool === 'code-explainer'
                        ? 'Paste Programming Code to Explain Line by Line'
                        : selectedTool === 'learning-planner'
                          ? 'Study Goal, Exam Date & Daily Available Hours'
                          : selectedTool === 'grammar'
                            ? 'Text to Check & Improve (or uses loaded content)'
                            : selectedTool === 'assignment-checker'
                              ? 'Paste Student Assignment Draft to Review (or uses loaded content)'
                              : 'Optional Focus Instructions or Custom Text (uses loaded Studio source automatically)'}
                  </label>
                  <textarea
                    rows={selectedTool === 'code-explainer' ? 7 : 3}
                    value={extraInput}
                    onChange={(e) => setExtraInput(e.target.value)}
                    placeholder={
                      selectedTool === 'qa'
                        ? 'e.g., What are the three main causes mentioned and how do they interact?'
                        : selectedTool === 'code-explainer'
                          ? 'Paste Python, JavaScript, TypeScript, C++, Java, or SQL code here...'
                          : selectedTool === 'learning-planner'
                            ? 'e.g., Prepare for Biology Finals in 14 days, 2 hours on weekdays and 4 hours on weekends, focus on Genetics and Ecology.'
                            : activeSource
                              ? `Ready to analyze "${activeSource.title}" — add optional instructions or paste alternate text here.`
                              : 'Paste text or enter a topic directly here...'
                    }
                    className={`w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600 ${
                      selectedTool === 'code-explainer' ? 'font-mono text-xs' : ''
                    }`}
                  />
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => handleRunTool(false)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white transition-colors whitespace-nowrap shrink-0"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                  {loading ? `Running ${currentDef.label}...` : `Run ${currentDef.label}`}
                </button>
              </div>
            </div>
          )}

          {error && (
            <ApiErrorBanner
              error={error}
              onRetry={selectedTool !== 'chat' ? () => handleRunTool(false) : undefined}
              retryDisabled={loading || chatLoading}
            />
          )}
        </section>

        {/* Specialized Interactive Output Renderers */}
        {loading && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
            <Loader2 className="w-7 h-7 text-blue-700 dark:text-blue-400 animate-spin mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-900 dark:text-white">
              Generating {currentDef.label} in {language}...
            </p>
          </section>
        )}

        {/* D. Interactive Quiz Renderer */}
        {!loading && selectedTool === 'quiz' && quizData && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h4 className="text-lg font-bold text-slate-900 dark:text-white">{quizData.title}</h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {quizData.questions.length} questions · MCQs, Fill-in-the-Blank &amp; True/False
                </p>
              </div>
              {quizScore && (
                <div className="text-sm font-semibold text-blue-700 dark:text-blue-300 font-mono tabular-nums">
                  Score: {quizScore.correct} / {quizScore.total}
                </div>
              )}
            </div>

            <div className="space-y-4">
              {quizData.questions.map((q, idx) => {
                const chosen = quizAnswers[q.id] || '';
                const isCorrect =
                  quizChecked &&
                  chosen.trim().toLowerCase() === q.correctAnswer.trim().toLowerCase();
                return (
                  <div
                    key={q.id || idx}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                        {idx + 1}. {q.question}
                      </p>
                      <span className="text-[11px] font-mono text-slate-500 uppercase shrink-0">
                        {q.kind === 'mcq' ? 'MCQ' : q.kind === 'tf' ? 'True / False' : 'Fill Blank'}
                      </span>
                    </div>

                    {q.kind === 'fill' ? (
                      <input
                        type="text"
                        value={chosen}
                        onChange={(e) =>
                          setQuizAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))
                        }
                        placeholder="Type your answer..."
                        className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                      />
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {q.options.map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            onClick={() =>
                              setQuizAnswers((prev) => ({ ...prev, [q.id]: opt }))
                            }
                            className={`text-left px-3.5 py-2.5 text-xs rounded-lg border transition-colors ${
                              chosen === opt
                                ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200 font-semibold'
                                : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:border-blue-400'
                            }`}
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}

                    {quizChecked && (
                      <div
                        className={`rounded-lg p-3 text-xs flex items-start gap-2 ${
                          isCorrect
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-900'
                            : 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 border border-amber-200 dark:border-amber-900'
                        }`}
                      >
                        {isCorrect ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <div>
                          <p className="font-semibold">
                            {isCorrect ? 'Correct!' : `Correct Answer: ${q.correctAnswer}`}
                          </p>
                          <p className="mt-0.5 leading-relaxed">{q.explanation}</p>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setQuizChecked(true)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
              >
                Check Answers &amp; Reveal Explanations
              </button>
              {quizChecked && (
                <button
                  type="button"
                  onClick={() => {
                    setQuizAnswers({});
                    setQuizChecked(false);
                  }}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200"
                >
                  Reset Quiz
                </button>
              )}
            </div>
          </section>
        )}

        {/* E. Interactive Flashcards Renderer */}
        {!loading && selectedTool === 'flashcards' && flashcardsData && flashcardsData.cards.length > 0 && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h4 className="text-lg font-bold text-slate-900 dark:text-white">
                  {flashcardsData.title}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  Card {cardIndex + 1} of {flashcardsData.cards.length} ·{' '}
                  {flashcardsData.cards[cardIndex]?.category}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  const shuffled = [...flashcardsData.cards].sort(() => Math.random() - 0.5);
                  setFlashcardsData({ ...flashcardsData, cards: shuffled });
                  setCardIndex(0);
                  setCardFlipped(false);
                  setShowHint(false);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500"
              >
                <Shuffle className="w-3.5 h-3.5" />
                Shuffle Deck
              </button>
            </div>

            <button
              type="button"
              onClick={() => setCardFlipped((f) => !f)}
              className="w-full min-h-[220px] rounded-xl border border-blue-200 dark:border-blue-900 bg-slate-50 dark:bg-slate-950 p-8 text-center flex flex-col items-center justify-center transition-colors hover:border-blue-500"
            >
              <span className="text-xs font-medium text-blue-700 dark:text-blue-400 mb-3">
                {cardFlipped ? 'Answer (Click to flip back)' : 'Question (Click card to reveal answer)'}
              </span>
              <p className="text-base sm:text-lg font-semibold text-slate-900 dark:text-white max-w-2xl leading-relaxed">
                {cardFlipped
                  ? flashcardsData.cards[cardIndex].back
                  : flashcardsData.cards[cardIndex].front}
              </p>
            </button>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setShowHint((h) => !h)}
                className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
              >
                {showHint ? 'Hide Hint' : 'Show Memory Hint'}
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={cardIndex === 0}
                  onClick={() => {
                    setCardIndex((i) => Math.max(0, i - 1));
                    setCardFlipped(false);
                    setShowHint(false);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Previous
                </button>
                <button
                  type="button"
                  onClick={() => setCardFlipped((f) => !f)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Flip
                </button>
                <button
                  type="button"
                  disabled={cardIndex === flashcardsData.cards.length - 1}
                  onClick={() => {
                    setCardIndex((i) => Math.min(flashcardsData.cards.length - 1, i + 1));
                    setCardFlipped(false);
                    setShowHint(false);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>

            {showHint && flashcardsData.cards[cardIndex]?.hint && (
              <p className="text-xs text-slate-600 dark:text-slate-300 bg-blue-50/70 dark:bg-blue-950/40 rounded-lg p-3 border border-blue-200 dark:border-blue-900">
                Hint: {flashcardsData.cards[cardIndex].hint}
              </p>
            )}
          </section>
        )}

        {/* F. Visual Mind Map Renderer */}
        {!loading && selectedTool === 'mindmap' && mindMapData && (
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-lg font-bold text-slate-900 dark:text-white">
                  Mind Map: {mindMapData.centralTopic}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {mindMapData.branches.length} primary knowledge branches
                </p>
              </div>
              <button
                type="button"
                onClick={() => exportSvgDiagram(mindMapSvg, mindMapData.centralTopic)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
              >
                <Download className="w-3.5 h-3.5" />
                Download Mind Map SVG
              </button>
            </div>

            {mindMapImgSrc && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white p-3 overflow-x-auto">
                <img
                  src={mindMapImgSrc}
                  alt={`Mind map for ${mindMapData.centralTopic}`}
                  referrerPolicy="no-referrer"
                  className="w-full min-w-[640px] h-auto"
                />
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {mindMapData.branches.map((branch, idx) => (
                <div
                  key={branch.id || idx}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 p-4 space-y-2"
                >
                  <h5 className="text-sm font-semibold text-blue-800 dark:text-blue-300">
                    {idx + 1}. {branch.label}
                  </h5>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{branch.summary}</p>
                  <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700 dark:text-slate-300">
                    {branch.children.map((child, cIdx) => (
                      <li key={cIdx}>{child}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* G. Interactive Presentation Deck Renderer */}
        {!loading &&
          selectedTool === 'presentation' &&
          presentationData &&
          presentationData.slides.length > 0 && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-lg font-bold text-slate-900 dark:text-white">
                    {presentationData.deckTitle}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    Slide {slideIndex + 1} of {presentationData.slides.length} ·{' '}
                    {presentationData.subtitle}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => exportPresentationToPPTX(presentationData)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download PowerPoint (.pptx)
                </button>
              </div>

              {/* Active Slide Canvas */}
              <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden bg-slate-50 dark:bg-slate-950">
                <div className="bg-blue-700 text-white px-6 py-4 flex items-center justify-between">
                  <h5 className="text-base sm:text-lg font-bold">
                    {presentationData.slides[slideIndex].slideNumber}.{' '}
                    {presentationData.slides[slideIndex].title}
                  </h5>
                  <span className="text-xs font-mono text-blue-100 tabular-nums">
                    {slideIndex + 1} / {presentationData.slides.length}
                  </span>
                </div>
                <div className="p-6 sm:p-8 min-h-[220px] space-y-3">
                  <ul className="list-disc pl-5 space-y-2.5 text-sm sm:text-base text-slate-800 dark:text-slate-200">
                    {presentationData.slides[slideIndex].bullets.map((b, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {b}
                      </li>
                    ))}
                  </ul>
                  {presentationData.slides[slideIndex].visualIdea && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 pt-4 border-t border-slate-200 dark:border-slate-800">
                      Suggested slide visual: {presentationData.slides[slideIndex].visualIdea}
                    </p>
                  )}
                </div>
              </div>

              {/* Speaker Notes + Slide Controls */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={slideIndex === 0}
                    onClick={() => setSlideIndex((i) => Math.max(0, i - 1))}
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev Slide
                  </button>
                  <button
                    type="button"
                    disabled={slideIndex === presentationData.slides.length - 1}
                    onClick={() =>
                      setSlideIndex((i) => Math.min(presentationData.slides.length - 1, i + 1))
                    }
                    className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40"
                  >
                    Next Slide
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {presentationData.slides[slideIndex].speakerNotes && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4">
                  <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Presenter Speaker Notes
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                    {presentationData.slides[slideIndex].speakerNotes}
                  </p>
                </div>
              )}
            </section>
          )}

        {/* Standard Markdown Output for Tools A, C, H, I, J, K, L, M, N, O, Teacher Mode */}
        {!loading &&
          !['quiz', 'flashcards', 'mindmap', 'presentation', 'chat'].includes(selectedTool) &&
          markdownOut && (
            <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7">
              <div className="max-w-4xl">
                <MarkdownRenderer content={markdownOut} />
              </div>
            </section>
          )}

        {/* Unified Export / Save / Speak Bar whenever any tool produced output */}
        {!loading && outputReady && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-3">
            {(() => {
              const { title, content } = buildSerializableOutput();
              return (
                <ExportToolbar
                  title={title}
                  subtitle={`${currentDef.label} · ${language}`}
                  content={content}
                  onListen={() => onSendToSpeaker(title, content)}
                  onSave={handleSave}
                  isSaving={saving}
                  savedLabel={savedNotice ? 'Saved to Dashboard' : 'Save to Library'}
                />
              );
            })()}
          </div>
        )}
      </div>
    </div>
  );
};
