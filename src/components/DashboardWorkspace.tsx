import React, { useState, useMemo } from 'react';
import type { User } from 'firebase/auth';
import {
  Star,
  Trash2,
  Search,
  Clock,
  FileText,
  Bookmark,
  History,
  Settings,
  LogIn,
  LogOut,
  Edit3,
  Check,
  X,
  Volume2,
  FolderOpen,
} from 'lucide-react';
import {
  clearAllSearchHistory,
  deleteSearchHistoryEntry,
  deleteStudyItem,
  toggleStudyItemFavorite,
  updateStudyItemContent,
  updateUserSettings,
} from '../lib/firebase';
import { LanguagePicker } from './LanguagePicker';
import { MarkdownRenderer } from './MarkdownRenderer';
import { ExportToolbar } from './ExportToolbar';
import type {
  DeveloperProfileConfig,
  ExplanationLevel,
  SavedStudyItemDoc,
  SearchHistoryDoc,
  UserProfileDoc,
} from '../types/learning';

interface DashboardWorkspaceProps {
  user: User | null;
  profile: UserProfileDoc | null;
  items: SavedStudyItemDoc[];
  searchHistory: SearchHistoryDoc[];
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
  onLanguageChange: (language: string) => void;
  onLevelChange: (level: ExplanationLevel) => void;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSendToSpeaker: (title: string, text: string) => void;
  onReopenInStudio: (item: SavedStudyItemDoc) => void;
  developerProfile: DeveloperProfileConfig;
  onUpdateDeveloperProfile: (next: DeveloperProfileConfig) => void;
  onResetDeveloperProfile: () => void;
  onOpenAbout: () => void;
}

type DashboardFilter =
  | 'all'
  | 'favorites'
  | 'upload'
  | 'summary'
  | 'assignment'
  | 'note'
  | 'quiz'
  | 'audio'
  | 'history'
  | 'settings';

function formatTimestamp(ts?: { seconds: number } | null): string {
  if (!ts?.seconds) return 'Just now';
  return new Date(ts.seconds * 1000).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export const DashboardWorkspace: React.FC<DashboardWorkspaceProps> = ({
  user,
  profile,
  items,
  searchHistory,
  theme,
  onThemeChange,
  onLanguageChange,
  onLevelChange,
  onSignIn,
  onSignOut,
  onSendToSpeaker,
  onReopenInStudio,
  developerProfile,
  onUpdateDeveloperProfile,
  onResetDeveloperProfile,
  onOpenAbout,
}) => {
  const [filter, setFilter] = useState<DashboardFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Settings local form
  const [displayName, setDisplayName] = useState(
    profile?.displayName || user?.displayName || ''
  );
  const [prefLang, setPrefLang] = useState(profile?.preferredLanguage || 'English');
  const [prefLevel, setPrefLevel] = useState<ExplanationLevel>(
    profile?.defaultLevel || 'intermediate'
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Developer Profile Settings form
  const [devDraft, setDevDraft] = useState<DeveloperProfileConfig>(developerProfile);
  const [devSaved, setDevSaved] = useState(false);

  React.useEffect(() => {
    setDevDraft(developerProfile);
  }, [developerProfile]);

  React.useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName || user?.displayName || '');
      if (profile.preferredLanguage) setPrefLang(profile.preferredLanguage);
      if (profile.defaultLevel) setPrefLevel(profile.defaultLevel);
    } else if (user?.displayName) {
      setDisplayName(user.displayName);
    }
  }, [profile, user]);

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedItemId) || null,
    [items, selectedItemId]
  );

  const stats = useMemo(() => {
    return {
      total: items.length,
      summaries: items.filter((i) => i.category === 'summary').length,
      assignments: items.filter((i) => i.category === 'assignment').length,
      notes: items.filter((i) => i.category === 'note').length,
      quizzes: items.filter((i) =>
        ['quiz', 'flashcards', 'mindmap', 'presentation'].includes(i.category)
      ).length,
      audio: items.filter((i) => i.category === 'audio').length,
      uploads: items.filter((i) => i.category === 'upload').length,
      favorites: items.filter((i) => i.isFavorite).length,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (filter === 'favorites' && !item.isFavorite) return false;
      if (filter === 'summary' && item.category !== 'summary') return false;
      if (filter === 'assignment' && item.category !== 'assignment') return false;
      if (filter === 'note' && item.category !== 'note') return false;
      if (filter === 'upload' && item.category !== 'upload') return false;
      if (filter === 'audio' && item.category !== 'audio') return false;
      if (
        filter === 'quiz' &&
        !['quiz', 'flashcards', 'mindmap', 'presentation'].includes(item.category)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.language.toLowerCase().includes(q) ||
        item.sourceLabel.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q)
      );
    });
  }, [items, filter, searchQuery]);

  if (!user) {
    return (
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="grid grid-cols-1 lg:grid-cols-12 items-stretch">
          <div className="lg:col-span-7 p-6 sm:p-10 flex flex-col justify-center space-y-4">
            <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
              Your Personal Learning Library &amp; Cloud Dashboard
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Sign in with Google to save summaries, assignments, organized study notes, quizzes, flashcards, mind maps, audio sessions, uploaded records, favourites, and search history securely to your private cloud account.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors"
              >
                <LogIn className="w-4 h-4" />
                Sign In with Google
              </button>
              <button
                type="button"
                onClick={onOpenAbout}
                className="inline-flex items-center gap-2 px-4 py-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors"
              >
                <Settings className="w-4 h-4" />
                About &amp; Developer Profile Settings
              </button>
            </div>
          </div>
          <div className="lg:col-span-5 bg-slate-100 dark:bg-slate-800 min-h-[240px]">
            <img
              src="/src/assets/images/knowledge_synthesis_art_1795874048447.jpg"
              alt="Structured knowledge synthesis layers"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
        </div>
      </section>
    );
  }

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setActionError(null);
    try {
      await updateUserSettings(user.uid, {
        displayName: displayName || user.displayName || 'Learner',
        preferredLanguage: prefLang,
        defaultLevel: prefLevel,
        theme,
      });
      onLanguageChange(prefLang);
      onLevelChange(prefLevel);
      setSettingsSaved(true);
      setTimeout(() => setSettingsSaved(false), 2500);
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to save your preferences right now.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveItemEdits = async () => {
    if (!selectedItem) return;
    setActionError(null);
    try {
      await updateStudyItemContent(user.uid, selectedItem.id, {
        title: editTitle,
        content: editContent,
      });
      setEditing(false);
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to save changes to this item.'
      );
    }
  };

  const tabs: { id: DashboardFilter; label: string; count?: number }[] = [
    { id: 'all', label: 'Recent Activity', count: stats.total },
    { id: 'upload', label: 'Uploaded Files', count: stats.uploads },
    { id: 'summary', label: 'Summaries', count: stats.summaries },
    { id: 'assignment', label: 'Assignments', count: stats.assignments },
    { id: 'note', label: 'Saved Notes', count: stats.notes },
    { id: 'quiz', label: 'Quizzes & Decks', count: stats.quizzes },
    { id: 'audio', label: 'Audio History', count: stats.audio },
    { id: 'favorites', label: 'Favourites', count: stats.favorites },
    { id: 'history', label: 'Search History', count: searchHistory.length },
    { id: 'settings', label: 'Profile & Settings' },
  ];

  return (
    <div className="space-y-6">
      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="p-0.5 hover:text-red-900 dark:hover:text-red-100"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {/* Top KPI Strip (Flat Single-Elevation Table/Grid) */}
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Saved Items</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {stats.total}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Summaries &amp; Notes</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400 mt-1">
            {stats.summaries + stats.notes}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Assignments &amp; Quizzes</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {stats.assignments + stats.quizzes}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Favourites &amp; Audio</p>
          <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white mt-1">
            {stats.favorites + stats.audio}
          </p>
        </div>
      </section>

      {/* Filter Navigation + Search */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setFilter(t.id);
                  setSelectedItemId(null);
                  setEditing(false);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  filter === t.id
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                {t.label}
                {typeof t.count === 'number' ? ` (${t.count})` : ''}
              </button>
            ))}
          </div>

          {filter !== 'settings' && filter !== 'history' && (
            <div className="relative w-full md:w-64 shrink-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search saved study library..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
              />
            </div>
          )}
        </div>

        {/* Settings Panel */}
        {filter === 'settings' && (
          <form onSubmit={handleSaveSettings} className="max-w-xl space-y-4 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <Settings className="w-4 h-4 text-blue-600" />
                User Profile &amp; Preferences
              </div>
              <button
                type="button"
                onClick={onSignOut}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-red-400 hover:text-red-600"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Account Email
              </label>
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">{user.email}</p>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Display Name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <LanguagePicker
              label="Preferred Output Language"
              value={prefLang}
              onChange={setPrefLang}
            />

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Default Explanation Depth
              </label>
              <div className="flex items-center gap-2">
                {(['simple', 'intermediate', 'advanced'] as ExplanationLevel[]).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => setPrefLevel(lvl)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg border capitalize ${
                      prefLevel === lvl
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Interface Appearance
              </label>
              <div className="flex items-center gap-2">
                {(['light', 'dark'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => onThemeChange(t)}
                    className={`px-3.5 py-2 text-xs font-medium rounded-lg border capitalize ${
                      theme === t
                        ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {t} Mode
                  </button>
                ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={savingSettings}
              className="px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
            >
              {savingSettings ? 'Saving...' : settingsSaved ? 'Preferences Saved' : 'Save Preferences'}
            </button>
          </form>
        )}

        {/* Developer & Project Profile Editor inside Settings */}
        {filter === 'settings' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onUpdateDeveloperProfile(devDraft);
              setDevSaved(true);
              setTimeout(() => setDevSaved(false), 2500);
            }}
            className="max-w-2xl space-y-4 pt-6 mt-6 border-t border-slate-200 dark:border-slate-800"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Developer &amp; Project Presentation Profile
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Customize the details displayed on the About / Project Presentation page and footer.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onResetDeveloperProfile();
                  setDevSaved(false);
                }}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400"
              >
                Reset Defaults
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Presented By
                </label>
                <input
                  type="text"
                  value={devDraft.presentedBy}
                  onChange={(e) => setDevDraft({ ...devDraft, presentedBy: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  College / Institution
                </label>
                <input
                  type="text"
                  value={devDraft.college}
                  onChange={(e) => setDevDraft({ ...devDraft, college: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Department
                </label>
                <input
                  type="text"
                  value={devDraft.department}
                  onChange={(e) => setDevDraft({ ...devDraft, department: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Academic Year
                  </label>
                  <input
                    type="text"
                    value={devDraft.academicYear}
                    onChange={(e) => setDevDraft({ ...devDraft, academicYear: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Batch
                  </label>
                  <input
                    type="text"
                    value={devDraft.batch}
                    onChange={(e) => setDevDraft({ ...devDraft, batch: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Contact Email
                </label>
                <input
                  type="email"
                  value={devDraft.email}
                  onChange={(e) => setDevDraft({ ...devDraft, email: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  GitHub URL
                </label>
                <input
                  type="url"
                  value={devDraft.github}
                  onChange={(e) => setDevDraft({ ...devDraft, github: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  LinkedIn URL
                </label>
                <input
                  type="url"
                  value={devDraft.linkedin}
                  onChange={(e) => setDevDraft({ ...devDraft, linkedin: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="submit"
                className="px-5 py-2.5 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
              >
                {devSaved ? 'Developer Profile Saved' : 'Save Developer Profile'}
              </button>
              <button
                type="button"
                onClick={onOpenAbout}
                className="px-4 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500"
              >
                View About Page
              </button>
            </div>
          </form>
        )}

        {/* Search History View */}
        {filter === 'history' && (
          <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <History className="w-4 h-4 text-blue-600" />
                Recent Study &amp; Search History
              </div>
              {searchHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearAllSearchHistory(user.uid)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All History
                </button>
              )}
            </div>

            {searchHistory.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400 py-8 text-center">
                Your search and source loading history will appear here.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {searchHistory.map((entry) => (
                  <div
                    key={entry.id}
                    className="py-3 flex items-center justify-between gap-4 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                        {entry.query}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {entry.sourceType.toUpperCase()} · {entry.language} ·{' '}
                        {formatTimestamp(entry.createdAt)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => deleteSearchHistoryEntry(user.uid, entry.id)}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-md"
                      aria-label="Delete history entry"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Saved Items Split List + Viewer */}
        {filter !== 'settings' && filter !== 'history' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-3 border-t border-slate-100 dark:border-slate-800">
            <div className="lg:col-span-5 divide-y divide-slate-100 dark:divide-slate-800 max-h-[600px] overflow-y-auto pr-1">
              {filteredItems.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <Bookmark className="w-7 h-7 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    No saved items match this filter yet
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Generate a summary, assignment, note, quiz, or audio lesson and click &ldquo;Save to Library&rdquo;.
                  </p>
                </div>
              ) : (
                filteredItems.map((item) => {
                  const isSelected = item.id === selectedItemId;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        setSelectedItemId(item.id);
                        setEditing(false);
                        setEditTitle(item.title);
                        setEditContent(item.content);
                        setConfirmDeleteId(null);
                      }}
                      className={`py-3.5 px-3 cursor-pointer rounded-lg transition-colors ${
                        isSelected
                          ? 'bg-blue-50/80 dark:bg-blue-950/50'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-sm font-semibold text-slate-900 dark:text-white leading-snug line-clamp-2">
                          {item.title}
                        </h4>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStudyItemFavorite(user.uid, item.id, !item.isFavorite);
                          }}
                          className="p-1 shrink-0 text-slate-400 hover:text-amber-500"
                          aria-label={item.isFavorite ? 'Remove favourite' : 'Add favourite'}
                        >
                          <Star
                            className={`w-4 h-4 ${
                              item.isFavorite ? 'fill-amber-400 text-amber-500' : ''
                            }`}
                          />
                        </button>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 mt-1">
                        <span className="capitalize">{item.category}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.language}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Clock className="w-3 h-3" />
                          {formatTimestamp(item.updatedAt || item.createdAt)}
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Detail Viewer */}
            <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950 p-5">
              {!selectedItem ? (
                <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center text-slate-500 dark:text-slate-400 space-y-2">
                  <FileText className="w-8 h-8 text-slate-300 dark:text-slate-700" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    Select any saved study item to view, edit, listen, or export
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                    <div className="min-w-0 flex-1">
                      {editing ? (
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full px-3 py-1.5 text-sm font-semibold rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                        />
                      ) : (
                        <h3 className="text-base font-bold text-slate-900 dark:text-white">
                          {selectedItem.title}
                        </h3>
                      )}
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                        {selectedItem.subtitle || selectedItem.sourceLabel}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onReopenInStudio(selectedItem)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                      >
                        <FolderOpen className="w-3.5 h-3.5" />
                        Open in Studio
                      </button>

                      {editing ? (
                        <>
                          <button
                            type="button"
                            onClick={handleSaveItemEdits}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-700 text-white"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing(false)}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditTitle(selectedItem.title);
                            setEditContent(selectedItem.content);
                            setEditing(true);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </button>
                      )}

                      {confirmDeleteId === selectedItem.id ? (
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteStudyItem(user.uid, selectedItem.id);
                            setSelectedItemId(null);
                            setConfirmDeleteId(null);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white"
                        >
                          Confirm Delete
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(selectedItem.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-red-600 dark:text-red-400 hover:border-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {editing ? (
                    <textarea
                      rows={14}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-sm font-mono leading-relaxed"
                    />
                  ) : (
                    <div className="max-h-[400px] overflow-y-auto pr-1">
                      <MarkdownRenderer content={selectedItem.content} />
                    </div>
                  )}

                  <ExportToolbar
                    title={selectedItem.title}
                    subtitle={selectedItem.subtitle}
                    content={selectedItem.content}
                    onListen={() => onSendToSpeaker(selectedItem.title, selectedItem.content)}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
