import { Pool } from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  AuthUser,
  DailySeriesPoint,
  DashboardData,
  DbStatus,
  PaymentStatus,
  StaffSummary,
  UserRole,
  WorkEntry,
  WorkSheetSummary,
} from '../src/types.ts';

export interface UserRecord extends AuthUser {
  passwordHash: string;
}

const DATABASE_URL = (
  process.env.DATABASE_URL ||
  process.env.SUPABASE_DB_URL ||
  process.env.DIRECT_CONNECTION_STRING ||
  process.env.POSTGRES_URL ||
  ''
).trim();

const SUPABASE_URL = (
  process.env.SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL ||
  ''
).trim();

const SUPABASE_SERVICE_ROLE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

let pgPool: Pool | null = null;
let supabaseAdmin: SupabaseClient | null = null;
let schemaInitialized = false;

// Bounded in-memory TTL cache to reduce repeated read pressure on Supabase Free Tier
class TtlCache<T> {
  private store = new Map<string, { value: T; expiresAt: number }>();
  private maxEntries: number;
  private ttlMs: number;

  constructor(ttlMs: number, maxEntries = 300) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }
}

const userByIdCache = new TtlCache<UserRecord | null>(60_000, 250);
const readQueryCache = new TtlCache<unknown>(30_000, 400);

function invalidateDataCaches(): void {
  readQueryCache.clear();
}

function invalidateUserCache(userId?: string): void {
  if (userId) {
    userByIdCache.delete(userId);
  } else {
    userByIdCache.clear();
  }
}

function getConnectionMode(): 'postgres' | 'supabase-rest' | 'unconfigured' {
  if (DATABASE_URL) return 'postgres';
  if (SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY) return 'supabase-rest';
  return 'unconfigured';
}

function getPool(): Pool {
  if (!pgPool) {
    const isLocal =
      DATABASE_URL.includes('localhost') || DATABASE_URL.includes('127.0.0.1');
    pgPool = new Pool({
      connectionString: DATABASE_URL,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 15000,
      connectionTimeoutMillis: 8000,
      allowExitOnIdle: true,
    });
  }
  return pgPool;
}

function getSupabase(): SupabaseClient {
  if (!supabaseAdmin) {
    supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseAdmin;
}

export async function ensureSchema(): Promise<void> {
  const mode = getConnectionMode();
  if (mode !== 'postgres') return;
  if (schemaInitialized) return;

  const pool = getPool();
  await pool.query(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;

    CREATE TABLE IF NOT EXISTS app_users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'staff')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS work_sheets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('paid', 'unpaid')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE work_sheets
      ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('paid', 'unpaid'));

    CREATE INDEX IF NOT EXISTS idx_work_sheets_employee
      ON work_sheets (employee_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS work_entries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      sheet_id UUID REFERENCES work_sheets(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '',
      image_item TEXT NOT NULL DEFAULT '',
      image_qty INTEGER NOT NULL DEFAULT 0 CHECK (image_qty >= 0),
      rate NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (rate >= 0),
      total NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (total >= 0),
      work_date DATE NOT NULL DEFAULT CURRENT_DATE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE work_entries
      ADD COLUMN IF NOT EXISTS sheet_id UUID REFERENCES work_sheets(id) ON DELETE CASCADE;

    ALTER TABLE work_entries
      ADD COLUMN IF NOT EXISTS image_item TEXT NOT NULL DEFAULT '';

    CREATE INDEX IF NOT EXISTS idx_work_entries_employee_date
      ON work_entries (employee_id, work_date, created_at);

    CREATE INDEX IF NOT EXISTS idx_work_entries_work_date
      ON work_entries (work_date, employee_id);

    CREATE INDEX IF NOT EXISTS idx_work_entries_sheet_date
      ON work_entries (sheet_id, work_date, created_at);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_single_admin
      ON app_users (role)
      WHERE role = 'admin';
  `);

  // Automatically attach any legacy work_entries (sheet_id IS NULL) to a Default Sheet per employee
  const legacyRes = await pool.query(
    `SELECT DISTINCT employee_id FROM work_entries WHERE sheet_id IS NULL`
  );
  for (const row of legacyRes.rows) {
    const empId = String(row.employee_id);
    const existingSheet = await pool.query(
      `SELECT id FROM work_sheets WHERE employee_id = $1 ORDER BY created_at ASC LIMIT 1`,
      [empId]
    );
    let targetSheetId: string;
    if (existingSheet.rows[0]?.id) {
      targetSheetId = String(existingSheet.rows[0].id);
    } else {
      const inserted = await pool.query(
        `INSERT INTO work_sheets (employee_id, name) VALUES ($1, $2) RETURNING id`,
        [empId, 'সাধারণ শিট (Default Sheet)']
      );
      targetSheetId = String(inserted.rows[0].id);
    }
    await pool.query(
      `UPDATE work_entries SET sheet_id = $1 WHERE employee_id = $2 AND sheet_id IS NULL`,
      [targetSheetId, empId]
    );
  }

  schemaInitialized = true;
}

export async function getDbStatus(): Promise<DbStatus> {
  const mode = getConnectionMode();
  if (mode === 'unconfigured') {
    return {
      configured: false,
      connected: false,
      mode: 'unconfigured',
      hasAdmin: false,
    };
  }

  try {
    if (mode === 'postgres') {
      await ensureSchema();
      const adminCount = await countAdmins();
      return {
        configured: true,
        connected: true,
        mode: 'postgres',
        hasAdmin: adminCount > 0,
      };
    }

    const sb = getSupabase();
    const { count, error } = await sb
      .from('app_users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');

    if (error) {
      return {
        configured: true,
        connected: false,
        mode: 'supabase-rest',
        hasAdmin: false,
        error: error.message,
      };
    }

    return {
      configured: true,
      connected: true,
      mode: 'supabase-rest',
      hasAdmin: (count ?? 0) > 0,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      mode,
      hasAdmin: false,
      error: err instanceof Error ? err.message : 'Database connection error',
    };
  }
}

function mapUserRow(row: Record<string, unknown>): UserRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.phone),
    email: String(row.email),
    role: row.role === 'admin' ? 'admin' : 'staff',
    passwordHash: String(row.password_hash),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
  };
}

function mapWorkRow(row: Record<string, unknown>): WorkEntry {
  const rawDate = row.work_date;
  let workDate = '';
  if (rawDate instanceof Date) {
    workDate = rawDate.toISOString().slice(0, 10);
  } else {
    workDate = String(rawDate || '').slice(0, 10);
  }

  return {
    id: String(row.id),
    employeeId: String(row.employee_id),
    sheetId: row.sheet_id ? String(row.sheet_id) : null,
    employeeName: row.employee_name ? String(row.employee_name) : undefined,
    description: String(row.description ?? ''),
    imageItem: String(row.image_item ?? ''),
    imageQty: Number(row.image_qty ?? 0),
    rate: Number(row.rate ?? 0),
    total: Number(row.total ?? 0),
    workDate,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

export async function countAdmins(): Promise<number> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `SELECT COUNT(*)::int AS count FROM app_users WHERE role = 'admin'`
    );
    return Number(res.rows[0]?.count ?? 0);
  }
  if (mode === 'supabase-rest') {
    const { count, error } = await getSupabase()
      .from('app_users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'admin');
    if (error) throw new Error(error.message);
    return count ?? 0;
  }
  throw new Error('Supabase database is not configured.');
}

export async function findUserByIdentifier(identifier: string): Promise<UserRecord | null> {
  const cleanEmail = identifier.trim().toLowerCase();
  const cleanPhone = identifier.replace(/[\s\-()]/g, '').trim();
  const mode = getConnectionMode();

  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `SELECT id, name, phone, email, password_hash, role, created_at
       FROM app_users
       WHERE LOWER(email) = $1 OR phone = $2
       LIMIT 1`,
      [cleanEmail, cleanPhone]
    );
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    const byEmail = await sb
      .from('app_users')
      .select('id, name, phone, email, password_hash, role, created_at')
      .eq('email', cleanEmail)
      .maybeSingle();
    if (byEmail.error) throw new Error(byEmail.error.message);
    if (byEmail.data) return mapUserRow(byEmail.data);

    const byPhone = await sb
      .from('app_users')
      .select('id, name, phone, email, password_hash, role, created_at')
      .eq('phone', cleanPhone)
      .maybeSingle();
    if (byPhone.error) throw new Error(byPhone.error.message);
    return byPhone.data ? mapUserRow(byPhone.data) : null;
  }

  throw new Error('Supabase database is not configured.');
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  const cached = userByIdCache.get(id);
  if (cached !== undefined) {
    return cached;
  }

  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `SELECT id, name, phone, email, password_hash, role, created_at
       FROM app_users
       WHERE id = $1
       LIMIT 1`,
      [id]
    );
    const result = res.rows[0] ? mapUserRow(res.rows[0]) : null;
    userByIdCache.set(id, result);
    return result;
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('app_users')
      .select('id, name, phone, email, password_hash, role, created_at')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const result = data ? mapUserRow(data) : null;
    userByIdCache.set(id, result);
    return result;
  }

  throw new Error('Supabase database is not configured.');
}

export async function createUser(input: {
  name: string;
  phone: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}): Promise<AuthUser> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `INSERT INTO app_users (name, phone, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, phone, email, password_hash, role, created_at`,
      [input.name, input.phone, input.email, input.passwordHash, input.role]
    );
    const rec = mapUserRow(res.rows[0]);
    userByIdCache.set(rec.id, rec);
    invalidateDataCaches();
    return {
      id: rec.id,
      name: rec.name,
      phone: rec.phone,
      email: rec.email,
      role: rec.role,
      createdAt: rec.createdAt,
    };
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('app_users')
      .insert({
        name: input.name,
        phone: input.phone,
        email: input.email,
        password_hash: input.passwordHash,
        role: input.role,
      })
      .select('id, name, phone, email, password_hash, role, created_at')
      .single();
    if (error) throw new Error(error.message);
    const rec = mapUserRow(data);
    userByIdCache.set(rec.id, rec);
    invalidateDataCaches();
    return {
      id: rec.id,
      name: rec.name,
      phone: rec.phone,
      email: rec.email,
      role: rec.role,
      createdAt: rec.createdAt,
    };
  }

  throw new Error('Supabase database is not configured.');
}

export async function updateStaffProfile(input: {
  staffId: string;
  name: string;
  phone: string;
  email: string;
}): Promise<AuthUser | null> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `UPDATE app_users
       SET name = $1, phone = $2, email = $3
       WHERE id = $4 AND role = 'staff'
       RETURNING id, name, phone, email, password_hash, role, created_at`,
      [input.name, input.phone, input.email, input.staffId]
    );
    if (!res.rows[0]) return null;
    const rec = mapUserRow(res.rows[0]);
    userByIdCache.set(rec.id, rec);
    invalidateDataCaches();
    return {
      id: rec.id,
      name: rec.name,
      phone: rec.phone,
      email: rec.email,
      role: rec.role,
      createdAt: rec.createdAt,
    };
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('app_users')
      .update({
        name: input.name,
        phone: input.phone,
        email: input.email,
      })
      .eq('id', input.staffId)
      .eq('role', 'staff')
      .select('id, name, phone, email, password_hash, role, created_at')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    const rec = mapUserRow(data);
    userByIdCache.set(rec.id, rec);
    invalidateDataCaches();
    return {
      id: rec.id,
      name: rec.name,
      phone: rec.phone,
      email: rec.email,
      role: rec.role,
      createdAt: rec.createdAt,
    };
  }

  throw new Error('Supabase database is not configured.');
}

export async function updateStaffPassword(
  staffId: string,
  passwordHash: string
): Promise<boolean> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `UPDATE app_users
       SET password_hash = $1
       WHERE id = $2 AND role = 'staff'
       RETURNING id`,
      [passwordHash, staffId]
    );
    const updated = res.rowCount !== null && res.rowCount > 0;
    if (updated) invalidateUserCache(staffId);
    return updated;
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('app_users')
      .update({ password_hash: passwordHash })
      .eq('id', staffId)
      .eq('role', 'staff')
      .select('id');
    if (error) throw new Error(error.message);
    const updated = Array.isArray(data) && data.length > 0;
    if (updated) invalidateUserCache(staffId);
    return updated;
  }

  throw new Error('Supabase database is not configured.');
}

export async function deleteStaffUser(staffId: string): Promise<boolean> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `DELETE FROM app_users WHERE id = $1 AND role = 'staff' RETURNING id`,
      [staffId]
    );
    const deleted = res.rowCount !== null && res.rowCount > 0;
    if (deleted) {
      invalidateUserCache(staffId);
      invalidateDataCaches();
    }
    return deleted;
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('app_users')
      .delete()
      .eq('id', staffId)
      .eq('role', 'staff')
      .select('id');
    if (error) throw new Error(error.message);
    const deleted = Array.isArray(data) && data.length > 0;
    if (deleted) {
      invalidateUserCache(staffId);
      invalidateDataCaches();
    }
    return deleted;
  }

  throw new Error('Supabase database is not configured.');
}

export async function listStaffWithTotals(
  onlyUserId?: string,
  dateFilter?: { startDate: string; endDate: string },
  skipCache = false
): Promise<StaffSummary[]> {
  const cacheKey = `staff:${onlyUserId ?? 'all'}:${dateFilter?.startDate ?? ''}:${dateFilter?.endDate ?? ''}`;
  if (!skipCache) {
    const cached = readQueryCache.get(cacheKey) as StaffSummary[] | undefined;
    if (cached) return cached;
  }

  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [];
    let workDateClause = '';
    if (dateFilter) {
      params.push(dateFilter.startDate, dateFilter.endDate);
      workDateClause = `WHERE work_date >= $1::date AND work_date <= $2::date`;
    }

    let whereClause = `WHERE u.role = 'staff'`;
    if (onlyUserId) {
      params.push(onlyUserId);
      whereClause = `WHERE u.id = $${params.length}`;
    }

    const res = await getPool().query(
      `SELECT
        u.id,
        u.name,
        u.phone,
        u.email,
        u.role,
        u.created_at,
        COALESCE(w_agg.total_amount, 0)::float8 AS total_amount,
        COALESCE(w_agg.total_images, 0)::int AS total_images,
        COALESCE(w_agg.entry_count, 0)::int AS entry_count,
        w_agg.last_work_date AS last_work_date,
        COALESCE(s_agg.sheet_count, 0)::int AS sheet_count
       FROM app_users u
       LEFT JOIN (
         SELECT
           employee_id,
           SUM(total) AS total_amount,
           SUM(image_qty) AS total_images,
           COUNT(*) AS entry_count,
           MAX(work_date) AS last_work_date
         FROM work_entries
         ${workDateClause}
         GROUP BY employee_id
       ) w_agg ON w_agg.employee_id = u.id
       LEFT JOIN (
         SELECT employee_id, COUNT(*) AS sheet_count
         FROM work_sheets
         GROUP BY employee_id
       ) s_agg ON s_agg.employee_id = u.id
       ${whereClause}
       ORDER BY total_amount DESC, u.created_at DESC`,
      params
    );

    const mapped = res.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      phone: String(r.phone),
      email: String(r.email),
      role: r.role === 'admin' ? ('admin' as const) : ('staff' as const),
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      totalAmount: Number(r.total_amount ?? 0),
      totalImages: Number(r.total_images ?? 0),
      entryCount: Number(r.entry_count ?? 0),
      sheetCount: Number(r.sheet_count ?? 0),
      lastWorkDate: r.last_work_date
        ? r.last_work_date instanceof Date
          ? r.last_work_date.toISOString().slice(0, 10)
          : String(r.last_work_date).slice(0, 10)
        : null,
    }));
    readQueryCache.set(cacheKey, mapped);
    return mapped;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    let userQuery = sb
      .from('app_users')
      .select('id, name, phone, email, role, created_at');
    userQuery = onlyUserId
      ? userQuery.eq('id', onlyUserId)
      : userQuery.eq('role', 'staff');

    const { data: users, error: userErr } = await userQuery;
    if (userErr) throw new Error(userErr.message);

    let entryQuery = sb
      .from('work_entries')
      .select('employee_id, image_qty, total, work_date');
    if (onlyUserId) {
      entryQuery = entryQuery.eq('employee_id', onlyUserId);
    }
    if (dateFilter) {
      entryQuery = entryQuery
        .gte('work_date', dateFilter.startDate)
        .lte('work_date', dateFilter.endDate);
    }
    const { data: entries, error: entryErr } = await entryQuery;
    if (entryErr) throw new Error(entryErr.message);

    let sheetQuery = sb.from('work_sheets').select('employee_id');
    if (onlyUserId) {
      sheetQuery = sheetQuery.eq('employee_id', onlyUserId);
    }
    const { data: sheets } = await sheetQuery;

    const sheetCounts = new Map<string, number>();
    for (const s of sheets ?? []) {
      const empId = String(s.employee_id);
      sheetCounts.set(empId, (sheetCounts.get(empId) ?? 0) + 1);
    }

    const agg = new Map<
      string,
      { totalAmount: number; totalImages: number; entryCount: number; lastWorkDate: string | null }
    >();

    for (const e of entries ?? []) {
      const empId = String(e.employee_id);
      const prev = agg.get(empId) ?? {
        totalAmount: 0,
        totalImages: 0,
        entryCount: 0,
        lastWorkDate: null,
      };
      const wd = String(e.work_date ?? '').slice(0, 10);
      prev.totalAmount += Number(e.total ?? 0);
      prev.totalImages += Number(e.image_qty ?? 0);
      prev.entryCount += 1;
      if (wd && (!prev.lastWorkDate || wd > prev.lastWorkDate)) {
        prev.lastWorkDate = wd;
      }
      agg.set(empId, prev);
    }

    const mapped = (users ?? [])
      .map((u) => {
        const uid = String(u.id);
        const stats = agg.get(uid) ?? {
          totalAmount: 0,
          totalImages: 0,
          entryCount: 0,
          lastWorkDate: null,
        };
        return {
          id: uid,
          name: String(u.name),
          phone: String(u.phone),
          email: String(u.email),
          role: u.role === 'admin' ? ('admin' as const) : ('staff' as const),
          createdAt: String(u.created_at),
          sheetCount: sheetCounts.get(uid) ?? 0,
          ...stats,
        };
      })
      .sort((a, b) => b.totalAmount - a.totalAmount);
    readQueryCache.set(cacheKey, mapped);
    return mapped;
  }

  throw new Error('Supabase database is not configured.');
}

// --- Work Sheets CRUD ---

export async function listWorkSheets(
  employeeId: string,
  dateFilter?: { startDate: string; endDate: string },
  skipCache = false
): Promise<WorkSheetSummary[]> {
  const cacheKey = `sheets:${employeeId}:${dateFilter?.startDate ?? ''}:${dateFilter?.endDate ?? ''}`;
  if (!skipCache) {
    const cached = readQueryCache.get(cacheKey) as WorkSheetSummary[] | undefined;
    if (cached) return cached;
  }

  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [employeeId];
    let joinDateClause = '';
    if (dateFilter) {
      params.push(dateFilter.startDate, dateFilter.endDate);
      joinDateClause = ` AND w.work_date >= $2::date AND w.work_date <= $3::date`;
    }

    const res = await getPool().query(
      `SELECT
        s.id,
        s.employee_id,
        s.name,
        s.payment_status,
        s.created_at,
        s.updated_at,
        COALESCE(SUM(w.total), 0)::float8 AS total_amount,
        COALESCE(SUM(w.image_qty), 0)::int AS total_images,
        COUNT(w.id)::int AS entry_count,
        MAX(w.work_date) AS last_work_date
       FROM work_sheets s
       LEFT JOIN work_entries w ON w.sheet_id = s.id${joinDateClause}
       WHERE s.employee_id = $1
       GROUP BY s.id
       ORDER BY s.created_at DESC`,
      params
    );

    const mapped: WorkSheetSummary[] = res.rows.map((r) => ({
      id: String(r.id),
      employeeId: String(r.employee_id),
      name: String(r.name),
      paymentStatus: r.payment_status === 'paid' ? 'paid' : 'unpaid',
      totalAmount: Number(r.total_amount ?? 0),
      totalImages: Number(r.total_images ?? 0),
      entryCount: Number(r.entry_count ?? 0),
      lastWorkDate: r.last_work_date
        ? r.last_work_date instanceof Date
          ? r.last_work_date.toISOString().slice(0, 10)
          : String(r.last_work_date).slice(0, 10)
        : null,
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      updatedAt:
        r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    }));
    readQueryCache.set(cacheKey, mapped);
    return mapped;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    const { data: sheets, error: sErr } = await sb
      .from('work_sheets')
      .select('id, employee_id, name, payment_status, created_at, updated_at')
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false });
    if (sErr) throw new Error(sErr.message);

    let entryQuery = sb
      .from('work_entries')
      .select('sheet_id, image_qty, total, work_date')
      .eq('employee_id', employeeId);
    if (dateFilter) {
      entryQuery = entryQuery
        .gte('work_date', dateFilter.startDate)
        .lte('work_date', dateFilter.endDate);
    }
    const { data: entries, error: eErr } = await entryQuery;
    if (eErr) throw new Error(eErr.message);

    const agg = new Map<
      string,
      { totalAmount: number; totalImages: number; entryCount: number; lastWorkDate: string | null }
    >();
    for (const e of entries ?? []) {
      if (!e.sheet_id) continue;
      const sid = String(e.sheet_id);
      const prev = agg.get(sid) ?? {
        totalAmount: 0,
        totalImages: 0,
        entryCount: 0,
        lastWorkDate: null,
      };
      const wd = String(e.work_date ?? '').slice(0, 10);
      prev.totalAmount += Number(e.total ?? 0);
      prev.totalImages += Number(e.image_qty ?? 0);
      prev.entryCount += 1;
      if (wd && (!prev.lastWorkDate || wd > prev.lastWorkDate)) {
        prev.lastWorkDate = wd;
      }
      agg.set(sid, prev);
    }

    const mapped: WorkSheetSummary[] = (sheets ?? []).map((s) => {
      const sid = String(s.id);
      const stats = agg.get(sid) ?? {
        totalAmount: 0,
        totalImages: 0,
        entryCount: 0,
        lastWorkDate: null,
      };
      return {
        id: sid,
        employeeId: String(s.employee_id),
        name: String(s.name),
        paymentStatus: s.payment_status === 'paid' ? ('paid' as const) : ('unpaid' as const),
        createdAt: String(s.created_at),
        updatedAt: String(s.updated_at),
        ...stats,
      };
    });
    readQueryCache.set(cacheKey, mapped);
    return mapped;
  }

  throw new Error('Supabase database is not configured.');
}

export async function findWorkSheetById(
  id: string
): Promise<{ id: string; employeeId: string; name: string } | null> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `SELECT id, employee_id, name FROM work_sheets WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (!res.rows[0]) return null;
    return {
      id: String(res.rows[0].id),
      employeeId: String(res.rows[0].employee_id),
      name: String(res.rows[0].name),
    };
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('work_sheets')
      .select('id, employee_id, name')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    return {
      id: String(data.id),
      employeeId: String(data.employee_id),
      name: String(data.name),
    };
  }

  throw new Error('Supabase database is not configured.');
}

export async function createWorkSheet(input: {
  employeeId: string;
  name: string;
}): Promise<WorkSheetSummary> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `INSERT INTO work_sheets (employee_id, name, payment_status)
       VALUES ($1, $2, 'unpaid')
       RETURNING id, employee_id, name, payment_status, created_at, updated_at`,
      [input.employeeId, input.name]
    );
    const r = res.rows[0];
    invalidateDataCaches();
    return {
      id: String(r.id),
      employeeId: String(r.employee_id),
      name: String(r.name),
      paymentStatus: r.payment_status === 'paid' ? 'paid' : 'unpaid',
      totalAmount: 0,
      totalImages: 0,
      entryCount: 0,
      lastWorkDate: null,
      createdAt:
        r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      updatedAt:
        r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
    };
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('work_sheets')
      .insert({
        employee_id: input.employeeId,
        name: input.name,
        payment_status: 'unpaid',
      })
      .select('id, employee_id, name, payment_status, created_at, updated_at')
      .single();
    if (error) throw new Error(error.message);
    invalidateDataCaches();
    return {
      id: String(data.id),
      employeeId: String(data.employee_id),
      name: String(data.name),
      paymentStatus: data.payment_status === 'paid' ? 'paid' : 'unpaid',
      totalAmount: 0,
      totalImages: 0,
      entryCount: 0,
      lastWorkDate: null,
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  throw new Error('Supabase database is not configured.');
}

export async function renameWorkSheet(input: {
  id: string;
  requesterId: string;
  isAdmin: boolean;
  name: string;
}): Promise<{ id: string; name: string } | null> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [input.name, input.id];
    let ownerClause = '';
    if (!input.isAdmin) {
      params.push(input.requesterId);
      ownerClause = ` AND employee_id = $3`;
    }
    const res = await getPool().query(
      `UPDATE work_sheets
       SET name = $1, updated_at = NOW()
       WHERE id = $2${ownerClause}
       RETURNING id, name`,
      params
    );
    if (!res.rows[0]) return null;
    invalidateDataCaches();
    return { id: String(res.rows[0].id), name: String(res.rows[0].name) };
  }

  if (mode === 'supabase-rest') {
    let q = getSupabase()
      .from('work_sheets')
      .update({ name: input.name, updated_at: new Date().toISOString() })
      .eq('id', input.id);
    if (!input.isAdmin) {
      q = q.eq('employee_id', input.requesterId);
    }
    const { data, error } = await q.select('id, name').maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    invalidateDataCaches();
    return { id: String(data.id), name: String(data.name) };
  }

  throw new Error('Supabase database is not configured.');
}

export async function updateWorkSheetPaymentStatus(input: {
  id: string;
  paymentStatus: PaymentStatus;
}): Promise<{ id: string; paymentStatus: PaymentStatus } | null> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `UPDATE work_sheets
       SET payment_status = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING id, payment_status`,
      [input.paymentStatus, input.id]
    );
    if (!res.rows[0]) return null;
    invalidateDataCaches();
    return {
      id: String(res.rows[0].id),
      paymentStatus: res.rows[0].payment_status === 'paid' ? 'paid' : 'unpaid',
    };
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('work_sheets')
      .update({
        payment_status: input.paymentStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', input.id)
      .select('id, payment_status')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    invalidateDataCaches();
    return {
      id: String(data.id),
      paymentStatus: data.payment_status === 'paid' ? 'paid' : 'unpaid',
    };
  }

  throw new Error('Supabase database is not configured.');
}

export async function deleteWorkSheet(input: {
  id: string;
  requesterId: string;
  isAdmin: boolean;
}): Promise<boolean> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [input.id];
    let ownerClause = '';
    if (!input.isAdmin) {
      params.push(input.requesterId);
      ownerClause = ` AND employee_id = $2`;
    }
    const res = await getPool().query(
      `DELETE FROM work_sheets WHERE id = $1${ownerClause} RETURNING id`,
      params
    );
    const deleted = res.rowCount !== null && res.rowCount > 0;
    if (deleted) invalidateDataCaches();
    return deleted;
  }

  if (mode === 'supabase-rest') {
    let q = getSupabase().from('work_sheets').delete().eq('id', input.id);
    if (!input.isAdmin) {
      q = q.eq('employee_id', input.requesterId);
    }
    const { data, error } = await q.select('id');
    if (error) throw new Error(error.message);
    const deleted = Array.isArray(data) && data.length > 0;
    if (deleted) invalidateDataCaches();
    return deleted;
  }

  throw new Error('Supabase database is not configured.');
}

function buildDailySeriesFromBounds(
  startIso: string,
  endIso: string,
  rows: Array<{ workDate: string; amount: number; images: number }>
): DailySeriesPoint[] {
  const byDate = new Map<string, { amount: number; images: number }>();
  for (const r of rows) {
    const key = r.workDate.slice(0, 10);
    const prev = byDate.get(key) ?? { amount: 0, images: 0 };
    prev.amount += r.amount;
    prev.images += r.images;
    byDate.set(key, prev);
  }

  const start = new Date(`${startIso}T00:00:00Z`);
  const end = new Date(`${endIso}T00:00:00Z`);
  const diffDays = Math.floor((end.getTime() - start.getTime()) / 86_400_000);

  // Guard against overly huge custom spans (> 366 days): only return days that have data or endpoints
  if (diffDays > 366 || diffDays < 0) {
    return Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([iso, bucket]) => {
        const d = new Date(`${iso}T00:00:00Z`);
        const label = d.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          timeZone: 'UTC',
        });
        return {
          date: iso,
          label,
          amount: Number(bucket.amount.toFixed(2)),
          images: bucket.images,
        };
      });
  }

  const series: DailySeriesPoint[] = [];
  for (let i = 0; i <= diffDays; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const bucket = byDate.get(iso) ?? { amount: 0, images: 0 };
    series.push({
      date: iso,
      label,
      amount: Number(bucket.amount.toFixed(2)),
      images: bucket.images,
    });
  }
  return series;
}

export async function getDashboardSummary(input: {
  role: UserRole;
  userId: string;
  rangeDays: number;
  startDate?: string;
  endDate?: string;
  skipCache?: boolean;
}): Promise<DashboardData> {
  const days = input.rangeDays === 7 || input.rangeDays === 90 ? input.rangeDays : 30;
  const hasCustomFilter = Boolean(input.startDate && input.endDate);
  const cacheKey = `dash:${input.role}:${input.role === 'admin' ? 'all' : input.userId}:${days}:${input.startDate ?? ''}:${input.endDate ?? ''}`;

  if (!input.skipCache) {
    const cached = readQueryCache.get(cacheKey) as DashboardData | undefined;
    if (cached) return cached;
  }

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const defaultEndIso = today.toISOString().slice(0, 10);
  const defaultStart = new Date(today);
  defaultStart.setUTCDate(defaultStart.getUTCDate() - (days - 1));
  const defaultStartIso = defaultStart.toISOString().slice(0, 10);

  const seriesStartIso = hasCustomFilter ? input.startDate! : defaultStartIso;
  const seriesEndIso = hasCustomFilter ? input.endDate! : defaultEndIso;

  const isAdmin = input.role === 'admin';
  const mode = getConnectionMode();

  if (mode === 'postgres') {
    await ensureSchema();
    const pool = getPool();

    const totalsRes = hasCustomFilter
      ? isAdmin
        ? await pool.query(
            `SELECT
              COALESCE(SUM(total), 0)::float8 AS all_time_amount,
              COALESCE(SUM(CASE WHEN work_date >= $1::date AND work_date <= $2::date THEN total ELSE 0 END), 0)::float8 AS filtered_amount,
              COALESCE(SUM(CASE WHEN work_date >= $1::date AND work_date <= $2::date THEN image_qty ELSE 0 END), 0)::int AS filtered_images,
              COUNT(CASE WHEN work_date >= $1::date AND work_date <= $2::date THEN 1 END)::int AS filtered_entries
             FROM work_entries`,
            [seriesStartIso, seriesEndIso]
          )
        : await pool.query(
            `SELECT
              COALESCE(SUM(total), 0)::float8 AS all_time_amount,
              COALESCE(SUM(CASE WHEN work_date >= $2::date AND work_date <= $3::date THEN total ELSE 0 END), 0)::float8 AS filtered_amount,
              COALESCE(SUM(CASE WHEN work_date >= $2::date AND work_date <= $3::date THEN image_qty ELSE 0 END), 0)::int AS filtered_images,
              COUNT(CASE WHEN work_date >= $2::date AND work_date <= $3::date THEN 1 END)::int AS filtered_entries
             FROM work_entries
             WHERE employee_id = $1`,
            [input.userId, seriesStartIso, seriesEndIso]
          )
      : isAdmin
        ? await pool.query(
            `SELECT
              COALESCE(SUM(total), 0)::float8 AS all_time_amount,
              COALESCE(SUM(CASE WHEN work_date >= $1::date THEN total ELSE 0 END), 0)::float8 AS range_amount,
              COALESCE(SUM(image_qty), 0)::int AS total_images,
              COUNT(*)::int AS total_entries
             FROM work_entries`,
            [defaultStartIso]
          )
        : await pool.query(
            `SELECT
              COALESCE(SUM(total), 0)::float8 AS all_time_amount,
              COALESCE(SUM(CASE WHEN work_date >= $2::date THEN total ELSE 0 END), 0)::float8 AS range_amount,
              COALESCE(SUM(image_qty), 0)::int AS total_images,
              COUNT(*)::int AS total_entries
             FROM work_entries
             WHERE employee_id = $1`,
            [input.userId, defaultStartIso]
          );

    const seriesRes = isAdmin
      ? await pool.query(
          `SELECT
            work_date,
            COALESCE(SUM(total), 0)::float8 AS amount,
            COALESCE(SUM(image_qty), 0)::int AS images
           FROM work_entries
           WHERE work_date >= $1::date AND work_date <= $2::date
           GROUP BY work_date
           ORDER BY work_date ASC`,
          [seriesStartIso, seriesEndIso]
        )
      : await pool.query(
          `SELECT
            work_date,
            COALESCE(SUM(total), 0)::float8 AS amount,
            COALESCE(SUM(image_qty), 0)::int AS images
           FROM work_entries
           WHERE employee_id = $1 AND work_date >= $2::date AND work_date <= $3::date
           GROUP BY work_date
           ORDER BY work_date ASC`,
          [input.userId, seriesStartIso, seriesEndIso]
        );

    const staffList = isAdmin
      ? await listStaffWithTotals(
          undefined,
          hasCustomFilter
            ? { startDate: seriesStartIso, endDate: seriesEndIso }
            : undefined,
          input.skipCache
        )
      : [];

    const dailySeries = buildDailySeriesFromBounds(
      seriesStartIso,
      seriesEndIso,
      seriesRes.rows.map((r) => ({
        workDate:
          r.work_date instanceof Date
            ? r.work_date.toISOString().slice(0, 10)
            : String(r.work_date).slice(0, 10),
        amount: Number(r.amount ?? 0),
        images: Number(r.images ?? 0),
      }))
    );

    const t = totalsRes.rows[0] ?? {};
    const allTimeAmount = Number(t.all_time_amount ?? 0);
    const totalAmount = hasCustomFilter
      ? Number(t.filtered_amount ?? 0)
      : allTimeAmount;
    const rangeAmount = hasCustomFilter
      ? Number(t.filtered_amount ?? 0)
      : Number(t.range_amount ?? 0);
    const totalImages = hasCustomFilter
      ? Number(t.filtered_images ?? 0)
      : Number(t.total_images ?? 0);
    const totalEntries = hasCustomFilter
      ? Number(t.filtered_entries ?? 0)
      : Number(t.total_entries ?? 0);

    const result: DashboardData = {
      scope: isAdmin ? 'all' : 'self',
      rangeDays: days,
      startDate: hasCustomFilter ? seriesStartIso : null,
      endDate: hasCustomFilter ? seriesEndIso : null,
      totalAmount,
      allTimeAmount,
      rangeAmount,
      totalImages,
      totalEntries,
      staffCount: staffList.length,
      dailySeries,
      staffBreakdown: staffList.slice(0, 8).map((s) => ({
        id: s.id,
        name: s.name,
        phone: s.phone,
        totalAmount: s.totalAmount,
        totalImages: s.totalImages,
        entryCount: s.entryCount,
      })),
    };
    readQueryCache.set(cacheKey, result);
    return result;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    let q = sb.from('work_entries').select('employee_id, image_qty, total, work_date');
    if (!isAdmin) {
      q = q.eq('employee_id', input.userId);
    }
    const { data: entries, error } = await q;
    if (error) throw new Error(error.message);

    let allTimeAmount = 0;
    let filteredAmount = 0;
    let filteredImages = 0;
    let filteredEntries = 0;
    let totalImagesAll = 0;
    let rangeAmount = 0;
    const rangeRows: Array<{ workDate: string; amount: number; images: number }> = [];

    for (const e of entries ?? []) {
      const amt = Number(e.total ?? 0);
      const qty = Number(e.image_qty ?? 0);
      const wd = String(e.work_date ?? '').slice(0, 10);
      allTimeAmount += amt;
      totalImagesAll += qty;

      if (wd >= seriesStartIso && wd <= seriesEndIso) {
        rangeAmount += amt;
        filteredAmount += amt;
        filteredImages += qty;
        filteredEntries += 1;
        rangeRows.push({ workDate: wd, amount: amt, images: qty });
      }
    }

    const staffList = isAdmin
      ? await listStaffWithTotals(
          undefined,
          hasCustomFilter
            ? { startDate: seriesStartIso, endDate: seriesEndIso }
            : undefined,
          input.skipCache
        )
      : [];

    const result: DashboardData = {
      scope: isAdmin ? 'all' : 'self',
      rangeDays: days,
      startDate: hasCustomFilter ? seriesStartIso : null,
      endDate: hasCustomFilter ? seriesEndIso : null,
      totalAmount: Number((hasCustomFilter ? filteredAmount : allTimeAmount).toFixed(2)),
      allTimeAmount: Number(allTimeAmount.toFixed(2)),
      rangeAmount: Number(rangeAmount.toFixed(2)),
      totalImages: hasCustomFilter ? filteredImages : totalImagesAll,
      totalEntries: hasCustomFilter ? filteredEntries : (entries ?? []).length,
      staffCount: staffList.length,
      dailySeries: buildDailySeriesFromBounds(seriesStartIso, seriesEndIso, rangeRows),
      staffBreakdown: staffList.slice(0, 8).map((s) => ({
        id: s.id,
        name: s.name,
        phone: s.phone,
        totalAmount: s.totalAmount,
        totalImages: s.totalImages,
        entryCount: s.entryCount,
      })),
    };
    readQueryCache.set(cacheKey, result);
    return result;
  }

  throw new Error('Supabase database is not configured.');
}

export async function listWorkEntries(input: {
  employeeId?: string;
  sheetId?: string;
  search?: string;
}): Promise<WorkEntry[]> {
  const mode = getConnectionMode();
  const trimmedSearch = input.search?.trim() || '';

  if (mode === 'postgres') {
    await ensureSchema();
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (input.employeeId) {
      params.push(input.employeeId);
      conditions.push(`w.employee_id = $${params.length}`);
    }
    if (input.sheetId) {
      params.push(input.sheetId);
      conditions.push(`w.sheet_id = $${params.length}`);
    }
    if (trimmedSearch) {
      params.push(`%${trimmedSearch}%`);
      conditions.push(
        `(w.description ILIKE $${params.length} OR w.image_item ILIKE $${params.length} OR u.name ILIKE $${params.length})`
      );
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await getPool().query(
      `SELECT
        w.id,
        w.employee_id,
        w.sheet_id,
        u.name AS employee_name,
        w.description,
        w.image_item,
        w.image_qty,
        w.rate,
        w.total,
        w.work_date,
        w.created_at,
        w.updated_at
       FROM work_entries w
       JOIN app_users u ON u.id = w.employee_id
       ${where}
       ORDER BY w.work_date ASC, w.created_at ASC`,
      params
    );
    return res.rows.map(mapWorkRow);
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    let q = sb
      .from('work_entries')
      .select('id, employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date, created_at, updated_at')
      .order('work_date', { ascending: true })
      .order('created_at', { ascending: true });

    if (input.employeeId) {
      q = q.eq('employee_id', input.employeeId);
    }
    if (input.sheetId) {
      q = q.eq('sheet_id', input.sheetId);
    }
    const { data, error } = await q;
    if (error) throw new Error(error.message);

    const mapped = (data ?? []).map(mapWorkRow);
    if (!trimmedSearch) return mapped;
    const lower = trimmedSearch.toLowerCase();
    return mapped.filter(
      (m) =>
        m.description.toLowerCase().includes(lower) ||
        m.imageItem.toLowerCase().includes(lower)
    );
  }

  throw new Error('Supabase database is not configured.');
}

export async function createWorkEntry(input: {
  employeeId: string;
  sheetId: string;
  description: string;
  imageItem: string;
  imageQty: number;
  rate: number;
  workDate: string;
}): Promise<WorkEntry> {
  const total = Number((input.imageQty * input.rate).toFixed(2));
  const mode = getConnectionMode();

  if (mode === 'postgres') {
    await ensureSchema();
    const res = await getPool().query(
      `INSERT INTO work_entries (employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date)
       RETURNING id, employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date, created_at, updated_at`,
      [
        input.employeeId,
        input.sheetId,
        input.description,
        input.imageItem,
        input.imageQty,
        input.rate,
        total,
        input.workDate,
      ]
    );
    invalidateDataCaches();
    return mapWorkRow(res.rows[0]);
  }

  if (mode === 'supabase-rest') {
    const { data, error } = await getSupabase()
      .from('work_entries')
      .insert({
        employee_id: input.employeeId,
        sheet_id: input.sheetId,
        description: input.description,
        image_item: input.imageItem,
        image_qty: input.imageQty,
        rate: input.rate,
        total,
        work_date: input.workDate,
      })
      .select('id, employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date, created_at, updated_at')
      .single();
    if (error) throw new Error(error.message);
    invalidateDataCaches();
    return mapWorkRow(data);
  }

  throw new Error('Supabase database is not configured.');
}

export async function updateWorkEntry(input: {
  id: string;
  requesterId: string;
  isAdmin: boolean;
  description: string;
  imageItem: string;
  imageQty: number;
  rate: number;
  workDate: string;
}): Promise<WorkEntry | null> {
  const total = Number((input.imageQty * input.rate).toFixed(2));
  const mode = getConnectionMode();

  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [
      input.description,
      input.imageItem,
      input.imageQty,
      input.rate,
      total,
      input.workDate,
      input.id,
    ];
    let ownerClause = '';
    if (!input.isAdmin) {
      params.push(input.requesterId);
      ownerClause = ` AND employee_id = $8`;
    }

    const res = await getPool().query(
      `UPDATE work_entries
       SET description = $1,
           image_item = $2,
           image_qty = $3,
           rate = $4,
           total = $5,
           work_date = $6::date,
           updated_at = NOW()
       WHERE id = $7${ownerClause}
       RETURNING id, employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date, created_at, updated_at`,
      params
    );
    if (!res.rows[0]) return null;
    invalidateDataCaches();
    return mapWorkRow(res.rows[0]);
  }

  if (mode === 'supabase-rest') {
    let q = getSupabase()
      .from('work_entries')
      .update({
        description: input.description,
        image_item: input.imageItem,
        image_qty: input.imageQty,
        rate: input.rate,
        total,
        work_date: input.workDate,
        updated_at: new Date().toISOString(),
      })
      .eq('id', input.id);

    if (!input.isAdmin) {
      q = q.eq('employee_id', input.requesterId);
    }

    const { data, error } = await q
      .select('id, employee_id, sheet_id, description, image_item, image_qty, rate, total, work_date, created_at, updated_at')
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return null;
    invalidateDataCaches();
    return mapWorkRow(data);
  }

  throw new Error('Supabase database is not configured.');
}

export async function deleteWorkEntry(input: {
  id: string;
  requesterId: string;
  isAdmin: boolean;
}): Promise<boolean> {
  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [input.id];
    let ownerClause = '';
    if (!input.isAdmin) {
      params.push(input.requesterId);
      ownerClause = ` AND employee_id = $2`;
    }

    const res = await getPool().query(
      `DELETE FROM work_entries WHERE id = $1${ownerClause} RETURNING id`,
      params
    );
    const deleted = res.rowCount !== null && res.rowCount > 0;
    if (deleted) invalidateDataCaches();
    return deleted;
  }

  if (mode === 'supabase-rest') {
    let q = getSupabase().from('work_entries').delete().eq('id', input.id);
    if (!input.isAdmin) {
      q = q.eq('employee_id', input.requesterId);
    }
    const { data, error } = await q.select('id');
    if (error) throw new Error(error.message);
    const deleted = Array.isArray(data) && data.length > 0;
    if (deleted) invalidateDataCaches();
    return deleted;
  }

  throw new Error('Supabase database is not configured.');
}
