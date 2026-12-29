import type { DeveloperProfileConfig } from '../types/learning';

const STORAGE_KEY = 'uala_developer_profile_v1';

export const DEFAULT_DEVELOPER_PROFILE: DeveloperProfileConfig = {
  projectName: 'Universal AI Learning Assistant',
  tagline: 'Learn Anything. Understand Everything. In Your Language.',
  projectDescription:
    'An all-in-one generative AI web application that converts YouTube and web videos, PDFs, Word documents, PowerPoint presentations, images, audio recordings, web articles, and text into structured summaries, smart highlights, visual diagrams, academic assignments, interactive study tools, and natural multilingual speech.',
  presentedBy: 'Valluru Kesava',
  college: 'Annamacharya Institute of Technology and Sciences, Kadapa',
  department: 'Computer Science and Engineering (AI & ML)',
  academicYear: '3rd Year B.Tech',
  batch: '2024–2028',
  projectDomain: 'Artificial Intelligence and Generative AI',
  email: 'vallurukesavakesava@gmail.com',
  github: 'https://github.com/vallurukesavakesava-debug',
  linkedin: 'https://www.linkedin.com/in/kesava-vallurukesavakesava-248a14408/',
  photoUrl: '/assets/aistudio/kesavaphototototo_f0854eca.jpeg',
};

export function loadDeveloperProfile(): DeveloperProfileConfig {
  if (typeof window === 'undefined') return DEFAULT_DEVELOPER_PROFILE;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_DEVELOPER_PROFILE;
    const parsed = JSON.parse(raw) as Partial<DeveloperProfileConfig>;
    return {
      ...DEFAULT_DEVELOPER_PROFILE,
      ...parsed,
      // Ensure photoUrl stays valid if left blank
      photoUrl: parsed.photoUrl?.trim() || DEFAULT_DEVELOPER_PROFILE.photoUrl,
    };
  } catch {
    return DEFAULT_DEVELOPER_PROFILE;
  }
}

export function saveDeveloperProfile(profile: DeveloperProfileConfig): DeveloperProfileConfig {
  const sanitized: DeveloperProfileConfig = {
    projectName: profile.projectName.trim() || DEFAULT_DEVELOPER_PROFILE.projectName,
    tagline: profile.tagline.trim() || DEFAULT_DEVELOPER_PROFILE.tagline,
    projectDescription:
      profile.projectDescription.trim() || DEFAULT_DEVELOPER_PROFILE.projectDescription,
    presentedBy: profile.presentedBy.trim() || DEFAULT_DEVELOPER_PROFILE.presentedBy,
    college: profile.college.trim() || DEFAULT_DEVELOPER_PROFILE.college,
    department: profile.department.trim() || DEFAULT_DEVELOPER_PROFILE.department,
    academicYear: profile.academicYear.trim() || DEFAULT_DEVELOPER_PROFILE.academicYear,
    batch: profile.batch.trim() || DEFAULT_DEVELOPER_PROFILE.batch,
    projectDomain: profile.projectDomain.trim() || DEFAULT_DEVELOPER_PROFILE.projectDomain,
    email: profile.email.trim() || DEFAULT_DEVELOPER_PROFILE.email,
    github: profile.github.trim() || DEFAULT_DEVELOPER_PROFILE.github,
    linkedin: profile.linkedin.trim() || DEFAULT_DEVELOPER_PROFILE.linkedin,
    photoUrl: profile.photoUrl.trim() || DEFAULT_DEVELOPER_PROFILE.photoUrl,
  };
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(sanitized));
  }
  return sanitized;
}

export function resetDeveloperProfile(): DeveloperProfileConfig {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return DEFAULT_DEVELOPER_PROFILE;
}
