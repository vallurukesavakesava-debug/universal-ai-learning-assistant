import React, { useState, useMemo } from 'react';
import {
  FileEdit,
  Loader2,
  RefreshCw,
  Edit3,
  Eye,
  Download,
  ShieldCheck,
  BookMarked,
  CheckCircle2,
} from 'lucide-react';
import { generateAssignmentApi, toApiErrorDetails } from '../lib/api';
import { exportSvgDiagram, sanitizeSvg } from '../lib/exporters';
import { ApiErrorBanner } from './ApiErrorBanner';
import { LanguagePicker } from './LanguagePicker';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExportToolbar } from './ExportToolbar';
import type { ApiErrorDetails, AssignmentResult, IngestedContent } from '../types/learning';

interface AssignmentWorkspaceProps {
  activeSource: IngestedContent | null;
  defaultLanguage: string;
  onSendToSpeaker: (title: string, text: string) => void;
  onSaveToLibrary: (payload: {
    category: 'assignment';
    title: string;
    subtitle: string;
    content: string;
    toolType: string;
    tags: string[];
  }) => Promise<void>;
}

const ASSIGNMENT_TYPES = [
  'Academic Essay',
  'Research Report',
  'Case Study Analysis',
  'Technical / Lab Report',
  'Critical Review',
  'Project Documentation',
  'Literature Review',
  'Comparative Study',
];

const EDUCATION_LEVELS = [
  'Middle School (Grades 6–8)',
  'High School (Grades 9–12)',
  'Undergraduate / Bachelor’s',
  'Postgraduate / Master’s',
  'Professional / Corporate Training',
];

function assignmentToMarkdown(a: AssignmentResult): string {
  const objectives = Array.isArray(a.objectives) ? a.objectives : [];
  const definitions = Array.isArray(a.definitions) ? a.definitions : [];
  const sections = Array.isArray(a.mainContentSections) ? a.mainContentSections : [];
  const examples = Array.isArray(a.examples) ? a.examples : [];
  const advantages = Array.isArray(a.advantages) ? a.advantages : [];
  const disadvantages = Array.isArray(a.disadvantages) ? a.disadvantages : [];
  const apps = Array.isArray(a.realWorldApplications) ? a.realWorldApplications : [];
  const examQuestions = Array.isArray(a.examQuestions) ? a.examQuestions : [];
  const interviewQuestions = Array.isArray(a.interviewQuestions) ? a.interviewQuestions : [];
  const verifiedSources = Array.isArray(a.verifiedSources) ? a.verifiedSources : [];
  const suggestedReferences = Array.isArray(a.suggestedReferences) ? a.suggestedReferences : [];

  const parts: string[] = [
    `# ${a.title || 'Assignment Draft'}`,
    `**Subject:** ${a.subject || 'General Studies'} | **Level:** ${a.educationLevel || 'Undergraduate'} | **Type:** ${a.assignmentType || 'Academic Essay'}`,
    '',
    '## 1. Introduction',
    a.introduction || '',
    '',
    '## 2. Objectives',
    ...objectives.map((o) => `- ${o}`),
    '',
  ];

  if (definitions.length > 0) {
    parts.push(
      '## 3. Important Definitions',
      ...definitions.map((d) => `- **${d.term}:** ${d.meaning}`),
      ''
    );
  }

  parts.push(
    `## ${definitions.length > 0 ? '4' : '3'}. Detailed Explanation`,
    a.detailedExplanation || '',
    '',
    `## ${definitions.length > 0 ? '5' : '4'}. Main Content`,
    ...sections.flatMap((sec) => [`### ${sec.heading}`, sec.body, '']),
    `## ${definitions.length > 0 ? '6' : '5'}. Practical Examples`,
    ...examples.map((ex, i) => `${i + 1}. ${ex}`),
    '',
    `## ${definitions.length > 0 ? '7' : '6'}. Advantages`,
    ...advantages.map((adv) => `- ${adv}`),
    '',
    `## ${definitions.length > 0 ? '8' : '7'}. Disadvantages & Limitations`,
    ...disadvantages.map((dis) => `- ${dis}`),
    '',
    `## ${definitions.length > 0 ? '9' : '8'}. Real-World Applications`,
    ...apps.map((app) => `- ${app}`),
    '',
    `## ${definitions.length > 0 ? '10' : '9'}. Conclusion`,
    a.conclusion || '',
    ''
  );

  if (examQuestions.length > 0) {
    parts.push(
      `## ${definitions.length > 0 ? '11' : '10'}. Exam Questions & Model Answers`,
      ...examQuestions.flatMap((q, i) => [
        `### Q${i + 1}. ${q.question}`,
        `**Answer:** ${q.answer}`,
        '',
      ])
    );
  }

  if (interviewQuestions.length > 0) {
    parts.push(
      '## Interview Questions & Answers',
      ...interviewQuestions.flatMap((q, i) => [
        `### Q${i + 1}. ${q.question}`,
        `**Answer:** ${q.answer}`,
        '',
      ])
    );
  }

  parts.push(
    '## Verified Sources (From Supplied Material)',
    ...(verifiedSources.length > 0
      ? verifiedSources.map((s) => `- ${s}`)
      : ['- No external source documents were attached by the author for direct citation.']),
    '',
    '## Suggested References for Independent Research',
    ...(suggestedReferences.length > 0
      ? suggestedReferences.map((r) => `- ${r}`)
      : ['- Consult recommended course textbooks and peer-reviewed journals on this topic.']),
    '',
    `> **Academic Review Note:** ${
      a.personalizationReminder ||
      'Review, fact-check, and personalize this study draft in your own words.'
    }`
  );
  return parts.join('\n');
}

export const AssignmentWorkspace: React.FC<AssignmentWorkspaceProps> = ({
  activeSource,
  defaultLanguage,
  onSendToSpeaker,
  onSaveToLibrary,
}) => {
  const [topic, setTopic] = useState('');
  const [subject, setSubject] = useState('Science & Technology');
  const [educationLevel, setEducationLevel] = useState('Undergraduate / Bachelor’s');
  const [language, setLanguage] = useState(defaultLanguage);
  const [pages, setPages] = useState(3);
  const [wordCount, setWordCount] = useState(1000);
  const [assignmentType, setAssignmentType] = useState('Academic Essay');
  const [useLoadedContext, setUseLoadedContext] = useState(Boolean(activeSource));

  const [result, setResult] = useState<AssignmentResult | null>(null);
  const [editedMarkdown, setEditedMarkdown] = useState('');
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<ApiErrorDetails | null>(null);

  const diagramSrc = useMemo(() => {
    const clean = sanitizeSvg(result?.diagramSvg);
    return clean ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(clean)}` : '';
  }, [result?.diagramSvg]);

  const handleGenerate = async (e?: React.FormEvent, bypassCache = false) => {
    if (e) e.preventDefault();
    if (loading) return;
    const effectiveTopic = topic.trim() || activeSource?.title || '';
    if (!effectiveTopic) {
      setError({ message: 'Please enter an assignment topic.', retryable: false });
      return;
    }
    setError(null);
    setLoading(true);
    setSavedNotice(false);
    setEditing(false);
    try {
      const data = await generateAssignmentApi({
        topic: effectiveTopic,
        subject,
        educationLevel,
        language,
        pages,
        wordCount,
        assignmentType,
        referenceContext: useLoadedContext && activeSource ? activeSource.text : '',
        bypassCache,
      });
      setResult(data);
      setEditedMarkdown(assignmentToMarkdown(data));
    } catch (err: unknown) {
      setError(toApiErrorDetails(err, 'Could not generate assignment.'));
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!result) return;
    setSaving(true);
    try {
      await onSaveToLibrary({
        category: 'assignment',
        title: result.title,
        subtitle: `${result.subject} · ${result.educationLevel} · ${language}`,
        content: editedMarkdown,
        toolType: 'assignment-generator',
        tags: [result.subject.slice(0, 35), result.assignmentType.slice(0, 35), language],
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6">
        <div className="mb-5">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            AI Assignment Generator
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Create well-structured study drafts with objectives, examples, diagrams, real-world applications, and clearly separated reference suggestions.
          </p>
        </div>

        <form onSubmit={handleGenerate} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Assignment Topic
              </label>
              <input
                type="text"
                required={!activeSource}
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder={
                  activeSource
                    ? `Leave blank to use "${activeSource.title}" or enter a specific topic`
                    : 'e.g., Renewable Microgrids and Sustainable Rural Electrification'
                }
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Subject Name
              </label>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g., Computer Science, Biology, History, Economics"
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Class or Education Level
              </label>
              <select
                value={educationLevel}
                onChange={(e) => setEducationLevel(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              >
                {EDUCATION_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Assignment Type
              </label>
              <select
                value={assignmentType}
                onChange={(e) => setAssignmentType(e.target.value)}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              >
                {ASSIGNMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>

            <LanguagePicker
              label="Required Language"
              value={language}
              onChange={setLanguage}
            />

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Number of Pages
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={pages}
                  onChange={(e) => setPages(Number(e.target.value) || 1)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Target Word Count
                </label>
                <input
                  type="number"
                  min={250}
                  max={5000}
                  step={100}
                  value={wordCount}
                  onChange={(e) => setWordCount(Number(e.target.value) || 800)}
                  className="w-full px-3.5 py-2.5 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
            </div>

            <div className="flex items-end">
              {activeSource && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer pb-2">
                  <input
                    type="checkbox"
                    checked={useLoadedContext}
                    onChange={(e) => setUseLoadedContext(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  Ground using loaded study source ({activeSource.title.slice(0, 32)})
                </label>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              AI-generated drafts are starting guides. Always review, verify facts, and personalize in your own words.
            </p>
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileEdit className="w-4 h-4" />}
              {loading ? 'Drafting Assignment...' : 'Generate Assignment'}
            </button>
          </div>
        </form>

        {error && (
          <div className="mt-4">
            <ApiErrorBanner
              error={error}
              onRetry={() => handleGenerate(undefined, false)}
              retryDisabled={loading}
            />
          </div>
        )}
      </section>

      {loading && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center">
          <Loader2 className="w-7 h-7 text-blue-700 dark:text-blue-400 animate-spin mx-auto mb-3" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">
            Building structured {assignmentType.toLowerCase()} in {language}...
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Preparing objectives, explanation, diagram, applications, and reference guidance
          </p>
        </section>
      )}

      {!loading && result && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-7 space-y-6">
          {/* Academic Integrity Banner */}
          <div className="rounded-lg border border-blue-200 dark:border-blue-900/70 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-blue-700 dark:text-blue-400 shrink-0 mt-0.5" />
            <div className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
              <span className="font-semibold text-slate-900 dark:text-white">
                Review &amp; Personalize Your Work:{' '}
              </span>
              {result.personalizationReminder}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="text-xl font-bold text-slate-900 dark:text-white">{result.title}</h3>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-1">
                <span>{result.subject}</span>
                <span aria-hidden="true">·</span>
                <span>{result.educationLevel}</span>
                <span aria-hidden="true">·</span>
                <span>{result.assignmentType}</span>
                <span aria-hidden="true">·</span>
                <span>{language}</span>
                {result._meta?.cached && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                      Loaded from cache (0 AI calls)
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 no-print shrink-0">
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500"
              >
                {editing ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                {editing ? 'View Structured' : 'Edit Draft'}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => handleGenerate(undefined, true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Regenerate
              </button>
            </div>
          </div>

          {editing ? (
            <textarea
              rows={22}
              value={editedMarkdown}
              onChange={(e) => setEditedMarkdown(e.target.value)}
              className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-4 text-sm font-mono text-slate-800 dark:text-slate-100 leading-relaxed focus:outline-none focus:border-blue-600"
            />
          ) : (
            <div className="space-y-6">
              {diagramSrc && (
                <figure className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white dark:bg-slate-900">
                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                      Figure: {result.diagramTitle || 'Concept Illustration'}
                    </span>
                    <button
                      type="button"
                      onClick={() => exportSvgDiagram(result.diagramSvg, result.title)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download Diagram
                    </button>
                  </div>
                  <div className="p-4 bg-white flex justify-center">
                    <img
                      src={diagramSrc}
                      alt={result.diagramTitle || 'Assignment diagram'}
                      referrerPolicy="no-referrer"
                      className="w-full max-w-2xl h-auto"
                    />
                  </div>
                  {result.diagramCaption && (
                    <figcaption className="px-4 py-2.5 text-xs text-slate-600 dark:text-slate-400 border-t border-slate-200 dark:border-slate-800">
                      {result.diagramCaption}
                    </figcaption>
                  )}
                </figure>
              )}

              <div className="max-w-4xl">
                <MarkdownRenderer content={editedMarkdown} />
              </div>

              {/* Explicit Source Separation Box */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/20 p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800 dark:text-emerald-300 mb-2">
                    <CheckCircle2 className="w-4 h-4" />
                    Verified Sources (Directly Supplied)
                  </div>
                  {Array.isArray(result.verifiedSources) && result.verifiedSources.length > 0 ? (
                    <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                      {result.verifiedSources.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-slate-600 dark:text-slate-400">
                      No external source files were attached. Attach a PDF, web article, or document in the Studio to ground citations directly.
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-amber-200 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/20 p-4">
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300 mb-2">
                    <BookMarked className="w-4 h-4" />
                    Suggested References (Verify Independently)
                  </div>
                  <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300 list-disc pl-4">
                    {(Array.isArray(result.suggestedReferences) ? result.suggestedReferences : []).map((ref, idx) => (
                      <li key={idx}>{ref}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          )}

          <ExportToolbar
            title={result.title}
            subtitle={`${result.subject} · ${result.educationLevel} · ${language}`}
            content={editedMarkdown}
            onListen={() => onSendToSpeaker(result.title, editedMarkdown)}
            onSave={handleSave}
            isSaving={saving}
            savedLabel={savedNotice ? 'Assignment Saved' : 'Save Assignment'}
          />
        </section>
      )}
    </div>
  );
};
