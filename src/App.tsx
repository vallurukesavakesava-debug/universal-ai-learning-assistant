import React, { useState, useEffect, useCallback } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Sun,
  Moon,
  Search,
  LogIn,
  Menu,
  X,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import {
  auth,
  ensureUserProfile,
  logSearchHistory,
  saveStudyItem,
  signInWithGoogle,
  signOutUser,
  subscribeSearchHistory,
  subscribeStudyItems,
  updateUserSettings,
} from './lib/firebase';
import { ingestTextApi } from './lib/api';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguagePicker } from './components/LanguagePicker';
import { ContentInputPanel } from './components/ContentInputPanel';
import { SummaryWorkspace } from './components/SummaryWorkspace';
import { AssignmentWorkspace } from './components/AssignmentWorkspace';
import { StudyToolsWorkspace } from './components/StudyToolsWorkspace';
import { SpeakerWorkspace } from './components/SpeakerWorkspace';
import { VideoDubbingWorkspace } from './components/VideoDubbingWorkspace';
import { DashboardWorkspace } from './components/DashboardWorkspace';
import { AboutWorkspace } from './components/AboutWorkspace';
import { AiAssistantWidget } from './components/AiAssistantWidget';
import {
  loadDeveloperProfile,
  resetDeveloperProfile,
  saveDeveloperProfile,
} from './lib/developerProfile';
import type {
  AppSection,
  DeveloperProfileConfig,
  ExplanationLevel,
  IngestedContent,
  SavedCategory,
  SavedStudyItemDoc,
  SearchHistoryDoc,
  SummaryResult,
  UserProfileDoc,
} from './types/learning';

function AppShell() {
  const [section, setSection] = useState<AppSection>('studio');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Global learning state
  const [language, setLanguage] = useState<string>('English');
  const [level, setLevel] = useState<ExplanationLevel>('intermediate');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light';
    return localStorage.getItem('uala_theme') === 'dark' ? 'dark' : 'light';
  });

  const [activeSource, setActiveSource] = useState<IngestedContent | null>(null);
  const [summaryResult, setSummaryResult] = useState<SummaryResult | null>(null);
  const [speakerPayload, setSpeakerPayload] = useState<{ title: string; text: string }>({
    title: '',
    text: '',
  });
  const [latestAssignmentText, setLatestAssignmentText] = useState<string>('');
  const [latestStudyNotesText, setLatestStudyNotesText] = useState<string>('');
  const [developerProfile, setDeveloperProfile] = useState<DeveloperProfileConfig>(() =>
    loadDeveloperProfile()
  );
  const [quickSearch, setQuickSearch] = useState('');

  // Firebase Auth & Cloud Dashboard state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profile, setProfile] = useState<UserProfileDoc | null>(null);
  const [savedItems, setSavedItems] = useState<SavedStudyItemDoc[]>([]);
  const [searchHistory, setSearchHistory] = useState<SearchHistoryDoc[]>([]);
  const [toast, setToast] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null
  );

  const showToast = useCallback((kind: 'success' | 'error', message: string) => {
    setToast({ kind, message });
    setTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 3600);
  }, []);

  // Sync Tailwind v4 dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('uala_theme', theme);
  }, [theme]);

  // Listen to Firebase Auth state
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (firebaseUser) {
        try {
          const prof = await ensureUserProfile(firebaseUser, {
            preferredLanguage: language,
            defaultLevel: level,
            theme,
          });
          setProfile(prof);
          if (prof.preferredLanguage) setLanguage(prof.preferredLanguage);
          if (prof.defaultLevel) setLevel(prof.defaultLevel);
          if (prof.theme === 'dark' || prof.theme === 'light') setTheme(prof.theme);
        } catch (err) {
          console.error('Profile init failed:', err);
        }
      } else {
        setProfile(null);
        setSavedItems([]);
        setSearchHistory([]);
      }
    });
    return unsub;
  }, []);

  // Subscribe to Firestore collections only once auth is ready & verified
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) return;
    const unsubItems = subscribeStudyItems(
      user.uid,
      (items) => setSavedItems(items),
      (err) => showToast('error', err.message)
    );
    const unsubHistory = subscribeSearchHistory(
      user.uid,
      (entries) => setSearchHistory(entries),
      (err) => showToast('error', err.message)
    );
    return () => {
      unsubItems();
      unsubHistory();
    };
  }, [authReady, user, showToast]);

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
      showToast('success', 'Signed in. Your cloud learning library is synced.');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Sign-in was cancelled.';
      showToast('error', msg);
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    showToast('success', 'Signed out cleanly.');
  };

  const handleThemeToggle = async (next: 'light' | 'dark') => {
    setTheme(next);
    if (user && user.emailVerified) {
      try {
        await updateUserSettings(user.uid, { theme: next });
      } catch {
        // Ignore silent theme sync error
      }
    }
  };

  const handleSourceLoaded = async (content: IngestedContent) => {
    setActiveSource(content);
    setSummaryResult(null);
    if (user && user.emailVerified) {
      try {
        await ensureUserProfile(user, { preferredLanguage: language, defaultLevel: level, theme });
        await logSearchHistory(user.uid, content.title, content.sourceType, language);
        if (['pdf', 'docx', 'pptx', 'txt', 'image', 'audio'].includes(content.sourceType)) {
          await saveStudyItem(user.uid, {
            category: 'upload',
            title: content.title,
            subtitle: `${content.sourceType.toUpperCase()} · ${content.detectedLanguage} · ${content.wordCount} words`,
            sourceType: content.sourceType,
            sourceLabel: content.sourceLabel,
            language: content.detectedLanguage,
            toolType: 'uploaded-source',
            content: content.text.slice(0, 60000),
            tags: [content.sourceType, content.detectedLanguage],
          });
        }
      } catch {
        // Non-blocking activity log
      }
    }
  };

  const handleSaveToLibrary = async (payload: {
    category: SavedCategory;
    title: string;
    subtitle: string;
    content: string;
    toolType: string;
    tags: string[];
  }) => {
    if (payload.category === 'assignment') {
      setLatestAssignmentText(payload.content);
    } else if (payload.category === 'note') {
      setLatestStudyNotesText(payload.content);
    }
    if (!user) {
      showToast('error', 'Please sign in with Google to save items to your dashboard.');
      await handleSignIn();
      return;
    }
    await ensureUserProfile(user, { preferredLanguage: language, defaultLevel: level, theme });
    await saveStudyItem(user.uid, {
      category: payload.category,
      title: payload.title,
      subtitle: payload.subtitle,
      sourceType: activeSource?.sourceType || 'topic',
      sourceLabel: activeSource?.sourceLabel || payload.title,
      language,
      toolType: payload.toolType,
      content: payload.content,
      tags: payload.tags,
    });
    showToast('success', 'Saved to your Dashboard library.');
  };

  const handleSaveAudioHistory = async (payload: {
    title: string;
    voiceName: string;
    language: string;
    script: string;
    teacherMode: boolean;
  }) => {
    if (!user) {
      showToast('error', 'Sign in with Google to save audio history.');
      await handleSignIn();
      return;
    }
    await ensureUserProfile(user, { preferredLanguage: language, defaultLevel: level, theme });
    await saveStudyItem(user.uid, {
      category: 'audio',
      title: payload.title,
      subtitle: `Voice: ${payload.voiceName} · ${payload.language}${payload.teacherMode ? ' · Teacher Mode' : ''}`,
      sourceType: activeSource?.sourceType || 'text',
      sourceLabel: activeSource?.sourceLabel || 'AI Speaker',
      language: payload.language,
      toolType: payload.teacherMode ? 'speaker-teacher' : 'speaker-standard',
      content: payload.script,
      tags: ['audio', payload.voiceName, payload.language],
    });
    showToast('success', 'Audio session saved to your Dashboard.');
  };

  const handleSendToSpeaker = (title: string, text: string) => {
    setSpeakerPayload({ title, text });
    setSection('speaker');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleQuickTopicSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickSearch.trim();
    if (!q) return;
    try {
      const data = await ingestTextApi(q, 'topic', q);
      await handleSourceLoaded(data);
      setSection('studio');
      setQuickSearch('');
      showToast('success', `Loaded topic "${q}" in Studio.`);
    } catch (err: unknown) {
      showToast('error', err instanceof Error ? err.message : 'Unable to load topic.');
    }
  };

  const handleUpdateDeveloperProfile = (next: DeveloperProfileConfig) => {
    const saved = saveDeveloperProfile(next);
    setDeveloperProfile(saved);
    showToast('success', 'Developer profile saved in settings.');
  };

  const handleResetDeveloperProfile = () => {
    const reset = resetDeveloperProfile();
    setDeveloperProfile(reset);
    showToast('success', 'Developer profile restored to default details.');
  };

  const navItems: { id: AppSection; label: string }[] = [
    { id: 'studio', label: 'Studio' },
    { id: 'assignments', label: 'Assignments' },
    { id: 'tools', label: 'Study Tools' },
    { id: 'speaker', label: 'AI Speaker' },
    { id: 'video-dubbing', label: 'Video Dubbing' },
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'about', label: 'About' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Strictly Compliant 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xs border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => setSection('studio')}
            className="text-base sm:text-lg font-bold tracking-tight text-blue-800 dark:text-blue-400 whitespace-nowrap shrink-0 text-left focus-visible:outline-2 focus-visible:outline-blue-600 rounded"
          >
            Universal AI Learning
          </button>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-medium"
          >
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                    active
                      ? 'text-blue-700 dark:text-blue-400 border-blue-700 dark:border-blue-400'
                      : 'text-slate-600 dark:text-slate-300 border-transparent hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary Action (plus mobile menu button on narrow screens) */}
          <div className="flex items-center gap-2 shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => setSection('dashboard')}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors whitespace-nowrap shrink-0 max-w-[160px] truncate"
              >
                {profile?.displayName || user.displayName || 'My Library'}
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSignIn}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}

            <button
              type="button"
              onClick={() => setMobileNavOpen((o) => !o)}
              className="md:hidden p-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Toggle navigation menu"
            >
              {mobileNavOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileNavOpen && (
          <div className="md:hidden border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap gap-2">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileNavOpen(false);
                }}
                className={`px-3.5 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 ${
                  section === item.id
                    ? 'bg-blue-700 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* Workspace Utility Strip (Tagline, Quick Search, Output Language & Theme Switch) */}
      <div className="no-print border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
              Universal AI Learning Assistant
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Learn Anything. Understand Everything. In Your Language.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <form onSubmit={handleQuickTopicSearch} className="relative flex-1 sm:flex-none sm:w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={quickSearch}
                onChange={(e) => setQuickSearch(e.target.value)}
                placeholder="Quick learn any topic..."
                className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </form>

            <div className="w-52">
              <LanguagePicker value={language} onChange={setLanguage} compact />
            </div>

            <button
              type="button"
              onClick={() => handleThemeToggle(theme === 'light' ? 'dark' : 'light')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors whitespace-nowrap shrink-0"
              aria-label="Toggle light and dark theme"
            >
              {theme === 'light' ? (
                <>
                  <Moon className="w-3.5 h-3.5 text-blue-700" />
                  Dark
                </>
              ) : (
                <>
                  <Sun className="w-3.5 h-3.5 text-amber-400" />
                  Light
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {section === 'studio' && (
          <>
            <ContentInputPanel
              activeSource={activeSource}
              onSourceLoaded={handleSourceLoaded}
              onClearSource={() => {
                setActiveSource(null);
                setSummaryResult(null);
              }}
            />
            <SummaryWorkspace
              activeSource={activeSource}
              language={language}
              level={level}
              onLevelChange={setLevel}
              summaryResult={summaryResult}
              onSummaryChange={setSummaryResult}
              onSendToSpeaker={handleSendToSpeaker}
              onSaveToLibrary={handleSaveToLibrary}
            />
          </>
        )}

        {section === 'assignments' && (
          <AssignmentWorkspace
            activeSource={activeSource}
            defaultLanguage={language}
            onSendToSpeaker={handleSendToSpeaker}
            onSaveToLibrary={handleSaveToLibrary}
          />
        )}

        {section === 'tools' && (
          <>
            {!activeSource && (
              <ContentInputPanel
                activeSource={activeSource}
                onSourceLoaded={handleSourceLoaded}
                onClearSource={() => setActiveSource(null)}
              />
            )}
            <StudyToolsWorkspace
              activeSource={activeSource}
              language={language}
              level={level}
              onSendToSpeaker={handleSendToSpeaker}
              onSaveToLibrary={handleSaveToLibrary}
            />
          </>
        )}

        {section === 'speaker' && (
          <SpeakerWorkspace
            initialTitle={
              speakerPayload.title || summaryResult?.title || activeSource?.title || ''
            }
            initialText={
              speakerPayload.text ||
              summaryResult?.summaryMarkdown ||
              activeSource?.text.slice(0, 6000) ||
              ''
            }
            defaultLanguage={language}
            sourceDocText={activeSource?.text}
            sourceDocLabel={
              activeSource?.sourceType === 'pdf'
                ? 'Uploaded PDF'
                : activeSource?.sourceType
                  ? `Uploaded ${activeSource.sourceType.toUpperCase()}`
                  : undefined
            }
            summaryText={summaryResult?.summaryMarkdown}
            assignmentText={
              latestAssignmentText ||
              savedItems.find((i) => i.category === 'assignment')?.content ||
              undefined
            }
            studyNotesText={
              latestStudyNotesText ||
              savedItems.find((i) => i.category === 'note')?.content ||
              undefined
            }
            onSaveAudioHistory={handleSaveAudioHistory}
          />
        )}

        {section === 'video-dubbing' && (
          <VideoDubbingWorkspace defaultLanguage={language} />
        )}

        {section === 'dashboard' && (
          <DashboardWorkspace
            user={user}
            profile={profile}
            items={savedItems}
            searchHistory={searchHistory}
            theme={theme}
            onThemeChange={handleThemeToggle}
            onLanguageChange={setLanguage}
            onLevelChange={setLevel}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onSendToSpeaker={handleSendToSpeaker}
            developerProfile={developerProfile}
            onUpdateDeveloperProfile={handleUpdateDeveloperProfile}
            onResetDeveloperProfile={handleResetDeveloperProfile}
            onOpenAbout={() => setSection('about')}
            onReopenInStudio={(item) => {
              setActiveSource({
                sourceType: item.sourceType,
                title: item.title,
                sourceLabel: item.sourceLabel,
                detectedLanguage: item.language,
                text: item.content,
                wordCount: item.content.trim().split(/\s+/).length,
                extractedVisuals: [],
              });
              setSection('studio');
            }}
          />
        )}

        {section === 'about' && (
          <AboutWorkspace
            profile={developerProfile}
            onUpdateProfile={handleUpdateDeveloperProfile}
            onResetProfile={handleResetDeveloperProfile}
          />
        )}
      </main>

      {/* Clean Minimal Footer */}
      <footer className="no-print border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 flex flex-col md:flex-row items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-col sm:flex-row items-center gap-1.5 sm:gap-2 text-center sm:text-left">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Designed &amp; Developed by {developerProfile.presentedBy}
            </span>
            <span className="hidden sm:inline" aria-hidden="true">·</span>
            <span>{developerProfile.projectName}</span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <button
              type="button"
              onClick={() => setSection('studio')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              Studio
            </button>
            <button
              type="button"
              onClick={() => setSection('assignments')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              Assignments
            </button>
            <button
              type="button"
              onClick={() => setSection('tools')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              Study Tools
            </button>
            <button
              type="button"
              onClick={() => setSection('speaker')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              AI Speaker
            </button>
            <button
              type="button"
              onClick={() => setSection('video-dubbing')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              Video Dubbing
            </button>
            <button
              type="button"
              onClick={() => setSection('dashboard')}
              className="hover:text-blue-700 dark:hover:text-blue-400"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={() => setSection('about')}
              className="hover:text-blue-700 dark:hover:text-blue-400 font-medium text-blue-700 dark:text-blue-400"
            >
              About
            </button>
          </div>
        </div>
      </footer>

      {/* Isolated Floating AI Learning Assistant */}
      <AiAssistantWidget activeSource={activeSource} defaultLanguage={language} />

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-20 right-5 z-50 max-w-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg px-4 py-3 flex items-center gap-2.5 text-xs font-medium">
          {toast.kind === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          )}
          <span className="text-slate-800 dark:text-slate-100">{toast.message}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
