import { ApiError } from './api.ts';
import type {
  DashboardData,
  StaffSummary,
  WorkEntriesPage,
  WorkSheetsPage,
} from '../types.ts';

const STORAGE_PREFIX = 'studio_ledger_offline_v1';
export const OFFLINE_QUEUE_EVENT = 'studio-ledger-offline-queue-change';

export interface CachedEnvelope<T> {
  savedAt: number;
  data: T;
}

export interface SheetDraftRow {
  localKey: string;
  id: string | null;
  description: string;
  workType: string;
  imageItem: string;
  imageQty: string;
  rate: string;
  workDate: string;
  dirty: boolean;
  pendingOffline?: boolean;
}

export interface PendingCreateWorkOp {
  opId: string;
  type: 'create';
  sheetId: string;
  localKey: string;
  payload: {
    sheetId: string;
    description: string;
    workType: string;
    imageItem: string;
    imageQty: number;
    rate: number;
    workDate: string;
  };
  createdAt: number;
}

export interface PendingUpdateWorkOp {
  opId: string;
  type: 'update';
  sheetId: string;
  localKey: string;
  entryId: string;
  payload: {
    description: string;
    workType: string;
    imageItem: string;
    imageQty: number;
    rate: number;
    workDate: string;
  };
  createdAt: number;
}

export interface PendingDeleteWorkOp {
  opId: string;
  type: 'delete';
  sheetId: string;
  localKey: string;
  entryId: string;
  createdAt: number;
}

export type PendingWorkOp =
  | PendingCreateWorkOp
  | PendingUpdateWorkOp
  | PendingDeleteWorkOp;

export function isNetworkError(err: unknown): boolean {
  if (err instanceof ApiError) return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (err instanceof TypeError) return true;
  if (err instanceof Error) {
    return /failed to fetch|networkerror|load failed|network request failed/i.test(
      err.message
    );
  }
  return false;
}

function userPrefix(userId: string): string {
  return `${STORAGE_PREFIX}:${userId}:`;
}

function safeRead<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function safeWrite(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore QuotaExceededError or private-browsing storage restrictions
  }
}

function safeRemove(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

function emitQueueChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(OFFLINE_QUEUE_EVENT));
  }
}

// --- Read-Only View Caches (Strictly User-Scoped, No Tokens/Secrets) ---

export function buildFilterCacheKey(parts: Array<string | number | undefined>): string {
  return parts.map((p) => (p === undefined || p === '' ? '_' : String(p))).join('|');
}

export function saveDashboardCache(
  userId: string,
  filterKey: string,
  data: DashboardData
): void {
  safeWrite(`${userPrefix(userId)}dashboard:${filterKey}`, {
    savedAt: Date.now(),
    data,
  } satisfies CachedEnvelope<DashboardData>);
}

export function loadDashboardCache(
  userId: string,
  filterKey: string
): CachedEnvelope<DashboardData> | null {
  return safeRead<CachedEnvelope<DashboardData>>(
    `${userPrefix(userId)}dashboard:${filterKey}`
  );
}

export function saveStaffCache(
  userId: string,
  filterKey: string,
  staff: StaffSummary[]
): void {
  safeWrite(`${userPrefix(userId)}staff:${filterKey}`, {
    savedAt: Date.now(),
    data: staff,
  } satisfies CachedEnvelope<StaffSummary[]>);
}

export function loadStaffCache(
  userId: string,
  filterKey: string
): CachedEnvelope<StaffSummary[]> | null {
  return safeRead<CachedEnvelope<StaffSummary[]>>(
    `${userPrefix(userId)}staff:${filterKey}`
  );
}

export function saveSheetsCache(
  userId: string,
  filterKey: string,
  page: WorkSheetsPage
): void {
  safeWrite(`${userPrefix(userId)}sheets:${filterKey}`, {
    savedAt: Date.now(),
    data: page,
  } satisfies CachedEnvelope<WorkSheetsPage>);
}

export function loadSheetsCache(
  userId: string,
  filterKey: string
): CachedEnvelope<WorkSheetsPage> | null {
  return safeRead<CachedEnvelope<WorkSheetsPage>>(
    `${userPrefix(userId)}sheets:${filterKey}`
  );
}

export function saveEntriesCache(
  userId: string,
  filterKey: string,
  page: WorkEntriesPage
): void {
  safeWrite(`${userPrefix(userId)}entries:${filterKey}`, {
    savedAt: Date.now(),
    data: page,
  } satisfies CachedEnvelope<WorkEntriesPage>);
}

export function loadEntriesCache(
  userId: string,
  filterKey: string
): CachedEnvelope<WorkEntriesPage> | null {
  return safeRead<CachedEnvelope<WorkEntriesPage>>(
    `${userPrefix(userId)}entries:${filterKey}`
  );
}

// --- Unsaved Sheet Drafts (Survives Refresh & Offline Edits) ---

function draftsKey(userId: string, sheetId: string): string {
  return `${userPrefix(userId)}drafts:${sheetId}`;
}

export function saveSheetDrafts(
  userId: string,
  sheetId: string,
  drafts: SheetDraftRow[]
): void {
  if (drafts.length === 0) {
    safeRemove(draftsKey(userId, sheetId));
    return;
  }
  safeWrite(draftsKey(userId, sheetId), drafts);
}

export function loadSheetDrafts(
  userId: string,
  sheetId: string
): SheetDraftRow[] {
  const saved = safeRead<SheetDraftRow[]>(draftsKey(userId, sheetId));
  return Array.isArray(saved) ? saved : [];
}

export function clearSheetDrafts(userId: string, sheetId: string): void {
  safeRemove(draftsKey(userId, sheetId));
}

// --- Pending Offline Sync Queue ---

function queueKey(userId: string): string {
  return `${userPrefix(userId)}pending_ops`;
}

export function loadPendingOps(userId: string): PendingWorkOp[] {
  const ops = safeRead<PendingWorkOp[]>(queueKey(userId));
  return Array.isArray(ops) ? ops : [];
}

export function savePendingOps(userId: string, ops: PendingWorkOp[]): void {
  if (ops.length === 0) {
    safeRemove(queueKey(userId));
  } else {
    safeWrite(queueKey(userId), ops);
  }
  emitQueueChange();
}

export function enqueuePendingOp(
  userId: string,
  nextOp: PendingWorkOp
): PendingWorkOp[] {
  const existing = loadPendingOps(userId);
  let updated: PendingWorkOp[];

  if (nextOp.type === 'create') {
    const idx = existing.findIndex(
      (o) =>
        o.type === 'create' &&
        o.sheetId === nextOp.sheetId &&
        o.localKey === nextOp.localKey
    );
    if (idx >= 0) {
      updated = existing.map((o, i) => (i === idx ? nextOp : o));
    } else {
      updated = [...existing, nextOp];
    }
  } else if (nextOp.type === 'update') {
    const idx = existing.findIndex(
      (o) => o.type === 'update' && o.entryId === nextOp.entryId
    );
    if (idx >= 0) {
      updated = existing.map((o, i) => (i === idx ? nextOp : o));
    } else {
      updated = [...existing, nextOp];
    }
  } else {
    // Delete: remove any pending update for same entryId; if it was a queued create, drop it completely
    const hadPendingCreate = existing.some(
      (o) => o.type === 'create' && o.localKey === nextOp.localKey
    );
    if (hadPendingCreate) {
      updated = existing.filter(
        (o) => !(o.type === 'create' && o.localKey === nextOp.localKey)
      );
    } else {
      const withoutUpdates = existing.filter(
        (o) =>
          !(
            (o.type === 'update' || o.type === 'delete') &&
            o.entryId === nextOp.entryId
          )
      );
      updated = [...withoutUpdates, nextOp];
    }
  }

  savePendingOps(userId, updated);
  return updated;
}

export function removePendingOpByLocalKey(
  userId: string,
  localKey: string
): void {
  const existing = loadPendingOps(userId);
  const filtered = existing.filter((o) => o.localKey !== localKey);
  if (filtered.length !== existing.length) {
    savePendingOps(userId, filtered);
  }
}

export function removePendingOp(userId: string, opId: string): void {
  const existing = loadPendingOps(userId);
  const filtered = existing.filter((o) => o.opId !== opId);
  if (filtered.length !== existing.length) {
    savePendingOps(userId, filtered);
  }
}

export function getPendingOpsForSheet(
  userId: string,
  sheetId: string
): PendingWorkOp[] {
  return loadPendingOps(userId).filter((o) => o.sheetId === sheetId);
}

export function countPendingOps(userId: string): number {
  return loadPendingOps(userId).length;
}

// --- Logout Cleanup (Protects Shared Devices) ---

export function clearOfflineDataForUser(userId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const prefix = userPrefix(userId);
    const keysToDelete: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(prefix)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      window.localStorage.removeItem(key);
    }
    emitQueueChange();
  } catch {
    // Ignore storage access errors
  }
}
