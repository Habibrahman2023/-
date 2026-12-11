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
  WorkEntriesPage,
  WorkEntry,
  WorkSheetsPage,
  WorkSheetSummary,
} from '../src/types.ts';

export const QUERY_LIMITS = {
  staffDefault: 100,
  staffMax: 300,
  sheetsDefault: 50,
  sheetsMax: 200,
  entriesDefault: 100,
  entriesMax: 500,
  maxOffset: 100_000,
} as const;

function clampLimit(raw: number | undefined, fallback: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const intVal = Math.floor(raw);
  if (intVal < 1) return fallback;
  return Math.min(intVal, max);
}

function clampOffset(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  const intVal = Math.floor(raw);
  if (intVal < 0) return 0;
  return Math.min(intVal, QUERY_LIMITS.maxOffset);
}

export interface UserRecord extends AuthUser {
  passwordHash: string;
}

function getDatabaseUrl(): string {
  return (
    process.env.DATABASE_URL ||
    process.env.SUPABASE_DB_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DIRECT_CONNECTION_STRING ||
    ''
  ).trim();
}

function getSupabaseUrl(): string {
  return (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
  ).trim();
}

function getSupabaseServiceRoleKey(): string {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
}

function hasSupabaseRestConfig(): boolean {
  return Boolean(getSupabaseUrl() && getSupabaseServiceRoleKey());
}

function isNetworkOrIpv6Error(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return (
    code === 'ENOTFOUND' ||
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    msg.includes('enotfound') ||
    msg.includes('enetunreach') ||
    msg.includes('ehostunreach') ||
    msg.includes('timeout expired') ||
    msg.includes('connection terminated unexpectedly')
  );
}

let pgPool: Pool | null = null;
let supabaseAdmin: SupabaseClient | null = null;
let schemaInitialized = false;
let schemaInitPromise: Promise<void> | null = null;
let postgresUnreachableUntil = 0;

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

function isSupabaseDirectIpv6Url(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return /^db\.[a-z0-9-]+\.supabase\.co$/i.test(host);
  } catch {
    return false;
  }
}

function getConnectionMode(): 'postgres' | 'supabase-rest' | 'unconfigured' {
  const dbUrl = getDatabaseUrl();
  const restReady = hasSupabaseRestConfig();

  if (dbUrl) {
    // Vercel serverless is IPv4-only; Supabase direct host (db.*.supabase.co) is IPv6-only.
    // Prefer HTTPS Supabase REST immediately if configured instead of waiting for TCP timeout.
    if (restReady && (Date.now() < postgresUnreachableUntil || (Boolean(process.env.VERCEL) && isSupabaseDirectIpv6Url(dbUrl)))) {
      return 'supabase-rest';
    }
    return 'postgres';
  }
  if (restReady) return 'supabase-rest';
  return 'unconfigured';
}

function sanitizeConnectionStringForSsl(rawUrl: string, isLocal: boolean): string {
  if (isLocal) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    // Strip sslmode query param so pg uses our explicit pool ssl config cleanly with Supabase Pooler / Render
    parsed.searchParams.delete('sslmode');
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function getPool(): Pool {
  if (!pgPool) {
    const dbUrl = getDatabaseUrl();
    const isLocal =
      dbUrl.includes('localhost') || dbUrl.includes('127.0.0.1');
    const isServerless = Boolean(process.env.VERCEL);
    pgPool = new Pool({
      connectionString: sanitizeConnectionStringForSsl(dbUrl, isLocal),
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: isServerless ? 2 : 5,
      idleTimeoutMillis: isServerless ? 10000 : 15000,
      connectionTimeoutMillis: 8000,
      statement_timeout: 10000,
      allowExitOnIdle: true,
    });
    // Prevent unhandled idle-client termination errors from crashing persistent hosts (e.g. Render)
    pgPool.on('error', () => {
      // Pool automatically discards broken idle clients and opens a fresh one on next query
    });
  }
  return pgPool;
}

function getSupabase(): SupabaseClient {
  if (!supabaseAdmin) {
    supabaseAdmin = createClient(getSupabaseUrl(), getSupabaseServiceRoleKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseAdmin;
}

export async function ensureSchema(): Promise<void> {
  const mode = getConnectionMode();
  if (mode !== 'postgres') return;
  if (schemaInitialized) return;
  if (schemaInitPromise) return schemaInitPromise;

  schemaInitPromise = (async () => {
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

    CREATE INDEX IF NOT EXISTS idx_app_users_role_created
      ON app_users (role, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_app_users_lower_email
      ON app_users (LOWER(email));

    CREATE INDEX IF NOT EXISTS idx_work_sheets_employee
      ON work_sheets (employee_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_work_sheets_employee_payment
      ON work_sheets (employee_id, payment_status, created_at DESC);

    CREATE TABLE IF NOT EXISTS work_entries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      sheet_id UUID REFERENCES work_sheets(id) ON DELETE CASCADE,
      description TEXT NOT NULL DEFAULT '',
      work_type TEXT NOT NULL DEFAULT '',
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
      ADD COLUMN IF NOT EXISTS work_type TEXT NOT NULL DEFAULT '';

    ALTER TABLE work_entries
      ADD COLUMN IF NOT EXISTS image_item TEXT NOT NULL DEFAULT '';

    CREATE INDEX IF NOT EXISTS idx_work_entries_employee_date
      ON work_entries (employee_id, work_date, created_at);

    CREATE INDEX IF NOT EXISTS idx_work_entries_work_date
      ON work_entries (work_date, employee_id);

    CREATE INDEX IF NOT EXISTS idx_work_entries_sheet_date
      ON work_entries (sheet_id, work_date, created_at);

    -- Covering indexes enable fast Index-Only Scans for dashboard & sheet totals
    CREATE INDEX IF NOT EXISTS idx_work_entries_date_totals
      ON work_entries (work_date, employee_id) INCLUDE (total, image_qty);

    CREATE INDEX IF NOT EXISTS idx_work_entries_emp_date_totals
      ON work_entries (employee_id, work_date) INCLUDE (total, image_qty);

    CREATE INDEX IF NOT EXISTS idx_work_entries_sheet_totals
      ON work_entries (sheet_id, work_date) INCLUDE (total, image_qty);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_app_users_single_admin
      ON app_users (role)
      WHERE role = 'admin';
  `);

  // Optional trigram search indexes for fast ILIKE '%...%' queries on large tables
  try {
    await pool.query(`
      CREATE EXTENSION IF NOT EXISTS pg_trgm;
      CREATE INDEX IF NOT EXISTS idx_work_entries_description_trgm
        ON work_entries USING gin (description gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS idx_work_entries_work_type_trgm
        ON work_entries USING gin (work_type gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS idx_work_entries_image_item_trgm
        ON work_entries USING gin (image_item gin_trgm_ops);
      CREATE INDEX IF NOT EXISTS idx_work_sheets_name_trgm
        ON work_sheets USING gin (name gin_trgm_ops);
    `);
  } catch {
    // Gracefully skip if pg_trgm extension privileges are restricted
  }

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
  })().finally(() => {
    schemaInitPromise = null;
  });

  return schemaInitPromise;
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

  const checkSupabaseRest = async (): Promise<DbStatus> => {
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
  };

  try {
    if (mode === 'postgres') {
      try {
        await ensureSchema();
        const adminCount = await countAdmins();
        return {
          configured: true,
          connected: true,
          mode: 'postgres',
          hasAdmin: adminCount > 0,
        };
      } catch (pgErr) {
        // On IPv4-only serverless hosts (Vercel/Render), Supabase Direct DB URL (IPv6) may fail;
        // automatically fall back to Supabase HTTPS REST when SUPABASE_URL + SERVICE_ROLE_KEY are set.
        if (hasSupabaseRestConfig() && isNetworkOrIpv6Error(pgErr)) {
          postgresUnreachableUntil = Date.now() + 60_000;
          return await checkSupabaseRest();
        }
        const rawMsg = pgErr instanceof Error ? pgErr.message : 'Database connection error';
        const hint = isNetworkOrIpv6Error(pgErr)
          ? ' (Vercel/Render-এ Supabase-এর Transaction Pooler URL [pooler.supabase.com:6543] ব্যবহার করুন)'
          : '';
        return {
          configured: true,
          connected: false,
          mode: 'postgres',
          hasAdmin: false,
          error: `${rawMsg}${hint}`,
        };
      }
    }

    return await checkSupabaseRest();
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
    workType: String(row.work_type ?? ''),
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
  skipCache = false,
  pagination?: { limit?: number; offset?: number }
): Promise<StaffSummary[]> {
  const limit = clampLimit(
    pagination?.limit,
    QUERY_LIMITS.staffDefault,
    QUERY_LIMITS.staffMax
  );
  const offset = clampOffset(pagination?.offset);
  const cacheKey = `staff:${onlyUserId ?? 'all'}:${dateFilter?.startDate ?? ''}:${dateFilter?.endDate ?? ''}:${limit}:${offset}`;
  if (!skipCache) {
    const cached = readQueryCache.get(cacheKey) as StaffSummary[] | undefined;
    if (cached) return cached;
  }

  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [];
    const wConds: string[] = [];
    const sConds: string[] = [];

    if (dateFilter) {
      params.push(dateFilter.startDate, dateFilter.endDate);
      wConds.push(`work_date >= $1::date AND work_date <= $2::date`);
    }

    let whereClause = `WHERE u.role = 'staff'`;
    if (onlyUserId) {
      params.push(onlyUserId);
      const uidPlaceholder = `$${params.length}`;
      whereClause = `WHERE u.id = ${uidPlaceholder}`;
      wConds.push(`employee_id = ${uidPlaceholder}`);
      sConds.push(`employee_id = ${uidPlaceholder}`);
    }

    params.push(limit, offset);
    const limitPlaceholder = `$${params.length - 1}`;
    const offsetPlaceholder = `$${params.length}`;

    const workWhereClause = wConds.length > 0 ? `WHERE ${wConds.join(' AND ')}` : '';
    const sheetWhereClause = sConds.length > 0 ? `WHERE ${sConds.join(' AND ')}` : '';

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
         ${workWhereClause}
         GROUP BY employee_id
       ) w_agg ON w_agg.employee_id = u.id
       LEFT JOIN (
         SELECT employee_id, COUNT(*) AS sheet_count
         FROM work_sheets
         ${sheetWhereClause}
         GROUP BY employee_id
       ) s_agg ON s_agg.employee_id = u.id
       ${whereClause}
       ORDER BY total_amount DESC, u.created_at DESC
       LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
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
      .select('id, name, phone, email, role, created_at')
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);
    userQuery = onlyUserId
      ? userQuery.eq('id', onlyUserId)
      : userQuery.eq('role', 'staff');

    const { data: users, error: userErr } = await userQuery;
    if (userErr) throw new Error(userErr.message);

    const userIds = (users ?? []).map((u) => String(u.id));
    if (userIds.length === 0) {
      readQueryCache.set(cacheKey, []);
      return [];
    }

    let entryQuery = sb
      .from('work_entries')
      .select('employee_id, image_qty, total, work_date')
      .in('employee_id', userIds);
    if (dateFilter) {
      entryQuery = entryQuery
        .gte('work_date', dateFilter.startDate)
        .lte('work_date', dateFilter.endDate);
    }
    const { data: entries, error: entryErr } = await entryQuery;
    if (entryErr) throw new Error(entryErr.message);

    const { data: sheets } = await sb
      .from('work_sheets')
      .select('employee_id')
      .in('employee_id', userIds);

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
  skipCache = false,
  options?: { search?: string; limit?: number; offset?: number }
): Promise<WorkSheetsPage> {
  const limit = clampLimit(
    options?.limit,
    QUERY_LIMITS.sheetsDefault,
    QUERY_LIMITS.sheetsMax
  );
  const offset = clampOffset(options?.offset);
  const trimmedSearch = options?.search?.trim().slice(0, 100) || '';
  const cacheKey = `sheets:${employeeId}:${dateFilter?.startDate ?? ''}:${dateFilter?.endDate ?? ''}:${trimmedSearch.toLowerCase()}:${limit}:${offset}`;
  if (!skipCache) {
    const cached = readQueryCache.get(cacheKey) as WorkSheetsPage | undefined;
    if (cached) return cached;
  }

  const mode = getConnectionMode();
  if (mode === 'postgres') {
    await ensureSchema();
    const params: unknown[] = [employeeId];
    let joinDateClause = '';
    if (dateFilter) {
      params.push(dateFilter.startDate, dateFilter.endDate);
      joinDateClause = ` AND w.work_date >= $${params.length - 1}::date AND w.work_date <= $${params.length}::date`;
    }

    let searchClause = '';
    if (trimmedSearch) {
      params.push(`%${trimmedSearch}%`);
      searchClause = ` AND s.name ILIKE $${params.length}`;
    }

    params.push(limit, offset);
    const limitPlaceholder = `$${params.length - 1}`;
    const offsetPlaceholder = `$${params.length}`;

    const res = await getPool().query(
      `WITH paged_sheets AS (
         SELECT
           s.id,
           s.employee_id,
           s.name,
           s.payment_status,
           s.created_at,
           s.updated_at,
           COUNT(*) OVER()::int AS full_count
         FROM work_sheets s
         WHERE s.employee_id = $1${searchClause}
         ORDER BY s.created_at DESC
         LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}
       )
       SELECT
         s.id,
         s.employee_id,
         s.name,
         s.payment_status,
         s.created_at,
         s.updated_at,
         s.full_count,
         COALESCE(SUM(w.total), 0)::float8 AS total_amount,
         COALESCE(SUM(w.image_qty), 0)::int AS total_images,
         COUNT(w.id)::int AS entry_count,
         MAX(w.work_date) AS last_work_date
       FROM paged_sheets s
       LEFT JOIN work_entries w ON w.sheet_id = s.id${joinDateClause}
       GROUP BY s.id, s.employee_id, s.name, s.payment_status, s.created_at, s.updated_at, s.full_count
       ORDER BY s.created_at DESC`,
      params
    );

    let totalCount = res.rows[0] ? Number(res.rows[0].full_count ?? 0) : 0;
    if (res.rows.length === 0 && offset > 0) {
      const countParams: unknown[] = [employeeId];
      let countSearch = '';
      if (trimmedSearch) {
        countParams.push(`%${trimmedSearch}%`);
        countSearch = ` AND name ILIKE $2`;
      }
      const cRes = await getPool().query(
        `SELECT COUNT(*)::int AS count FROM work_sheets WHERE employee_id = $1${countSearch}`,
        countParams
      );
      totalCount = Number(cRes.rows[0]?.count ?? 0);
    }

    const sheets: WorkSheetSummary[] = res.rows.map((r) => ({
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

    const page: WorkSheetsPage = {
      sheets,
      totalCount,
      hasMore: offset + sheets.length < totalCount,
      limit,
      offset,
    };
    readQueryCache.set(cacheKey, page);
    return page;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    let sheetQuery = sb
      .from('work_sheets')
      .select('id, employee_id, name, payment_status, created_at, updated_at', {
        count: 'exact',
      })
      .eq('employee_id', employeeId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (trimmedSearch) {
      sheetQuery = sheetQuery.ilike('name', `%${trimmedSearch}%`);
    }

    const { data: sheets, count: sheetTotalCount, error: sErr } = await sheetQuery;
    if (sErr) throw new Error(sErr.message);

    const sheetIds = (sheets ?? []).map((s) => String(s.id));
    const agg = new Map<
      string,
      { totalAmount: number; totalImages: number; entryCount: number; lastWorkDate: string | null }
    >();

    if (sheetIds.length > 0) {
      let entryQuery = sb
        .from('work_entries')
        .select('sheet_id, image_qty, total, work_date')
        .eq('employee_id', employeeId)
        .in('sheet_id', sheetIds);
      if (dateFilter) {
        entryQuery = entryQuery
          .gte('work_date', dateFilter.startDate)
          .lte('work_date', dateFilter.endDate);
      }
      const { data: entries, error: eErr } = await entryQuery;
      if (eErr) throw new Error(eErr.message);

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

    const totalCount = sheetTotalCount ?? mapped.length;
    const page: WorkSheetsPage = {
      sheets: mapped,
      totalCount,
      hasMore: offset + mapped.length < totalCount,
      limit,
      offset,
    };
    readQueryCache.set(cacheKey, page);
    return page;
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
           ORDER BY work_date ASC
           LIMIT 1000`,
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
           ORDER BY work_date ASC
           LIMIT 1000`,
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
  dateFilter?: { startDate: string; endDate: string };
  limit?: number;
  offset?: number;
  skipCache?: boolean;
}): Promise<WorkEntriesPage> {
  const mode = getConnectionMode();
  const trimmedSearch = input.search?.trim().slice(0, 120) || '';
  const limit = clampLimit(
    input.limit,
    QUERY_LIMITS.entriesDefault,
    QUERY_LIMITS.entriesMax
  );
  const offset = clampOffset(input.offset);

  const cacheKey = `entries:${input.employeeId ?? 'all'}:${input.sheetId ?? 'all'}:${input.dateFilter?.startDate ?? ''}:${input.dateFilter?.endDate ?? ''}:${trimmedSearch.toLowerCase()}:${limit}:${offset}`;
  if (!input.skipCache) {
    const cached = readQueryCache.get(cacheKey) as WorkEntriesPage | undefined;
    if (cached) return cached;
  }

  if (mode === 'postgres') {
    await ensureSchema();
    const pool = getPool();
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
    if (input.dateFilter) {
      params.push(input.dateFilter.startDate, input.dateFilter.endDate);
      conditions.push(
        `w.work_date >= $${params.length - 1}::date AND w.work_date <= $${params.length}::date`
      );
    }
    if (trimmedSearch) {
      params.push(`%${trimmedSearch}%`);
      conditions.push(
        `(w.description ILIKE $${params.length} OR w.work_type ILIKE $${params.length} OR w.image_item ILIKE $${params.length} OR u.name ILIKE $${params.length})`
      );
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const needsUserJoinForSummary = Boolean(trimmedSearch);

    // Fast indexed summary query (hits covering index when no text search is active)
    const summaryRes = await pool.query(
      `SELECT
        COUNT(*)::int AS total_count,
        COALESCE(SUM(w.image_qty), 0)::int AS total_images,
        COALESCE(SUM(w.total), 0)::float8 AS total_amount
       FROM work_entries w
       ${needsUserJoinForSummary ? 'JOIN app_users u ON u.id = w.employee_id' : ''}
       ${where}`,
      params
    );

    const pagedParams = [...params, limit, offset];
    const limitPlaceholder = `$${pagedParams.length - 1}`;
    const offsetPlaceholder = `$${pagedParams.length}`;

    const rowsRes = await pool.query(
      `SELECT
        w.id,
        w.employee_id,
        w.sheet_id,
        u.name AS employee_name,
        w.description,
        w.work_type,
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
       ORDER BY w.work_date ASC, w.created_at ASC
       LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}`,
      pagedParams
    );

    const s = summaryRes.rows[0] ?? {};
    const totalCount = Number(s.total_count ?? 0);
    const entries = rowsRes.rows.map(mapWorkRow);
    const page: WorkEntriesPage = {
      entries,
      totalCount,
      totalImages: Number(s.total_images ?? 0),
      totalAmount: Number(Number(s.total_amount ?? 0).toFixed(2)),
      hasMore: offset + entries.length < totalCount,
      limit,
      offset,
    };
    readQueryCache.set(cacheKey, page);
    return page;
  }

  if (mode === 'supabase-rest') {
    const sb = getSupabase();
    const safeSearch = trimmedSearch.replace(/[,().%*]/g, ' ').trim();

    let summaryQuery = sb
      .from('work_entries')
      .select('image_qty, total', { count: 'exact' });
    let pageQuery = sb
      .from('work_entries')
      .select(
        'id, employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date, created_at, updated_at'
      )
      .order('work_date', { ascending: true })
      .order('created_at', { ascending: true })
      .range(offset, offset + limit - 1);

    if (input.employeeId) {
      summaryQuery = summaryQuery.eq('employee_id', input.employeeId);
      pageQuery = pageQuery.eq('employee_id', input.employeeId);
    }
    if (input.sheetId) {
      summaryQuery = summaryQuery.eq('sheet_id', input.sheetId);
      pageQuery = pageQuery.eq('sheet_id', input.sheetId);
    }
    if (input.dateFilter) {
      summaryQuery = summaryQuery
        .gte('work_date', input.dateFilter.startDate)
        .lte('work_date', input.dateFilter.endDate);
      pageQuery = pageQuery
        .gte('work_date', input.dateFilter.startDate)
        .lte('work_date', input.dateFilter.endDate);
    }
    if (safeSearch) {
      const orExpr = `description.ilike.%${safeSearch}%,work_type.ilike.%${safeSearch}%,image_item.ilike.%${safeSearch}%`;
      summaryQuery = summaryQuery.or(orExpr);
      pageQuery = pageQuery.or(orExpr);
    }

    const [{ data: summaryRows, count: totalRowCount, error: sumErr }, { data, error }] =
      await Promise.all([summaryQuery, pageQuery]);
    if (sumErr) throw new Error(sumErr.message);
    if (error) throw new Error(error.message);

    let totalImages = 0;
    let totalAmount = 0;
    for (const r of summaryRows ?? []) {
      totalImages += Number(r.image_qty ?? 0);
      totalAmount += Number(r.total ?? 0);
    }

    const entries = (data ?? []).map(mapWorkRow);
    const totalCount = totalRowCount ?? entries.length;
    const page: WorkEntriesPage = {
      entries,
      totalCount,
      totalImages,
      totalAmount: Number(totalAmount.toFixed(2)),
      hasMore: offset + entries.length < totalCount,
      limit,
      offset,
    };
    readQueryCache.set(cacheKey, page);
    return page;
  }

  throw new Error('Supabase database is not configured.');
}

export async function createWorkEntry(input: {
  employeeId: string;
  sheetId: string;
  description: string;
  workType: string;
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
      `INSERT INTO work_entries (employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date)
       RETURNING id, employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date, created_at, updated_at`,
      [
        input.employeeId,
        input.sheetId,
        input.description,
        input.workType,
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
        work_type: input.workType,
        image_item: input.imageItem,
        image_qty: input.imageQty,
        rate: input.rate,
        total,
        work_date: input.workDate,
      })
      .select('id, employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date, created_at, updated_at')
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
  workType: string;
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
      input.workType,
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
      ownerClause = ` AND employee_id = $9`;
    }

    const res = await getPool().query(
      `UPDATE work_entries
       SET description = $1,
           work_type = $2,
           image_item = $3,
           image_qty = $4,
           rate = $5,
           total = $6,
           work_date = $7::date,
           updated_at = NOW()
       WHERE id = $8${ownerClause}
       RETURNING id, employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date, created_at, updated_at`,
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
        work_type: input.workType,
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
      .select('id, employee_id, sheet_id, description, work_type, image_item, image_qty, rate, total, work_date, created_at, updated_at')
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
