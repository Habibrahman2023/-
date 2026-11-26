import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  hashPassword,
  normalizeEmail,
  normalizePhone,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './server/auth.ts';
import {
  countAdmins,
  createUser,
  createWorkEntry,
  createWorkSheet,
  deleteStaffUser,
  deleteWorkEntry,
  deleteWorkSheet,
  findUserById,
  findUserByIdentifier,
  findWorkSheetById,
  getDashboardSummary,
  getDbStatus,
  listStaffWithTotals,
  listWorkEntries,
  listWorkSheets,
  renameWorkSheet,
  updateStaffPassword,
  updateStaffProfile,
  updateWorkEntry,
  updateWorkSheetPaymentStatus,
} from './server/db.ts';
import type { AuthUser } from './src/types.ts';

interface AuthedRequest extends Request {
  user?: AuthUser;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function getTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function validateWorkPayload(body: Record<string, unknown>): {
  ok: true;
  description: string;
  imageItem: string;
  imageQty: number;
  rate: number;
  workDate: string;
} | {
  ok: false;
  error: string;
} {
  const description =
    typeof body.description === 'string' ? body.description.trim().slice(0, 500) : '';
  const imageItem =
    typeof body.imageItem === 'string' ? body.imageItem.trim().slice(0, 200) : '';
  const rawQty = Number(body.imageQty);
  const rawRate = Number(body.rate);
  const rawDate =
    typeof body.workDate === 'string' && body.workDate.trim()
      ? body.workDate.trim()
      : getTodayIso();

  if (!Number.isInteger(rawQty) || rawQty < 0 || rawQty > 1_000_000) {
    return {
      ok: false,
      error: 'ইমেজ সংখ্যা সঠিক পূর্ণসংখ্যা (০ থেকে ১০,০০,০০০) হতে হবে।',
    };
  }
  if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 10_000_000) {
    return {
      ok: false,
      error: 'প্রতি ইমেজের দর সঠিক সংখ্যা (০ বা তার বেশি) হতে হবে।',
    };
  }
  if (!DATE_REGEX.test(rawDate)) {
    return {
      ok: false,
      error: 'তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।',
    };
  }

  return {
    ok: true,
    description,
    imageItem,
    imageQty: rawQty,
    rate: Number(rawRate.toFixed(2)),
    workDate: rawDate,
  };
}

function mapPgError(err: unknown): { status: number; message: string } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  const msg = err instanceof Error ? err.message : 'Server error';

  if (msg.includes('Supabase database is not configured')) {
    return {
      status: 503,
      message:
        'Supabase কানেক্ট করা নেই। অনুগ্রহ করে AI Studio Secrets-এ DATABASE_URL, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY এবং SUPABASE_SERVICE_ROLE_KEY যোগ করুন।',
    };
  }

  if (code === '23505' || msg.toLowerCase().includes('duplicate key')) {
    return {
      status: 409,
      message: 'এই ইমেইল অথবা মোবাইল নম্বর দিয়ে আগে থেকেই অ্যাকাউন্ট রয়েছে।',
    };
  }

  return {
    status: 500,
    message: 'সার্ভারে একটি ত্রুটি ঘটেছে। কিছুক্ষণ পর আবার চেষ্টা করুন।',
  };
}

async function requireAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'অনুগ্রহ করে আগে লগইন করুন।' });
    return;
  }

  const token = authHeader.slice(7).trim();
  const payload = verifySessionToken(token);
  if (!payload) {
    res.status(401).json({ error: 'সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার লগইন করুন।' });
    return;
  }

  try {
    const user = await findUserById(payload.sub);
    if (!user) {
      res.status(401).json({ error: 'ব্যবহারকারী খুঁজে পাওয়া যায়নি।' });
      return;
    }
    req.user = {
      id: user.id,
      name: user.name,
      phone: user.phone,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
    };
    next();
  } catch (err) {
    const mapped = mapPgError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
}

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction): void {
  if (!req.user || req.user.role !== 'admin') {
    res.status(403).json({ error: 'শুধুমাত্র অ্যাডমিন এই কাজটি করতে পারবেন।' });
    return;
  }
  next();
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Auth & DB status
  app.get('/api/auth/status', async (_req, res) => {
    const status = await getDbStatus();
    res.json(status);
  });

  // First-time Admin Sign Up (Mobile + Email + Password)
  app.post('/api/auth/admin-signup', async (req, res) => {
    try {
      const existingAdmins = await countAdmins();
      if (existingAdmins > 0) {
        res.status(403).json({
          error:
            'অ্যাডমিন অ্যাকাউন্ট আগেই তৈরি করা আছে। অনুগ্রহ করে লগইন করুন অথবা স্টাফ অ্যাকাউন্টের জন্য অ্যাডমিনের সাথে যোগাযোগ করুন।',
        });
        return;
      }

      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const phone =
        typeof req.body?.phone === 'string' ? normalizePhone(req.body.phone) : '';
      const email =
        typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (name.length < 2 || name.length > 100) {
        res.status(400).json({ error: 'সঠিক নাম লিখুন (কমপক্ষে ২ অক্ষর)।' });
        return;
      }
      if (phone.length < 7 || phone.length > 20) {
        res.status(400).json({ error: 'সঠিক মোবাইল নম্বর লিখুন।' });
        return;
      }
      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা লিখুন।' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
        return;
      }

      const passwordHash = hashPassword(password);
      const user = await createUser({
        name,
        phone,
        email,
        passwordHash,
        role: 'admin',
      });
      const token = signSessionToken(user.id, user.role);
      res.status(201).json({ token, user });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Login (Email or Mobile Number + Password)
  app.post('/api/auth/login', async (req, res) => {
    try {
      const identifier =
        typeof req.body?.identifier === 'string' ? req.body.identifier.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!identifier || !password) {
        res.status(400).json({ error: 'ইমেইল/মোবাইল নম্বর এবং পাসওয়ার্ড দিন।' });
        return;
      }

      const record = await findUserByIdentifier(identifier);
      if (!record || !verifyPassword(password, record.passwordHash)) {
        res.status(401).json({ error: 'ইমেইল/মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।' });
        return;
      }

      const user: AuthUser = {
        id: record.id,
        name: record.name,
        phone: record.phone,
        email: record.email,
        role: record.role,
        createdAt: record.createdAt,
      };
      const token = signSessionToken(user.id, user.role);
      res.json({ token, user });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user });
  });

  // Dashboard (Scoped by role: Admin sees all combined; Staff sees only own; optional date filter)
  app.get('/api/dashboard', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const rawRange = Number(req.query.range);
      const rangeDays = rawRange === 7 || rawRange === 90 ? rawRange : 30;
      const rawStart =
        typeof req.query.startDate === 'string' ? req.query.startDate.trim() : '';
      const rawEnd =
        typeof req.query.endDate === 'string' ? req.query.endDate.trim() : '';

      let startDate: string | undefined;
      let endDate: string | undefined;

      if (rawStart || rawEnd) {
        const s = rawStart || rawEnd;
        const e = rawEnd || rawStart;
        if (!DATE_REGEX.test(s) || !DATE_REGEX.test(e)) {
          res.status(400).json({ error: 'তারিখের ফরম্যাট সঠিক নয় (YYYY-MM-DD)।' });
          return;
        }
        if (s <= e) {
          startDate = s;
          endDate = e;
        } else {
          startDate = e;
          endDate = s;
        }
      }

      const summary = await getDashboardSummary({
        role: req.user!.role,
        userId: req.user!.id,
        rangeDays,
        startDate,
        endDate,
      });
      res.json(summary);
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Staff list (Admin sees all staff + earnings; Staff sees only self)
  app.get('/api/staff', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const staff =
        req.user!.role === 'admin'
          ? await listStaffWithTotals()
          : await listStaffWithTotals(req.user!.id);
      res.json({ staff });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Admin creates staff credentials (Name, Mobile Number, Email, Password)
  app.post('/api/staff', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const phone =
        typeof req.body?.phone === 'string' ? normalizePhone(req.body.phone) : '';
      const email =
        typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (name.length < 2 || name.length > 100) {
        res.status(400).json({ error: 'স্টাফের সঠিক নাম লিখুন।' });
        return;
      }
      if (phone.length < 7 || phone.length > 20) {
        res.status(400).json({ error: 'সঠিক মোবাইল নম্বর লিখুন।' });
        return;
      }
      if (!EMAIL_REGEX.test(email)) {
        res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা লিখুন।' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
        return;
      }

      const passwordHash = hashPassword(password);
      const staff = await createUser({
        name,
        phone,
        email,
        passwordHash,
        role: 'staff',
      });

      res.status(201).json({
        staff: {
          ...staff,
          totalAmount: 0,
          totalImages: 0,
          entryCount: 0,
          sheetCount: 0,
          lastWorkDate: null,
        },
      });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Admin updates staff profile (Name, Mobile Number, Email)
  app.patch(
    '/api/staff/:id',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const staffId = req.params.id;
        if (!isValidUuid(staffId)) {
          res.status(400).json({ error: 'অবৈধ স্টাফ আইডি।' });
          return;
        }
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const phone =
          typeof req.body?.phone === 'string' ? normalizePhone(req.body.phone) : '';
        const email =
          typeof req.body?.email === 'string' ? normalizeEmail(req.body.email) : '';

        if (name.length < 2 || name.length > 100) {
          res.status(400).json({ error: 'স্টাফের সঠিক নাম লিখুন।' });
          return;
        }
        if (phone.length < 7 || phone.length > 20) {
          res.status(400).json({ error: 'সঠিক মোবাইল নম্বর লিখুন।' });
          return;
        }
        if (!EMAIL_REGEX.test(email)) {
          res.status(400).json({ error: 'সঠিক ইমেইল ঠিকানা লিখুন।' });
          return;
        }

        const updated = await updateStaffProfile({ staffId, name, phone, email });
        if (!updated) {
          res.status(404).json({ error: 'স্টাফ খুঁজে পাওয়া যায়নি।' });
          return;
        }
        res.json({ staff: updated });
      } catch (err) {
        const mapped = mapPgError(err);
        res.status(mapped.status).json({ error: mapped.message });
      }
    }
  );

  // Admin updates staff password
  app.patch(
    '/api/staff/:id/password',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const staffId = req.params.id;
        if (!isValidUuid(staffId)) {
          res.status(400).json({ error: 'অবৈধ স্টাফ আইডি।' });
          return;
        }
        const password = typeof req.body?.password === 'string' ? req.body.password : '';
        if (password.length < 6 || password.length > 128) {
          res.status(400).json({ error: 'নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
          return;
        }
        const updated = await updateStaffPassword(staffId, hashPassword(password));
        if (!updated) {
          res.status(404).json({ error: 'স্টাফ খুঁজে পাওয়া যায়নি।' });
          return;
        }
        res.json({ ok: true });
      } catch (err) {
        const mapped = mapPgError(err);
        res.status(mapped.status).json({ error: mapped.message });
      }
    }
  );

  // Admin deletes staff member
  app.delete('/api/staff/:id', requireAuth, requireAdmin, async (req: AuthedRequest, res) => {
    try {
      const staffId = req.params.id;
      if (!isValidUuid(staffId)) {
        res.status(400).json({ error: 'অবৈধ স্টাফ আইডি।' });
        return;
      }
      const deleted = await deleteStaffUser(staffId);
      if (!deleted) {
        res.status(404).json({ error: 'স্টাফ খুঁজে পাওয়া যায়নি।' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Work Sheets (Named folders per employee)
  app.get('/api/work-sheets', requireAuth, async (req: AuthedRequest, res) => {
    try {
      let targetEmployeeId = req.user!.id;
      if (
        req.user!.role === 'admin' &&
        typeof req.query.employeeId === 'string' &&
        req.query.employeeId.trim()
      ) {
        if (!isValidUuid(req.query.employeeId.trim())) {
          res.status(400).json({ error: 'অবৈধ কর্মচারী আইডি।' });
          return;
        }
        targetEmployeeId = req.query.employeeId.trim();
      }
      const sheets = await listWorkSheets(targetEmployeeId);
      res.json({ sheets });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.post('/api/work-sheets', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (name.length < 1 || name.length > 120) {
        res.status(400).json({ error: 'কাজের শিটের সঠিক নাম লিখুন (১ থেকে ১২০ অক্ষর)।' });
        return;
      }

      let targetEmployeeId = req.user!.id;
      if (
        req.user!.role === 'admin' &&
        typeof req.body?.employeeId === 'string' &&
        req.body.employeeId.trim()
      ) {
        if (!isValidUuid(req.body.employeeId.trim())) {
          res.status(400).json({ error: 'অবৈধ কর্মচারী আইডি।' });
          return;
        }
        const emp = await findUserById(req.body.employeeId.trim());
        if (!emp) {
          res.status(404).json({ error: 'কর্মচারী খুঁজে পাওয়া যায়নি।' });
          return;
        }
        targetEmployeeId = emp.id;
      }

      const sheet = await createWorkSheet({
        employeeId: targetEmployeeId,
        name,
      });
      res.status(201).json({ sheet });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  app.patch('/api/work-sheets/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const sheetId = req.params.id;
      if (!isValidUuid(sheetId)) {
        res.status(400).json({ error: 'অবৈধ শিট আইডি।' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (name.length < 1 || name.length > 120) {
        res.status(400).json({ error: 'কাজের শিটের সঠিক নাম লিখুন।' });
        return;
      }

      const updated = await renameWorkSheet({
        id: sheetId,
        requesterId: req.user!.id,
        isAdmin: req.user!.role === 'admin',
        name,
      });
      if (!updated) {
        res.status(404).json({ error: 'কাজের শিট খুঁজে পাওয়া যায়নি বা অনুমতি নেই।' });
        return;
      }
      res.json({ sheet: updated });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Admin-only: update work sheet payment status (paid / unpaid)
  app.patch(
    '/api/work-sheets/:id/payment-status',
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
      try {
        const sheetId = req.params.id;
        if (!isValidUuid(sheetId)) {
          res.status(400).json({ error: 'অবৈধ শিট আইডি।' });
          return;
        }
        const rawStatus =
          typeof req.body?.paymentStatus === 'string'
            ? req.body.paymentStatus.trim().toLowerCase()
            : '';
        if (rawStatus !== 'paid' && rawStatus !== 'unpaid') {
          res.status(400).json({ error: 'পেমেন্ট স্ট্যাটাস paid অথবা unpaid হতে হবে।' });
          return;
        }

        const updated = await updateWorkSheetPaymentStatus({
          id: sheetId,
          paymentStatus: rawStatus,
        });
        if (!updated) {
          res.status(404).json({ error: 'কাজের শিট খুঁজে পাওয়া যায়নি।' });
          return;
        }
        res.json({ sheet: updated });
      } catch (err) {
        const mapped = mapPgError(err);
        res.status(mapped.status).json({ error: mapped.message });
      }
    }
  );

  app.delete('/api/work-sheets/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const sheetId = req.params.id;
      if (!isValidUuid(sheetId)) {
        res.status(400).json({ error: 'অবৈধ শিট আইডি।' });
        return;
      }

      const deleted = await deleteWorkSheet({
        id: sheetId,
        requesterId: req.user!.id,
        isAdmin: req.user!.role === 'admin',
      });
      if (!deleted) {
        res.status(404).json({ error: 'কাজের শিট খুঁজে পাওয়া যায়নি বা অনুমতি নেই।' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Work Entries (Grid) — strictly scoped for staff; filterable by employeeId & sheetId
  app.get('/api/work-entries', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : '';
      let targetEmployeeId: string | undefined;
      let targetSheetId: string | undefined;

      if (req.user!.role === 'staff') {
        targetEmployeeId = req.user!.id;
      } else if (typeof req.query.employeeId === 'string' && req.query.employeeId.trim()) {
        if (!isValidUuid(req.query.employeeId.trim())) {
          res.status(400).json({ error: 'অবৈধ কর্মচারী আইডি।' });
          return;
        }
        targetEmployeeId = req.query.employeeId.trim();
      }

      if (typeof req.query.sheetId === 'string' && req.query.sheetId.trim()) {
        if (!isValidUuid(req.query.sheetId.trim())) {
          res.status(400).json({ error: 'অবৈধ শিট আইডি।' });
          return;
        }
        targetSheetId = req.query.sheetId.trim();
      }

      const entries = await listWorkEntries({
        employeeId: targetEmployeeId,
        sheetId: targetSheetId,
        search,
      });
      res.json({ entries });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Create work entry row inside a work sheet
  app.post('/api/work-entries', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const validated = validateWorkPayload(req.body ?? {});
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const rawSheetId =
        typeof req.body?.sheetId === 'string' ? req.body.sheetId.trim() : '';
      if (!isValidUuid(rawSheetId)) {
        res.status(400).json({ error: 'সঠিক কাজের শিট নির্বাচন করুন।' });
        return;
      }

      const sheet = await findWorkSheetById(rawSheetId);
      if (!sheet) {
        res.status(404).json({ error: 'কাজের শিট খুঁজে পাওয়া যায়নি।' });
        return;
      }

      // Enforce ownership: staff can only insert into their own sheets
      if (req.user!.role !== 'admin' && sheet.employeeId !== req.user!.id) {
        res.status(403).json({ error: 'এই শিটে এন্ট্রি দেওয়ার অনুমতি নেই।' });
        return;
      }

      const entry = await createWorkEntry({
        employeeId: sheet.employeeId,
        sheetId: sheet.id,
        description: validated.description,
        imageItem: validated.imageItem,
        imageQty: validated.imageQty,
        rate: validated.rate,
        workDate: validated.workDate,
      });

      res.status(201).json({ entry });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Update work entry row
  app.patch('/api/work-entries/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const entryId = req.params.id;
      if (!isValidUuid(entryId)) {
        res.status(400).json({ error: 'অবৈধ এন্ট্রি আইডি।' });
        return;
      }
      const validated = validateWorkPayload(req.body ?? {});
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const updated = await updateWorkEntry({
        id: entryId,
        requesterId: req.user!.id,
        isAdmin: req.user!.role === 'admin',
        description: validated.description,
        imageItem: validated.imageItem,
        imageQty: validated.imageQty,
        rate: validated.rate,
        workDate: validated.workDate,
      });

      if (!updated) {
        res.status(404).json({ error: 'কাজের এন্ট্রি খুঁজে পাওয়া যায়নি বা অনুমতি নেই।' });
        return;
      }
      res.json({ entry: updated });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Delete work entry row
  app.delete('/api/work-entries/:id', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const entryId = req.params.id;
      if (!isValidUuid(entryId)) {
        res.status(400).json({ error: 'অবৈধ এন্ট্রি আইডি।' });
        return;
      }

      const deleted = await deleteWorkEntry({
        id: entryId,
        requesterId: req.user!.id,
        isAdmin: req.user!.role === 'admin',
      });

      if (!deleted) {
        res.status(404).json({ error: 'কাজের এন্ট্রি খুঁজে পাওয়া যায়নি বা অনুমতি নেই।' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      const mapped = mapPgError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  // Fallback for unknown API routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Studio Ledger server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
