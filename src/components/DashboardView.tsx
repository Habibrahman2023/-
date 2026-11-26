import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  RotateCcw,
  Table2,
  Users,
} from 'lucide-react';
import {
  formatBdt,
  formatCount,
  formatDisplayDate,
  getInitials,
} from '../lib/format.ts';
import { useLanguage } from '../lib/i18n.tsx';
import type {
  AuthUser,
  DashboardData,
  DashboardFilter,
  DashboardFilterPreset,
} from '../types.ts';

interface DashboardViewProps {
  user: AuthUser;
  data: DashboardData | null;
  loading: boolean;
  range: 7 | 30 | 90;
  filter: DashboardFilter;
  onChangeRange: (range: 7 | 30 | 90) => void;
  onChangeFilter: (filter: DashboardFilter) => void;
  onOpenStaffSection: () => void;
  onOpenEmployeeSheet: (employeeId: string, employeeName: string) => void;
  onOpenMySheet: () => void;
}

const FILTER_PRESETS: Array<{
  id: DashboardFilterPreset;
  bn: string;
  en: string;
}> = [
  { id: 'all', bn: 'সব সময়', en: 'All Time' },
  { id: 'today', bn: 'আজকের দিন', en: 'Today' },
  { id: 'yesterday', bn: 'গতকাল', en: 'Yesterday' },
  { id: 'day_before_yesterday', bn: 'গত পরশু', en: '2 Days Ago' },
  { id: 'this_week', bn: 'এই সপ্তাহ', en: 'This Week' },
  { id: 'last_week', bn: 'গত সপ্তাহ', en: 'Last Week' },
  { id: 'two_weeks_ago', bn: 'পরশু সপ্তাহ', en: '2 Weeks Ago' },
  { id: 'this_month', bn: 'এই মাস', en: 'This Month' },
  { id: 'last_month', bn: 'গত মাস', en: 'Last Month' },
  { id: 'two_months_ago', bn: 'তার আগের মাস', en: '2 Months Ago' },
];

function toLocalIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(base: Date, days: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

// Standard Bangladesh work week: Saturday (6) to Friday (5)
function getWeekStartSaturday(base: Date): Date {
  const diffToSaturday = (base.getDay() + 1) % 7;
  return addDays(base, -diffToSaturday);
}

function computePresetDates(preset: DashboardFilterPreset): DashboardFilter {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  switch (preset) {
    case 'all':
      return { preset: 'all' };
    case 'today': {
      const iso = toLocalIso(today);
      return { preset, startDate: iso, endDate: iso };
    }
    case 'yesterday': {
      const iso = toLocalIso(addDays(today, -1));
      return { preset, startDate: iso, endDate: iso };
    }
    case 'day_before_yesterday': {
      const iso = toLocalIso(addDays(today, -2));
      return { preset, startDate: iso, endDate: iso };
    }
    case 'this_week': {
      const start = getWeekStartSaturday(today);
      const end = addDays(start, 6);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    case 'last_week': {
      const start = addDays(getWeekStartSaturday(today), -7);
      const end = addDays(start, 6);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    case 'two_weeks_ago': {
      const start = addDays(getWeekStartSaturday(today), -14);
      const end = addDays(start, 6);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    case 'this_month': {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    case 'last_month': {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const end = new Date(today.getFullYear(), today.getMonth(), 0);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    case 'two_months_ago': {
      const start = new Date(today.getFullYear(), today.getMonth() - 2, 1);
      const end = new Date(today.getFullYear(), today.getMonth() - 1, 0);
      return { preset, startDate: toLocalIso(start), endDate: toLocalIso(end) };
    }
    default:
      return { preset: 'all' };
  }
}

export function DashboardView({
  user,
  data,
  loading,
  range,
  filter,
  onChangeRange,
  onChangeFilter,
  onOpenStaffSection,
  onOpenEmployeeSheet,
  onOpenMySheet,
}: DashboardViewProps) {
  const { bi } = useLanguage();
  const isAdmin = user.role === 'admin';
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const isFiltered = filter.preset !== 'all' && Boolean(filter.startDate);

  const activeFilterLabel = useMemo(() => {
    if (filter.preset === 'custom') {
      if (
        filter.startDate &&
        filter.endDate &&
        filter.startDate !== filter.endDate
      ) {
        return `${formatDisplayDate(filter.startDate)} – ${formatDisplayDate(filter.endDate)}`;
      }
      if (filter.startDate) {
        return formatDisplayDate(filter.startDate);
      }
      return bi('নির্দিষ্ট তারিখ', 'Custom Date');
    }
    const found = FILTER_PRESETS.find((p) => p.id === filter.preset);
    return found ? bi(found.bn, found.en) : bi('সব সময়', 'All Time');
  }, [filter, bi]);

  const dateRangeDisplay = useMemo(() => {
    if (!filter.startDate) return null;
    if (!filter.endDate || filter.startDate === filter.endDate) {
      return formatDisplayDate(filter.startDate);
    }
    return `${formatDisplayDate(filter.startDate)} – ${formatDisplayDate(filter.endDate)}`;
  }, [filter.startDate, filter.endDate]);

  function handleCustomStartChange(value: string) {
    if (!value) {
      onChangeFilter({ preset: 'all' });
      return;
    }
    const nextEnd =
      filter.preset === 'custom' && filter.endDate && filter.endDate >= value
        ? filter.endDate
        : value;
    onChangeFilter({
      preset: 'custom',
      startDate: value,
      endDate: nextEnd,
    });
  }

  function handleCustomEndChange(value: string) {
    if (!value) {
      if (filter.startDate) {
        onChangeFilter({
          preset: 'custom',
          startDate: filter.startDate,
          endDate: filter.startDate,
        });
      } else {
        onChangeFilter({ preset: 'all' });
      }
      return;
    }
    const baseStart = filter.startDate || value;
    if (value < baseStart) {
      onChangeFilter({
        preset: 'custom',
        startDate: value,
        endDate: baseStart,
      });
    } else {
      onChangeFilter({
        preset: 'custom',
        startDate: baseStart,
        endDate: value,
      });
    }
  }

  const chartGeometry = useMemo(() => {
    const series = data?.dailySeries ?? [];
    const width = 680;
    const height = 220;
    const padLeft = 56;
    const padRight = 18;
    const padTop = 18;
    const padBottom = 32;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;

    const maxVal = Math.max(...series.map((d) => d.amount), 100);
    const yTicks = [0, Math.round(maxVal * 0.5), Math.round(maxVal)];

    const points = series.map((d, i) => {
      const x =
        series.length <= 1
          ? padLeft + plotW / 2
          : padLeft + (i / (series.length - 1)) * plotW;
      const y = padTop + plotH - (d.amount / maxVal) * plotH;
      return { x, y, ...d };
    });

    const linePath =
      points.length > 1
        ? points
            .map(
              (p, idx) =>
                `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`
            )
            .join(' ')
        : '';

    const areaPath =
      points.length > 1
        ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(
            padTop + plotH
          ).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
        : '';

    const labelStep = Math.max(1, Math.floor(points.length / 6));

    return {
      width,
      height,
      padLeft,
      padTop,
      plotH,
      plotW,
      maxVal,
      yTicks,
      points,
      linePath,
      areaPath,
      labelStep,
    };
  }, [data]);

  const activePoint =
    hoveredIdx !== null && chartGeometry.points[hoveredIdx]
      ? chartGeometry.points[hoveredIdx]
      : null;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Studio Ledger /{' '}
            {isAdmin
              ? bi('অ্যাডমিন ওভারভিউ', 'Admin Overview')
              : bi('আমার ওভারভিউ', 'My Overview')}
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1 [text-wrap:balance]">
            {isAdmin
              ? bi('মোট কাজের টাকার হিসাব', 'Total Work Revenue')
              : bi(`স্বাগতম, ${user.name}`, `Welcome, ${user.name}`)}
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            {isAdmin
              ? bi(
                  'সকল কর্মচারীর করা কাজের সর্বমোট টাকার হিসাব দিন, সপ্তাহ, মাস বা তারিখ অনুযায়ী দেখুন।',
                  'Track combined work value across all staff by day, week, month, or custom date.'
                )
              : bi(
                  'আপনার করা কাজের টাকার হিসাব দিন, সপ্তাহ, মাস বা নির্দিষ্ট তারিখ অনুযায়ী দেখুন।',
                  'Track your completed work value by day, week, month, or custom date.'
                )}
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {isAdmin ? (
            <button
              type="button"
              onClick={onOpenStaffSection}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Users className="w-4 h-4" />
              {bi('কর্মচারী সেকশন', 'Staff Section')}
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenMySheet}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B52E5] hover:bg-[#4B42D1] text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Table2 className="w-4 h-4" />
              {bi('কাজের শিটে যান', 'Open Work Sheets')}
            </button>
          )}
        </div>
      </div>

      {/* Dashboard Date Filter Bar */}
      <div className="rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#131B2E] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
            <Calendar className="w-4 h-4 text-[#5B52E5] dark:text-[#60A5FA]" />
            <span>{bi('সময় অনুযায়ী ফিল্টার', 'Filter by Period')}</span>
            {dateRangeDisplay && (
              <>
                <span
                  className="text-slate-300 dark:text-slate-600"
                  aria-hidden="true"
                >
                  ·
                </span>
                <span className="font-mono font-medium text-[#5B52E5] dark:text-[#60A5FA]">
                  {dateRangeDisplay}
                </span>
              </>
            )}
          </div>

          {isFiltered && (
            <button
              type="button"
              onClick={() => onChangeFilter({ preset: 'all' })}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              {bi('ফিল্টার রিসেট (সব সময়)', 'Reset Filter (All Time)')}
            </button>
          )}
        </div>

        {/* Preset Buttons + Inline Custom Date Picker Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {FILTER_PRESETS.map((preset) => {
              const active = filter.preset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setHoveredIdx(null);
                    onChangeFilter(computePresetDates(preset.id));
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-[#5B52E5] text-white shadow-xs'
                      : 'bg-slate-100/90 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300 hover:bg-slate-200/80 dark:hover:bg-slate-700/80 hover:text-slate-950 dark:hover:text-white'
                  }`}
                >
                  {bi(preset.bn, preset.en)}
                </button>
              );
            })}
          </div>

          {/* Inline Custom Date Picker */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
              {bi('তারিখ:', 'Date:')}
            </span>
            <input
              type="date"
              aria-label={bi('শুরু তারিখ', 'Start date')}
              title={bi('শুরু তারিখ (হতে)', 'Start Date (From)')}
              value={filter.startDate ?? ''}
              onChange={(e) => {
                setHoveredIdx(null);
                handleCustomStartChange(e.target.value);
              }}
              className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-xs font-mono text-slate-800 dark:text-slate-100 dark:[color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
            />
            <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
            <input
              type="date"
              aria-label={bi('শেষ তারিখ', 'End date')}
              title={bi('শেষ তারিখ (পর্যন্ত)', 'End Date (To)')}
              value={filter.endDate ?? ''}
              onChange={(e) => {
                setHoveredIdx(null);
                handleCustomEndChange(e.target.value);
              }}
              className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-xs font-mono text-slate-800 dark:text-slate-100 dark:[color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
            />
          </div>
        </div>
      </div>

      {/* Primary Focal Anchor: Total Work Value (BDT) */}
      <div className="rounded-2xl border border-indigo-100 dark:border-slate-800 bg-gradient-to-br from-[#F4F3FF] via-white to-[#F2FBF8] dark:from-[#161F38] dark:via-[#131B2E] dark:to-[#112432] p-6 sm:p-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
              {isFiltered
                ? isAdmin
                  ? bi(
                      `সকল কর্মচারীর মোট কাজ — ${activeFilterLabel}`,
                      `Combined Staff Work — ${activeFilterLabel}`
                    )
                  : bi(
                      `আমার মোট কাজ — ${activeFilterLabel}`,
                      `My Work Total — ${activeFilterLabel}`
                    )
                : isAdmin
                  ? bi(
                      'সকল কর্মচারীর মোট কাজ (Grand Total)',
                      'Grand Total Across All Staff'
                    )
                  : bi('আমার মোট কাজের পরিমাণ', 'My Total Work Value')}
            </p>

            {loading && !data ? (
              <div className="h-12 w-56 rounded-xl bg-slate-200/70 dark:bg-slate-800 animate-pulse" />
            ) : (
              <div className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-950 dark:text-white font-mono tabular-nums">
                {formatBdt(data?.totalAmount ?? 0)}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400 pt-1">
              {isFiltered ? (
                <span>
                  {bi('সব সময়ের সর্বমোট:', 'All-Time Total:')}{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatBdt(data?.allTimeAmount ?? 0)}
                  </strong>
                </span>
              ) : (
                <span>
                  {bi(`গত ${range} দিনে:`, `Last ${range} days:`)}{' '}
                  <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                    {formatBdt(data?.rangeAmount ?? 0)}
                  </strong>
                </span>
              )}
              <span aria-hidden="true">·</span>
              <span>
                {bi('মোট ইমেজ:', 'Total Images:')}{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatCount(data?.totalImages ?? 0)}
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {bi('মোট এন্ট্রি:', 'Entries:')}{' '}
                <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {formatCount(data?.totalEntries ?? 0)}
                </strong>
              </span>
              {isAdmin && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {bi('মোট কর্মচারী:', 'Total Staff:')}{' '}
                    <strong className="font-mono tabular-nums text-slate-900 dark:text-slate-100">
                      {formatCount(data?.staffCount ?? 0)}
                    </strong>
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-3">
            {isAdmin ? (
              <button
                type="button"
                onClick={onOpenStaffSection}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-[#1B2540] border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:border-indigo-300 dark:hover:border-indigo-500 hover:text-[#5B52E5] dark:hover:text-[#7AA7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {bi(
                  'কে কত টাকার কাজ করেছে দেখুন',
                  'View Breakdown by Staff'
                )}
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenMySheet}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-[#1B2540] border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-800 dark:text-slate-100 hover:border-indigo-300 dark:hover:border-indigo-500 hover:text-[#5B52E5] dark:hover:text-[#7AA7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {bi('নতুন কাজ যোগ করুন', 'Add New Work')}
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Activity Chart + Staff Quick Breakdown (Admin) */}
      <div
        className={`grid grid-cols-1 ${
          isAdmin ? 'xl:grid-cols-12' : ''
        } gap-6 items-stretch`}
      >
        {/* Daily Value Chart */}
        <div
          className={`${
            isAdmin ? 'xl:col-span-8' : ''
          } rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#131B2E] p-6 flex flex-col justify-between`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                {bi('দৈনিক কাজের টাকার গ্রাফ', 'Daily Work Value Trend')}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {activePoint
                  ? `${activePoint.label} · ${formatBdt(activePoint.amount)} · ${formatCount(
                      activePoint.images
                    )} ${bi('ইমেজ', 'images')}`
                  : isFiltered
                    ? `${activeFilterLabel}: ${formatBdt(data?.totalAmount ?? 0)}`
                    : bi(
                        `গত ${range} দিনের মোট কাজ: ${formatBdt(data?.rangeAmount ?? 0)}`,
                        `Last ${range} days total: ${formatBdt(data?.rangeAmount ?? 0)}`
                      )}
              </p>
            </div>

            {!isFiltered && (
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg">
                {([7, 30, 90] as const).map((days) => (
                  <button
                    key={days}
                    type="button"
                    onClick={() => onChangeRange(days)}
                    className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      range === days
                        ? 'bg-white dark:bg-[#1E293B] text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {days}D
                  </button>
                ))}
              </div>
            )}
          </div>

          {loading && !data ? (
            <div className="h-[220px] w-full rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse" />
          ) : (
            <div className="w-full overflow-x-auto">
              <svg
                viewBox={`0 0 ${chartGeometry.width} ${chartGeometry.height}`}
                className="w-full h-[220px] min-w-[440px]"
                onMouseLeave={() => setHoveredIdx(null)}
              >
                <defs>
                  <linearGradient id="workAmountFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#5B52E5" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#5B52E5" stopOpacity="0.01" />
                  </linearGradient>
                </defs>

                {/* Horizontal gridlines & Y ticks */}
                {chartGeometry.yTicks.map((tick, idx) => {
                  const y =
                    chartGeometry.padTop +
                    chartGeometry.plotH -
                    (tick / chartGeometry.maxVal) * chartGeometry.plotH;
                  return (
                    <g key={idx}>
                      <line
                        x1={chartGeometry.padLeft}
                        x2={chartGeometry.width - 18}
                        y1={y}
                        y2={y}
                        className="stroke-slate-200 dark:stroke-slate-800"
                        strokeDasharray="3 4"
                      />
                      <text
                        x={chartGeometry.padLeft - 8}
                        y={y + 4}
                        textAnchor="end"
                        className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
                      >
                        ৳{tick}
                      </text>
                    </g>
                  );
                })}

                {/* Single-Day Bar */}
                {chartGeometry.points.length === 1 &&
                  (() => {
                    const p = chartGeometry.points[0];
                    const barW = 48;
                    const barH = Math.max(
                      chartGeometry.padTop + chartGeometry.plotH - p.y,
                      p.amount > 0 ? 4 : 0
                    );
                    return (
                      <g>
                        <rect
                          x={p.x - barW / 2}
                          y={p.y}
                          width={barW}
                          height={barH}
                          rx={8}
                          fill="#5B52E5"
                          fillOpacity="0.85"
                        />
                        <text
                          x={p.x}
                          y={Math.max(p.y - 8, 12)}
                          textAnchor="middle"
                          className="fill-slate-800 dark:fill-slate-100 text-[11px] font-mono font-semibold"
                        >
                          {formatBdt(p.amount)}
                        </text>
                      </g>
                    );
                  })()}

                {/* Multi-day Area & Line */}
                {chartGeometry.areaPath && (
                  <path d={chartGeometry.areaPath} fill="url(#workAmountFill)" />
                )}
                {chartGeometry.linePath && (
                  <path
                    d={chartGeometry.linePath}
                    fill="none"
                    stroke="#5B52E5"
                    strokeWidth="2.25"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                )}

                {/* X Labels & Interactive Hover Targets */}
                {chartGeometry.points.map((p, idx) => {
                  const showLabel =
                    chartGeometry.points.length <= 7 ||
                    idx === 0 ||
                    idx === chartGeometry.points.length - 1 ||
                    idx % chartGeometry.labelStep === 0;
                  const isHovered = hoveredIdx === idx;
                  const hitW =
                    chartGeometry.plotW / Math.max(chartGeometry.points.length, 1);
                  return (
                    <g key={p.date}>
                      {showLabel && (
                        <text
                          x={p.x}
                          y={chartGeometry.height - 8}
                          textAnchor="middle"
                          className="fill-slate-400 dark:fill-slate-500 text-[10px]"
                        >
                          {p.label}
                        </text>
                      )}
                      {chartGeometry.points.length > 1 &&
                        chartGeometry.points.length <= 7 && (
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r="3.25"
                            fill="#5B52E5"
                            stroke="#FFFFFF"
                            strokeWidth="1.5"
                          />
                        )}
                      {isHovered && chartGeometry.points.length > 1 && (
                        <>
                          <line
                            x1={p.x}
                            x2={p.x}
                            y1={chartGeometry.padTop}
                            y2={chartGeometry.padTop + chartGeometry.plotH}
                            className="stroke-slate-300 dark:stroke-slate-700"
                            strokeDasharray="2 2"
                          />
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r="4.5"
                            fill="#5B52E5"
                            stroke="#FFFFFF"
                            strokeWidth="2"
                          />
                        </>
                      )}
                      <rect
                        x={p.x - hitW / 2}
                        y={chartGeometry.padTop}
                        width={Math.max(hitW, 8)}
                        height={chartGeometry.plotH}
                        fill="transparent"
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredIdx(idx)}
                      />
                    </g>
                  );
                })}
              </svg>
            </div>
          )}
        </div>

        {/* Admin: Per-Employee Quick Summary */}
        {isAdmin && (
          <div className="xl:col-span-4 rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#131B2E] p-6 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {bi('কর্মচারী ভিত্তিক মোট কাজ', 'Work by Employee')}
                </h2>
                {isFiltered && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {bi('ফিল্টার:', 'Filter:')} {activeFilterLabel}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={onOpenStaffSection}
                className="text-xs font-medium text-[#5B52E5] dark:text-[#60A5FA] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                {bi('সব দেখুন →', 'View All →')}
              </button>
            </div>

            {loading && !data ? (
              <div className="space-y-3">
                {[1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="h-12 rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse"
                  />
                ))}
              </div>
            ) : !data || data.staffBreakdown.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-4">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {bi(
                    'এখনও কোনো কর্মচারী যুক্ত করা হয়নি',
                    'No employees added yet'
                  )}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-4">
                  {bi(
                    'স্টাফ সেকশন থেকে কর্মচারীর অ্যাকাউন্ট তৈরি করলে তাদের হিসাব এখানে দেখাবে।',
                    'Create employee accounts in the Staff section to see their totals here.'
                  )}
                </p>
                <button
                  type="button"
                  onClick={onOpenStaffSection}
                  className="px-3.5 py-2 rounded-xl bg-[#5B52E5] text-white text-xs font-medium hover:bg-[#4B42D1] transition-colors cursor-pointer"
                >
                  {bi('স্টাফ যোগ করুন', 'Add Staff')}
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.staffBreakdown.map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    onClick={() => onOpenEmployeeSheet(member.id, member.name)}
                    className="w-full py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3 text-left hover:bg-slate-50/80 dark:hover:bg-slate-800/60 -mx-2 px-2 rounded-xl transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-full bg-indigo-50 dark:bg-[#1E293B] text-[#5B52E5] dark:text-[#60A5FA] font-semibold text-xs flex items-center justify-center shrink-0">
                        {getInitials(member.name)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {member.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {formatCount(member.totalImages)} {bi('ইমেজ', 'images')} ·{' '}
                          {member.entryCount} {bi('সারি', 'rows')}
                        </p>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-white">
                        {formatBdt(member.totalAmount)}
                      </p>
                      <p className="text-[11px] text-[#5B52E5] dark:text-[#60A5FA]">
                        {bi('শিট দেখুন', 'View Sheet')}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
