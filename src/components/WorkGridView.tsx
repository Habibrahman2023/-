import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CloudOff,
  CloudUpload,
  Download,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  Save,
  Search,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import {
  formatBdt,
  formatCount,
  formatDisplayDate,
  getTodayIsoDate,
} from '../lib/format.ts';
import { DateFilterBar } from './DateFilterBar.tsx';
import { useLanguage } from '../lib/i18n.tsx';
import {
  buildFilterCacheKey,
  enqueuePendingOp,
  getPendingOpsForSheet,
  isNetworkError,
  loadEntriesCache,
  loadSheetDrafts,
  loadSheetsCache,
  removePendingOpByLocalKey,
  saveEntriesCache,
  saveSheetDrafts,
  saveSheetsCache,
  type SheetDraftRow,
} from '../lib/offline.ts';
import type {
  AuthUser,
  DashboardFilter,
  PaymentStatus,
  StaffSummary,
  WorkEntry,
  WorkSheetSummary,
} from '../types.ts';

interface GridRow {
  localKey: string;
  id: string | null;
  description: string;
  workType: string;
  imageItem: string;
  imageQty: string;
  rate: string;
  workDate: string;
  dirty: boolean;
  saving: boolean;
  savedFlash: boolean;
  pendingOffline?: boolean;
}

interface WorkGridViewProps {
  token: string;
  user: AuthUser;
  staffList: StaffSummary[];
  selectedEmployeeId: string | null;
  filter: DashboardFilter;
  onChangeFilter: (filter: DashboardFilter) => void;
  refreshTrigger?: number;
  isOnline?: boolean;
  pendingSyncCount?: number;
  syncingOffline?: boolean;
  onSyncPending?: () => Promise<void>;
  onSelectEmployeeId: (id: string | null) => void;
  onBackToStaff: () => void;
  onDataChanged: () => void;
  onNotify: (message: string) => void;
}

function toGridRow(entry: WorkEntry): GridRow {
  return {
    localKey: entry.id,
    id: entry.id,
    description: entry.description,
    workType: entry.workType || '',
    imageItem: entry.imageItem || '',
    imageQty: String(entry.imageQty),
    rate: String(entry.rate),
    workDate: entry.workDate || getTodayIsoDate(),
    dirty: false,
    saving: false,
    savedFlash: false,
  };
}

function parseRowNumbers(row: GridRow): {
  qty: number;
  rate: number;
  total: number;
} {
  const qty = Math.max(0, Math.floor(Number(row.imageQty) || 0));
  const rate = Math.max(0, Number(row.rate) || 0);
  return { qty, rate, total: Number((qty * rate).toFixed(2)) };
}

function escapeCsvCell(value: string): string {
  const safePrefix = /^[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\n\r]/.test(safePrefix)) {
    return `"${safePrefix.replace(/"/g, '""')}"`;
  }
  return safePrefix;
}

function mergeServerEntriesWithOffline(
  serverEntries: WorkEntry[],
  userId: string,
  sheetId: string
): GridRow[] {
  const pendingOps = getPendingOpsForSheet(userId, sheetId);
  const drafts = loadSheetDrafts(userId, sheetId);

  const deletedIds = new Set(
    pendingOps.filter((o) => o.type === 'delete').map((o) => o.entryId)
  );
  const updatedById = new Map(
    pendingOps
      .filter((o) => o.type === 'update')
      .map((o) => [o.entryId, o] as const)
  );

  const merged: GridRow[] = [];
  for (const entry of serverEntries) {
    if (deletedIds.has(entry.id)) continue;
    const baseRow = toGridRow(entry);
    const pendingUpdate = updatedById.get(entry.id);
    if (pendingUpdate) {
      merged.push({
        ...baseRow,
        description: pendingUpdate.payload.description,
        workType: pendingUpdate.payload.workType,
        imageItem: pendingUpdate.payload.imageItem,
        imageQty: String(pendingUpdate.payload.imageQty),
        rate: String(pendingUpdate.payload.rate),
        workDate: pendingUpdate.payload.workDate,
        dirty: false,
        pendingOffline: true,
      });
    } else {
      merged.push(baseRow);
    }
  }

  // Append offline-created rows queued for sync
  const seenLocalKeys = new Set(merged.map((r) => r.localKey));
  for (const op of pendingOps) {
    if (op.type === 'create' && !seenLocalKeys.has(op.localKey)) {
      seenLocalKeys.add(op.localKey);
      merged.push({
        localKey: op.localKey,
        id: null,
        description: op.payload.description,
        workType: op.payload.workType,
        imageItem: op.payload.imageItem,
        imageQty: String(op.payload.imageQty),
        rate: String(op.payload.rate),
        workDate: op.payload.workDate,
        dirty: false,
        saving: false,
        savedFlash: false,
        pendingOffline: true,
      });
    }
  }

  // Re-apply unsaved browser drafts (typed but not clicked Save before refresh)
  for (const draft of drafts) {
    if (draft.id) {
      const idx = merged.findIndex((r) => r.id === draft.id);
      if (idx >= 0) {
        merged[idx] = {
          ...merged[idx],
          description: draft.description,
          workType: draft.workType,
          imageItem: draft.imageItem,
          imageQty: draft.imageQty,
          rate: draft.rate,
          workDate: draft.workDate,
          dirty: true,
        };
      }
    } else if (!seenLocalKeys.has(draft.localKey)) {
      seenLocalKeys.add(draft.localKey);
      merged.push({
        localKey: draft.localKey,
        id: null,
        description: draft.description,
        workType: draft.workType,
        imageItem: draft.imageItem,
        imageQty: draft.imageQty,
        rate: draft.rate,
        workDate: draft.workDate,
        dirty: true,
        saving: false,
        savedFlash: false,
        pendingOffline: draft.pendingOffline,
      });
    }
  }

  return merged;
}

const SHEETS_PAGE_SIZE = 50;
const ENTRIES_PAGE_SIZE = 100;

export function WorkGridView({
  token,
  user,
  staffList,
  selectedEmployeeId,
  filter,
  onChangeFilter,
  refreshTrigger = 0,
  isOnline = true,
  pendingSyncCount = 0,
  syncingOffline = false,
  onSyncPending,
  onSelectEmployeeId,
  onBackToStaff,
  onDataChanged,
  onNotify,
}: WorkGridViewProps) {
  const { bi } = useLanguage();
  const isAdmin = user.role === 'admin';
  const effectiveEmployeeId = isAdmin
    ? selectedEmployeeId || staffList[0]?.id || user.id
    : user.id;

  const activeEmployee = useMemo(() => {
    if (!isAdmin) {
      return {
        id: user.id,
        name: user.name,
        phone: user.phone,
        email: user.email,
      };
    }
    const found = staffList.find((s) => s.id === effectiveEmployeeId);
    if (found) return found;
    return {
      id: user.id,
      name: user.name,
      phone: user.phone,
      email: user.email,
    };
  }, [isAdmin, staffList, effectiveEmployeeId, user]);

  // --- Level 1: Work Sheets state ---
  const [sheets, setSheets] = useState<WorkSheetSummary[]>([]);
  const [sheetsTotalCount, setSheetsTotalCount] = useState(0);
  const [sheetsHasMore, setSheetsHasMore] = useState(false);
  const [sheetsLoading, setSheetsLoading] = useState(true);
  const [loadingMoreSheets, setLoadingMoreSheets] = useState(false);
  const [sheetSearch, setSheetSearch] = useState('');
  const [activeSheetId, setActiveSheetId] = useState<string | null>(null);

  // Create Sheet Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newSheetName, setNewSheetName] = useState('');
  const [creatingSheet, setCreatingSheet] = useState(false);
  const [sheetModalError, setSheetModalError] = useState<string | null>(null);

  // Rename Sheet Modal
  const [renameTarget, setRenameTarget] = useState<WorkSheetSummary | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renamingSheet, setRenamingSheet] = useState(false);

  // Delete Sheet Modal
  const [deleteSheetTarget, setDeleteSheetTarget] =
    useState<WorkSheetSummary | null>(null);
  const [deletingSheet, setDeletingSheet] = useState(false);

  // Payment status update tracking (admin-only)
  const [updatingPaymentId, setUpdatingPaymentId] = useState<string | null>(null);

  // --- Level 2: Entries Grid state ---
  const [rows, setRows] = useState<GridRow[]>([]);
  const [entriesTotalCount, setEntriesTotalCount] = useState(0);
  const [entriesServerImages, setEntriesServerImages] = useState(0);
  const [entriesServerAmount, setEntriesServerAmount] = useState(0);
  const [entriesHasMore, setEntriesHasMore] = useState(false);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [loadingMoreEntries, setLoadingMoreEntries] = useState(false);
  const [entrySearch, setEntrySearch] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const focusNextKeyRef = useRef<string | null>(null);
  const descInputsRef = useRef<Map<string, HTMLInputElement>>(new Map());
  const savedBaselineRef = useRef<Map<string, { qty: number; total: number }>>(
    new Map()
  );

  const sheetsAbortRef = useRef<AbortController | null>(null);
  const entriesAbortRef = useRef<AbortController | null>(null);
  const lastRefreshTriggerRef = useRef(refreshTrigger);
  const lastEntriesRefreshTriggerRef = useRef(refreshTrigger);

  const loadSheets = useCallback(
    async (options?: { fresh?: boolean; offset?: number; append?: boolean }) => {
      const isAppend = Boolean(options?.append);
      if (!isAppend) {
        sheetsAbortRef.current?.abort();
      }
      const controller = new AbortController();
      sheetsAbortRef.current = controller;

      const cacheKey = buildFilterCacheKey([
        isAdmin ? effectiveEmployeeId : user.id,
        filter.startDate,
        filter.endDate,
        sheetSearch.trim(),
      ]);

      if (!navigator.onLine && !isAppend) {
        const cached = loadSheetsCache(user.id, cacheKey);
        if (cached) {
          setSheets(cached.data.sheets);
          setSheetsTotalCount(cached.data.totalCount);
          setSheetsHasMore(cached.data.hasMore);
        }
        setSheetsLoading(false);
        return;
      }

      if (isAppend) {
        setLoadingMoreSheets(true);
      } else {
        setSheetsLoading(true);
      }

      try {
        const res = await api.getWorkSheets(
          token,
          {
            employeeId: isAdmin ? effectiveEmployeeId : undefined,
            startDate: filter.startDate,
            endDate: filter.endDate,
            search: sheetSearch.trim() || undefined,
            limit: SHEETS_PAGE_SIZE,
            offset: options?.offset ?? 0,
            fresh: options?.fresh,
          },
          controller.signal
        );
        if (!controller.signal.aborted) {
          setSheets((prev) => {
            if (!isAppend) return res.sheets;
            const seen = new Set(prev.map((s) => s.id));
            const next = [...prev];
            for (const s of res.sheets) {
              if (!seen.has(s.id)) {
                next.push(s);
              }
            }
            return next;
          });
          setSheetsTotalCount(res.totalCount);
          setSheetsHasMore(res.hasMore);
          if (!isAppend) {
            saveSheetsCache(user.id, cacheKey, res);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (isNetworkError(err) && !isAppend) {
          const cached = loadSheetsCache(user.id, cacheKey);
          if (cached) {
            setSheets(cached.data.sheets);
            setSheetsTotalCount(cached.data.totalCount);
            setSheetsHasMore(cached.data.hasMore);
            return;
          }
        }
        onNotify(
          err instanceof ApiError
            ? err.message
            : bi(
                'কাজের শিটগুলো লোড করতে সমস্যা হয়েছে।',
                'Failed to load work sheets.'
              )
        );
      } finally {
        if (!controller.signal.aborted) {
          if (isAppend) {
            setLoadingMoreSheets(false);
          } else {
            setSheetsLoading(false);
          }
        }
      }
    },
    [
      token,
      user.id,
      isAdmin,
      effectiveEmployeeId,
      filter.startDate,
      filter.endDate,
      sheetSearch,
      onNotify,
      bi,
    ]
  );

  // Reset active sheet ONLY when switching employees
  useEffect(() => {
    setActiveSheetId(null);
    setSheetSearch('');
    setEntrySearch('');
  }, [effectiveEmployeeId]);

  // Debounced reload on filter/search/employee change, or immediate fresh reload on Data Update
  useEffect(() => {
    const isManualRefresh = refreshTrigger !== lastRefreshTriggerRef.current;
    lastRefreshTriggerRef.current = refreshTrigger;

    if (isManualRefresh) {
      void loadSheets({ fresh: true, offset: 0, append: false });
      return () => {
        sheetsAbortRef.current?.abort();
      };
    }

    const timer = setTimeout(() => {
      void loadSheets({ offset: 0, append: false });
    }, 200);
    return () => {
      clearTimeout(timer);
      sheetsAbortRef.current?.abort();
    };
  }, [loadSheets, refreshTrigger]);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === activeSheetId) ?? null,
    [sheets, activeSheetId]
  );

  const loadEntriesPage = useCallback(
    async (options?: { fresh?: boolean; offset?: number; append?: boolean }) => {
      if (!activeSheetId) return;
      const isAppend = Boolean(options?.append);
      if (!isAppend) {
        entriesAbortRef.current?.abort();
      }
      const controller = new AbortController();
      entriesAbortRef.current = controller;

      const cacheKey = buildFilterCacheKey([
        isAdmin ? effectiveEmployeeId : user.id,
        activeSheetId,
        filter.startDate,
        filter.endDate,
        entrySearch.trim(),
      ]);

      const applyEntriesSnapshot = (
        entries: WorkEntry[],
        totalCount: number,
        totalImages: number,
        totalAmount: number,
        hasMore: boolean
      ) => {
        const baseline = new Map<string, { qty: number; total: number }>();
        for (const entry of entries) {
          baseline.set(entry.id, { qty: entry.imageQty, total: entry.total });
        }
        savedBaselineRef.current = baseline;
        setRows(mergeServerEntriesWithOffline(entries, user.id, activeSheetId));
        setEntriesTotalCount(totalCount);
        setEntriesServerImages(totalImages);
        setEntriesServerAmount(totalAmount);
        setEntriesHasMore(hasMore);
      };

      if (!navigator.onLine && !isAppend) {
        const cached = loadEntriesCache(user.id, cacheKey);
        if (cached) {
          applyEntriesSnapshot(
            cached.data.entries,
            cached.data.totalCount,
            cached.data.totalImages,
            cached.data.totalAmount,
            cached.data.hasMore
          );
        } else {
          applyEntriesSnapshot([], 0, 0, 0, false);
        }
        setEntriesLoading(false);
        return;
      }

      if (isAppend) {
        setLoadingMoreEntries(true);
      } else {
        setEntriesLoading(true);
      }

      try {
        const res = await api.getWorkEntries(
          token,
          {
            employeeId: isAdmin ? effectiveEmployeeId : undefined,
            sheetId: activeSheetId,
            startDate: filter.startDate,
            endDate: filter.endDate,
            search: entrySearch.trim() || undefined,
            limit: ENTRIES_PAGE_SIZE,
            offset: options?.offset ?? 0,
            fresh: options?.fresh,
          },
          controller.signal
        );
        if (!controller.signal.aborted) {
          if (!isAppend) {
            saveEntriesCache(user.id, cacheKey, res);
            applyEntriesSnapshot(
              res.entries,
              res.totalCount,
              res.totalImages,
              res.totalAmount,
              res.hasMore
            );
          } else {
            const baseline = new Map(savedBaselineRef.current);
            for (const entry of res.entries) {
              baseline.set(entry.id, { qty: entry.imageQty, total: entry.total });
            }
            savedBaselineRef.current = baseline;
            setRows((prev) => {
              const savedRows = prev.filter((r) => r.id !== null);
              const draftRows = prev.filter((r) => r.id === null);
              const seen = new Set(savedRows.map((r) => r.id));
              const merged = [...savedRows];
              for (const entry of res.entries) {
                if (!seen.has(entry.id)) {
                  merged.push(toGridRow(entry));
                }
              }
              return [...merged, ...draftRows];
            });
            setEntriesTotalCount(res.totalCount);
            setEntriesServerImages(res.totalImages);
            setEntriesServerAmount(res.totalAmount);
            setEntriesHasMore(res.hasMore);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (!controller.signal.aborted) {
          if (isNetworkError(err) && !isAppend) {
            const cached = loadEntriesCache(user.id, cacheKey);
            if (cached) {
              applyEntriesSnapshot(
                cached.data.entries,
                cached.data.totalCount,
                cached.data.totalImages,
                cached.data.totalAmount,
                cached.data.hasMore
              );
              return;
            }
          }
          onNotify(
            err instanceof ApiError
              ? err.message
              : bi(
                  'শিটের কাজের তালিকা লোড করা যায়নি।',
                  'Could not load work sheet entries.'
                )
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          if (isAppend) {
            setLoadingMoreEntries(false);
          } else {
            setEntriesLoading(false);
          }
        }
      }
    },
    [
      token,
      user.id,
      isAdmin,
      effectiveEmployeeId,
      activeSheetId,
      filter.startDate,
      filter.endDate,
      entrySearch,
      onNotify,
      bi,
    ]
  );

  // Load entries (server-filtered & paginated) when sheet, date filter, search, or Data Update changes
  useEffect(() => {
    if (!activeSheetId) {
      entriesAbortRef.current?.abort();
      savedBaselineRef.current.clear();
      setRows([]);
      setEntriesTotalCount(0);
      setEntriesServerImages(0);
      setEntriesServerAmount(0);
      setEntriesHasMore(false);
      return;
    }

    const isManualRefresh = refreshTrigger !== lastEntriesRefreshTriggerRef.current;
    lastEntriesRefreshTriggerRef.current = refreshTrigger;

    if (isManualRefresh) {
      void loadEntriesPage({ fresh: true, offset: 0, append: false });
      return () => {
        entriesAbortRef.current?.abort();
      };
    }

    const timer = setTimeout(() => {
      void loadEntriesPage({ offset: 0, append: false });
    }, 200);
    return () => {
      clearTimeout(timer);
      entriesAbortRef.current?.abort();
    };
  }, [activeSheetId, loadEntriesPage, refreshTrigger]);

  // Auto-save unsaved/dirty row drafts to browser storage so typed data survives refreshes
  useEffect(() => {
    if (!activeSheetId || entriesLoading) return;
    const timer = setTimeout(() => {
      const dirtyDrafts: SheetDraftRow[] = rows
        .filter((r) => r.dirty)
        .map((r) => ({
          localKey: r.localKey,
          id: r.id,
          description: r.description,
          workType: r.workType,
          imageItem: r.imageItem,
          imageQty: r.imageQty,
          rate: r.rate,
          workDate: r.workDate,
          dirty: true,
          pendingOffline: r.pendingOffline,
        }));
      saveSheetDrafts(user.id, activeSheetId, dirtyDrafts);
    }, 250);
    return () => clearTimeout(timer);
  }, [rows, activeSheetId, entriesLoading, user.id]);

  useEffect(() => {
    if (focusNextKeyRef.current) {
      const el = descInputsRef.current.get(focusNextKeyRef.current);
      if (el) {
        el.focus();
        focusNextKeyRef.current = null;
      }
    }
  }, [rows]);

  // --- Sheet List computed ---
  const filteredSheets = sheets;

  const allSheetsTotals = useMemo(
    () =>
      filteredSheets.reduce(
        (acc, s) => {
          acc.images += s.totalImages;
          acc.amount += s.totalAmount;
          acc.entries += s.entryCount;
          return acc;
        },
        { images: 0, amount: 0, entries: 0 }
      ),
    [filteredSheets]
  );

  // --- Grid computed (rows are already server-filtered by date & search) ---
  const filteredRows = rows;

  const loadedSavedCount = useMemo(
    () => rows.filter((r) => r.id !== null).length,
    [rows]
  );

  const sheetTotals = useMemo(() => {
    if (!entriesHasMore) {
      return filteredRows.reduce(
        (acc, r) => {
          const { qty, total } = parseRowNumbers(r);
          acc.images += qty;
          acc.amount += total;
          return acc;
        },
        { images: 0, amount: 0 }
      );
    }

    // When paginated, start from indexed server totals and apply live unsaved/edited deltas
    let images = entriesServerImages;
    let amount = entriesServerAmount;
    for (const r of filteredRows) {
      const { qty, total } = parseRowNumbers(r);
      if (!r.id) {
        images += qty;
        amount += total;
      } else {
        const base = savedBaselineRef.current.get(r.id);
        if (base) {
          images += qty - base.qty;
          amount += total - base.total;
        }
      }
    }
    return {
      images: Math.max(0, images),
      amount: Math.max(0, Number(amount.toFixed(2))),
    };
  }, [filteredRows, entriesHasMore, entriesServerImages, entriesServerAmount]);

  const dirtyCount = useMemo(() => rows.filter((r) => r.dirty).length, [rows]);

  // --- Sheet Handlers ---
  async function handleCreateSheet(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newSheetName.trim();
    if (!trimmed) {
      setSheetModalError(
        bi('কাজের শিটের একটি নাম লিখুন।', 'Please enter a sheet name.')
      );
      return;
    }
    setSheetModalError(null);
    setCreatingSheet(true);
    try {
      const res = await api.createWorkSheet(token, {
        name: trimmed,
        employeeId: isAdmin ? effectiveEmployeeId : undefined,
      });
      setSheets((prev) => [res.sheet, ...prev]);
      setSheetsTotalCount((prev) => prev + 1);
      setNewSheetName('');
      setShowCreateModal(false);
      setActiveSheetId(res.sheet.id);
      setEntrySearch('');
      onDataChanged();
      onNotify(
        bi(
          `"${res.sheet.name}" কাজের শিট তৈরি হয়েছে।`,
          `Created work sheet "${res.sheet.name}".`
        )
      );
    } catch (err) {
      setSheetModalError(
        err instanceof ApiError
          ? err.message
          : bi('কাজের শিট তৈরি করা যায়নি।', 'Could not create work sheet.')
      );
    } finally {
      setCreatingSheet(false);
    }
  }

  async function handleRenameSheet(e: React.FormEvent) {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setSheetModalError(bi('শিটের নতুন নাম লিখুন।', 'Please enter a new name.'));
      return;
    }
    setSheetModalError(null);
    setRenamingSheet(true);
    try {
      const res = await api.renameWorkSheet(token, renameTarget.id, trimmed);
      setSheets((prev) =>
        prev.map((s) =>
          s.id === renameTarget.id ? { ...s, name: res.sheet.name } : s
        )
      );
      setRenameTarget(null);
      setRenameValue('');
      onNotify(
        bi('কাজের শিটের নাম আপডেট করা হয়েছে।', 'Work sheet renamed successfully.')
      );
    } catch (err) {
      setSheetModalError(
        err instanceof ApiError
          ? err.message
          : bi('শিটের নাম পরিবর্তন করা যায়নি।', 'Could not rename work sheet.')
      );
    } finally {
      setRenamingSheet(false);
    }
  }

  async function handleDeleteSheet() {
    if (!deleteSheetTarget) return;
    setDeletingSheet(true);
    try {
      await api.deleteWorkSheet(token, deleteSheetTarget.id);
      const removedId = deleteSheetTarget.id;
      const removedName = deleteSheetTarget.name;
      setSheets((prev) => prev.filter((s) => s.id !== removedId));
      setSheetsTotalCount((prev) => Math.max(0, prev - 1));
      if (activeSheetId === removedId) {
        setActiveSheetId(null);
      }
      setDeleteSheetTarget(null);
      onDataChanged();
      onNotify(
        bi(
          `"${removedName}" শিটটি মুছে ফেলা হয়েছে।`,
          `Deleted work sheet "${removedName}".`
        )
      );
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : bi('শিটটি মুছে ফেলা যায়নি।', 'Could not delete work sheet.')
      );
    } finally {
      setDeletingSheet(false);
    }
  }

  async function handlePaymentStatusChange(
    sheet: WorkSheetSummary,
    nextStatus: PaymentStatus
  ) {
    if (!isAdmin || sheet.paymentStatus === nextStatus) return;
    setUpdatingPaymentId(sheet.id);
    try {
      const res = await api.updateWorkSheetPaymentStatus(
        token,
        sheet.id,
        nextStatus
      );
      setSheets((prev) =>
        prev.map((s) =>
          s.id === sheet.id
            ? { ...s, paymentStatus: res.sheet.paymentStatus }
            : s
        )
      );
      onNotify(
        res.sheet.paymentStatus === 'paid'
          ? bi(
              `"${sheet.name}" পেইড হিসেবে চিহ্নিত হয়েছে।`,
              `"${sheet.name}" marked as Paid.`
            )
          : bi(
              `"${sheet.name}" আনপেইড হিসেবে চিহ্নিত হয়েছে।`,
              `"${sheet.name}" marked as Unpaid.`
            )
      );
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : bi(
              'পেমেন্ট স্ট্যাটাস আপডেট করা যায়নি।',
              'Could not update payment status.'
            )
      );
    } finally {
      setUpdatingPaymentId(null);
    }
  }

  // --- Grid Entry Handlers ---
  function handleAddRow() {
    const newKey = `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    focusNextKeyRef.current = newKey;
    setRows((prev) => [
      ...prev,
      {
        localKey: newKey,
        id: null,
        description: '',
        workType: '',
        imageItem: '',
        imageQty: '',
        rate: '',
        workDate: getTodayIsoDate(),
        dirty: true,
        saving: false,
        savedFlash: false,
      },
    ]);
  }

  function updateField(
    localKey: string,
    field: 'description' | 'workType' | 'imageItem' | 'imageQty' | 'rate' | 'workDate',
    value: string
  ) {
    setRows((prev) =>
      prev.map((row) =>
        row.localKey === localKey
          ? { ...row, [field]: value, dirty: true, savedFlash: false }
          : row
      )
    );
  }

  async function saveRow(
    row: GridRow,
    options?: { deferReload?: boolean }
  ): Promise<'online' | 'offline' | false> {
    if (!activeSheetId) return false;
    const { qty, rate } = parseRowNumbers(row);
    const trimmedDesc = row.description.trim();
    const trimmedWorkType = row.workType.trim();
    const trimmedItem = row.imageItem.trim();
    const workDate = row.workDate || getTodayIsoDate();

    if (!trimmedDesc) {
      onNotify(
        bi(
          'সেভ করার আগে কাজের বিবরণ (কোথায় কাজ) লিখুন।',
          'Please enter a work description before saving.'
        )
      );
      return false;
    }

    const queueRowOffline = () => {
      const opId = `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      if (row.id) {
        enqueuePendingOp(user.id, {
          opId,
          type: 'update',
          sheetId: activeSheetId,
          localKey: row.localKey,
          entryId: row.id,
          payload: {
            description: trimmedDesc,
            workType: trimmedWorkType,
            imageItem: trimmedItem,
            imageQty: qty,
            rate,
            workDate,
          },
          createdAt: Date.now(),
        });
      } else {
        enqueuePendingOp(user.id, {
          opId,
          type: 'create',
          sheetId: activeSheetId,
          localKey: row.localKey,
          payload: {
            sheetId: activeSheetId,
            description: trimmedDesc,
            workType: trimmedWorkType,
            imageItem: trimmedItem,
            imageQty: qty,
            rate,
            workDate,
          },
          createdAt: Date.now(),
        });
      }

      setRows((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey
            ? {
                ...r,
                description: trimmedDesc,
                workType: trimmedWorkType,
                imageItem: trimmedItem,
                imageQty: String(qty),
                rate: String(rate),
                workDate,
                dirty: false,
                saving: false,
                pendingOffline: true,
                savedFlash: true,
              }
            : r
        )
      );

      if (!options?.deferReload) {
        onNotify(
          bi(
            'অফলাইনে ব্রাউজারে সেভ হয়েছে — নেট ফিরলে অটো সিঙ্ক হবে।',
            'Saved offline in browser — will auto-sync when online.'
          )
        );
      }

      setTimeout(() => {
        setRows((prev) =>
          prev.map((r) => (r.savedFlash ? { ...r, savedFlash: false } : r))
        );
      }, 1800);
    };

    if (!isOnline || !navigator.onLine) {
      queueRowOffline();
      return 'offline';
    }

    setRows((prev) =>
      prev.map((r) => (r.localKey === row.localKey ? { ...r, saving: true } : r))
    );

    try {
      if (row.id) {
        const res = await api.updateWorkEntry(token, row.id, {
          description: trimmedDesc,
          workType: trimmedWorkType,
          imageItem: trimmedItem,
          imageQty: qty,
          rate,
          workDate,
        });
        removePendingOpByLocalKey(user.id, row.localKey);
        const prevBase = savedBaselineRef.current.get(res.entry.id);
        if (prevBase) {
          setEntriesServerImages((v) => v + (res.entry.imageQty - prevBase.qty));
          setEntriesServerAmount((v) =>
            Number((v + (res.entry.total - prevBase.total)).toFixed(2))
          );
        }
        savedBaselineRef.current.set(res.entry.id, {
          qty: res.entry.imageQty,
          total: res.entry.total,
        });
        setRows((prev) =>
          prev.map((r) =>
            r.localKey === row.localKey
              ? {
                  ...toGridRow(res.entry),
                  localKey: row.localKey,
                  pendingOffline: false,
                  savedFlash: true,
                }
              : r
          )
        );
      } else {
        const res = await api.createWorkEntry(token, {
          sheetId: activeSheetId,
          description: trimmedDesc,
          workType: trimmedWorkType,
          imageItem: trimmedItem,
          imageQty: qty,
          rate,
          workDate,
        });
        removePendingOpByLocalKey(user.id, row.localKey);
        savedBaselineRef.current.set(res.entry.id, {
          qty: res.entry.imageQty,
          total: res.entry.total,
        });
        setEntriesTotalCount((v) => v + 1);
        setEntriesServerImages((v) => v + res.entry.imageQty);
        setEntriesServerAmount((v) => Number((v + res.entry.total).toFixed(2)));
        setRows((prev) =>
          prev.map((r) =>
            r.localKey === row.localKey
              ? {
                  ...toGridRow(res.entry),
                  pendingOffline: false,
                  savedFlash: true,
                }
              : r
          )
        );
      }

      if (!options?.deferReload) {
        onDataChanged();
        void loadSheets();
      }
      setTimeout(() => {
        setRows((prev) =>
          prev.map((r) => (r.savedFlash ? { ...r, savedFlash: false } : r))
        );
      }, 1800);
      return 'online';
    } catch (err) {
      if (isNetworkError(err)) {
        queueRowOffline();
        return 'offline';
      }
      setRows((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey ? { ...r, saving: false } : r
        )
      );
      onNotify(
        err instanceof ApiError
          ? err.message
          : bi('সারিটি সেভ করা যায়নি।', 'Could not save row.')
      );
      return false;
    }
  }

  async function handleSaveAllDirty() {
    const targets = rows.filter((r) => r.dirty);
    if (targets.length === 0) return;
    setSavingAll(true);
    let savedOnline = 0;
    let savedOffline = 0;
    for (const row of targets) {
      const result = await saveRow(row, { deferReload: true });
      if (result === 'online') savedOnline += 1;
      else if (result === 'offline') savedOffline += 1;
    }
    setSavingAll(false);
    if (savedOnline > 0) {
      onDataChanged();
      void loadSheets();
      onNotify(
        bi(
          `${savedOnline}টি সারি সফলভাবে সংরক্ষণ করা হয়েছে।`,
          `Saved ${savedOnline} row${savedOnline > 1 ? 's' : ''} successfully.`
        )
      );
    } else if (savedOffline > 0) {
      onNotify(
        bi(
          `${savedOffline}টি সারি অফলাইনে ব্রাউজারে সেভ হয়েছে — নেট ফিরলে অটো সিঙ্ক হবে।`,
          `Saved ${savedOffline} row${savedOffline > 1 ? 's' : ''} offline — will auto-sync when online.`
        )
      );
    }
  }

  async function handleDeleteRow(row: GridRow) {
    if (!row.id) {
      removePendingOpByLocalKey(user.id, row.localKey);
      setRows((prev) => prev.filter((r) => r.localKey !== row.localKey));
      setConfirmDeleteKey(null);
      return;
    }

    const queueDeleteOffline = () => {
      if (!activeSheetId || !row.id) return;
      enqueuePendingOp(user.id, {
        opId: `op-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: 'delete',
        sheetId: activeSheetId,
        localKey: row.localKey,
        entryId: row.id,
        createdAt: Date.now(),
      });
      const prevBase = savedBaselineRef.current.get(row.id);
      if (prevBase) {
        savedBaselineRef.current.delete(row.id);
        setEntriesServerImages((v) => Math.max(0, v - prevBase.qty));
        setEntriesServerAmount((v) =>
          Math.max(0, Number((v - prevBase.total).toFixed(2)))
        );
      }
      setEntriesTotalCount((v) => Math.max(0, v - 1));
      setRows((prev) => prev.filter((r) => r.localKey !== row.localKey));
      setConfirmDeleteKey(null);
      onNotify(
        bi(
          'অফলাইনে মুছে ফেলা হয়েছে — নেট ফিরলে সিঙ্ক হবে।',
          'Deleted offline — will sync when online.'
        )
      );
    };

    if (!isOnline || !navigator.onLine) {
      queueDeleteOffline();
      return;
    }

    setRows((prev) =>
      prev.map((r) => (r.localKey === row.localKey ? { ...r, saving: true } : r))
    );
    try {
      await api.deleteWorkEntry(token, row.id);
      removePendingOpByLocalKey(user.id, row.localKey);
      const prevBase = savedBaselineRef.current.get(row.id);
      if (prevBase) {
        savedBaselineRef.current.delete(row.id);
        setEntriesServerImages((v) => Math.max(0, v - prevBase.qty));
        setEntriesServerAmount((v) =>
          Math.max(0, Number((v - prevBase.total).toFixed(2)))
        );
      }
      setEntriesTotalCount((v) => Math.max(0, v - 1));
      setRows((prev) => prev.filter((r) => r.localKey !== row.localKey));
      setConfirmDeleteKey(null);
      onDataChanged();
      void loadSheets();
      onNotify(bi('সারিটি মুছে ফেলা হয়েছে।', 'Row deleted.'));
    } catch (err) {
      if (isNetworkError(err)) {
        queueDeleteOffline();
        return;
      }
      setRows((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey ? { ...r, saving: false } : r
        )
      );
      onNotify(
        err instanceof ApiError
          ? err.message
          : bi('সারিটি মুছে ফেলা যায়নি।', 'Could not delete row.')
      );
    }
  }

  function handleExportCsv() {
    const headers = [
      'SL',
      'Date',
      'Work Description',
      'Work Type',
      'Image Item',
      'Image Qty',
      'Rate (BDT)',
      'Total (BDT)',
    ];
    const lines = [headers.join(',')];
    filteredRows.forEach((row, index) => {
      const { qty, rate, total } = parseRowNumbers(row);
      lines.push(
        [
          String(index + 1),
          escapeCsvCell(row.workDate),
          escapeCsvCell(row.description),
          escapeCsvCell(row.workType),
          escapeCsvCell(row.imageItem),
          String(qty),
          String(rate),
          String(total),
        ].join(',')
      );
    });
    const blob = new Blob(['\uFEFF' + lines.join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const empSlug = activeEmployee.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, '-');
    const sheetSlug = (activeSheet?.name || 'sheet')
      .toLowerCase()
      .replace(/[^a-z0-9\u0980-\u09FF]+/gi, '-');
    link.download = `work-sheet-${empSlug}-${sheetSlug}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-5">
      {/* ================================================================ */}
      {/* LEVEL 1: FOLDER / WORK SHEET LIST VIEW                           */}
      {/* ================================================================ */}
      {!activeSheetId ? (
        <>
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-1">
              {isAdmin && (
                <button
                  type="button"
                  onClick={onBackToStaff}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5B52E5] dark:text-[#60A5FA] hover:underline mb-1 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  {bi('কর্মচারী তালিকায় ফিরে যান', 'Back to Staff List')}
                </button>
              )}
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                {isAdmin
                  ? bi(
                      `${activeEmployee.name} — কাজের শিটসমূহ`,
                      `${activeEmployee.name} — Work Sheets`
                    )
                  : bi('আমার কাজের শিটসমূহ', 'My Work Sheets')}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span>{activeEmployee.phone}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{activeEmployee.email}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>
                  {bi('মোট শিট:', 'Total Sheets:')}{' '}
                  {formatCount(sheetsTotalCount || sheets.length)}
                </span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>
                  {bi('সর্বমোট:', 'Grand Total:')}{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                    {formatBdt(allSheetsTotals.amount)}
                  </strong>
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {isAdmin && staffList.length > 0 && (
                <select
                  aria-label={bi('কর্মচারী নির্বাচন করুন', 'Select employee')}
                  value={effectiveEmployeeId}
                  onChange={(e) => onSelectEmployeeId(e.target.value)}
                  className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                >
                  {staffList.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name} ({formatBdt(member.totalAmount)})
                    </option>
                  ))}
                  <option value={user.id}>{user.name} (Admin)</option>
                </select>
              )}

              <button
                type="button"
                onClick={() => {
                  setSheetModalError(null);
                  setNewSheetName('');
                  setShowCreateModal(true);
                }}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" />
                {bi('নতুন কাজের শিট তৈরি করুন', 'Create Work Sheet')}
              </button>
            </div>
          </div>

          {/* Period Filter Bar */}
          <DateFilterBar filter={filter} onChangeFilter={onChangeFilter} />

          {/* Sheet Search & Summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={sheetSearch}
                onChange={(e) => setSheetSearch(e.target.value)}
                placeholder={bi(
                  'শিটের নাম দিয়ে খুঁজুন...',
                  'Search sheets by name...'
                )}
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
              />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              {bi(
                'যেকোনো শিটে ক্লিক করে তার ভেতরে কাজের এন্ট্রি দিন বা হিসাব দেখুন',
                'Click any work sheet to open its grid and enter or review work rows'
              )}
            </p>
          </div>

          {/* Sheets Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B2E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 px-4 w-14 text-center border-r border-slate-200/80 dark:border-slate-800">
                      {bi('ক্রমিক', 'SL')}
                    </th>
                    <th className="py-3 px-4 min-w-[240px] border-r border-slate-200/80 dark:border-slate-800">
                      {bi('কাজের শিটের নাম', 'Work Sheet Name')}
                    </th>
                    <th className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      {bi('সর্বশেষ আপডেট', 'Last Updated')}
                    </th>
                    <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      {bi('মোট ইমেজ', 'Total Images')}
                    </th>
                    <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      {bi('শিটের মোট টাকা (৳)', 'Sheet Total (৳)')}
                    </th>
                    <th className="py-3 px-4 text-right">
                      {bi('অ্যাকশন', 'Actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800 text-sm">
                  {sheetsLoading ? (
                    [1, 2, 3].map((idx) => (
                      <tr key={idx}>
                        <td colSpan={6} className="p-4">
                          <div className="h-7 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : filteredSheets.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-14 px-6 text-center">
                        <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                          {sheetSearch
                            ? bi(
                                'এই নামে কোনো কাজের শিট পাওয়া যায়নি।',
                                'No work sheets matched your search.'
                              )
                            : bi(
                                'এখনও কোনো কাজের শিট তৈরি করা হয়নি।',
                                'No work sheets created yet.'
                              )}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                          {bi(
                            'মাস, ক্লায়েন্ট বা প্রজেক্ট অনুযায়ী আলাদা কাজের শিট তৈরি করে তার ভেতরে কাজের তালিকা এন্ট্রি দিন।',
                            'Create separate work sheets by month, client, or project to organize your entries.'
                          )}
                        </p>
                        {!sheetSearch && (
                          <button
                            type="button"
                            onClick={() => {
                              setSheetModalError(null);
                              setNewSheetName('');
                              setShowCreateModal(true);
                            }}
                            className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium transition-colors cursor-pointer"
                          >
                            <FolderPlus className="w-4 h-4" />
                            {bi(
                              'প্রথম কাজের শিট তৈরি করুন',
                              'Create First Work Sheet'
                            )}
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredSheets.map((sheet, idx) => (
                      <tr
                        key={sheet.id}
                        className={`transition-colors hover:bg-indigo-50/45 dark:hover:bg-slate-800/65 ${
                          idx % 2 === 1
                            ? 'bg-slate-100/75 dark:bg-[#192338]/80'
                            : 'bg-white dark:bg-[#131B2E]'
                        }`}
                      >
                        <td className="py-3.5 px-4 text-center font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums border-r border-slate-200/70 dark:border-slate-800">
                          {idx + 1}
                        </td>
                        <td className="py-3.5 px-4 border-r border-slate-200/70 dark:border-slate-800">
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSheetId(sheet.id);
                              setEntrySearch('');
                            }}
                            className="flex items-center gap-3 text-left group cursor-pointer"
                          >
                            <div className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-[#1E293B] text-[#5B52E5] dark:text-[#60A5FA] flex items-center justify-center shrink-0">
                              <FolderOpen className="w-4 h-4" />
                            </div>
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 dark:text-slate-100 group-hover:text-[#5B52E5] dark:group-hover:text-[#60A5FA] transition-colors truncate">
                                {sheet.name}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                {formatCount(sheet.entryCount)}{' '}
                                {bi('সারি', 'rows')} · {bi('তৈরি:', 'Created:')}{' '}
                                {formatDisplayDate(sheet.createdAt)}
                              </p>
                            </div>
                          </button>
                        </td>
                        <td className="py-3.5 px-4 text-xs font-mono text-slate-600 dark:text-slate-400 border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                          {formatDisplayDate(sheet.lastWorkDate)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-sm text-slate-700 dark:text-slate-300 tabular-nums border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                          {formatCount(sheet.totalImages)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-sm font-semibold text-slate-950 dark:text-white tabular-nums border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                          {formatBdt(sheet.totalAmount)}
                        </td>
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            {isAdmin ? (
                              <select
                                aria-label={bi(
                                  'পেমেন্ট স্ট্যাটাস নির্বাচন করুন',
                                  'Select payment status'
                                )}
                                value={sheet.paymentStatus}
                                disabled={updatingPaymentId === sheet.id}
                                onChange={(e) =>
                                  handlePaymentStatusChange(
                                    sheet,
                                    e.target.value === 'paid' ? 'paid' : 'unpaid'
                                  )
                                }
                                className={`h-8 px-2.5 pr-7 rounded-lg border text-xs font-semibold transition-colors cursor-pointer focus:outline-none focus:ring-2 disabled:opacity-60 ${
                                  sheet.paymentStatus === 'paid'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700/70 text-emerald-700 dark:text-emerald-300 focus:ring-emerald-500/20'
                                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 focus:ring-amber-500/20'
                                }`}
                              >
                                <option
                                  value="unpaid"
                                  className="bg-white dark:bg-[#131B2E] text-slate-900 dark:text-slate-100"
                                >
                                  {bi('আনপেইড', 'Unpaid')}
                                </option>
                                <option
                                  value="paid"
                                  className="bg-white dark:bg-[#131B2E] text-slate-900 dark:text-slate-100"
                                >
                                  {bi('পেইড', 'Paid')}
                                </option>
                              </select>
                            ) : (
                              <span
                                title={bi(
                                  'শুধুমাত্র অ্যাডমিন স্ট্যাটাস পরিবর্তন করতে পারবেন',
                                  'Only admin can change payment status'
                                )}
                                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-semibold select-none ${
                                  sheet.paymentStatus === 'paid'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-300'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    sheet.paymentStatus === 'paid'
                                      ? 'bg-emerald-500'
                                      : 'bg-amber-500'
                                  }`}
                                />
                                {sheet.paymentStatus === 'paid'
                                  ? bi('পেইড', 'Paid')
                                  : bi('আনপেইড', 'Unpaid')}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSheetId(sheet.id);
                                setEntrySearch('');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EEF2FF] dark:bg-[#1E293B] text-[#4338CA] dark:text-[#60A5FA] hover:bg-[#E0E7FF] dark:hover:bg-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Table2 className="w-3.5 h-3.5" />
                              {bi('শিট খুলুন', 'Open Sheet')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenameTarget(sheet);
                                setRenameValue(sheet.name);
                                setSheetModalError(null);
                              }}
                              title={bi('শিটের নাম পরিবর্তন', 'Rename Sheet')}
                              aria-label={bi('শিটের নাম পরিবর্তন', 'Rename sheet')}
                              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteSheetTarget(sheet)}
                              title={bi('শিট মুছুন', 'Delete Sheet')}
                              aria-label={bi('শিট মুছুন', 'Delete sheet')}
                              className="p-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                {filteredSheets.length > 0 && (
                  <tfoot>
                    <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-t-2 border-slate-200 dark:border-slate-800 font-semibold text-sm text-slate-900 dark:text-white">
                      <td
                        colSpan={3}
                        className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 text-right"
                      >
                        {bi('সব শিটের সর্বমোট', 'Combined Total')}
                      </td>
                      <td className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 text-right font-mono tabular-nums">
                        {formatCount(allSheetsTotals.images)}
                      </td>
                      <td className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 text-right font-mono tabular-nums text-[#4338CA] dark:text-[#60A5FA]">
                        {formatBdt(allSheetsTotals.amount)}
                      </td>
                      <td className="py-3 px-4 text-right text-xs text-slate-500 dark:text-slate-400">
                        {filteredSheets.length} {bi('শিট', 'sheets')}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {sheetsHasMore && (
              <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0F172A]/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-600 dark:text-slate-400">
                  {bi(
                    `দেখানো হচ্ছে ${formatCount(sheets.length)} / ${formatCount(sheetsTotalCount)} টি শিট`,
                    `Showing ${formatCount(sheets.length)} of ${formatCount(sheetsTotalCount)} sheets`
                  )}
                </span>
                <button
                  type="button"
                  disabled={loadingMoreSheets}
                  onClick={() =>
                    void loadSheets({ offset: sheets.length, append: true })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-semibold text-[#5B52E5] dark:text-[#60A5FA] transition-colors cursor-pointer disabled:opacity-60"
                >
                  {loadingMoreSheets && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  {bi('আরও শিট লোড করুন', 'Load More Sheets')}
                </button>
              </div>
            )}
          </div>
        </>
      ) : (
        /* ================================================================ */
        /* LEVEL 2: ACTIVE SHEET SPREADSHEET WORK GRID                      */
        /* ================================================================ */
        <>
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium mb-1">
                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={onBackToStaff}
                      className="text-slate-500 dark:text-slate-400 hover:text-[#5B52E5] dark:hover:text-[#60A5FA] transition-colors cursor-pointer"
                    >
                      {bi('কর্মচারী তালিকা', 'Staff List')}
                    </button>
                    <span
                      className="text-slate-300 dark:text-slate-600"
                      aria-hidden="true"
                    >
                      /
                    </span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setActiveSheetId(null)}
                  className="inline-flex items-center gap-1.5 text-[#5B52E5] dark:text-[#60A5FA] hover:underline cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  {bi('সব কাজের শিটে ফিরুন', 'Back to All Sheets')}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {activeSheet?.name || bi('কাজের শিট', 'Work Sheet')}
                </h1>
                {activeSheet && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRenameTarget(activeSheet);
                        setRenameValue(activeSheet.name);
                        setSheetModalError(null);
                      }}
                      title={bi('শিটের নাম পরিবর্তন করুন', 'Rename Sheet')}
                      aria-label={bi('শিটের নাম পরিবর্তন করুন', 'Rename sheet')}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    {isAdmin ? (
                      <select
                        aria-label={bi(
                          'পেমেন্ট স্ট্যাটাস নির্বাচন করুন',
                          'Select payment status'
                        )}
                        value={activeSheet.paymentStatus}
                        disabled={updatingPaymentId === activeSheet.id}
                        onChange={(e) =>
                          handlePaymentStatusChange(
                            activeSheet,
                            e.target.value === 'paid' ? 'paid' : 'unpaid'
                          )
                        }
                        className={`h-8 px-2.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer focus:outline-none focus:ring-2 disabled:opacity-60 ${
                          activeSheet.paymentStatus === 'paid'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-300 dark:border-emerald-700/70 text-emerald-700 dark:text-emerald-300 focus:ring-emerald-500/20'
                            : 'bg-amber-50 dark:bg-amber-950/50 border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 focus:ring-amber-500/20'
                        }`}
                      >
                        <option
                          value="unpaid"
                          className="bg-white dark:bg-[#131B2E] text-slate-900 dark:text-slate-100"
                        >
                          {bi('আনপেইড', 'Unpaid')}
                        </option>
                        <option
                          value="paid"
                          className="bg-white dark:bg-[#131B2E] text-slate-900 dark:text-slate-100"
                        >
                          {bi('পেইড', 'Paid')}
                        </option>
                      </select>
                    ) : (
                      <span
                        title={bi(
                          'শুধুমাত্র অ্যাডমিন স্ট্যাটাস পরিবর্তন করতে পারবেন',
                          'Only admin can change payment status'
                        )}
                        className={`inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg border text-xs font-semibold select-none ${
                          activeSheet.paymentStatus === 'paid'
                            ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            activeSheet.paymentStatus === 'paid'
                              ? 'bg-emerald-500'
                              : 'bg-amber-500'
                          }`}
                        />
                        {activeSheet.paymentStatus === 'paid'
                          ? bi('পেইড', 'Paid')
                          : bi('আনপেইড', 'Unpaid')}
                      </span>
                    )}
                  </>
                )}
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span>{activeEmployee.name}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{activeEmployee.phone}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>
                  {bi('এই শিটের মোট:', 'Sheet Total:')}{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                    {formatBdt(sheetTotals.amount)}
                  </strong>
                </span>
              </p>
            </div>

            {/* Right Controls */}
            <div className="flex flex-wrap items-center gap-2.5">
              {sheets.length > 1 && (
                <select
                  aria-label={bi('কাজের শিট পরিবর্তন করুন', 'Switch work sheet')}
                  value={activeSheetId}
                  onChange={(e) => {
                    setActiveSheetId(e.target.value);
                    setEntrySearch('');
                  }}
                  className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-800 dark:text-slate-100 max-w-[220px] truncate focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                >
                  {sheets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({formatBdt(s.totalAmount)})
                    </option>
                  ))}
                </select>
              )}

              {pendingSyncCount > 0 && isOnline && onSyncPending && (
                <button
                  type="button"
                  onClick={() => void onSyncPending()}
                  disabled={syncingOffline}
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {syncingOffline ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CloudUpload className="w-4 h-4" />
                  )}
                  {bi(
                    `সিঙ্ক করুন (${pendingSyncCount})`,
                    `Sync (${pendingSyncCount})`
                  )}
                </button>
              )}

              {dirtyCount > 0 && (
                <button
                  type="button"
                  onClick={handleSaveAllDirty}
                  disabled={savingAll}
                  className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {savingAll ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  {bi(`সব সেভ করুন (${dirtyCount})`, `Save All (${dirtyCount})`)}
                </button>
              )}

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredRows.length === 0}
                className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] hover:bg-slate-50 dark:hover:bg-slate-800 text-sm font-medium text-slate-700 dark:text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-4 h-4" />
                CSV
              </button>

              <button
                type="button"
                onClick={handleAddRow}
                className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {bi('নতুন সারি', 'New Row')}
              </button>
            </div>
          </div>

          {/* Period Filter Bar */}
          <DateFilterBar filter={filter} onChangeFilter={onChangeFilter} />

          {/* Spreadsheet Search Input */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={entrySearch}
                onChange={(e) => setEntrySearch(e.target.value)}
                placeholder={bi(
                  'কাজের বিবরণ, কাজের টাইপ, ইমেজ আইটেম বা তারিখ খুঁজুন...',
                  'Search description, work type, image item, or date...'
                )}
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
              />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              {bi(
                'সেলের ভেতরে লিখে Enter চাপুন অথবা ডানপাশের সেভ বাটনে ক্লিক করুন',
                'Type inside cells and press Enter or click Save on the right'
              )}
            </p>
          </div>

          {/* Full-Bordered Spreadsheet Grid */}
          <div className="rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white dark:bg-[#131B2E] overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-b border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <th className="py-2.5 px-3 w-14 text-center border-r border-slate-200 dark:border-slate-700">
                      {bi('ক্রমিক', 'SL')}
                    </th>
                    <th className="py-2.5 px-3 w-44 border-r border-slate-200 dark:border-slate-700">
                      {bi('তারিখ', 'Date')}
                    </th>
                    <th className="py-2.5 px-3 min-w-[240px] border-r border-slate-200 dark:border-slate-700">
                      {bi('কোথায় কাজ / কাজের বিবরণ', 'Work Description')}
                    </th>
                    <th className="py-2.5 px-3 min-w-[170px] border-r border-slate-200 dark:border-slate-700">
                      {bi('কাজের টাইপ', 'Work Type')}
                    </th>
                    <th className="py-2.5 px-3 min-w-[170px] border-r border-slate-200 dark:border-slate-700">
                      {bi('ইমেজ আইটেম', 'Image Item')}
                    </th>
                    <th className="py-2.5 px-3 w-32 text-right border-r border-slate-200 dark:border-slate-700">
                      {bi('ইমেজ সংখ্যা', 'Image Qty')}
                    </th>
                    <th className="py-2.5 px-3 w-32 text-right border-r border-slate-200 dark:border-slate-700">
                      {bi('কত করে (৳)', 'Rate (৳)')}
                    </th>
                    <th className="py-2.5 px-3 w-36 text-right border-r border-slate-200 dark:border-slate-700">
                      {bi('টোটাল (৳)', 'Total (৳)')}
                    </th>
                    <th className="py-2.5 px-3 w-32 text-center">
                      {bi('অ্যাকশন', 'Actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700/80 text-sm">
                  {entriesLoading ? (
                    [1, 2, 3, 4].map((idx) => (
                      <tr key={idx}>
                        <td colSpan={9} className="p-3">
                          <div className="h-6 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 px-6 text-center">
                        <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                          {entrySearch
                            ? bi(
                                'এই সার্চে কোনো কাজের রেকর্ড পাওয়া যায়নি।',
                                'No work records matched your search.'
                              )
                            : bi(
                                'এই শিটে এখনও কোনো কাজের সারি যোগ করা হয়নি।',
                                'No work rows added to this sheet yet.'
                              )}
                        </p>
                        {!entrySearch && (
                          <button
                            type="button"
                            onClick={handleAddRow}
                            className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#5B52E5] text-white text-xs font-medium hover:bg-[#4B42D1] transition-colors cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            {bi(
                              'প্রথম কাজের সারি যোগ করুন',
                              'Add First Work Row'
                            )}
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row, index) => {
                      const { total } = parseRowNumbers(row);
                      const isConfirmingDelete =
                        confirmDeleteKey === row.localKey;
                      const isEvenRow = index % 2 === 1;

                      return (
                        <tr
                          key={row.localKey}
                          className={`group transition-colors ${
                            row.dirty
                              ? isEvenRow
                                ? 'bg-indigo-100/70 dark:bg-indigo-950/60'
                                : 'bg-indigo-50/35 dark:bg-indigo-950/25'
                              : isEvenRow
                                ? 'bg-slate-100/80 dark:bg-[#192338]/80 hover:bg-indigo-50/40 dark:hover:bg-slate-800/65'
                                : 'bg-white dark:bg-[#131B2E] hover:bg-indigo-50/40 dark:hover:bg-slate-800/65'
                          }`}
                        >
                          <td
                            className={`py-0 px-2 h-11 text-center font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums border-r border-slate-200 dark:border-slate-700 select-none ${
                              isEvenRow
                                ? 'bg-slate-200/55 dark:bg-[#1E293B]/80'
                                : 'bg-slate-50/70 dark:bg-[#0F172A]/60'
                            }`}
                          >
                            {index + 1}
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              type="date"
                              value={row.workDate}
                              onChange={(e) =>
                                updateField(
                                  row.localKey,
                                  'workDate',
                                  e.target.value
                                )
                              }
                              className="w-full h-full px-2.5 bg-transparent text-xs font-mono text-slate-700 dark:text-slate-200 dark:[color-scheme:dark] focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              ref={(el) => {
                                if (el) {
                                  descInputsRef.current.set(row.localKey, el);
                                } else {
                                  descInputsRef.current.delete(row.localKey);
                                }
                              }}
                              type="text"
                              value={row.description}
                              onChange={(e) =>
                                updateField(
                                  row.localKey,
                                  'description',
                                  e.target.value
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void saveRow(row);
                                }
                              }}
                              placeholder={bi(
                                'যেমন: ব্রাইডাল ফটো এডিটিং — ক্লায়েন্ট এ',
                                'e.g. Bridal Photo Editing — Client A'
                              )}
                              className="w-full h-full px-3 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              type="text"
                              value={row.workType}
                              onChange={(e) =>
                                updateField(
                                  row.localKey,
                                  'workType',
                                  e.target.value
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void saveRow(row);
                                }
                              }}
                              placeholder={bi(
                                'যেমন: রিটাচ / কালার কারেকশন',
                                'e.g. Retouch / Color Correction'
                              )}
                              className="w-full h-full px-3 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              type="text"
                              value={row.imageItem}
                              onChange={(e) =>
                                updateField(
                                  row.localKey,
                                  'imageItem',
                                  e.target.value
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void saveRow(row);
                                }
                              }}
                              placeholder={bi(
                                'যেমন: পোর্ট্রেট / ক্লিপ-পাথ',
                                'e.g. Portrait / Clipping Path'
                              )}
                              className="w-full h-full px-3 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              type="number"
                              min={0}
                              step={1}
                              value={row.imageQty}
                              onChange={(e) =>
                                updateField(
                                  row.localKey,
                                  'imageQty',
                                  e.target.value
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void saveRow(row);
                                }
                              }}
                              placeholder="0"
                              className="w-full h-full px-3 bg-transparent text-right text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td className="p-0 h-11 border-r border-slate-200 dark:border-slate-700">
                            <input
                              type="number"
                              min={0}
                              step="0.5"
                              value={row.rate}
                              onChange={(e) =>
                                updateField(row.localKey, 'rate', e.target.value)
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void saveRow(row);
                                }
                              }}
                              placeholder="0"
                              className="w-full h-full px-3 bg-transparent text-right text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:bg-white dark:focus:bg-[#0F172A] focus:ring-2 focus:ring-inset focus:ring-[#5B52E5]"
                            />
                          </td>

                          <td
                            className={`py-0 px-3 h-11 text-right font-mono text-sm font-semibold tabular-nums text-slate-950 dark:text-white border-r border-slate-200 dark:border-slate-700 whitespace-nowrap ${
                              isEvenRow
                                ? 'bg-slate-200/45 dark:bg-[#1E293B]/65'
                                : 'bg-slate-50/60 dark:bg-[#0F172A]/50'
                            }`}
                          >
                            {formatBdt(total)}
                          </td>

                          <td className="py-0 px-2 h-11 text-center whitespace-nowrap">
                            {isConfirmingDelete ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteRow(row)}
                                  disabled={row.saving}
                                  className="px-2 py-1 rounded bg-red-600 text-white text-[11px] font-medium hover:bg-red-700 cursor-pointer"
                                >
                                  {bi('মুছুন', 'Delete')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(null)}
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                                >
                                  {bi('না', 'No')}
                                </button>
                              </div>
                            ) : (
                              <div className="inline-flex items-center justify-center gap-1.5">
                                {row.saving ? (
                                  <Loader2 className="w-4 h-4 text-[#5B52E5] animate-spin" />
                                ) : row.dirty ? (
                                  <button
                                    type="button"
                                    onClick={() => void saveRow(row)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium transition-colors cursor-pointer"
                                  >
                                    <Save className="w-3 h-3" />
                                    {bi('সেভ', 'Save')}
                                  </button>
                                ) : row.pendingOffline ? (
                                  <span
                                    title={bi(
                                      'অফলাইনে সেভ হয়েছে — নেট ফিরলে অটো সিঙ্ক হবে',
                                      'Saved offline — will auto-sync when online'
                                    )}
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800/70 rounded px-1.5 py-0.5"
                                  >
                                    <CloudOff className="w-3 h-3 shrink-0" />
                                    {bi('অফলাইন', 'Offline')}
                                  </span>
                                ) : row.savedFlash ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 px-1.5">
                                    <Check className="w-3.5 h-3.5" />
                                    {bi('সেভড', 'Saved')}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-400 dark:text-slate-500 px-1">
                                    {bi('সেভড', 'Saved')}
                                  </span>
                                )}

                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmDeleteKey(row.localKey)
                                  }
                                  title={bi('সারি মুছুন', 'Delete Row')}
                                  aria-label={bi('সারি মুছুন', 'Delete row')}
                                  className="p-1.5 rounded-md bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>

                {filteredRows.length > 0 && (
                  <tfoot>
                    <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-t-2 border-slate-300 dark:border-slate-700 font-semibold text-sm text-slate-900 dark:text-white">
                      <td
                        colSpan={5}
                        className="py-3 px-4 border-r border-slate-200 dark:border-slate-700 text-right"
                      >
                        {bi('শিটের মোট', 'Sheet Total')}
                      </td>
                      <td className="py-3 px-3 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums">
                        {formatCount(sheetTotals.images)}
                      </td>
                      <td className="py-3 px-3 border-r border-slate-200 dark:border-slate-700 text-right text-xs text-slate-400 dark:text-slate-500">
                        —
                      </td>
                      <td className="py-3 px-3 border-r border-slate-200 dark:border-slate-700 text-right font-mono tabular-nums text-[#4338CA] dark:text-[#60A5FA]">
                        {formatBdt(sheetTotals.amount)}
                      </td>
                      <td className="py-3 px-3 text-center text-xs text-slate-500 dark:text-slate-400">
                        {formatCount(
                          Math.max(entriesTotalCount, filteredRows.length)
                        )}{' '}
                        {bi('সারি', 'rows')}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Bottom "+ Add Row" & Pagination Bar */}
            <div className="border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] px-3 py-2 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleAddRow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5B52E5] dark:text-[#60A5FA] hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {bi('নতুন সারি যোগ করুন', 'Add New Row')}
              </button>

              {entriesHasMore && (
                <div className="flex items-center gap-3">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {bi(
                      `দেখানো হচ্ছে ${formatCount(loadedSavedCount)} / ${formatCount(entriesTotalCount)} সারি`,
                      `Showing ${formatCount(loadedSavedCount)} of ${formatCount(entriesTotalCount)} rows`
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={loadingMoreEntries}
                    onClick={() =>
                      void loadEntriesPage({
                        offset: loadedSavedCount,
                        append: true,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0F172A] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-[#5B52E5] dark:text-[#60A5FA] transition-colors cursor-pointer disabled:opacity-60"
                  >
                    {loadingMoreEntries && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    )}
                    {bi('আরও সারি লোড করুন', 'Load More Rows')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* ================================================================ */}
      {/* CREATE WORK SHEET MODAL                                          */}
      {/* ================================================================ */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-sheet-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2
                  id="create-sheet-title"
                  className="text-base font-bold text-slate-900 dark:text-white"
                >
                  {bi('নতুন কাজের শিট তৈরি করুন', 'Create New Work Sheet')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {bi(
                    'মাস, প্রজেক্ট বা ক্লায়েন্টের নামে নতুন শিট বানিয়ে তার ভেতরে কাজের এন্ট্রি দিন।',
                    'Name a new sheet by month, project, or client and log entries inside it.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {sheetModalError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{sheetModalError}</span>
              </div>
            )}

            <form onSubmit={handleCreateSheet} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('কাজের শিটের নাম', 'Work Sheet Name')}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={120}
                  value={newSheetName}
                  onChange={(e) => setNewSheetName(e.target.value)}
                  placeholder={bi(
                    'যেমন: নভেম্বর ২০২৬ অথবা ব্রাইডাল প্রজেক্ট-০১',
                    'e.g. November 2026 or Bridal Project-01'
                  )}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {bi('বাতিল', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={creatingSheet}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {creatingSheet && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  {bi('তৈরি করুন ও খুলুন', 'Create & Open')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* RENAME WORK SHEET MODAL                                          */}
      {/* ================================================================ */}
      {renameTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                {bi('কাজের শিটের নাম পরিবর্তন', 'Rename Work Sheet')}
              </h2>
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {sheetModalError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {sheetModalError}
              </div>
            )}

            <form onSubmit={handleRenameSheet} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('নতুন নাম', 'New Name')}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={120}
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenameTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {bi('বাতিল', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={renamingSheet}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {renamingSheet && (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  )}
                  {bi('নাম সংরক্ষণ করুন', 'Save Name')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* DELETE WORK SHEET CONFIRMATION MODAL                             */}
      {/* ================================================================ */}
      {deleteSheetTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {bi('কাজের শিটটি মুছে ফেলতে চান?', 'Delete Work Sheet?')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {bi(
                `${deleteSheetTarget.name} শিটটি মুছে ফেললে এর ভেতরে থাকা সব কাজের সারি (${formatCount(deleteSheetTarget.entryCount)}টি, মোট ${formatBdt(deleteSheetTarget.totalAmount)}) স্থায়ীভাবে মুছে যাবে।`,
                `Deleting "${deleteSheetTarget.name}" will permanently remove all ${formatCount(deleteSheetTarget.entryCount)} rows (total ${formatBdt(deleteSheetTarget.totalAmount)}).`
              )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteSheetTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {bi('বাতিল', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={deletingSheet}
                onClick={handleDeleteSheet}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {deletingSheet && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                {bi('মুছে ফেলুন', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
