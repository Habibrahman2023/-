import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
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
  getInitials,
} from '../lib/format.ts';
import { DateFilterBar } from './DateFilterBar.tsx';
import { useLanguage } from '../lib/i18n.tsx';
import type { AuthUser, DashboardFilter, StaffSummary } from '../types.ts';

interface StaffSectionProps {
  token: string;
  user: AuthUser;
  staffList: StaffSummary[];
  loading: boolean;
  filter: DashboardFilter;
  onChangeFilter: (filter: DashboardFilter) => void;
  onReloadStaff: () => Promise<void>;
  onOpenWorkSheet: (employee: StaffSummary) => void;
  onNotify: (message: string) => void;
}

export function StaffSection({
  token,
  user,
  staffList,
  loading,
  filter,
  onChangeFilter,
  onReloadStaff,
  onOpenWorkSheet,
  onNotify,
}: StaffSectionProps) {
  const { bi } = useLanguage();
  const isAdmin = user.role === 'admin';
  const [search, setSearch] = useState('');

  // Create Staff Modal State
  const [showAddModal, setShowAddModal] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [savingStaff, setSavingStaff] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [createdCreds, setCreatedCreds] = useState<{
    name: string;
    phone: string;
    email: string;
    password: string;
  } | null>(null);
  const [copiedCreds, setCopiedCreds] = useState(false);

  // Edit Staff Modal State
  const [editTarget, setEditTarget] = useState<StaffSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editingStaff, setEditingStaff] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Reset Password Modal State
  const [resetTarget, setResetTarget] = useState<StaffSummary | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<StaffSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const filteredStaff = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return staffList;
    return staffList.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        s.phone.toLowerCase().includes(q) ||
        s.email.toLowerCase().includes(q)
    );
  }, [staffList, search]);

  const combinedTotal = useMemo(
    () => filteredStaff.reduce((sum, s) => sum + s.totalAmount, 0),
    [filteredStaff]
  );

  async function handleCreateStaff(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSavingStaff(true);
    try {
      await api.createStaff(token, { name, phone, email, password });
      setCreatedCreds({ name, phone, email, password });
      setName('');
      setPhone('');
      setEmail('');
      setPassword('');
      setShowAddModal(false);
      await onReloadStaff();
      onNotify(
        bi(
          'নতুন স্টাফ অ্যাকাউন্ট সফলভাবে তৈরি হয়েছে।',
          'New staff account created successfully.'
        )
      );
    } catch (err) {
      setFormError(
        err instanceof ApiError
          ? err.message
          : bi('স্টাফ তৈরি করতে সমস্যা হয়েছে।', 'Failed to create staff account.')
      );
    } finally {
      setSavingStaff(false);
    }
  }

  async function handleUpdateStaff(e: React.FormEvent) {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);
    setEditingStaff(true);
    try {
      await api.updateStaff(token, editTarget.id, {
        name: editName,
        phone: editPhone,
        email: editEmail,
      });
      setEditTarget(null);
      await onReloadStaff();
      onNotify(
        bi(
          `${editName}-এর তথ্য সফলভাবে আপডেট করা হয়েছে।`,
          `Updated profile for ${editName}.`
        )
      );
    } catch (err) {
      setEditError(
        err instanceof ApiError
          ? err.message
          : bi('স্টাফের তথ্য আপডেট করা যায়নি।', 'Could not update staff details.')
      );
    } finally {
      setEditingStaff(false);
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    setResetting(true);
    try {
      await api.updateStaffPassword(token, resetTarget.id, newPassword);
      const targetName = resetTarget.name;
      setResetTarget(null);
      setNewPassword('');
      onNotify(
        bi(
          `${targetName}-এর পাসওয়ার্ড আপডেট করা হয়েছে।`,
          `Password updated for ${targetName}.`
        )
      );
    } catch (err) {
      setResetError(
        err instanceof ApiError
          ? err.message
          : bi('পাসওয়ার্ড আপডেট করা যায়নি।', 'Could not update password.')
      );
    } finally {
      setResetting(false);
    }
  }

  async function handleDeleteStaff() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteStaff(token, deleteTarget.id);
      const removedName = deleteTarget.name;
      setDeleteTarget(null);
      await onReloadStaff();
      onNotify(
        bi(
          `${removedName}-এর অ্যাকাউন্ট মুছে ফেলা হয়েছে।`,
          `Deleted account for ${removedName}.`
        )
      );
    } catch (err) {
      onNotify(
        err instanceof ApiError
          ? err.message
          : bi('স্টাফ মুছে ফেলা যায়নি।', 'Could not delete staff member.')
      );
    } finally {
      setDeleting(false);
    }
  }

  function handleCopyCredentials() {
    if (!createdCreds) return;
    const text = bi(
      `স্টাফ লগইন তথ্য\nনাম: ${createdCreds.name}\nমোবাইল: ${createdCreds.phone}\nইমেইল: ${createdCreds.email}\nপাসওয়ার্ড: ${createdCreds.password}`,
      `Staff Login Credentials\nName: ${createdCreds.name}\nMobile: ${createdCreds.phone}\nEmail: ${createdCreds.email}\nPassword: ${createdCreds.password}`
    );
    navigator.clipboard?.writeText(text).then(() => {
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2000);
    });
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Studio Ledger / {bi('কর্মচারী ও স্টাফ', 'Employees & Staff')}
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            {isAdmin
              ? bi('কর্মচারী ও কাজের হিসাব', 'Staff & Work Summary')
              : bi('আমার প্রোফাইল ও হিসাব', 'My Profile & Totals')}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {isAdmin
              ? bi(
                  'কে কত টাকার কাজ করেছে দেখুন, কাজের শিট খুলুন এবং নতুন স্টাফ ক্রেডেনশিয়াল তৈরি করুন।',
                  'See how much each employee earned, open their work sheets, and manage staff credentials.'
                )
              : bi(
                  'আপনার মোট কাজের টাকার হিসাব এবং সরাসরি কাজের শিট খোলার বাটন।',
                  'Your combined work totals and quick access to your work sheets.'
                )}
          </p>
        </div>

        {isAdmin && (
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setShowAddModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {bi('নতুন স্টাফ যোগ করুন', 'Add New Staff')}
          </button>
        )}
      </div>

      {/* Period Filter Bar */}
      <DateFilterBar filter={filter} onChangeFilter={onChangeFilter} />

      {/* Recently Created Credentials Banner */}
      {createdCreds && (
        <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/40 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-emerald-950 dark:text-emerald-200">
              {bi(
                `স্টাফ ক্রেডেনশিয়াল তৈরি সম্পন্ন: ${createdCreds.name}`,
                `Staff credentials created: ${createdCreds.name}`
              )}
            </p>
            <p className="text-xs text-emerald-900 dark:text-emerald-300 font-mono">
              {bi('মোবাইল:', 'Mobile:')} {createdCreds.phone} ·{' '}
              {bi('ইমেইল:', 'Email:')} {createdCreds.email} ·{' '}
              {bi('পাসওয়ার্ড:', 'Password:')} {createdCreds.password}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopyCredentials}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-xs font-medium text-emerald-900 dark:text-emerald-200 hover:bg-emerald-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              {copiedCreds ? (
                <>
                  <Check className="w-3.5 h-3.5" /> {bi('কপি হয়েছে', 'Copied')}
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />{' '}
                  {bi('ক্রেডেনশিয়াল কপি', 'Copy Credentials')}
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => setCreatedCreds(null)}
              aria-label="Close banner"
              className="p-1.5 rounded-lg text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Search & Summary Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={bi(
              'নাম, মোবাইল বা ইমেইল দিয়ে খুঁজুন...',
              'Search by name, mobile, or email...'
            )}
            className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#131B2E] text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
          />
        </div>

        <div className="text-sm text-slate-600 dark:text-slate-400 flex items-center gap-2 shrink-0">
          <span>
            {bi('মোট কর্মচারী:', 'Total Staff:')} {formatCount(filteredStaff.length)}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {bi('সর্বমোট কাজ:', 'Combined Total:')}{' '}
            <strong className="font-mono tabular-nums text-slate-950 dark:text-white">
              {formatBdt(combinedTotal)}
            </strong>
          </span>
        </div>
      </div>

      {/* Staff Directory Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#131B2E] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="bg-slate-50 dark:bg-[#0F172A] border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-600 dark:text-slate-300">
                <th className="py-3 px-4 w-12 text-center border-r border-slate-200/80 dark:border-slate-800">
                  {bi('ক্রমিক', 'SL')}
                </th>
                <th className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800">
                  {bi('কর্মচারীর নাম', 'Employee Name')}
                </th>
                <th className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800">
                  {bi('মোবাইল নম্বর', 'Mobile Number')}
                </th>
                <th className="py-3 px-4 border-r border-slate-200/80 dark:border-slate-800">
                  {bi('ইমেইল', 'Email')}
                </th>
                <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800">
                  {bi('ইমেজ সংখ্যা', 'Images')}
                </th>
                <th className="py-3 px-4 text-right border-r border-slate-200/80 dark:border-slate-800">
                  {bi('মোট কাজের টাকা (৳)', 'Total Amount (৳)')}
                </th>
                <th className="py-3 px-4 text-right">
                  {bi('কাজের শিট ও অ্যাকশন', 'Work Sheet & Actions')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/80 dark:divide-slate-800 text-sm">
              {loading && staffList.length === 0 ? (
                [1, 2, 3].map((idx) => (
                  <tr key={idx}>
                    <td colSpan={7} className="p-4">
                      <div className="h-7 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : filteredStaff.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-14 px-6 text-center">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                      {search
                        ? bi(
                            'আপনার সার্চের সাথে কোনো কর্মচারী পাওয়া যায়নি।',
                            'No employees matched your search.'
                          )
                        : bi(
                            'এখনও কোনো কর্মচারী যোগ করা হয়নি।',
                            'No staff members added yet.'
                          )}
                    </p>
                    {isAdmin && !search && (
                      <button
                        type="button"
                        onClick={() => setShowAddModal(true)}
                        className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] text-white text-xs font-medium hover:bg-[#4B42D1] transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {bi('প্রথম স্টাফ যোগ করুন', 'Add First Staff')}
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredStaff.map((member, idx) => (
                  <tr
                    key={member.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <td className="py-3 px-4 text-center font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums border-r border-slate-200/70 dark:border-slate-800">
                      {idx + 1}
                    </td>
                    <td className="py-3 px-4 border-r border-slate-200/70 dark:border-slate-800">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-indigo-50 dark:bg-[#1E293B] text-[#5B52E5] dark:text-[#60A5FA] text-xs font-semibold flex items-center justify-center shrink-0">
                          {getInitials(member.name)}
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {member.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            {formatCount(member.sheetCount ?? 0)}{' '}
                            {bi('শিট', 'sheets')} ·{' '}
                            {bi('সর্বশেষ কাজ:', 'Last work:')}{' '}
                            {formatDisplayDate(member.lastWorkDate)}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 tabular-nums border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                      {member.phone}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-400 border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                      {member.email}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm text-slate-700 dark:text-slate-300 tabular-nums border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                      {formatCount(member.totalImages)}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm font-semibold text-slate-950 dark:text-white tabular-nums border-r border-slate-200/70 dark:border-slate-800 whitespace-nowrap">
                      {formatBdt(member.totalAmount)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenWorkSheet(member)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EEF2FF] dark:bg-[#1E293B] text-[#4338CA] dark:text-[#60A5FA] hover:bg-[#E0E7FF] dark:hover:bg-slate-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Table2 className="w-3.5 h-3.5" />
                          {bi('কাজের শিট দেখুন', 'View Sheets')}
                        </button>

                        {isAdmin && member.role === 'staff' && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditTarget(member);
                                setEditName(member.name);
                                setEditPhone(member.phone);
                                setEditEmail(member.email);
                                setEditError(null);
                              }}
                              title={bi(
                                'তথ্য এডিট করুন (নাম, মোবাইল, ইমেইল)',
                                'Edit Info (Name, Mobile, Email)'
                              )}
                              aria-label={bi('তথ্য এডিট করুন', 'Edit staff info')}
                              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setResetTarget(member);
                                setNewPassword('');
                                setResetError(null);
                              }}
                              title={bi('পাসওয়ার্ড পরিবর্তন', 'Change Password')}
                              aria-label={bi('পাসওয়ার্ড পরিবর্তন', 'Change password')}
                              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                            >
                              <KeyRound className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(member)}
                              title={bi('স্টাফ মুছুন', 'Delete Staff')}
                              aria-label={bi('স্টাফ মুছুন', 'Delete staff')}
                              className="p-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Staff Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-staff-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="add-staff-title"
                  className="text-lg font-bold text-slate-900 dark:text-white"
                >
                  {bi('নতুন স্টাফ ক্রেডেনশিয়াল তৈরি', 'Create Staff Credentials')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {bi(
                    'কর্মচারীর নাম, মোবাইল নম্বর, ইমেইল ও পাসওয়ার্ড দিয়ে অ্যাকাউন্ট তৈরি করুন।',
                    'Create a login account with name, mobile number, email, and password.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleCreateStaff} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('কর্মচারীর নাম', 'Employee Name')}
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={bi('যেমন: তানভীর আহমেদ', 'e.g. Tanvir Ahmed')}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('মোবাইল নম্বর', 'Mobile Number')}
                </label>
                <input
                  type="tel"
                  required
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="017XXXXXXXX"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('ইমেইল', 'Email')}
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="staff@studio.com"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('লগইন পাসওয়ার্ড', 'Login Password')}
                </label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={bi(
                      'কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন',
                      'Minimum 6 characters'
                    )}
                    className="w-full h-10 pl-3.5 pr-10 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    {showPass ? (
                      <EyeOff className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {bi('বাতিল', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={savingStaff}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium disabled:opacity-50 cursor-pointer"
                >
                  {savingStaff && <Loader2 className="w-4 h-4 animate-spin" />}
                  {bi('স্টাফ তৈরি করুন', 'Create Staff')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Staff Modal */}
      {editTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-staff-title"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="edit-staff-title"
                  className="text-lg font-bold text-slate-900 dark:text-white"
                >
                  {bi('কর্মচারীর তথ্য এডিট করুন', 'Edit Employee Details')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {bi(
                    'কর্মচারীর নাম, মোবাইল নম্বর এবং ইমেইল পরিবর্তন করুন।',
                    'Update the employee’s name, mobile number, and email address.'
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditTarget(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{editError}</span>
              </div>
            )}

            <form onSubmit={handleUpdateStaff} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('কর্মচারীর নাম', 'Employee Name')}
                </label>
                <input
                  type="text"
                  required
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  placeholder={bi('কর্মচারীর নাম লিখুন', 'Enter employee name')}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('মোবাইল নম্বর', 'Mobile Number')}
                </label>
                <input
                  type="tel"
                  required
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value)}
                  placeholder="017XXXXXXXX"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('ইমেইল', 'Email')}
                </label>
                <input
                  type="email"
                  required
                  value={editEmail}
                  onChange={(e) => setEditEmail(e.target.value)}
                  placeholder="staff@studio.com"
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {bi('বাতিল', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={editingStaff}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium disabled:opacity-50 cursor-pointer"
                >
                  {editingStaff && <Loader2 className="w-4 h-4 animate-spin" />}
                  {bi('আপডেট করুন', 'Save Changes')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {bi('পাসওয়ার্ড পরিবর্তন করুন', 'Change Password')}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {resetTarget.name} · {resetTarget.phone}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {resetError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-xs text-red-700 dark:text-red-300">
                {resetError}
              </div>
            )}

            <form onSubmit={handleResetPassword} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {bi('নতুন পাসওয়ার্ড', 'New Password')}
                </label>
                <input
                  type="text"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={bi('নতুন পাসওয়ার্ড লিখুন', 'Enter new password')}
                  className="w-full h-10 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
                />
              </div>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {bi('বাতিল', 'Cancel')}
                </button>
                <button
                  type="submit"
                  disabled={resetting}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  {resetting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {bi('সংরক্ষণ করুন', 'Save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Staff Confirmation Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-[#131B2E] border border-slate-200 dark:border-slate-800 shadow-xl p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900 dark:text-white">
              {bi('স্টাফ মুছে ফেলতে চান?', 'Delete Staff Member?')}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {bi(
                `${deleteTarget.name}-এর অ্যাকাউন্ট মুছে ফেললে তার সব কাজের রেকর্ডও মুছে যাবে। এই কাজটি আর ফিরিয়ে আনা যাবে না।`,
                `Deleting ${deleteTarget.name} will permanently remove their account and all associated work records. This action cannot be undone.`
              )}
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {bi('বাতিল', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeleteStaff}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {bi('মুছে ফেলুন', 'Delete')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
