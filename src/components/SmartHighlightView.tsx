import React, { useState } from 'react';
import {
  BookOpen,
  Compass,
  CheckCircle2,
  Calculator,
  Calendar,
  Cpu,
  Lightbulb,
  GraduationCap,
  Flag,
} from 'lucide-react';
import type { SmartHighlights } from '../types/learning';

interface SmartHighlightViewProps {
  highlights: SmartHighlights;
}

type HighlightCategoryKey =
  | 'all'
  | 'definitions'
  | 'mainTopics'
  | 'keyPoints'
  | 'formulas'
  | 'datesAndNumbers'
  | 'technicalTerms'
  | 'importantExamples'
  | 'examFocusedPoints'
  | 'conclusions';

export const SmartHighlightView: React.FC<SmartHighlightViewProps> = ({ highlights }) => {
  const [filter, setFilter] = useState<HighlightCategoryKey>('all');

  const allSections: {
    key: Exclude<HighlightCategoryKey, 'all'>;
    label: string;
    icon: React.ReactNode;
    surfaceClass: string;
    headerClass: string;
    count: number;
  }[] = [
    {
      key: 'definitions',
      label: 'Important Definitions',
      icon: <BookOpen className="w-4 h-4" />,
      surfaceClass: 'bg-blue-50/60 dark:bg-blue-950/30 border-blue-200/80 dark:border-blue-900/60',
      headerClass: 'text-blue-800 dark:text-blue-300',
      count: highlights.definitions?.length || 0,
    },
    {
      key: 'mainTopics',
      label: 'Main Topics',
      icon: <Compass className="w-4 h-4" />,
      surfaceClass: 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800',
      headerClass: 'text-slate-900 dark:text-slate-100',
      count: highlights.mainTopics?.length || 0,
    },
    {
      key: 'keyPoints',
      label: 'Key Points',
      icon: <CheckCircle2 className="w-4 h-4" />,
      surfaceClass: 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-200/80 dark:border-emerald-900/60',
      headerClass: 'text-emerald-800 dark:text-emerald-300',
      count: highlights.keyPoints?.length || 0,
    },
    {
      key: 'formulas',
      label: 'Formulas & Rules',
      icon: <Calculator className="w-4 h-4" />,
      surfaceClass: 'bg-indigo-50/60 dark:bg-indigo-950/25 border-indigo-200/80 dark:border-indigo-900/60',
      headerClass: 'text-indigo-800 dark:text-indigo-300',
      count: highlights.formulas?.length || 0,
    },
    {
      key: 'datesAndNumbers',
      label: 'Dates & Numbers',
      icon: <Calendar className="w-4 h-4" />,
      surfaceClass: 'bg-amber-50/60 dark:bg-amber-950/25 border-amber-200/80 dark:border-amber-900/60',
      headerClass: 'text-amber-800 dark:text-amber-300',
      count: highlights.datesAndNumbers?.length || 0,
    },
    {
      key: 'technicalTerms',
      label: 'Technical Terms',
      icon: <Cpu className="w-4 h-4" />,
      surfaceClass: 'bg-sky-50/60 dark:bg-sky-950/25 border-sky-200/80 dark:border-sky-900/60',
      headerClass: 'text-sky-800 dark:text-sky-300',
      count: highlights.technicalTerms?.length || 0,
    },
    {
      key: 'importantExamples',
      label: 'Important Examples',
      icon: <Lightbulb className="w-4 h-4" />,
      surfaceClass: 'bg-teal-50/60 dark:bg-teal-950/25 border-teal-200/80 dark:border-teal-900/60',
      headerClass: 'text-teal-800 dark:text-teal-300',
      count: highlights.importantExamples?.length || 0,
    },
    {
      key: 'examFocusedPoints',
      label: 'Exam-Focused Points',
      icon: <GraduationCap className="w-4 h-4" />,
      surfaceClass: 'bg-rose-50/60 dark:bg-rose-950/25 border-rose-200/80 dark:border-rose-900/60',
      headerClass: 'text-rose-800 dark:text-rose-300',
      count: highlights.examFocusedPoints?.length || 0,
    },
    {
      key: 'conclusions',
      label: 'Conclusions',
      icon: <Flag className="w-4 h-4" />,
      surfaceClass: 'bg-slate-50 dark:bg-slate-900 border-slate-200 dark:border-slate-800',
      headerClass: 'text-slate-900 dark:text-slate-100',
      count: highlights.conclusions?.length || 0,
    },
  ];
  const sections = allSections.filter((sec) => sec.count > 0);

  if (sections.length === 0) {
    return (
      <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
        No structured highlight items were extracted for this selection.
      </p>
    );
  }

  const visibleSections =
    filter === 'all' ? sections : sections.filter((s) => s.key === filter);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
            filter === 'all'
              ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          All Highlights
        </button>
        {sections.map((sec) => (
          <button
            key={sec.key}
            type="button"
            onClick={() => setFilter(sec.key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
              filter === sec.key
                ? 'bg-white dark:bg-slate-800 text-blue-700 dark:text-blue-300 shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {sec.label} ({sec.count})
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visibleSections.map((sec) => (
          <section
            key={sec.key}
            className={`rounded-xl border p-5 ${sec.surfaceClass}`}
          >
            <div className={`flex items-center gap-2 font-semibold text-sm mb-3 ${sec.headerClass}`}>
              {sec.icon}
              <h4>{sec.label}</h4>
            </div>

            {sec.key === 'definitions' ? (
              <dl className="space-y-3">
                {highlights.definitions.map((def, idx) => (
                  <div key={idx} className="text-sm leading-relaxed">
                    <dt className="font-semibold text-slate-900 dark:text-white">{def.term}</dt>
                    <dd className="text-slate-700 dark:text-slate-300 mt-0.5">{def.meaning}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <ul className="space-y-2 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {(highlights[sec.key] as string[]).map((item, idx) => (
                  <li
                    key={idx}
                    className={`flex items-start gap-2.5 ${
                      sec.key === 'formulas' || sec.key === 'datesAndNumbers'
                        ? 'font-mono text-[13px] tabular-nums'
                        : ''
                    }`}
                  >
                    <span className="text-blue-600 dark:text-blue-400 font-semibold select-none">
                      {idx + 1}.
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
};
