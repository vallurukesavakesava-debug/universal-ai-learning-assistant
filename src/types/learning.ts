export type InputSourceType =
  | 'youtube'
  | 'video_url'
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'txt'
  | 'image'
  | 'text'
  | 'website'
  | 'audio'
  | 'topic';

export type SummaryFormat =
  | 'short'
  | 'medium'
  | 'detailed'
  | 'paragraph'
  | 'bullet'
  | 'topic-wise'
  | 'chapter-wise'
  | 'important-points'
  | 'key-concepts'
  | 'conclusion';

export type ExplanationLevel = 'simple' | 'intermediate' | 'advanced';

export type StudyToolId =
  | 'qa'
  | 'chat'
  | 'notes'
  | 'quiz'
  | 'flashcards'
  | 'mindmap'
  | 'presentation'
  | 'translate'
  | 'grammar'
  | 'assignment-checker'
  | 'code-explainer'
  | 'important-questions'
  | 'vocabulary'
  | 'learning-planner'
  | 'topic-comparison'
  | 'teacher-mode';

export type SavedCategory =
  | 'summary'
  | 'assignment'
  | 'note'
  | 'quiz'
  | 'flashcards'
  | 'mindmap'
  | 'presentation'
  | 'audio'
  | 'tool'
  | 'upload';

export interface ExtractedVisual {
  id: string;
  label: string;
  dataUrl: string;
  location: string;
  caption?: string;
}

export interface IngestedContent {
  sourceType: InputSourceType;
  title: string;
  sourceLabel: string;
  detectedLanguage: string;
  text: string;
  wordCount: number;
  pageOrSlideCount?: number;
  truncated?: boolean;
  mediaInline?: {
    mimeType: string;
    data: string;
  };
  extractedVisuals: ExtractedVisual[];
  youtubeVideoId?: string;
  groundingSources?: { title: string; uri: string }[];
}

export interface SmartHighlights {
  definitions: { term: string; meaning: string }[];
  mainTopics: string[];
  keyPoints: string[];
  formulas: string[];
  datesAndNumbers: string[];
  technicalTerms: string[];
  importantExamples: string[];
  examFocusedPoints: string[];
  conclusions: string[];
}

export interface VisualExplanationItem {
  subject: string;
  location: string;
  highlightedElements: string[];
  caption: string;
  explanation: string;
}

export interface ResponseMeta {
  cached?: boolean;
  modelUsed?: string;
  chunked?: boolean;
  chunkCount?: number;
  elapsedMs?: number;
  rateLimitRemaining?: number;
  rateLimitLimit?: number;
}

export interface ApiErrorDetails {
  message: string;
  status?: number;
  code?: string;
  retryable?: boolean;
  retryAfterSeconds?: number;
  model?: string;
  suggestion?: string;
  isQuotaError?: boolean;
}

export interface SentenceTiming {
  index: number;
  text: string;
  startSec: number;
  endSec: number;
  chunkIndex: number;
}

export interface SpeechProgressEvent {
  currentChunk: number;
  totalChunks: number;
  status: string;
}

export interface SpeechSynthesisResponse {
  audioBase64: string;
  mimeType: string;
  spokenScript: string;
  voiceName: string;
  chunkCount: number;
  durationSeconds: number;
  sentenceTimings: SentenceTiming[];
  truncated: boolean;
  _meta?: ResponseMeta;
}

export interface DeveloperProfileConfig {
  projectName: string;
  tagline: string;
  projectDescription: string;
  presentedBy: string;
  college: string;
  department: string;
  academicYear: string;
  batch: string;
  projectDomain: string;
  email: string;
  github: string;
  linkedin: string;
  photoUrl: string;
}

export interface SummaryResult {
  title: string;
  detectedLanguage: string;
  summaryMarkdown: string;
  highlights: SmartHighlights;
  visualExplanations: VisualExplanationItem[];
  diagramTitle: string;
  diagramCaption: string;
  diagramSvg: string;
  _meta?: ResponseMeta;
}

export interface AssignmentResult {
  title: string;
  subject: string;
  educationLevel: string;
  assignmentType: string;
  introduction: string;
  objectives: string[];
  definitions?: { term: string; meaning: string }[];
  detailedExplanation: string;
  mainContentSections: { heading: string; body: string }[];
  examples: string[];
  diagramTitle: string;
  diagramCaption: string;
  diagramSvg: string;
  advantages: string[];
  disadvantages: string[];
  realWorldApplications: string[];
  conclusion: string;
  examQuestions?: { question: string; answer: string }[];
  interviewQuestions?: { question: string; answer: string }[];
  verifiedSources: string[];
  suggestedReferences: string[];
  personalizationReminder: string;
  _meta?: ResponseMeta;
}

export interface QuizQuestion {
  id: string;
  kind: 'mcq' | 'fill' | 'tf';
  question: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
}

export interface QuizData {
  title: string;
  questions: QuizQuestion[];
}

export interface FlashcardItem {
  id: string;
  category: string;
  front: string;
  back: string;
  hint: string;
}

export interface FlashcardsData {
  title: string;
  cards: FlashcardItem[];
}

export interface MindMapBranch {
  id: string;
  label: string;
  summary: string;
  children: string[];
}

export interface MindMapData {
  centralTopic: string;
  branches: MindMapBranch[];
}

export interface PresentationSlide {
  slideNumber: number;
  title: string;
  bullets: string[];
  speakerNotes: string;
  visualIdea: string;
}

export interface PresentationData {
  deckTitle: string;
  subtitle: string;
  slides: PresentationSlide[];
}

export interface UserProfileDoc {
  ownerId: string;
  displayName: string;
  email: string;
  photoURL?: string;
  preferredLanguage: string;
  defaultLevel: ExplanationLevel;
  theme: 'light' | 'dark';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SavedStudyItemDoc {
  id: string;
  ownerId: string;
  category: SavedCategory;
  title: string;
  subtitle: string;
  sourceType: InputSourceType;
  sourceLabel: string;
  language: string;
  toolType: string;
  content: string;
  tags: string[];
  isFavorite: boolean;
  createdAt?: { seconds: number; nanoseconds: number } | null;
  updatedAt?: { seconds: number; nanoseconds: number } | null;
}

export interface SearchHistoryDoc {
  id: string;
  ownerId: string;
  query: string;
  sourceType: InputSourceType;
  language: string;
  createdAt?: { seconds: number; nanoseconds: number } | null;
}

export type VideoSourceMode = 'youtube' | 'direct-url' | 'upload';

export type VideoDubStage =
  | 'validating'
  | 'extracting'
  | 'transcribing'
  | 'translating'
  | 'synthesizing'
  | 'aligning'
  | 'complete';

export interface VideoDubProgressEvent {
  stage: VideoDubStage;
  stepNumber: number;
  totalSteps: number;
  percent: number;
  message: string;
  detail?: string;
}

export interface VideoUrlCheckResult {
  allowed: boolean;
  mode: 'youtube' | 'direct-url' | 'unsupported';
  status:
    | 'YOUTUBE_LINK'
    | 'DIRECT_VIDEO'
    | 'PLATFORM_RESTRICTED'
    | 'INVALID_YOUTUBE_URL'
    | 'INVALID_URL'
    | 'UNSUPPORTED_VIDEO_SOURCE';
  youtubeVideoId?: string;
  canonicalUrl?: string;
  videoTitle?: string;
  authorName?: string;
  platformName?: string;
  contentType?: string;
  contentLength?: number;
  audioReplacementSupported: boolean;
  message: string;
  suggestion: string;
}

export interface VideoDubSpeaker {
  speakerId: string;
  label: string;
  gender: 'female' | 'male' | 'unknown';
  voiceName: string;
  segmentCount: number;
}

export interface VideoDubSegment {
  id: number;
  speakerId: string;
  speakerLabel: string;
  voiceName: string;
  startSec: number;
  endSec: number;
  alignedStartSec: number;
  alignedEndSec: number;
  speedFactor: number;
  originalText: string;
  translatedText: string;
}

export interface VideoDubResult {
  sourceMode: VideoSourceMode;
  audioReplacementSupported: boolean;
  synchronizedDubbingSupported?: boolean;
  platformRestrictionNotice?: string;
  youtubeVideoId?: string;
  canonicalUrl?: string;
  videoTitle?: string;
  authorName?: string;
  summaryInTargetLanguage?: string;
  videoDurationSeconds: number;
  videoWidth?: number;
  videoHeight?: number;
  detectedLanguage: string;
  targetLanguage: string;
  sameLanguage?: boolean;
  audioMode?: 'original' | 'translated';
  translationQuality: 'fast' | 'high';
  voiceMode: 'auto-multi' | 'single';
  audioBase64?: string;
  mimeType?: 'audio/wav';
  translatedAudioDurationSeconds?: number;
  progressiveDubbing?: boolean;
  transcriptCoveredSeconds?: number;
  coverageComplete?: boolean;
  speakers: VideoDubSpeaker[];
  segments: VideoDubSegment[];
  originalTranscript: string;
  translatedTranscript: string;
  chunkCount: number;
  modelsUsed: {
    transcription: string;
    translation: string;
    tts?: string;
  };
  _meta?: ResponseMeta;
}

export type AppSection =
  | 'studio'
  | 'assignments'
  | 'tools'
  | 'speaker'
  | 'video-dubbing'
  | 'dashboard'
  | 'about';
