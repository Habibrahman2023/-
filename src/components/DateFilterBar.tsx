import React, { useMemo } from 'react';
import { Calendar, RotateCcw } from 'lucide-react';
import { formatDisplayDate } from '../lib/format.ts';
import { useLanguage } from '../lib/i18n.tsx';
import type { DashboardFilter, DashboardFilterPreset } from '../types.ts';

export const FILTER_PRESETS: Array<{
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

export function computePresetDates(
  preset: DashboardFilterPreset
): DashboardFilter {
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

export function getActiveFilterLabel(
  filter: DashboardFilter,
  bi: (bn: string, en: string) => string
): string {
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
}

interface DateFilterBarProps {
  filter: DashboardFilter;
  onChangeFilter: (filter: DashboardFilter) => void;
}

export function DateFilterBar({ filter, onChangeFilter }: DateFilterBarProps) {
  const { bi } = useLanguage();
  const isFiltered = filter.preset !== 'all' && Boolean(filter.startDate);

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

  return (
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
                onClick={() => onChangeFilter(computePresetDates(preset.id))}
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
            onChange={(e) => handleCustomStartChange(e.target.value)}
            className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-xs font-mono text-slate-800 dark:text-slate-100 dark:[color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
          />
          <span className="text-xs text-slate-400 dark:text-slate-500">—</span>
          <input
            type="date"
            aria-label={bi('শেষ তারিখ', 'End date')}
            title={bi('শেষ তারিখ (পর্যন্ত)', 'End Date (To)')}
            value={filter.endDate ?? ''}
            onChange={(e) => handleCustomEndChange(e.target.value)}
            className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0F172A] text-xs font-mono text-slate-800 dark:text-slate-100 dark:[color-scheme:dark] focus:outline-none focus:ring-2 focus:ring-[#5B52E5]/20 focus:border-[#5B52E5]"
          />
        </div>
      </div>
    </div>
  );
}
