import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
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
import type {
  AuthUser,
  StaffSummary,
  WorkEntry,
  WorkSheetSummary,
} from '../types.ts';

interface GridRow {
  localKey: string;
  id: string | null;
  description: string;
  imageItem: string;
  imageQty: string;
  rate: string;
  workDate: string;
  dirty: boolean;
  saving: boolean;
  savedFlash: boolean;
}

interface WorkGridViewProps {
  token: string;
  user: AuthUser;
  staffList: StaffSummary[];
  selectedEmployeeId: string | null;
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
    imageItem: entry.imageItem || '',
    imageQty: String(entry.imageQty),
    rate: String(entry.rate),
    workDate: entry.workDate || getTodayIsoDate(),
    dirty: false,
    saving: false,
    savedFlash: false,
  };
}

function parseRowNumbers(row: GridRow): { qty: number; rate: number; total: number } {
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

export function WorkGridView({
  token,
  user,
  staffList,
  selectedEmployeeId,
  onSelectEmployeeId,
  onBackToStaff,
  onDataChanged,
  onNotify,
}: WorkGridViewProps) {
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
  const [sheetsLoading, setSheetsLoading] = useState(true);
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

  // --- Level 2: Entries Grid state ---
  const [rows, setRows] = useState<GridRow[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const [entrySearch, setEntrySearch] = useState('');
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const focusNextKeyRef = useRef<string | null>(null);
  const descInputsRef = useRef<Map<string, HTMLInputElement>>(new Map());

  const loadSheets = useCallback(async () => {
    setSheetsLoading(true);
    try {
      const res = await api.getWorkSheets(
        token,
        isAdmin ? effectiveEmployeeId : undefined
      );
      setSheets(res.sheets);
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : 'কাজের শিটগুলো লোড করতে সমস্যা হয়েছে।'
      );
    } finally {
      setSheetsLoading(false);
    }
  }, [token, isAdmin, effectiveEmployeeId, onNotify]);

  // Reset active sheet whenever switching employees
  useEffect(() => {
    setActiveSheetId(null);
    setSheetSearch('');
    setEntrySearch('');
    void loadSheets();
  }, [effectiveEmployeeId, loadSheets]);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === activeSheetId) ?? null,
    [sheets, activeSheetId]
  );

  // Load entries when a sheet is opened
  useEffect(() => {
    if (!activeSheetId) {
      setRows([]);
      return;
    }
    let active = true;
    async function loadEntries() {
      setEntriesLoading(true);
      try {
        const res = await api.getWorkEntries(token, {
          employeeId: isAdmin ? effectiveEmployeeId : undefined,
          sheetId: activeSheetId!,
        });
        if (!active) return;
        setRows(res.entries.map(toGridRow));
      } catch (err) {
        if (!active) return;
        onNotify(
          err instanceof ApiError
            ? err.message
            : 'শিটের কাজের তালিকা লোড করা যায়নি।'
        );
      } finally {
        if (active) setEntriesLoading(false);
      }
    }
    void loadEntries();
    return () => {
      active = false;
    };
  }, [token, isAdmin, effectiveEmployeeId, activeSheetId, onNotify]);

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
  const filteredSheets = useMemo(() => {
    const q = sheetSearch.trim().toLowerCase();
    if (!q) return sheets;
    return sheets.filter((s) => s.name.toLowerCase().includes(q));
  }, [sheets, sheetSearch]);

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

  // --- Grid computed ---
  const filteredRows = useMemo(() => {
    const q = entrySearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.description.toLowerCase().includes(q) ||
        r.imageItem.toLowerCase().includes(q) ||
        r.workDate.toLowerCase().includes(q)
    );
  }, [rows, entrySearch]);

  const sheetTotals = useMemo(() => {
    return filteredRows.reduce(
      (acc, r) => {
        const { qty, total } = parseRowNumbers(r);
        acc.images += qty;
        acc.amount += total;
        return acc;
      },
      { images: 0, amount: 0 }
    );
  }, [filteredRows]);

  const dirtyCount = useMemo(() => rows.filter((r) => r.dirty).length, [rows]);

  // --- Sheet Handlers ---
  async function handleCreateSheet(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newSheetName.trim();
    if (!trimmed) {
      setSheetModalError('কাজের শিটের একটি নাম লিখুন।');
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
      setNewSheetName('');
      setShowCreateModal(false);
      setActiveSheetId(res.sheet.id);
      setEntrySearch('');
      onDataChanged();
      onNotify(`"${res.sheet.name}" কাজের শিট তৈরি হয়েছে।`);
    } catch (err) {
      setSheetModalError(
        err instanceof ApiError ? err.message : 'কাজের শিট তৈরি করা যায়নি।'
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
      setSheetModalError('শিটের নতুন নাম লিখুন।');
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
      onNotify('কাজের শিটের নাম আপডেট করা হয়েছে।');
    } catch (err) {
      setSheetModalError(
        err instanceof ApiError ? err.message : 'শিটের নাম পরিবর্তন করা যায়নি।'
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
      if (activeSheetId === removedId) {
        setActiveSheetId(null);
      }
      setDeleteSheetTarget(null);
      onDataChanged();
      onNotify(`"${removedName}" শিটটি মুছে ফেলা হয়েছে।`);
    } catch (err) {
      onNotify(
        err instanceof ApiError ? err.message : 'শিটটি মুছে ফেলা যায়নি।'
      );
    } finally {
      setDeletingSheet(false);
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
    field: 'description' | 'imageItem' | 'imageQty' | 'rate' | 'workDate',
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

  async function saveRow(row: GridRow): Promise<boolean> {
    if (!activeSheetId) return false;
    const { qty, rate } = parseRowNumbers(row);
    const trimmedDesc = row.description.trim();
    const trimmedItem = row.imageItem.trim();
    if (!trimmedDesc) {
      onNotify('সেভ করার আগে কাজের বিবরণ (কোথায় কাজ) লিখুন।');
      return false;
    }

    setRows((prev) =>
      prev.map((r) => (r.localKey === row.localKey ? { ...r, saving: true } : r))
    );

    try {
      if (row.id) {
        const res = await api.updateWorkEntry(token, row.id, {
          description: trimmedDesc,
          imageItem: trimmedItem,
          imageQty: qty,
          rate,
          workDate: row.workDate || getTodayIsoDate(),
        });
        setRows((prev) =>
          prev.map((r) =>
            r.localKey === row.localKey
              ? {
                  ...toGridRow(res.entry),
                  localKey: row.localKey,
                  savedFlash: true,
                }
              : r
          )
        );
      } else {
        const res = await api.createWorkEntry(token, {
          sheetId: activeSheetId,
          description: trimmedDesc,
          imageItem: trimmedItem,
          imageQty: qty,
          rate,
          workDate: row.workDate || getTodayIsoDate(),
        });
        setRows((prev) =>
          prev.map((r) =>
            r.localKey === row.localKey
              ? {
                  ...toGridRow(res.entry),
                  savedFlash: true,
                }
              : r
          )
        );
      }

      onDataChanged();
      void loadSheets();
      setTimeout(() => {
        setRows((prev) =>
          prev.map((r) => (r.savedFlash ? { ...r, savedFlash: false } : r))
        );
      }, 1800);
      return true;
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey ? { ...r, saving: false } : r
        )
      );
      onNotify(
        err instanceof ApiError ? err.message : 'সারিটি সেভ করা যায়নি।'
      );
      return false;
    }
  }

  async function handleSaveAllDirty() {
    const targets = rows.filter((r) => r.dirty);
    if (targets.length === 0) return;
    setSavingAll(true);
    let saved = 0;
    for (const row of targets) {
      const ok = await saveRow(row);
      if (ok) saved += 1;
    }
    setSavingAll(false);
    if (saved > 0) {
      onNotify(`${saved}টি সারি সফলভাবে সংরক্ষণ করা হয়েছে।`);
    }
  }

  async function handleDeleteRow(row: GridRow) {
    if (!row.id) {
      setRows((prev) => prev.filter((r) => r.localKey !== row.localKey));
      setConfirmDeleteKey(null);
      return;
    }

    setRows((prev) =>
      prev.map((r) => (r.localKey === row.localKey ? { ...r, saving: true } : r))
    );
    try {
      await api.deleteWorkEntry(token, row.id);
      setRows((prev) => prev.filter((r) => r.localKey !== row.localKey));
      setConfirmDeleteKey(null);
      onDataChanged();
      void loadSheets();
      onNotify('সারিটি মুছে ফেলা হয়েছে।');
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.localKey === row.localKey ? { ...r, saving: false } : r
        )
      );
      onNotify(
        err instanceof ApiError ? err.message : 'সারিটি মুছে ফেলা যায়নি।'
      );
    }
  }

  function handleExportCsv() {
    const headers = [
      'SL',
      'Date',
      'Work Description',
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
                  কর্মচারী তালিকায় ফিরে যান
                </button>
              )}
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                {isAdmin
                  ? `${activeEmployee.name} — কাজের শিটসমূহ`
                  : 'আমার কাজের শিটসমূহ (Work Sheets)'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span>{activeEmployee.phone}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{activeEmployee.email}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>মোট শিট: {formatCount(sheets.length)}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>
                  সর্বমোট:{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-white">
                    {formatBdt(allSheetsTotals.amount)}
                  </strong>
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {isAdmin && staffList.length > 0 && (
                <select
                  aria-label="কর্মচারী নির্বাচন করুন"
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
                নতুন কাজের শিট তৈরি করুন
              </button>
            </div>
          </div>

          {/* Sheet Search & Summary */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={sheetSearch}
                onChange={(e) => setSheetSearch(e.target.value)}
                placeholder="শিটের নাম দিয়ে খুঁজুন..."
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
              />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              যেকোনো শিটে ক্লিক করে তার ভেতরে কাজের এন্ট্রি দিন বা হিসাব দেখুন
            </p>
          </div>

          {/* Sheets Table */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B2E] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <th className="py-3 px-4 w-14 text-center border-r border-slate-200/80 dark:border-slate-800">
                      ক্রমিক
                    </th>
                    <th className="py-3 px-4 min-w-[240px] border-r border-slate-200/80 dark:border-slate-800">
                      কাজের শিটের নাম (Work Sheet)
                    </th>
                    <th className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      সর্বশেষ আপডেট
                    </th>
                    <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      মোট ইমেজ
                    </th>
                    <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800 whitespace-nowrap">
                      শিটের মোট টাকা (Total ৳)
                    </th>
                    <th className="py-3 px-4 text-right">অ্যাকশন</th>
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
                            ? 'এই নামে কোনো কাজের শিট পাওয়া যায়নি।'
                            : 'এখনও কোনো কাজের শিট তৈরি করা হয়নি।'}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
                          মাস, ক্লায়েন্ট বা প্রজেক্ট অনুযায়ী আলাদা কাজের শিট তৈরি করে
                          তার ভেতরে কাজের তালিকা এন্ট্রি দিন।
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
                            প্রথম কাজের শিট তৈরি করুন
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredSheets.map((sheet, idx) => (
                      <tr
                        key={sheet.id}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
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
                                {formatCount(sheet.entryCount)} সারি · তৈরি:{' '}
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
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setActiveSheetId(sheet.id);
                                setEntrySearch('');
                              }}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EEF2FF] dark:bg-[#1E293B] text-[#4338CA] dark:text-[#60A5FA] hover:bg-[#E0E7FF] dark:hover:bg-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              <Table2 className="w-3.5 h-3.5" />
                              শিট খুলুন
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRenameTarget(sheet);
                                setRenameValue(sheet.name);
                                setSheetModalError(null);
                              }}
                              title="শিটের নাম পরিবর্তন"
                              aria-label="শিটের নাম পরিবর্তন"
                              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteSheetTarget(sheet)}
                              title="শিট মুছুন"
                              aria-label="শিট মুছুন"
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
                        সব শিটের সর্বমোট (Combined Total)
                      </td>
                      <td className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 text-right font-mono tabular-nums">
                        {formatCount(allSheetsTotals.images)}
                      </td>
                      <td className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800 text-right font-mono tabular-nums text-[#4338CA] dark:text-[#60A5FA]">
                        {formatBdt(allSheetsTotals.amount)}
                      </td>
                      <td className="py-3 px-4 text-right text-xs text-slate-500 dark:text-slate-400">
                        {filteredSheets.length} শিট
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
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
                      কর্মচারী তালিকা
                    </button>
                    <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">/</span>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setActiveSheetId(null)}
                  className="inline-flex items-center gap-1.5 text-[#5B52E5] dark:text-[#60A5FA] hover:underline cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  সব কাজের শিটে ফিরুন
                </button>
              </div>

              <div className="flex items-center gap-2.5">
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {activeSheet?.name || 'কাজের শিট'}
                </h1>
                {activeSheet && (
                  <button
                    type="button"
                    onClick={() => {
                      setRenameTarget(activeSheet);
                      setRenameValue(activeSheet.name);
                      setSheetModalError(null);
                    }}
                    title="শিটের নাম পরিবর্তন করুন"
                    aria-label="শিটের নাম পরিবর্তন করুন"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    <Pencil className="w-4 h-4" />
                  </button>
                )}
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400">
                <span>{activeEmployee.name}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{activeEmployee.phone}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>
                  এই শিটের মোট:{' '}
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
                  aria-label="কাজের শিট পরিবর্তন করুন"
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
                  সব সেভ করুন ({dirtyCount})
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
                নতুন সারি
              </button>
            </div>
          </div>

          {/* Spreadsheet Search Input */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="relative w-full sm:max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={entrySearch}
                onChange={(e) => setEntrySearch(e.target.value)}
                placeholder="কাজের বিবরণ, ইমেজ আইটেম বা তারিখ খুঁজুন (Search Record)..."
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
              />
            </div>

            <p className="text-xs text-slate-500 dark:text-slate-400">
              সেলের ভেতরে লিখে <strong>Enter</strong> চাপুন অথবা ডানপাশের <strong>সেভ</strong> বাটনে ক্লিক করুন
            </p>
          </div>

          {/* Full-Bordered Spreadsheet Grid */}
          <div className="rounded-xl border border-slate-300/90 dark:border-slate-700 bg-white dark:bg-[#131B2E] overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="bg-[#F8FAFC] dark:bg-[#0F172A] border-b border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <th className="py-2.5 px-3 w-14 text-center border-r border-slate-200 dark:border-slate-700">
                      ক্রমিক
                    </th>
                    <th className="py-2.5 px-3 w-44 border-r border-slate-200 dark:border-slate-700">
                      তারিখ (Date)
                    </th>
                    <th className="py-2.5 px-3 min-w-[260px] border-r border-slate-200 dark:border-slate-700">
                      কোথায় কাজ / কাজের বিবরণ (Description)
                    </th>
                    <th className="py-2.5 px-3 min-w-[180px] border-r border-slate-200 dark:border-slate-700">
                      ইমেজ আইটেম (Image Item)
                    </th>
                    <th className="py-2.5 px-3 w-32 text-right border-r border-slate-200 dark:border-slate-700">
                      ইমেজ সংখ্যা (Qty)
                    </th>
                    <th className="py-2.5 px-3 w-32 text-right border-r border-slate-200 dark:border-slate-700">
                      কত করে (Rate ৳)
                    </th>
                    <th className="py-2.5 px-3 w-36 text-right border-r border-slate-200 dark:border-slate-700">
                      টোটাল (Total ৳)
                    </th>
                    <th className="py-2.5 px-3 w-32 text-center">অ্যাকশন</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-700/80 text-sm">
                  {entriesLoading ? (
                    [1, 2, 3, 4].map((idx) => (
                      <tr key={idx}>
                        <td colSpan={8} className="p-3">
                          <div className="h-6 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 px-6 text-center">
                        <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                          {entrySearch
                            ? 'এই সার্চে কোনো কাজের রেকর্ড পাওয়া যায়নি।'
                            : 'এই শিটে এখনও কোনো কাজের সারি যোগ করা হয়নি।'}
                        </p>
                        {!entrySearch && (
                          <button
                            type="button"
                            onClick={handleAddRow}
                            className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#5B52E5] text-white text-xs font-medium hover:bg-[#4B42D1] transition-colors cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            প্রথম কাজের সারি যোগ করুন
                          </button>
                        )}
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row, index) => {
                      const { total } = parseRowNumbers(row);
                      const isConfirmingDelete = confirmDeleteKey === row.localKey;

                      return (
                        <tr
                          key={row.localKey}
                          className={`group transition-colors ${
                            row.dirty
                              ? 'bg-indigo-50/35 dark:bg-indigo-950/30'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-0 px-2 h-11 text-center font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums border-r border-slate-200 dark:border-slate-700 bg-slate-50/40 dark:bg-[#0F172A]/60 select-none">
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
                              placeholder="যেমন: ব্রাইডাল ফটো এডিটিং — ক্লায়েন্ট এ"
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
                              placeholder="যেমন: পোর্ট্রেট / ক্লিপ-পাথ"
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

                          <td className="py-0 px-3 h-11 text-right font-mono text-sm font-semibold tabular-nums text-slate-950 dark:text-white border-r border-slate-200 dark:border-slate-700 bg-slate-50/40 dark:bg-[#0F172A]/60 whitespace-nowrap">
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
                                  মুছুন
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(null)}
                                  className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                                >
                                  না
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
                                    সেভ
                                  </button>
                                ) : row.savedFlash ? (
                                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400 px-1.5">
                                    <Check className="w-3.5 h-3.5" />
                                    সেভড
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-400 dark:text-slate-500 px-1">
                                    সেভড
                                  </span>
                                )}

                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteKey(row.localKey)}
                                  title="সারি মুছুন"
                                  aria-label="সারি মুছুন"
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
                        colSpan={4}
                        className="py-3 px-4 border-r border-slate-200 dark:border-slate-700 text-right"
                      >
                        শিটের মোট (Sheet Total)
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
                        {filteredRows.length} সারি
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>

            {/* Bottom "+ Add Row" Spreadsheet Bar */}
            <div className="border-t border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] px-3 py-2">
              <button
                type="button"
                onClick={handleAddRow}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-[#5B52E5] dark:text-[#60A5FA] hover:bg-indigo-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                নতুন সারি যোগ করুন (+ Add Row)
              </button>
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
                  নতুন কাজের শিট তৈরি করুন
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  মাস, প্রজেক্ট বা ক্লায়েন্টের নামে নতুন শিট বানিয়ে তার ভেতরে কাজের এন্ট্রি দিন।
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
                  কাজের শিটের নাম (Sheet Name)
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={120}
                  value={newSheetName}
                  onChange={(e) => setNewSheetName(e.target.value)}
                  placeholder="যেমন: নভেম্বর ২০২৬ অথবা ব্রাইডাল প্রজেক্ট-০১"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={creatingSheet}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {creatingSheet && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  তৈরি করুন ও খুলুন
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
                কাজের শিটের নাম পরিবর্তন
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
                  নতুন নাম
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
                  বাতিল
                </button>
                <button
                  type="submit"
                  disabled={renamingSheet}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {renamingSheet && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  নাম সংরক্ষণ করুন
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
              কাজের শিটটি মুছে ফেলতে চান?
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              <strong>{deleteSheetTarget.name}</strong> শিটটি মুছে ফেললে এর ভেতরে
              থাকা সব কাজের সারি ({formatCount(deleteSheetTarget.entryCount)}টি, মোট{' '}
              <span className="font-mono">{formatBdt(deleteSheetTarget.totalAmount)}</span>)
              স্থায়ীভাবে মুছে যাবে।
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteSheetTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={deletingSheet}
                onClick={handleDeleteSheet}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {deletingSheet && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                মুছে ফেলুন
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
