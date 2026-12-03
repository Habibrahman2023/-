export type UserRole = 'admin' | 'staff';

export interface AuthUser {
  id: string;
  name: string;
  phone: string;
  email: string;
  role: UserRole;
  createdAt: string;
}

export interface DbStatus {
  configured: boolean;
  connected: boolean;
  mode: 'postgres' | 'supabase-rest' | 'unconfigured';
  hasAdmin: boolean;
  error?: string;
}

export interface StaffSummary {
  id: string;
  name: string;
  phone: string;
  email: string;
  role: UserRole;
  createdAt: string;
  totalAmount: number;
  totalImages: number;
  entryCount: number;
  sheetCount: number;
  lastWorkDate: string | null;
}

export type PaymentStatus = 'paid' | 'unpaid';

export interface WorkSheetSummary {
  id: string;
  employeeId: string;
  name: string;
  paymentStatus: PaymentStatus;
  totalAmount: number;
  totalImages: number;
  entryCount: number;
  lastWorkDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkEntry {
  id: string;
  employeeId: string;
  sheetId: string | null;
  employeeName?: string;
  description: string;
  workType: string;
  imageItem: string;
  imageQty: number;
  rate: number;
  total: number;
  workDate: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkSheetsPage {
  sheets: WorkSheetSummary[];
  totalCount: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface WorkEntriesPage {
  entries: WorkEntry[];
  totalCount: number;
  totalImages: number;
  totalAmount: number;
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface DailySeriesPoint {
  date: string;
  label: string;
  amount: number;
  images: number;
}

export type DashboardFilterPreset =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'day_before_yesterday'
  | 'this_week'
  | 'last_week'
  | 'two_weeks_ago'
  | 'this_month'
  | 'last_month'
  | 'two_months_ago'
  | 'custom';

export interface DashboardFilter {
  preset: DashboardFilterPreset;
  startDate?: string;
  endDate?: string;
}

export interface DashboardData {
  scope: 'all' | 'self';
  rangeDays: number;
  startDate: string | null;
  endDate: string | null;
  totalAmount: number;
  allTimeAmount: number;
  rangeAmount: number;
  totalImages: number;
  totalEntries: number;
  staffCount: number;
  dailySeries: DailySeriesPoint[];
  staffBreakdown: Array<{
    id: string;
    name: string;
    phone: string;
    totalAmount: number;
    totalImages: number;
    entryCount: number;
  }>;
}
