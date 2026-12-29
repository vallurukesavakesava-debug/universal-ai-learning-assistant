import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp,
  writeBatch,
  getDocs,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type {
  ExplanationLevel,
  InputSourceType,
  SavedCategory,
  SavedStudyItemDoc,
  SearchHistoryDoc,
  UserProfileDoc,
} from '../types/learning';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Validate connection to Firestore at boot
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

// Blueprint-synchronized bounds
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

function makeSafeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const id = `${prefix}_${rand}`.slice(0, 64);
  return VALID_ID_REGEX.test(id) ? id : `${prefix}_${Date.now()}`;
}

function clampStr(val: string | undefined | null, maxLen: number, fallback = ''): string {
  const s = (val ?? '').trim();
  if (!s) return fallback;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function sanitizeTags(tags: string[] | undefined): string[] {
  if (!Array.isArray(tags)) return [];
  return tags
    .map((t) => clampStr(String(t), 40))
    .filter(Boolean)
    .slice(0, 10);
}

export async function signInWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  await ensureUserProfile(result.user);
  return result.user;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function ensureUserProfile(
  user: User,
  defaults?: { preferredLanguage?: string; defaultLevel?: ExplanationLevel; theme?: 'light' | 'dark' }
): Promise<UserProfileDoc> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as UserProfileDoc;
    }
    const profilePayload: Record<string, unknown> = {
      ownerId: user.uid,
      displayName: clampStr(user.displayName || user.email?.split('@')[0], 120, 'Learner'),
      email: clampStr(user.email, 254, 'user@example.com'),
      preferredLanguage: clampStr(defaults?.preferredLanguage, 80, 'English'),
      defaultLevel: defaults?.defaultLevel || 'intermediate',
      theme: defaults?.theme || 'light',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (user.photoURL) {
      profilePayload.photoURL = clampStr(user.photoURL, 1000);
    }
    await setDoc(ref, profilePayload);
    return profilePayload as unknown as UserProfileDoc;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserSettings(
  userId: string,
  updates: Partial<{
    displayName: string;
    preferredLanguage: string;
    defaultLevel: ExplanationLevel;
    theme: 'light' | 'dark';
  }>
): Promise<void> {
  const path = `users/${userId}`;
  const ref = doc(db, 'users', userId);
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.displayName !== undefined) {
    payload.displayName = clampStr(updates.displayName, 120, 'Learner');
  }
  if (updates.preferredLanguage !== undefined) {
    payload.preferredLanguage = clampStr(updates.preferredLanguage, 80, 'English');
  }
  if (updates.defaultLevel !== undefined) {
    payload.defaultLevel = updates.defaultLevel;
  }
  if (updates.theme !== undefined) {
    payload.theme = updates.theme;
  }
  try {
    await updateDoc(ref, payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveStudyItem(
  userId: string,
  input: {
    category: SavedCategory;
    title: string;
    subtitle: string;
    sourceType: InputSourceType;
    sourceLabel: string;
    language: string;
    toolType: string;
    content: string;
    tags?: string[];
    isFavorite?: boolean;
  }
): Promise<string> {
  const itemId = makeSafeId(input.category);
  const path = `users/${userId}/items/${itemId}`;
  const ref = doc(db, 'users', userId, 'items', itemId);

  const payload = {
    ownerId: userId,
    category: input.category,
    title: clampStr(input.title, 240, 'Untitled Study Item'),
    subtitle: clampStr(input.subtitle, 400, ''),
    sourceType: input.sourceType,
    sourceLabel: clampStr(input.sourceLabel, 500, 'Direct Input'),
    language: clampStr(input.language, 80, 'English'),
    toolType: clampStr(input.toolType, 80, input.category),
    content: clampStr(input.content, 180000, 'No content'),
    tags: sanitizeTags(input.tags),
    isFavorite: Boolean(input.isFavorite),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
    return itemId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function toggleStudyItemFavorite(
  userId: string,
  itemId: string,
  isFavorite: boolean
): Promise<void> {
  const path = `users/${userId}/items/${itemId}`;
  try {
    await updateDoc(doc(db, 'users', userId, 'items', itemId), {
      isFavorite,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateStudyItemContent(
  userId: string,
  itemId: string,
  updates: { title: string; content: string; subtitle?: string; language?: string; tags?: string[] }
): Promise<void> {
  const path = `users/${userId}/items/${itemId}`;
  const payload: Record<string, unknown> = {
    title: clampStr(updates.title, 240, 'Untitled'),
    content: clampStr(updates.content, 180000, 'No content'),
    updatedAt: serverTimestamp(),
  };
  if (updates.subtitle !== undefined) payload.subtitle = clampStr(updates.subtitle, 400);
  if (updates.language !== undefined) payload.language = clampStr(updates.language, 80, 'English');
  if (updates.tags !== undefined) payload.tags = sanitizeTags(updates.tags);

  try {
    await updateDoc(doc(db, 'users', userId, 'items', itemId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteStudyItem(userId: string, itemId: string): Promise<void> {
  const path = `users/${userId}/items/${itemId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'items', itemId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export function subscribeStudyItems(
  userId: string,
  onData: (items: SavedStudyItemDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `users/${userId}/items`;
  const q = query(
    collection(db, 'users', userId, 'items'),
    where('ownerId', '==', userId),
    orderBy('updatedAt', 'desc'),
    limit(150)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SavedStudyItemDoc, 'id'>),
      }));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function logSearchHistory(
  userId: string,
  queryText: string,
  sourceType: InputSourceType,
  language: string
): Promise<void> {
  const entryId = makeSafeId('hist');
  const path = `users/${userId}/searchHistory/${entryId}`;
  try {
    await setDoc(doc(db, 'users', userId, 'searchHistory', entryId), {
      ownerId: userId,
      query: clampStr(queryText, 500, 'Query'),
      sourceType,
      language: clampStr(language, 80, 'English'),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export function subscribeSearchHistory(
  userId: string,
  onData: (entries: SearchHistoryDoc[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const path = `users/${userId}/searchHistory`;
  const q = query(
    collection(db, 'users', userId, 'searchHistory'),
    where('ownerId', '==', userId),
    orderBy('createdAt', 'desc'),
    limit(50)
  );
  return onSnapshot(
    q,
    (snap) => {
      const entries = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SearchHistoryDoc, 'id'>),
      }));
      onData(entries);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) onError(wrapped);
      }
    }
  );
}

export async function deleteSearchHistoryEntry(userId: string, entryId: string): Promise<void> {
  const path = `users/${userId}/searchHistory/${entryId}`;
  try {
    await deleteDoc(doc(db, 'users', userId, 'searchHistory', entryId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function clearAllSearchHistory(userId: string): Promise<void> {
  const path = `users/${userId}/searchHistory`;
  try {
    const q = query(
      collection(db, 'users', userId, 'searchHistory'),
      where('ownerId', '==', userId),
      limit(100)
    );
    const snap = await getDocs(q);
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
