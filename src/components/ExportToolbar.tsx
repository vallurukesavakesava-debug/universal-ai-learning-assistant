import React, { useState } from 'react';
import {
  FileDown,
  FileText,
  Presentation,
  Copy,
  Check,
  Printer,
  Share2,
  Volume2,
  BookmarkPlus,
} from 'lucide-react';
import {
  exportToPDF,
  exportToDOCX,
  exportToTXT,
  exportMarkdownAsPPTX,
  copyToClipboard,
  shareSummaryText,
} from '../lib/exporters';

interface ExportToolbarProps {
  title: string;
  subtitle?: string;
  content: string;
  onListen?: () => void;
  onSave?: () => Promise<void> | void;
  isSaving?: boolean;
  savedLabel?: string;
  showPptx?: boolean;
}

export const ExportToolbar: React.FC<ExportToolbarProps> = ({
  title,
  subtitle,
  content,
  onListen,
  onSave,
  isSaving = false,
  savedLabel,
  showPptx = true,
}) => {
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [busyExport, setBusyExport] = useState<string | null>(null);

  const handleCopy = async () => {
    const ok = await copyToClipboard(`${title}\n\n${content}`);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleShare = async () => {
    const mode = await shareSummaryText(title, content);
    setShareNote(mode === 'shared' ? 'Shared' : 'Copied to share');
    setTimeout(() => setShareNote(null), 2200);
  };

  const handleDocx = async () => {
    setBusyExport('docx');
    try {
      await exportToDOCX(title, content, subtitle);
    } finally {
      setBusyExport(null);
    }
  };

  const handlePptx = async () => {
    setBusyExport('pptx');
    try {
      await exportMarkdownAsPPTX(title, content, subtitle);
    } finally {
      setBusyExport(null);
    }
  };

  const btnBase =
    'inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 hover:text-blue-700 dark:hover:text-blue-300 transition-colors whitespace-nowrap shrink-0';

  return (
    <div className="no-print flex flex-wrap items-center gap-2 pt-3 border-t border-slate-200 dark:border-slate-800">
      {onSave && (
        <button
          type="button"
          onClick={onSave}
          disabled={isSaving}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
        >
          <BookmarkPlus className="w-3.5 h-3.5" />
          {isSaving ? 'Saving...' : savedLabel || 'Save to Library'}
        </button>
      )}

      {onListen && (
        <button
          type="button"
          onClick={onListen}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 border border-blue-200 dark:border-blue-800 hover:bg-blue-100 dark:hover:bg-blue-900/60 transition-colors whitespace-nowrap shrink-0"
        >
          <Volume2 className="w-3.5 h-3.5" />
          Listen
        </button>
      )}

      <button
        type="button"
        onClick={() => exportToPDF(title, content, subtitle)}
        className={btnBase}
      >
        <FileDown className="w-3.5 h-3.5" />
        PDF
      </button>

      <button
        type="button"
        onClick={handleDocx}
        disabled={busyExport === 'docx'}
        className={btnBase}
      >
        <FileText className="w-3.5 h-3.5" />
        {busyExport === 'docx' ? 'Preparing...' : 'DOCX'}
      </button>

      <button
        type="button"
        onClick={() => exportToTXT(title, content, subtitle)}
        className={btnBase}
      >
        <FileText className="w-3.5 h-3.5" />
        TXT
      </button>

      {showPptx && (
        <button
          type="button"
          onClick={handlePptx}
          disabled={busyExport === 'pptx'}
          className={btnBase}
        >
          <Presentation className="w-3.5 h-3.5" />
          {busyExport === 'pptx' ? 'Building...' : 'PPTX'}
        </button>
      )}

      <button type="button" onClick={handleCopy} className={btnBase}>
        {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
        {copied ? 'Copied' : 'Copy All'}
      </button>

      <button type="button" onClick={() => window.print()} className={btnBase}>
        <Printer className="w-3.5 h-3.5" />
        Print
      </button>

      <button type="button" onClick={handleShare} className={btnBase}>
        <Share2 className="w-3.5 h-3.5" />
        {shareNote || 'Share'}
      </button>
    </div>
  );
};
