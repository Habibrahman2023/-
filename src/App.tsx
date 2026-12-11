import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  FileSpreadsheet,
  FileText,
  Home,
  Loader2,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Sun,
  User,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import { AuthGate } from './components/AuthGate.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { PWAInstallButton } from './components/PWAInstallButton.tsx';
import { StaffSection } from './components/StaffSection.tsx';
import { WorkGridView } from './components/WorkGridView.tsx';
import { api, ApiError } from './lib/api.ts';
import { getInitials } from './lib/format.ts';
import {
  LanguageProvider,
  LanguageToggle,
  useLanguage,
} from './lib/i18n.tsx';
import {
  buildFilterCacheKey,
  clearOfflineDataForUser,
  countPendingOps,
  isNetworkError,
  loadDashboardCache,
  loadPendingOps,
  loadSheetDrafts,
  loadStaffCache,
  OFFLINE_QUEUE_EVENT,
  removePendingOp,
  saveDashboardCache,
  saveSheetDrafts,
  saveStaffCache,
} from './lib/offline.ts';
import { useOnlineStatus } from './lib/usePWA.ts';
import type {
  AuthUser,
  DashboardData,
  DashboardFilter,
  DbStatus,
  StaffSummary,
} from './types.ts';

type NavTab = 'dashboard' | 'staff' | 'work-grid';

function AppShell() {
  const { bi } = useLanguage();

  // In-memory session state restored securely from server HttpOnly cookie on refresh
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [sessionChecking, setSessionChecking] = useState(true);

  const [dbStatus, setDbStatus] = useState<DbStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const [dashboardRange, setDashboardRange] = useState<7 | 30 | 90>(30);
  const [dashboardFilter, setDashboardFilter] = useState<DashboardFilter>({
    preset: 'all',
  });
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);

  const [staffList, setStaffList] = useState<StaffSummary[]>([]);
  const [staffLoading, setStaffLoading] = useState(false);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(
    null
  );
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [globalRefreshing, setGlobalRefreshing] = useState(false);

  const isOnline = useOnlineStatus();
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncingOffline, setSyncingOffline] = useState(false);
  const syncingOfflineRef = useRef(false);
  const wasOfflineRef = useRef(!isOnline);

  const [toast, setToast] = useState<string | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!user?.id) {
      setPendingSyncCount(0);
      return;
    }
    const updateCount = () => setPendingSyncCount(countPendingOps(user.id));
    updateCount();
    window.addEventListener(OFFLINE_QUEUE_EVENT, updateCount);
    window.addEventListener('storage', updateCount);
    return () => {
      window.removeEventListener(OFFLINE_QUEUE_EVENT, updateCount);
      window.removeEventListener('storage', updateCount);
    };
  }, [user?.id]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadDbStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const status = await api.getAuthStatus();
      setDbStatus(status);
    } catch {
      setDbStatus({
        configured: false,
        connected: false,
        mode: 'unconfigured',
        hasAdmin: false,
        error: bi(
          'সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি।',
          'Unable to connect to the server.'
        ),
      });
    } finally {
      setStatusLoading(false);
    }
  }, [bi]);

  useEffect(() => {
    void loadDbStatus();
  }, [loadDbStatus]);

  // Restore active session from HttpOnly cookie after browser refresh
  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const res = await api.getMe();
        if (!active) return;
        if (res.user && res.token) {
          setToken(res.token);
          setUser(res.user);
          setSelectedEmployeeId(res.user.role === 'staff' ? res.user.id : null);
        }
      } catch {
        // Not signed in or session expired — AuthGate will render
      } finally {
        if (active) setSessionChecking(false);
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  const dashboardAbortRef = useRef<AbortController | null>(null);
  const staffAbortRef = useRef<AbortController | null>(null);
  const staffLoadedOnceRef = useRef(false);

  const loadDashboard = useCallback(
    async (
      authToken: string,
      range: 7 | 30 | 90,
      filter: DashboardFilter,
      options?: { fresh?: boolean }
    ) => {
      dashboardAbortRef.current?.abort();
      const controller = new AbortController();
      dashboardAbortRef.current = controller;

      const cacheKey = buildFilterCacheKey([
        range,
        filter.startDate,
        filter.endDate,
      ]);

      if (!navigator.onLine && user?.id) {
        const cached = loadDashboardCache(user.id, cacheKey);
        if (cached) {
          setDashboardData(cached.data);
        }
        setDashboardLoading(false);
        return;
      }

      setDashboardLoading(true);
      try {
        const data = await api.getDashboard(
          authToken,
          {
            range,
            startDate: filter.startDate,
            endDate: filter.endDate,
            fresh: options?.fresh,
          },
          controller.signal
        );
        if (!controller.signal.aborted) {
          setDashboardData(data);
          if (user?.id) {
            saveDashboardCache(user.id, cacheKey, data);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          setToken(null);
          setUser(null);
        } else if (isNetworkError(err) && user?.id) {
          const cached = loadDashboardCache(user.id, cacheKey);
          if (cached) {
            setDashboardData(cached.data);
          } else {
            notify(
              bi(
                'অফলাইন — ড্যাশবোর্ডের কোনো সংরক্ষিত কপি পাওয়া যায়নি।',
                'Offline — no saved dashboard snapshot found.'
              )
            );
          }
        } else {
          notify(
            err instanceof ApiError
              ? err.message
              : bi(
                  'ড্যাশবোর্ড ডেটা লোড করা যায়নি।',
                  'Could not load dashboard data.'
                )
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setDashboardLoading(false);
        }
      }
    },
    [notify, bi, user?.id]
  );

  const loadStaff = useCallback(
    async (
      authToken: string,
      filter: DashboardFilter,
      options?: { fresh?: boolean }
    ) => {
      staffAbortRef.current?.abort();
      const controller = new AbortController();
      staffAbortRef.current = controller;

      const cacheKey = buildFilterCacheKey([filter.startDate, filter.endDate]);

      if (!navigator.onLine && user?.id) {
        const cached = loadStaffCache(user.id, cacheKey);
        if (cached) {
          setStaffList(cached.data);
          staffLoadedOnceRef.current = true;
        }
        setStaffLoading(false);
        return;
      }

      setStaffLoading(true);
      try {
        const res = await api.getStaff(
          authToken,
          {
            startDate: filter.startDate,
            endDate: filter.endDate,
            fresh: options?.fresh,
          },
          controller.signal
        );
        if (!controller.signal.aborted) {
          setStaffList(res.staff);
          staffLoadedOnceRef.current = true;
          if (user?.id) {
            saveStaffCache(user.id, cacheKey, res.staff);
          }
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        if (err instanceof ApiError && err.status === 401) {
          setToken(null);
          setUser(null);
        } else if (isNetworkError(err) && user?.id) {
          const cached = loadStaffCache(user.id, cacheKey);
          if (cached) {
            setStaffList(cached.data);
            staffLoadedOnceRef.current = true;
          } else {
            notify(
              bi(
                'অফলাইন — কর্মচারী তালিকার সংরক্ষিত কপি পাওয়া যায়নি।',
                'Offline — no saved staff snapshot found.'
              )
            );
          }
        } else {
          notify(
            err instanceof ApiError
              ? err.message
              : bi(
                  'কর্মচারী তালিকা লোড করা যায়নি।',
                  'Could not load staff list.'
                )
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setStaffLoading(false);
        }
      }
    },
    [notify, bi, user?.id]
  );

  const syncPendingWorkOps = useCallback(async () => {
    if (!token || !user?.id || !navigator.onLine || syncingOfflineRef.current) {
      return;
    }
    const queue = loadPendingOps(user.id);
    if (queue.length === 0) return;

    syncingOfflineRef.current = true;
    setSyncingOffline(true);

    let synced = 0;
    let failedCount = 0;

    try {
      for (const op of queue) {
        try {
          if (op.type === 'create') {
            await api.createWorkEntry(token, op.payload);
          } else if (op.type === 'update') {
            await api.updateWorkEntry(token, op.entryId, op.payload);
          } else {
            await api.deleteWorkEntry(token, op.entryId);
          }
          removePendingOp(user.id, op.opId);
          const remainingDrafts = loadSheetDrafts(user.id, op.sheetId).filter(
            (d) => d.localKey !== op.localKey
          );
          saveSheetDrafts(user.id, op.sheetId, remainingDrafts);
          synced += 1;
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) {
            setToken(null);
            setUser(null);
            return;
          }
          if (
            err instanceof ApiError &&
            err.status === 404 &&
            op.type === 'delete'
          ) {
            removePendingOp(user.id, op.opId);
            continue;
          }
          if (isNetworkError(err)) {
            break;
          }
          failedCount += 1;
        }
      }

      if (synced > 0) {
        setRefreshTrigger((prev) => prev + 1);
        if (activeTab === 'dashboard') {
          void loadDashboard(token, dashboardRange, dashboardFilter, {
            fresh: true,
          });
        } else if (activeTab === 'staff') {
          void loadStaff(token, dashboardFilter, { fresh: true });
        }
        notify(
          bi(
            `অফলাইনে সেভ করা ${synced}টি পরিবর্তন সফলভাবে সিঙ্ক হয়েছে।`,
            `Synced ${synced} offline change${synced > 1 ? 's' : ''} successfully.`
          )
        );
      } else if (failedCount > 0) {
        notify(
          bi(
            'কিছু অফলাইন পরিবর্তন সিঙ্ক করা যায়নি। আবার চেষ্টা করুন।',
            'Some offline changes could not be synced. Please retry.'
          )
        );
      }
    } finally {
      syncingOfflineRef.current = false;
      setSyncingOffline(false);
      setPendingSyncCount(countPendingOps(user.id));
    }
  }, [
    token,
    user?.id,
    activeTab,
    dashboardRange,
    dashboardFilter,
    loadDashboard,
    loadStaff,
    notify,
    bi,
  ]);

  // Auto-sync queued offline changes and refresh data as soon as connectivity returns
  useEffect(() => {
    if (!isOnline) {
      wasOfflineRef.current = true;
      return;
    }

    if (token && user?.id && pendingSyncCount > 0) {
      void syncPendingWorkOps();
    } else if (wasOfflineRef.current && token && user?.id) {
      setRefreshTrigger((prev) => prev + 1);
      if (activeTab === 'dashboard') {
        void loadDashboard(token, dashboardRange, dashboardFilter, {
          fresh: true,
        });
      } else if (activeTab === 'staff') {
        void loadStaff(token, dashboardFilter, { fresh: true });
      }
      notify(bi('ইন্টারনেট সংযোগ ফিরে এসেছে।', 'Back online.'));
    }

    wasOfflineRef.current = false;
  }, [
    isOnline,
    token,
    user?.id,
    pendingSyncCount,
    activeTab,
    dashboardRange,
    dashboardFilter,
    syncPendingWorkOps,
    loadDashboard,
    loadStaff,
    notify,
    bi,
  ]);

  // Active-tab lazy load + debounce for Dashboard (avoids firing DB queries while on other tabs)
  useEffect(() => {
    if (!token || !user || activeTab !== 'dashboard') return;
    const timer = setTimeout(() => {
      void loadDashboard(token, dashboardRange, dashboardFilter);
    }, 180);
    return () => {
      clearTimeout(timer);
      dashboardAbortRef.current?.abort();
    };
  }, [token, user, activeTab, dashboardRange, dashboardFilter, loadDashboard]);

  // Active-tab lazy load + debounce for Staff (also populates Admin switcher once on work-grid)
  useEffect(() => {
    if (!token || !user) return;
    const needsStaffForSwitcher =
      activeTab === 'work-grid' &&
      user.role === 'admin' &&
      !staffLoadedOnceRef.current;
    if (activeTab !== 'staff' && !needsStaffForSwitcher) return;

    const timer = setTimeout(() => {
      void loadStaff(token, dashboardFilter);
    }, 180);
    return () => {
      clearTimeout(timer);
      staffAbortRef.current?.abort();
    };
  }, [token, user, activeTab, dashboardFilter, loadStaff]);

  function handleAuthenticated(newToken: string, newUser: AuthUser) {
    staffLoadedOnceRef.current = false;
    setToken(newToken);
    setUser(newUser);
    setActiveTab('dashboard');
    setSelectedEmployeeId(newUser.role === 'staff' ? newUser.id : null);
    notify(bi(`স্বাগতম, ${newUser.name}`, `Welcome, ${newUser.name}`));
  }

  function handleLogout() {
    const currentToken = token;
    const currentUserId = user?.id;
    void api.logout(currentToken).catch(() => {});
    if (currentUserId) {
      clearOfflineDataForUser(currentUserId);
    }
    dashboardAbortRef.current?.abort();
    staffAbortRef.current?.abort();
    staffLoadedOnceRef.current = false;
    setToken(null);
    setUser(null);
    setPendingSyncCount(0);
    setDashboardData(null);
    setDashboardFilter({ preset: 'all' });
    setStaffList([]);
    setSelectedEmployeeId(null);
    setActiveTab('dashboard');
    void loadDbStatus();
  }

  function handleDataChanged() {
    if (!token) return;
    // Server cache is already invalidated on write; only reload the currently active tab
    if (activeTab === 'dashboard') {
      void loadDashboard(token, dashboardRange, dashboardFilter, { fresh: true });
    } else if (activeTab === 'staff') {
      void loadStaff(token, dashboardFilter, { fresh: true });
    }
  }

  async function handleGlobalRefresh() {
    if (!token || globalRefreshing) return;
    if (!isOnline) {
      notify(
        bi(
          'আপনি এখন অফলাইনে আছেন। সংরক্ষিত ডাটা দেখানো হচ্ছে।',
          'You are offline. Showing saved data.'
        )
      );
      return;
    }
    setGlobalRefreshing(true);
    try {
      if (pendingSyncCount > 0) {
        await syncPendingWorkOps();
      }
      if (activeTab === 'dashboard') {
        await loadDashboard(token, dashboardRange, dashboardFilter, { fresh: true });
      } else if (activeTab === 'staff') {
        await loadStaff(token, dashboardFilter, { fresh: true });
      } else if (activeTab === 'work-grid') {
        setRefreshTrigger((prev) => prev + 1);
      }
      notify(bi('ডাটা আপডেট করা হয়েছে।', 'Data updated.'));
    } finally {
      setGlobalRefreshing(false);
    }
  }

  if (sessionChecking) {
    return (
      <div className="min-h-screen bg-[#F5F6FA] dark:bg-[#0F172A] flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-slate-500 dark:text-slate-400">
          <Loader2 className="w-7 h-7 animate-spin text-[#5B52E5] dark:text-[#60A5FA]" />
          <span className="text-xs font-medium">
            {bi('লোড হচ্ছে...', 'Loading...')}
          </span>
        </div>
      </div>
    );
  }

  if (!token || !user) {
    return (
      <>
        <AuthGate
          dbStatus={dbStatus}
          statusLoading={statusLoading}
          onRefreshStatus={() => void loadDbStatus()}
          onAuthenticated={handleAuthenticated}
        />
        {!isOnline && (
          <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>
              {bi(
                'অফলাইন মোড — ইন্টারনেট সংযোগ নেই',
                'Offline Mode — No internet connection'
              )}
            </span>
          </div>
        )}
      </>
    );
  }

  const isAdmin = user.role === 'admin';

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = isAdmin
    ? [
        { id: 'dashboard', label: bi('হোম', 'Home'), icon: Home },
        { id: 'staff', label: bi('স্টাফ', 'Staff'), icon: Users },
        {
          id: 'work-grid',
          label: bi('কাজের শিট', 'Sheets'),
          icon: FileSpreadsheet,
        },
      ]
    : [
        { id: 'dashboard', label: bi('হোম', 'Home'), icon: Home },
        {
          id: 'work-grid',
          label: bi('কাজের শিট', 'Sheets'),
          icon: FileSpreadsheet,
        },
        { id: 'staff', label: bi('প্রোফাইল', 'Profile'), icon: User },
      ];

  return (
    <div className="min-h-screen bg-[#F5F6FA] dark:bg-[#0F172A] text-slate-900 dark:text-slate-100 flex">
      {/* Slim Vertical Icon Rail Sidebar (Desktop) */}
      <aside className="hidden lg:flex lg:w-[84px] lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 z-40 bg-white dark:bg-[#0B0F19] border-r border-slate-200/80 dark:border-slate-800/80 py-5 items-center justify-between select-none transition-colors">
        <div className="w-full flex flex-col items-center gap-7">
          {/* Top Brand Icon Button */}
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            title={bi('Studio Ledger — হোম', 'Studio Ledger — Home')}
            aria-label="Studio Ledger Home"
            className="w-11 h-11 rounded-2xl bg-[#5B52E5] hover:bg-[#4B42D1] dark:bg-[#182135] dark:hover:bg-[#1E2A44] text-white dark:text-[#4C8DFF] shadow-xs dark:shadow-none flex items-center justify-center transition-colors cursor-pointer"
          >
            <FileText className="w-5 h-5" />
          </button>

          {/* Stacked Icon + Label Navigation */}
          <nav
            className="w-full flex flex-col items-center gap-2 px-2"
            aria-label="Primary Navigation"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative w-full py-2.5 px-1 rounded-xl flex flex-col items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#F2F0FF] dark:bg-transparent text-[#5B52E5] dark:text-[#4C8DFF]'
                      : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/40 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute -left-2 top-1/2 -translate-y-1/2 w-1 h-8 rounded-r-full bg-[#5B52E5] dark:bg-[#3B82F6]"
                    />
                  )}
                  <Icon className="w-5 h-5 shrink-0" />
                  <span className="text-[11px] font-medium leading-none whitespace-nowrap">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Utility Buttons (Theme Toggle + Logout) */}
        <div className="flex flex-col items-center gap-3">
          <button
            type="button"
            onClick={() => setDarkMode((prev) => !prev)}
            title={
              darkMode
                ? bi('লাইট মোড চালু করুন', 'Switch to light mode')
                : bi('ডার্ক মোড চালু করুন', 'Switch to dark mode')
            }
            aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
            className="w-11 h-11 rounded-2xl bg-amber-50 hover:bg-amber-100 border border-amber-200/70 text-amber-600 dark:border-transparent dark:bg-[#2A2417] dark:hover:bg-[#3A311E] dark:text-[#F5B82E] flex items-center justify-center transition-colors cursor-pointer"
          >
            {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
          </button>

          <button
            type="button"
            onClick={handleLogout}
            title={bi('লগআউট', 'Sign Out')}
            aria-label="Sign Out"
            className="w-11 h-11 rounded-2xl bg-slate-100 hover:bg-red-50 text-slate-500 hover:text-red-600 dark:bg-[#161D2C] dark:hover:bg-red-500/20 dark:text-slate-400 dark:hover:text-red-400 flex items-center justify-center transition-colors cursor-pointer"
          >
            <LogOut className="w-5 h-5" />
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/45"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white dark:bg-[#0B0F19] text-slate-900 dark:text-slate-200 h-full p-5 flex flex-col justify-between shadow-xl border-r border-slate-200/80 dark:border-slate-800">
            <div className="space-y-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#5B52E5] dark:bg-[#182135] text-white dark:text-[#4C8DFF] flex items-center justify-center">
                    <FileText className="w-5 h-5" />
                  </div>
                  <span className="text-base font-bold text-slate-900 dark:text-white">
                    Studio Ledger
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation"
                  className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <nav className="space-y-1.5">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`relative w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                        active
                          ? 'bg-[#F2F0FF] dark:bg-[#182135] text-[#5B52E5] dark:text-[#4C8DFF]'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>

            <div className="pt-4 border-t border-slate-200/80 dark:border-slate-800 space-y-3">
              <div className="flex items-center gap-2.5 px-1">
                <div className="w-8 h-8 rounded-full bg-indigo-50 dark:bg-[#182135] text-[#5B52E5] dark:text-[#4C8DFF] text-xs font-semibold flex items-center justify-center shrink-0">
                  {getInitials(user.name)}
                </div>
                <div className="min-w-0 text-xs">
                  <p className="font-semibold text-slate-900 dark:text-white truncate">
                    {user.name}
                  </p>
                  <p className="text-slate-500 dark:text-slate-400 font-mono truncate">
                    {user.phone}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDarkMode((prev) => !prev)}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 dark:bg-[#2A2417] text-amber-700 dark:text-[#F5B82E] border border-amber-200/70 dark:border-transparent text-xs font-medium"
                >
                  {darkMode ? (
                    <Sun className="w-3.5 h-3.5" />
                  ) : (
                    <Moon className="w-3.5 h-3.5" />
                  )}
                  {darkMode ? bi('লাইট', 'Light') : bi('ডার্ক', 'Dark')}
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-[#161D2C] text-slate-600 dark:text-slate-300 hover:bg-red-50 hover:text-red-600 dark:hover:text-red-400 text-xs font-medium"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {bi('লগআউট', 'Logout')}
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[84px] flex flex-col min-w-0">
        {/* Top Bar (Mobile menu + Context + Language Toggle + Account) */}
        <header className="sticky top-0 z-30 h-14 bg-white/90 dark:bg-[#131B2E]/90 backdrop-blur border-b border-slate-200/80 dark:border-slate-800 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-medium text-slate-700 dark:text-slate-200 truncate">
              {activeTab === 'dashboard' && bi('হোম · ড্যাশবোর্ড', 'Home · Dashboard')}
              {activeTab === 'staff' &&
                (isAdmin
                  ? bi('স্টাফ ও কাজের হিসাব', 'Staff & Work Summary')
                  : bi('আমার প্রোফাইল', 'My Profile'))}
              {activeTab === 'work-grid' && bi('কাজের শিট', 'Work Sheets')}
            </span>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <PWAInstallButton />

            <button
              type="button"
              onClick={() => void handleGlobalRefresh()}
              disabled={globalRefreshing || dashboardLoading || staffLoading}
              title={bi('সকল পেজের ডাটা আপডেট করুন', 'Refresh latest data')}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#182135] text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 hover:border-slate-300 dark:hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-[#5B52E5] dark:text-[#60A5FA] ${
                  globalRefreshing || dashboardLoading || staffLoading
                    ? 'animate-spin'
                    : ''
                }`}
              />
              <span className="hidden sm:inline">
                {bi('ডাটা আপডেট', 'Data Update')}
              </span>
            </button>

            <LanguageToggle />

            <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
              <div className="w-7 h-7 rounded-full bg-indigo-50 dark:bg-[#182135] text-[#5B52E5] dark:text-[#4C8DFF] text-[11px] font-semibold flex items-center justify-center shrink-0">
                {getInitials(user.name)}
              </div>
              <span className="hidden sm:inline font-medium text-slate-800 dark:text-slate-100">
                {user.name}
              </span>
              <span
                className="hidden sm:inline text-slate-300 dark:text-slate-600"
                aria-hidden="true"
              >
                ·
              </span>
              <span className="hidden md:inline font-mono">{user.phone}</span>
            </div>
          </div>
        </header>

        {/* Contextual Offline / Pending Sync Banner */}
        {(!isOnline || pendingSyncCount > 0) && (
          <div
            className={`px-4 sm:px-6 py-2 text-xs font-medium border-b flex flex-wrap items-center justify-between gap-2 ${
              !isOnline
                ? 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-200'
                : 'bg-indigo-50 dark:bg-indigo-950/50 border-indigo-200 dark:border-indigo-800/70 text-indigo-900 dark:text-indigo-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {!isOnline ? (
                <WifiOff className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              ) : (
                <CloudUpload className="w-4 h-4 text-[#5B52E5] dark:text-[#60A5FA] shrink-0" />
              )}
              <span>
                {!isOnline
                  ? pendingSyncCount > 0
                    ? bi(
                        `অফলাইন মোড — সংরক্ষিত ডাটা দেখানো হচ্ছে। ${pendingSyncCount}টি পরিবর্তন ব্রাউজারে সেভ আছে, নেট ফিরলে অটো সিঙ্ক হবে।`,
                        `Offline mode — showing saved data. ${pendingSyncCount} change(s) saved locally and will auto-sync when online.`
                      )
                    : bi(
                        'অফলাইন মোড — সংরক্ষিত ডাটা দেখানো হচ্ছে। কাজের শিটে এডিট করলে ব্রাউজারে সেভ থাকবে এবং নেট ফিরলে সিঙ্ক হবে।',
                        'Offline mode — showing saved data. Work sheet edits are saved locally and sync automatically when online.'
                      )
                  : bi(
                      `অফলাইনে সেভ করা ${pendingSyncCount}টি পরিবর্তন সিঙ্ক করার জন্য অপেক্ষমাণ।`,
                      `${pendingSyncCount} offline change(s) waiting to sync.`
                    )}
              </span>
            </div>
            {isOnline && pendingSyncCount > 0 && (
              <button
                type="button"
                disabled={syncingOffline}
                onClick={() => void syncPendingWorkOps()}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
              >
                {syncingOffline ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                {syncingOffline
                  ? bi('সিঙ্ক হচ্ছে...', 'Syncing...')
                  : bi('এখন সিঙ্ক করুন', 'Sync Now')}
              </button>
            )}
          </div>
        )}

        {/* Active View Viewport */}
        <main
          className={`flex-1 w-full mx-auto ${
            activeTab === 'work-grid'
              ? 'px-3 sm:px-5 lg:px-6 py-5 sm:py-6 max-w-none'
              : 'p-4 sm:p-8 max-w-[1440px]'
          }`}
        >
          {activeTab === 'dashboard' && (
            <DashboardView
              user={user}
              data={dashboardData}
              loading={dashboardLoading}
              range={dashboardRange}
              filter={dashboardFilter}
              onChangeRange={(r) => setDashboardRange(r)}
              onChangeFilter={(nextFilter) => setDashboardFilter(nextFilter)}
              onOpenStaffSection={() => setActiveTab('staff')}
              onOpenEmployeeSheet={(employeeId) => {
                setSelectedEmployeeId(employeeId);
                setActiveTab('work-grid');
              }}
              onOpenMySheet={() => {
                setSelectedEmployeeId(user.id);
                setActiveTab('work-grid');
              }}
            />
          )}

          {activeTab === 'staff' && (
            <StaffSection
              token={token}
              user={user}
              staffList={staffList}
              loading={staffLoading}
              filter={dashboardFilter}
              onChangeFilter={(nextFilter) => setDashboardFilter(nextFilter)}
              onReloadStaff={async () => {
                await loadStaff(token, dashboardFilter, { fresh: true });
              }}
              onOpenWorkSheet={(employee) => {
                setSelectedEmployeeId(employee.id);
                setActiveTab('work-grid');
              }}
              onNotify={notify}
            />
          )}

          {activeTab === 'work-grid' && (
            <WorkGridView
              token={token}
              user={user}
              staffList={staffList}
              selectedEmployeeId={selectedEmployeeId}
              filter={dashboardFilter}
              onChangeFilter={(nextFilter) => setDashboardFilter(nextFilter)}
              refreshTrigger={refreshTrigger}
              isOnline={isOnline}
              pendingSyncCount={pendingSyncCount}
              syncingOffline={syncingOffline}
              onSyncPending={syncPendingWorkOps}
              onSelectEmployeeId={(id) => setSelectedEmployeeId(id)}
              onBackToStaff={() => setActiveTab('staff')}
              onDataChanged={handleDataChanged}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Floating Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 max-w-sm rounded-xl bg-slate-900 text-white px-4 py-3 text-sm shadow-lg flex items-center gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AppShell />
    </LanguageProvider>
  );
}
