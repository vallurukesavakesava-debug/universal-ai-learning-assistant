import React, { useState, useEffect } from 'react';
import {
  Mail,
  Github,
  Linkedin,
  Printer,
  Edit3,
  Check,
  RotateCcw,
  X,
  ExternalLink,
  GraduationCap,
  Cpu,
  Compass,
  Layers,
} from 'lucide-react';
import type { DeveloperProfileConfig } from '../types/learning';

interface AboutWorkspaceProps {
  profile: DeveloperProfileConfig;
  onUpdateProfile: (next: DeveloperProfileConfig) => void;
  onResetProfile: () => void;
}

const PROJECT_FEATURES: { title: string; summary: string }[] = [
  {
    title: 'Multi-Format Content Ingestion',
    summary:
      'Accepts YouTube and web video URLs, PDFs, Word (.docx), PowerPoint (.pptx), plain text, images (JPG, PNG, WEBP), web articles, audio files, and direct learning topics.',
  },
  {
    title: 'Worldwide Multilingual Support',
    summary:
      'Automatic local language detection across regional scripts (Telugu, Hindi, Tamil, Kannada, Malayalam, Urdu, Arabic, CJK, European languages, and more) with full translated output.',
  },
  {
    title: 'AI Summary & Smart Content Highlighting',
    summary:
      'Produces 10 summary styles across simple, intermediate, and advanced depth levels, paired with structured definitions, formulas, dates, technical terms, and exam-focused points.',
  },
  {
    title: 'Visual Explanations & Educational Diagrams',
    summary:
      'Extracts embedded visuals from documents/presentations and generates clean inline educational SVG diagrams for visual concept reinforcement.',
  },
  {
    title: 'AI Assignment Generator',
    summary:
      'Builds structured academic drafts with objectives, explanations, examples, diagrams, real-world applications, and clear separation between verified sources and suggested references.',
  },
  {
    title: 'Interactive Study Tools & Document Chat',
    summary:
      'Includes Q&A, multi-turn Document Chat, Study Notes, Quizzes, Flashcards, Mind Maps, Presentations, Translation, Grammar Review, Code Explainer, Learning Planner, and AI Teacher Mode.',
  },
  {
    title: 'AI Speaker & Browser Voice Backup',
    summary:
      'Synthesizes multilingual neural speech via Gemini TTS with sequential long-text chunking, synchronized sentence highlighting, WAV audio download, and a free Web Speech API browser fallback.',
  },
  {
    title: 'Personal Cloud Library & Multi-Format Export',
    summary:
      'Saves summaries, assignments, notes, quizzes, audio sessions, and search history securely in Firebase Cloud Firestore, with exports to PDF, DOCX, PPTX, TXT, and WAV.',
  },
];

const TECHNOLOGIES_USED: { layer: string; stack: string; role: string }[] = [
  {
    layer: 'Frontend Interface',
    stack: 'React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons',
    role: 'Responsive single-page workspace with Light/Dark theme support and accessible print views.',
  },
  {
    layer: 'Backend & API Layer',
    stack: 'Node.js, Express, Multer, Express Rate Limit',
    role: 'Server-side AI proxy, file/URL extraction, in-memory LRU caching, and request deduplication.',
  },
  {
    layer: 'Generative AI & Speech',
    stack: 'Google GenAI SDK (@google/genai) · Gemini 4, Gemini 3.1 Flash-Lite, Gemini 3.5 Transcribe, Gemini 3.8 TTS',
    role: 'Hybrid model routing for summaries, assignments, multimodal PDF/image/audio analysis, and neural TTS.',
  },
  {
    layer: 'Cloud Storage & Auth',
    stack: 'Firebase Authentication (Google Sign-In) & Cloud Firestore',
    role: 'Per-user authenticated cloud library for study items, favourites, preferences, and search history.',
  },
  {
    layer: 'Document & Export Processing',
    stack: 'Mammoth (DOCX), JSZip (PPTX/DOCX), jsPDF, docx, PptxGenJS, Web Speech API',
    role: 'Client/server document parsing, multi-format academic exports, and offline browser voice backup.',
  },
];

const VISION_AND_ROADMAP: { horizon: string; goal: string; detail: string }[] = [
  {
    horizon: 'Project Vision',
    goal: 'Accessible, language-inclusive education for every learner',
    detail:
      'Lower language and format barriers so students, teachers, and professionals can turn lectures, textbooks, slides, and web resources into clear explanations and spoken lessons in their native language.',
  },
  {
    horizon: 'Near-Term Enhancement',
    goal: 'Offline Progressive Web App (PWA) & Study Pack Sync',
    detail:
      'Allow learners with limited connectivity to access cached summaries, flashcards, and downloaded audio lessons offline.',
  },
  {
    horizon: 'Academic Collaboration',
    goal: 'Shared Classroom & Study Group Workspaces',
    detail:
      'Enable educators and peer study groups to curate topic libraries, shared quiz decks, and guided reading assignments.',
  },
  {
    horizon: 'Interactive Voice Learning',
    goal: 'Real-Time Conversational Voice Tutoring',
    detail:
      'Extend the AI Speaker into low-latency two-way spoken Q&A so learners can ask follow-up questions aloud during revision.',
  },
];

export const AboutWorkspace: React.FC<AboutWorkspaceProps> = ({
  profile,
  onUpdateProfile,
  onResetProfile,
}) => {
  const [imgError, setImgError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DeveloperProfileConfig>(profile);
  const [savedFeedback, setSavedFeedback] = useState(false);

  useEffect(() => {
    setDraft(profile);
    setImgError(false);
  }, [profile]);

  const initials = profile.presentedBy
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'VK';

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onUpdateProfile(draft);
    setEditing(false);
    setSavedFeedback(true);
    setTimeout(() => setSavedFeedback(false), 3000);
  };

  return (
    <div className="space-y-8">
      {/* 1. Project Presentation Header */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-6 sm:p-8 lg:p-10 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-2 max-w-3xl">
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                Project Presentation · {profile.projectDomain}
              </p>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white text-balance">
                {profile.projectName}
              </h2>
              <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                {profile.tagline}
              </p>
            </div>

            <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500 transition-colors whitespace-nowrap shrink-0"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Presentation
              </button>
              <button
                type="button"
                onClick={() => setEditing((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white transition-colors whitespace-nowrap shrink-0"
              >
                <Edit3 className="w-3.5 h-3.5" />
                {editing ? 'Close Editor' : 'Edit Profile'}
              </button>
            </div>
          </div>

          <p className="text-sm sm:text-[15px] text-slate-700 dark:text-slate-300 leading-relaxed max-w-4xl">
            {profile.projectDescription}
          </p>

          {/* Clean Academic Metadata Row (Zero-Pill Table Grid) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-5 border-t border-slate-100 dark:border-slate-800">
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Presented By</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {profile.presentedBy}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Institution</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {profile.college}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Department</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5">
                {profile.department}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Academic Year &amp; Batch</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-0.5 font-mono tabular-nums">
                {profile.academicYear} · {profile.batch}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Inline Editable Profile Settings Panel */}
      {editing && (
        <section className="no-print rounded-xl border border-blue-200 dark:border-blue-900 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Edit Developer &amp; Project Presentation Profile
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Changes are saved in application settings and update both this page and the site footer immediately.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close profile editor"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleSave} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Project Name
                </label>
                <input
                  type="text"
                  value={draft.projectName}
                  onChange={(e) => setDraft({ ...draft, projectName: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Project Domain
                </label>
                <input
                  type="text"
                  value={draft.projectDomain}
                  onChange={(e) => setDraft({ ...draft, projectDomain: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Presented By (Developer Name)
                </label>
                <input
                  type="text"
                  value={draft.presentedBy}
                  onChange={(e) => setDraft({ ...draft, presentedBy: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  College / Institution
                </label>
                <input
                  type="text"
                  value={draft.college}
                  onChange={(e) => setDraft({ ...draft, college: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Department
                </label>
                <input
                  type="text"
                  value={draft.department}
                  onChange={(e) => setDraft({ ...draft, department: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Academic Year
                  </label>
                  <input
                    type="text"
                    value={draft.academicYear}
                    onChange={(e) => setDraft({ ...draft, academicYear: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Batch
                  </label>
                  <input
                    type="text"
                    value={draft.batch}
                    onChange={(e) => setDraft({ ...draft, batch: e.target.value })}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Email Address
                </label>
                <input
                  type="email"
                  value={draft.email}
                  onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  GitHub URL
                </label>
                <input
                  type="url"
                  value={draft.github}
                  onChange={(e) => setDraft({ ...draft, github: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  LinkedIn URL
                </label>
                <input
                  type="url"
                  value={draft.linkedin}
                  onChange={(e) => setDraft({ ...draft, linkedin: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Profile Photo Path
                </label>
                <input
                  type="text"
                  value={draft.photoUrl}
                  onChange={(e) => setDraft({ ...draft, photoUrl: e.target.value })}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Project Description
              </label>
              <textarea
                rows={3}
                value={draft.projectDescription}
                onChange={(e) => setDraft({ ...draft, projectDescription: e.target.value })}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 leading-relaxed"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  onResetProfile();
                  setEditing(false);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset to Default
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold rounded-lg bg-blue-700 hover:bg-blue-800 text-white"
              >
                <Check className="w-3.5 h-3.5" />
                Save Profile Changes
              </button>
            </div>
          </form>
        </section>
      )}

      {savedFeedback && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 px-4 py-3 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          Developer profile updated and saved in application settings.
        </div>
      )}

      {/* 2. Developer Profile Card (Split Portrait + Academic Credentials & Contact Links) */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="grid grid-cols-1 md:grid-cols-12 items-stretch">
          <div className="md:col-span-4 lg:col-span-3 bg-slate-100 dark:bg-slate-800 flex items-center justify-center p-6">
            {!imgError && profile.photoUrl ? (
              <img
                src={profile.photoUrl}
                alt={`Portrait of ${profile.presentedBy}`}
                referrerPolicy="no-referrer"
                onError={() => setImgError(true)}
                className="w-44 h-44 sm:w-48 sm:h-48 rounded-xl object-cover object-top border border-slate-200 dark:border-slate-700"
              />
            ) : (
              <div className="w-44 h-44 sm:w-48 sm:h-48 rounded-xl bg-blue-700 text-white flex items-center justify-center text-3xl font-bold tracking-tight">
                {initials}
              </div>
            )}
          </div>

          <div className="md:col-span-8 lg:col-span-9 p-6 sm:p-8 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                <GraduationCap className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Developer Profile</span>
                <span aria-hidden="true">·</span>
                <span>{profile.academicYear}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">Batch {profile.batch}</span>
              </div>

              <div>
                <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                  {profile.presentedBy}
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1">
                  {profile.department}
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {profile.college}
                </p>
              </div>

              <div className="text-xs text-slate-600 dark:text-slate-400 pt-1">
                Project Domain:{' '}
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {profile.projectDomain}
                </span>
              </div>
            </div>

            {/* Clickable Contact Links */}
            <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
              <a
                href={`mailto:${profile.email}`}
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-blue-600 hover:text-blue-700 dark:hover:text-blue-400 transition-colors"
              >
                <Mail className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>{profile.email}</span>
              </a>

              <a
                href={profile.github}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-blue-600 hover:text-blue-700 dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0"
              >
                <Github className="w-3.5 h-3.5 text-slate-700 dark:text-slate-300" />
                <span>GitHub Profile</span>
                <ExternalLink className="w-3 h-3 text-slate-400" />
              </a>

              <a
                href={profile.linkedin}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-blue-600 hover:text-blue-700 dark:hover:text-blue-400 transition-colors whitespace-nowrap shrink-0"
              >
                <Linkedin className="w-3.5 h-3.5 text-blue-700 dark:text-blue-400" />
                <span>LinkedIn Profile</span>
                <ExternalLink className="w-3 h-3 text-slate-400" />
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* 3. Project Features Section */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Project Features
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5 pt-2 border-t border-slate-100 dark:border-slate-800">
          {PROJECT_FEATURES.map((feat, idx) => (
            <div key={feat.title} className="space-y-1">
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                <span className="font-mono tabular-nums text-blue-700 dark:text-blue-400 mr-2">
                  {String(idx + 1).padStart(2, '0')}.
                </span>
                {feat.title}
              </h4>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {feat.summary}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 4. Technologies Used Section */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Technologies Used
          </h3>
        </div>

        <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-3 pr-4 font-medium">Architecture Layer</th>
                <th className="py-3 pr-4 font-medium">Technologies</th>
                <th className="py-3 font-medium">Role in Application</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs sm:text-sm">
              {TECHNOLOGIES_USED.map((row) => (
                <tr key={row.layer}>
                  <td className="py-3.5 pr-4 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                    {row.layer}
                  </td>
                  <td className="py-3.5 pr-4 text-blue-800 dark:text-blue-300 font-medium">
                    {row.stack}
                  </td>
                  <td className="py-3.5 text-slate-600 dark:text-slate-300 leading-relaxed">
                    {row.role}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Project Vision & Future Enhancements */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-2">
          <Compass className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h3 className="text-lg font-bold text-slate-900 dark:text-white">
            Project Vision &amp; Future Enhancements
          </h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-slate-100 dark:border-slate-800">
          {VISION_AND_ROADMAP.map((item) => (
            <div key={item.goal} className="space-y-1.5">
              <p className="text-xs font-medium text-blue-700 dark:text-blue-400">
                {item.horizon}
              </p>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                {item.goal}
              </h4>
              <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {item.detail}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
