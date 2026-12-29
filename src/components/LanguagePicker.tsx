import React, { useState, useRef, useEffect } from 'react';
import { Globe, Search, Check, ChevronDown } from 'lucide-react';
import { WORLDWIDE_LANGUAGES } from '../data/languages';

interface LanguagePickerProps {
  value: string;
  onChange: (language: string) => void;
  label?: string;
  compact?: boolean;
}

export const LanguagePicker: React.FC<LanguagePickerProps> = ({
  value,
  onChange,
  label,
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const trimmed = query.trim().toLowerCase();
  const filtered = WORLDWIDE_LANGUAGES.filter(
    (l) =>
      l.name.toLowerCase().includes(trimmed) ||
      l.nativeName.toLowerCase().includes(trimmed) ||
      l.code.toLowerCase().includes(trimmed) ||
      l.region.toLowerCase().includes(trimmed)
  );

  const selectedObj = WORLDWIDE_LANGUAGES.find(
    (l) => l.name.toLowerCase() === value.toLowerCase()
  );

  return (
    <div ref={containerRef} className="relative">
      {label && (
        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
          {label}
        </label>
      )}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center justify-between gap-2 w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 hover:border-blue-500 dark:hover:border-blue-500 transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ${
          compact ? 'px-3 py-2 text-xs' : 'px-3.5 py-2.5 text-sm'
        }`}
      >
        <span className="flex items-center gap-2 min-w-0">
          <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
          <span className="truncate font-medium">
            {selectedObj ? `${selectedObj.name} (${selectedObj.nativeName})` : value}
          </span>
        </span>
        <ChevronDown
          className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="absolute z-40 mt-1.5 w-72 sm:w-80 right-0 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
          <div className="p-2.5 border-b border-slate-100 dark:border-slate-800">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search any language or script..."
                autoFocus
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto py-1">
            {filtered.map((lang) => {
              const isSelected = lang.name.toLowerCase() === value.toLowerCase();
              return (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => {
                    onChange(lang.name);
                    setOpen(false);
                    setQuery('');
                  }}
                  className={`w-full px-3.5 py-2 text-left flex items-center justify-between gap-2 text-xs transition-colors ${
                    isSelected
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 font-semibold'
                      : 'text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <div className="min-w-0">
                    <span className="block truncate">{lang.name}</span>
                    <span className="block text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {lang.nativeName} · {lang.region}
                    </span>
                  </div>
                  {isSelected && <Check className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />}
                </button>
              );
            })}

            {trimmed && !filtered.some((l) => l.name.toLowerCase() === trimmed) && (
              <button
                type="button"
                onClick={() => {
                  const formatted = query.trim();
                  onChange(formatted);
                  setOpen(false);
                  setQuery('');
                }}
                className="w-full px-3.5 py-2.5 text-left text-xs text-blue-700 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 font-medium border-t border-slate-100 dark:border-slate-800"
              >
                Use custom language: &ldquo;{query.trim()}&rdquo;
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
