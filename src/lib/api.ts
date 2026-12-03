import type {
  AuthUser,
  DashboardData,
  DbStatus,
  PaymentStatus,
  StaffSummary,
  WorkEntriesPage,
  WorkEntry,
  WorkSheetsPage,
  WorkSheetSummary,
} from '../types.ts';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'StudioLedger',
  };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers,
    credentials: 'include',
    signal: options.signal,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      typeof data?.error === 'string' ? data.error : 'অনুরোধটি সম্পন্ন করা যায়নি।',
      res.status
    );
  }
  return data as T;
}

export const api = {
  getAuthStatus: () => request<DbStatus>('/api/auth/status'),

  adminSignUp: (payload: {
    name: string;
    phone: string;
    email: string;
    password: string;
  }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/admin-signup', {
      method: 'POST',
      body: payload,
    }),

  login: (payload: { identifier: string; password: string }) =>
    request<{ token: string; user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: payload,
    }),

  getMe: (token?: string) =>
    request<{ user: AuthUser; token: string }>('/api/auth/me', { token }),

  logout: (token?: string | null) =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
      token,
    }),

  getDashboard: (
    token: string,
    params: {
      range: 7 | 30 | 90;
      startDate?: string;
      endDate?: string;
      fresh?: boolean;
    },
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams();
    qs.set('range', String(params.range));
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    if (params.fresh) qs.set('fresh', '1');
    return request<DashboardData>(`/api/dashboard?${qs.toString()}`, {
      token,
      signal,
    });
  },

  getStaff: (
    token: string,
    params?: {
      startDate?: string;
      endDate?: string;
      fresh?: boolean;
      limit?: number;
      offset?: number;
    },
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams();
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.fresh) qs.set('fresh', '1');
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    if (typeof params?.offset === 'number') qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ staff: StaffSummary[] }>(`/api/staff${suffix}`, {
      token,
      signal,
    });
  },

  createStaff: (
    token: string,
    payload: { name: string; phone: string; email: string; password: string }
  ) =>
    request<{ staff: StaffSummary }>('/api/staff', {
      method: 'POST',
      token,
      body: payload,
    }),

  updateStaff: (
    token: string,
    staffId: string,
    payload: { name: string; phone: string; email: string }
  ) =>
    request<{ staff: AuthUser }>(`/api/staff/${encodeURIComponent(staffId)}`, {
      method: 'PATCH',
      token,
      body: payload,
    }),

  updateStaffPassword: (token: string, staffId: string, password: string) =>
    request<{ ok: boolean }>(`/api/staff/${encodeURIComponent(staffId)}/password`, {
      method: 'PATCH',
      token,
      body: { password },
    }),

  deleteStaff: (token: string, staffId: string) =>
    request<{ ok: boolean }>(`/api/staff/${encodeURIComponent(staffId)}`, {
      method: 'DELETE',
      token,
    }),

  getWorkSheets: (
    token: string,
    params?: {
      employeeId?: string;
      startDate?: string;
      endDate?: string;
      search?: string;
      limit?: number;
      offset?: number;
      fresh?: boolean;
    },
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams();
    if (params?.employeeId) qs.set('employeeId', params.employeeId);
    if (params?.startDate) qs.set('startDate', params.startDate);
    if (params?.endDate) qs.set('endDate', params.endDate);
    if (params?.search) qs.set('search', params.search);
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    if (typeof params?.offset === 'number') qs.set('offset', String(params.offset));
    if (params?.fresh) qs.set('fresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<WorkSheetsPage>(`/api/work-sheets${suffix}`, {
      token,
      signal,
    });
  },

  createWorkSheet: (
    token: string,
    payload: { name: string; employeeId?: string }
  ) =>
    request<{ sheet: WorkSheetSummary }>('/api/work-sheets', {
      method: 'POST',
      token,
      body: payload,
    }),

  renameWorkSheet: (token: string, sheetId: string, name: string) =>
    request<{ sheet: { id: string; name: string } }>(
      `/api/work-sheets/${encodeURIComponent(sheetId)}`,
      {
        method: 'PATCH',
        token,
        body: { name },
      }
    ),

  updateWorkSheetPaymentStatus: (
    token: string,
    sheetId: string,
    paymentStatus: PaymentStatus
  ) =>
    request<{ sheet: { id: string; paymentStatus: PaymentStatus } }>(
      `/api/work-sheets/${encodeURIComponent(sheetId)}/payment-status`,
      {
        method: 'PATCH',
        token,
        body: { paymentStatus },
      }
    ),

  deleteWorkSheet: (token: string, sheetId: string) =>
    request<{ ok: boolean }>(`/api/work-sheets/${encodeURIComponent(sheetId)}`, {
      method: 'DELETE',
      token,
    }),

  getWorkEntries: (
    token: string,
    params: {
      employeeId?: string;
      sheetId?: string;
      search?: string;
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
      fresh?: boolean;
    } = {},
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams();
    if (params.employeeId) qs.set('employeeId', params.employeeId);
    if (params.sheetId) qs.set('sheetId', params.sheetId);
    if (params.search) qs.set('search', params.search);
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    if (typeof params.limit === 'number') qs.set('limit', String(params.limit));
    if (typeof params.offset === 'number') qs.set('offset', String(params.offset));
    if (params.fresh) qs.set('fresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<WorkEntriesPage>(`/api/work-entries${suffix}`, {
      token,
      signal,
    });
  },

  createWorkEntry: (
    token: string,
    payload: {
      sheetId: string;
      description: string;
      workType: string;
      imageItem: string;
      imageQty: number;
      rate: number;
      workDate: string;
    }
  ) =>
    request<{ entry: WorkEntry }>('/api/work-entries', {
      method: 'POST',
      token,
      body: payload,
    }),

  updateWorkEntry: (
    token: string,
    id: string,
    payload: {
      description: string;
      workType: string;
      imageItem: string;
      imageQty: number;
      rate: number;
      workDate: string;
    }
  ) =>
    request<{ entry: WorkEntry }>(`/api/work-entries/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      token,
      body: payload,
    }),

  deleteWorkEntry: (token: string, id: string) =>
    request<{ ok: boolean }>(`/api/work-entries/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      token,
    }),
};
