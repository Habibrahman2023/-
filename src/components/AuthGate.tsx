import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import { LanguageToggle, useLanguage } from '../lib/i18n.tsx';
import type { AuthUser, DbStatus } from '../types.ts';

interface AuthGateProps {
  dbStatus: DbStatus | null;
  statusLoading: boolean;
  onRefreshStatus: () => void;
  onAuthenticated: (token: string, user: AuthUser) => void;
}

export function AuthGate({
  dbStatus,
  statusLoading,
  onRefreshStatus,
  onAuthenticated,
}: AuthGateProps) {
  const { bi } = useLanguage();
  const canAdminSignUp = dbStatus ? !dbStatus.hasAdmin : false;
  const [mode, setMode] = useState<'login' | 'signup'>(
    dbStatus && dbStatus.connected && !dbStatus.hasAdmin ? 'signup' : 'login'
  );

  // Sync default tab once initial status resolves if no admin exists yet
  const [didAutoSelect, setDidAutoSelect] = useState(false);
  if (!didAutoSelect && dbStatus && dbStatus.connected) {
    setDidAutoSelect(true);
    if (!dbStatus.hasAdmin && mode !== 'signup') {
      setMode('signup');
    }
  }

  const [identifier, setIdentifier] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isDbReady = Boolean(dbStatus?.configured && dbStatus?.connected);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (mode === 'signup') {
        const res = await api.adminSignUp({ name, phone, email, password });
        onAuthenticated(res.token, res.user);
      } else {
        const res = await api.login({ identifier, password });
        onAuthenticated(res.token, res.user);
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError(
          bi(
            'লগইন বা সাইন আপ করতে সমস্যা হয়েছে। আবার চেষ্টা করুন।',
            'Failed to sign in or sign up. Please try again.'
          )
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F5F6FA] dark:bg-[#0F172A] flex items-center justify-center p-4 sm:p-8 transition-colors">
      <div className="w-full max-w-5xl bg-white dark:bg-[#131B2E] rounded-3xl border border-slate-200/80 dark:border-slate-800 shadow-[0_12px_40px_-16px_rgba(15,23,42,0.08)] overflow-hidden grid grid-cols-1 lg:grid-cols-12">
        {/* Left Studio Overview Panel */}
        <div className="lg:col-span-5 bg-[#FAF9FF] dark:bg-[#0B0F19] border-b lg:border-b-0 lg:border-r border-slate-200/80 dark:border-slate-800 p-8 sm:p-10 flex flex-col justify-between gap-8">
          <div className="space-y-6">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#5B52E5] text-white flex items-center justify-center font-bold text-lg">
                S
              </div>
              <span className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                Studio Ledger
              </span>
            </div>

            <div className="space-y-3">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight [text-wrap:balance]">
                {bi(
                  'কাজের হিসাব ও স্টাফ বিলিং এক জায়গায়।',
                  'Work tracking & staff billing in one place.'
                )}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                {bi(
                  'কর্মচারীরা স্প্রেডশিট গ্রিডে তাদের করা ইমেজ ও কাজের তালিকা যুক্ত করবেন, আর ড্যাশবোর্ডে সরাসরি সবার মোট টাকার (৳) হিসাব পাওয়া যাবে।',
                  'Staff log their completed images and work items in structured spreadsheet grids while the dashboard tracks combined totals in BDT (৳).'
                )}
              </p>
            </div>

            <div className="space-y-3 pt-2 border-t border-slate-200/70 dark:border-slate-800 text-sm text-slate-700 dark:text-slate-300">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#5B52E5] dark:text-[#60A5FA] mt-0.5 shrink-0" />
                <span>
                  {bi(
                    'অ্যাডমিন সবার মোট টাকা ও প্রতিটি কর্মচারীর আলাদা শিট দেখতে পারবেন',
                    'Admins view combined totals and every employee’s individual work sheets'
                  )}
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#5B52E5] dark:text-[#60A5FA] mt-0.5 shrink-0" />
                <span>
                  {bi(
                    'কর্মচারীরা লগইন করে শুধু নিজেদের কাজের হিসাব ও গ্রিড দেখবেন',
                    'Staff sign in to view and manage only their own work sheets and totals'
                  )}
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-[#5B52E5] dark:text-[#60A5FA] mt-0.5 shrink-0" />
                <span>
                  {bi(
                    'ক্রমিক, বিবরণ, ইমেজ সংখ্যা, দর ও মোট টাকার তাৎক্ষণিক হিসাব',
                    'Instant calculation of serial, description, image qty, rate, and totals'
                  )}
                </span>
              </div>
            </div>
          </div>

          <div className="text-xs text-slate-500 dark:text-slate-400">
            <span>Supabase PostgreSQL</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>BDT (৳) Billing</span>
          </div>
        </div>

        {/* Right Auth Form Panel */}
        <div className="lg:col-span-7 p-8 sm:p-10 flex flex-col justify-center">
          {/* Supabase Connection Notice if not yet configured */}
          {!statusLoading && dbStatus && !isDbReady && (
            <div className="mb-6 rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 p-4 text-sm text-amber-950 dark:text-amber-200 space-y-2.5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 font-semibold">
                  <Database className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                  <span>
                    {bi(
                      'Supabase কানেকশন সেটআপ প্রয়োজন',
                      'Supabase Connection Setup Required'
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onRefreshStatus}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-900 dark:text-amber-300 hover:text-amber-700 dark:hover:text-amber-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {bi('রিফ্রেশ', 'Refresh')}
                </button>
              </div>
              <p className="text-xs text-amber-900 dark:text-amber-200/90 leading-relaxed">
                {bi(
                  'অ্যাপটি চালানোর জন্য AI Studio-এর Settings → Secrets প্যানেলে আপনার Supabase প্রজেক্টের নিচের ৪টি ভেরিয়েবল যোগ করে সার্ভার রিস্টার্ট করুন:',
                  'Add these 4 Supabase variables in AI Studio Settings → Secrets and restart the server:'
                )}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-xs text-amber-950 dark:text-amber-100 bg-white/80 dark:bg-[#0B0F19]/80 rounded-lg border border-amber-200/80 dark:border-amber-800/60 p-2.5">
                <span>SUPABASE_URL</span>
                <span>SUPABASE_PUBLISHABLE_KEY</span>
                <span>SUPABASE_SERVICE_ROLE_KEY</span>
                <span>DATABASE_URL</span>
              </div>
              {dbStatus.error && (
                <p className="text-xs text-red-700 dark:text-red-400 font-mono break-all">
                  {bi('ত্রুটি:', 'Error:')} {dbStatus.error}
                </p>
              )}
            </div>
          )}

          {/* Mode Tabs + Language Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#0B0F19] rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setMode('login');
                  setError(null);
                }}
                className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'login'
                    ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {bi('লগইন', 'Login')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                }}
                className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'signup'
                    ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {bi('অ্যাডমিন সাইন আপ', 'Admin Sign Up')}
              </button>
            </div>

            <LanguageToggle />
          </div>

          <div className="mb-6">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              {mode === 'login'
                ? bi('আপনার অ্যাকাউন্টে লগইন করুন', 'Sign in to your account')
                : bi('অ্যাডমিন অ্যাকাউন্ট তৈরি করুন', 'Create Admin Account')}
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              {mode === 'login'
                ? bi(
                    'অ্যাডমিন অথবা কর্মচারী হিসেবে ইমেইল বা মোবাইল নম্বর দিয়ে প্রবেশ করুন।',
                    'Sign in as an Admin or Staff member using your email or mobile number.'
                  )
                : bi(
                    'প্রথমবার সেটআপের জন্য আপনার মোবাইল নম্বর, ইমেইল ও পাসওয়ার্ড দিয়ে সাইন আপ করুন।',
                    'Set up your primary Admin account with mobile number, email, and password.'
                  )}
            </p>
          </div>

          {mode === 'signup' && dbStatus?.connected && !canAdminSignUp && (
            <div className="mb-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-4 text-sm text-slate-700 dark:text-slate-300">
              {bi(
                'অ্যাডমিন অ্যাকাউন্ট আগেই তৈরি করা আছে। কর্মচারীর অ্যাকাউন্ট তৈরি করতে অ্যাডমিন অ্যাকাউন্টে লগইন করে স্টাফ সেকশন ব্যবহার করুন।',
                'An Admin account already exists. Sign in as Admin and use the Staff section to create employee credentials.'
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' ? (
              <>
                <div>
                  <label
                    htmlFor="signup-name"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    {bi('আপনার নাম', 'Full Name')}
                  </label>
                  <input
                    id="signup-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={bi('যেমন: হাবিবুর রহমান', 'e.g. Habibur Rahman')}
                    disabled={!isDbReady || !canAdminSignUp}
                    className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F19] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/25 focus:border-[#5B52E5] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-slate-400 dark:disabled:text-slate-600"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="signup-phone"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {bi('মোবাইল নম্বর', 'Mobile Number')}
                    </label>
                    <input
                      id="signup-phone"
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="017XXXXXXXX"
                      disabled={!isDbReady || !canAdminSignUp}
                      className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F19] text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/25 focus:border-[#5B52E5] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-slate-400 dark:disabled:text-slate-600"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="signup-email"
                      className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      {bi('ইমেইল', 'Email')}
                    </label>
                    <input
                      id="signup-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="admin@studio.com"
                      disabled={!isDbReady || !canAdminSignUp}
                      className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F19] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/25 focus:border-[#5B52E5] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-slate-400 dark:disabled:text-slate-600"
                    />
                  </div>
                </div>
              </>
            ) : (
              <div>
                <label
                  htmlFor="login-identifier"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {bi('ইমেইল অথবা মোবাইল নম্বর', 'Email or Mobile Number')}
                </label>
                <input
                  id="login-identifier"
                  type="text"
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder={bi(
                    '017XXXXXXXX অথবা name@studio.com',
                    '017XXXXXXXX or name@studio.com'
                  )}
                  disabled={!isDbReady}
                  className="w-full h-11 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F19] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/25 focus:border-[#5B52E5] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-slate-400 dark:disabled:text-slate-600"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-password"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
              >
                {bi('পাসওয়ার্ড', 'Password')}
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={bi(
                    'কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড',
                    'Minimum 6 characters'
                  )}
                  disabled={!isDbReady || (mode === 'signup' && !canAdminSignUp)}
                  className="w-full h-11 pl-3.5 pr-11 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0F19] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/25 focus:border-[#5B52E5] disabled:bg-slate-50 dark:disabled:bg-slate-900 disabled:text-slate-400 dark:disabled:text-slate-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={
                submitting ||
                !isDbReady ||
                (mode === 'signup' && !canAdminSignUp)
              }
              className="w-full h-11 mt-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {mode === 'login'
                ? bi('লগইন করুন', 'Sign In')
                : bi('অ্যাডমিন সাইন আপ সম্পন্ন করুন', 'Complete Admin Sign Up')}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
