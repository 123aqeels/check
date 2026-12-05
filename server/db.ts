import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import type { Database as SqlJsDatabase, SqlValue } from 'sql.js';
import initSqlJsModule from 'sql.js/dist/sql-wasm-inline.js';

import {
  buildAdminDownloadExcelBuffer,
  getExcelWorkbookSummary,
  loadExcelBufferIntoDb,
  readExcelSheetForViewer,
  type SqliteDatabaseLike,
  writeDatabaseToExcel,
} from './excelDb.js';

export const IS_SERVERLESS = Boolean(
  process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME
);

function resolveSeedDataDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'data'),
    path.resolve(currentDir, '..', 'data'),
    path.resolve(currentDir, '..', '..', 'data'),
    '/var/task/data',
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'hub_plant_database.xlsx')) ||
      fs.existsSync(path.join(dir, 'hpsl_database.xlsx'))
    ) {
      return dir;
    }
  }
  return candidates[0];
}

const SEED_DATA_DIR = resolveSeedDataDir();
const SEED_EXCEL_DB_PATH = fs.existsSync(path.resolve(SEED_DATA_DIR, 'hub_plant_database.xlsx'))
  ? path.resolve(SEED_DATA_DIR, 'hub_plant_database.xlsx')
  : path.resolve(SEED_DATA_DIR, 'hpsl_database.xlsx');
const SEED_MEDIA_DIR = path.resolve(SEED_DATA_DIR, 'media');

const DATA_DIR = IS_SERVERLESS ? path.join(os.tmpdir(), 'hub-plant-data') : SEED_DATA_DIR;
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const EXCEL_DB_PATH = path.resolve(DATA_DIR, 'hub_plant_database.xlsx');
const LEGACY_EXCEL_DB_PATH = path.resolve(DATA_DIR, 'hpsl_database.xlsx');

function ensureStorageDirs(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

let innerDb: SqlJsDatabase | null = null;
let sqlJsModuleRef: Awaited<ReturnType<typeof initSqlJsModule>> | null = null;
let initPromise: Promise<void> | null = null;
let txDepth = 0;
let currentDbRev = 0;
let currentDbStateId = 'seed';
let seedSyncKey: Buffer | null = null;

function computeSeedSyncKey(): Buffer {
  if (seedSyncKey) return seedSyncKey;
  let seedBytes: Buffer;
  try {
    seedBytes = fs.existsSync(SEED_EXCEL_DB_PATH)
      ? fs.readFileSync(SEED_EXCEL_DB_PATH)
      : Buffer.from('hub-plant-default-seed');
  } catch {
    seedBytes = Buffer.from('hub-plant-default-seed');
  }
  const h = crypto.createHash('sha256');
  h.update(process.env.SESSION_SECRET || 'hub-plant-serverless-sync-v1');
  h.update('|');
  h.update(seedBytes);
  seedSyncKey = h.digest();
  return seedSyncKey;
}

// Pre-compute before any runtime writes can touch SEED_EXCEL_DB_PATH
computeSeedSyncKey();

function requireInnerDb(): SqlJsDatabase {
  if (!innerDb) {
    throw new Error('SQLite in-memory engine has not finished initializing.');
  }
  return innerDb;
}

function normalizeParam(v: unknown): SqlValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array) return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  return typeof v === 'string' ? v : String(v);
}

function normalizeBindArgs(args: unknown[]): SqlValue[] {
  if (args.length === 1 && Array.isArray(args[0])) {
    return args[0].map(normalizeParam);
  }
  return args.map(normalizeParam);
}

const rawDb: SqliteDatabaseLike = {
  exec(sql: string) {
    requireInnerDb().run(sql);
  },
  pragma(pragmaStr: string) {
    requireInnerDb().run(`PRAGMA ${pragmaStr};`);
  },
  transaction<T>(fn: () => T): () => T {
    return () => {
      const conn = requireInnerDb();
      const isOuter = txDepth === 0;
      if (isOuter) {
        conn.run('BEGIN');
      } else {
        conn.run(`SAVEPOINT sp_${txDepth}`);
      }
      txDepth++;
      try {
        const result = fn();
        txDepth--;
        if (isOuter) {
          conn.run('COMMIT');
        } else {
          conn.run(`RELEASE SAVEPOINT sp_${txDepth}`);
        }
        return result;
      } catch (err) {
        txDepth--;
        if (isOuter) {
          try {
            conn.run('ROLLBACK');
          } catch {
            // ignore rollback error
          }
        } else {
          try {
            conn.run(`ROLLBACK TO SAVEPOINT sp_${txDepth}`);
          } catch {
            // ignore savepoint rollback error
          }
        }
        throw err;
      }
    };
  },
  prepare(sql: string) {
    return {
      run(...args: unknown[]) {
        const conn = requireInnerDb();
        const stmt = conn.prepare(sql);
        try {
          const params = normalizeBindArgs(args);
          if (params.length > 0) stmt.bind(params);
          while (stmt.step()) {
            // execute statement completely
          }
        } finally {
          stmt.free();
        }
        const changes = conn.getRowsModified();
        let lastInsertRowid = 0;
        const rowIdRes = conn.exec('SELECT last_insert_rowid() AS id');
        if (rowIdRes.length > 0 && rowIdRes[0].values.length > 0) {
          lastInsertRowid = Number(rowIdRes[0].values[0][0] ?? 0);
        }
        return { changes, lastInsertRowid };
      },
      get(...args: unknown[]) {
        const conn = requireInnerDb();
        const stmt = conn.prepare(sql);
        try {
          const params = normalizeBindArgs(args);
          if (params.length > 0) stmt.bind(params);
          if (!stmt.step()) return undefined;
          return stmt.getAsObject();
        } finally {
          stmt.free();
        }
      },
      all(...args: unknown[]) {
        const conn = requireInnerDb();
        const stmt = conn.prepare(sql);
        try {
          const params = normalizeBindArgs(args);
          if (params.length > 0) stmt.bind(params);
          const rows: Record<string, unknown>[] = [];
          while (stmt.step()) {
            rows.push(stmt.getAsObject());
          }
          return rows;
        } finally {
          stmt.free();
        }
      },
    };
  },
};

let dbInitialized = false;
let isHydratingExcel = false;
let pendingExcelTimer: NodeJS.Timeout | null = null;

export function flushExcelNow(): void {
  if (pendingExcelTimer) {
    clearTimeout(pendingExcelTimer);
    pendingExcelTimer = null;
  }
  ensureStorageDirs();
  writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
}

function scheduleExcelFlush(): void {
  if (isHydratingExcel) return;
  if (pendingExcelTimer) {
    clearTimeout(pendingExcelTimer);
    pendingExcelTimer = null;
  }
  try {
    ensureStorageDirs();
    writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
  } catch (err) {
    console.error('Excel DB sync error:', err);
  }
}

function syncRevisionFromDb(): void {
  try {
    const revRow = rawDb
      .prepare("SELECT value FROM system_config WHERE key = 'db_revision'")
      .get() as { value?: string } | undefined;
    const stateRow = rawDb
      .prepare("SELECT value FROM system_config WHERE key = 'db_state_id'")
      .get() as { value?: string } | undefined;
    const parsedRev = Number(revRow?.value || 0);
    currentDbRev = Number.isFinite(parsedRev) && parsedRev > 0 ? parsedRev : 0;
    currentDbStateId = stateRow?.value ? String(stateRow.value) : 'seed';
  } catch {
    currentDbRev = 0;
    currentDbStateId = 'seed';
  }
}

function bumpDbRevision(): void {
  if (isHydratingExcel || !innerDb) return;
  currentDbRev = Math.max(currentDbRev + 1, Date.now());
  currentDbStateId = crypto.randomBytes(6).toString('hex');
  try {
    rawDb
      .prepare(
        "INSERT OR REPLACE INTO system_config (key, value, description, updated_at, updated_by) VALUES ('db_revision', ?, 'Internal monotonic revision counter', datetime('now'), 'system')"
      )
      .run(String(currentDbRev));
    rawDb
      .prepare(
        "INSERT OR REPLACE INTO system_config (key, value, description, updated_at, updated_by) VALUES ('db_state_id', ?, 'Internal state tag', datetime('now'), 'system')"
      )
      .run(currentDbStateId);
  } catch {
    // ignore if system_config is not created yet
  }
}

export function getDbSyncMeta(): { rev: number; stateId: string } {
  return { rev: currentDbRev, stateId: currentDbStateId };
}

export function exportEncryptedSnapshot(): { rev: number; stateId: string; snapshot: string } | null {
  if (!innerDb) return null;
  const rawBytes = innerDb.export();
  const gz = zlib.gzipSync(Buffer.from(rawBytes));
  const key = computeSeedSyncKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(gz), cipher.final()]);
  const tag = cipher.getAuthTag();
  const token = `v1.${currentDbRev}.${currentDbStateId}.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
  if (token.length > 3_800_000) {
    return null;
  }
  return { rev: currentDbRev, stateId: currentDbStateId, snapshot: token };
}

export function importEncryptedSnapshot(token: string): {
  applied: boolean;
  rev: number;
  stateId: string;
} {
  if (!sqlJsModuleRef) {
    throw new Error('Database engine not ready.');
  }
  const parts = token.split('.');
  if (parts.length !== 6 || parts[0] !== 'v1') {
    throw new Error('Invalid snapshot format.');
  }
  const [, revStr, stateId, ivB64, tagB64, cipherB64] = parts;
  const rev = Number(revStr);
  if (!Number.isFinite(rev) || rev < 0 || !stateId) {
    throw new Error('Invalid snapshot metadata.');
  }
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const encrypted = Buffer.from(cipherB64, 'base64url');
  const key = computeSeedSyncKey();

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const gz = Buffer.concat([decipher.update(encrypted), decipher.final()]);

  if (rev < currentDbRev) {
    return { applied: false, rev: currentDbRev, stateId: currentDbStateId };
  }
  if (rev === currentDbRev && stateId === currentDbStateId) {
    return { applied: false, rev: currentDbRev, stateId: currentDbStateId };
  }

  const rawBytes = zlib.gunzipSync(gz);
  const nextDb = new sqlJsModuleRef.Database(rawBytes);
  const prevDb = innerDb;
  innerDb = nextDb;
  try {
    prevDb?.close();
  } catch {
    // ignore close error
  }

  isHydratingExcel = true;
  try {
    rawDb.pragma('foreign_keys = ON');
    rawDb.exec(SQL_SCHEMA);
    syncRolesAndPermissions();
    currentDbRev = rev;
    currentDbStateId = stateId;
    rawDb
      .prepare(
        "INSERT OR REPLACE INTO system_config (key, value, description, updated_at, updated_by) VALUES ('db_revision', ?, 'Internal monotonic revision counter', datetime('now'), 'system')"
      )
      .run(String(currentDbRev));
    rawDb
      .prepare(
        "INSERT OR REPLACE INTO system_config (key, value, description, updated_at, updated_by) VALUES ('db_state_id', ?, 'Internal state tag', datetime('now'), 'system')"
      )
      .run(currentDbStateId);
    ensureStorageDirs();
    writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
  } finally {
    isHydratingExcel = false;
  }

  return { applied: true, rev: currentDbRev, stateId: currentDbStateId };
}

const MUTATION_RE = /\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;

export const db: SqliteDatabaseLike = {
  exec(sql: string) {
    return rawDb.exec(sql);
  },
  pragma(pragmaStr: string) {
    return rawDb.pragma(pragmaStr);
  },
  transaction<T>(fn: () => T): () => T {
    return rawDb.transaction(fn);
  },
  prepare(sql: string) {
    const stmt = rawDb.prepare(sql);
    if (MUTATION_RE.test(sql)) {
      const origRun = stmt.run;
      stmt.run = (...args: unknown[]) => {
        const result = origRun(...args);
        bumpDbRevision();
        scheduleExcelFlush();
        return result;
      };
    }
    return stmt;
  },
};

export function getDbPaths() {
  return {
    dataDir: DATA_DIR,
    backupDir: BACKUP_DIR,
    mediaDir: MEDIA_DIR,
    excelPath: EXCEL_DB_PATH,
    dbPath: EXCEL_DB_PATH,
  };
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(storedHash, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export const SQL_SCHEMA = `
-- 1. ROLES TABLE
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  access_level TEXT NOT NULL CHECK(access_level IN ('Admin', 'Site Manager', 'Security Officer', 'User')),
  description TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. PERMISSIONS TABLE
CREATE TABLE IF NOT EXISTS permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  description TEXT NOT NULL
);

-- 3. ROLE PERMISSIONS JUNCTION TABLE
CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INTEGER NOT NULL,
  permission_id INTEGER NOT NULL,
  PRIMARY KEY (role_id, permission_id),
  FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
  FOREIGN KEY (permission_id) REFERENCES permissions(id) ON DELETE CASCADE
);

-- 4. USERS TABLE
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  employee_id TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  cnic TEXT DEFAULT '',
  email TEXT NOT NULL UNIQUE,
  department TEXT NOT NULL,
  phone TEXT DEFAULT '',
  role_id INTEGER NOT NULL,
  assigned_roles TEXT DEFAULT '',
  can_approve INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT DEFAULT NULL,
  last_login_at TEXT DEFAULT NULL,
  last_login_ip TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (role_id) REFERENCES roles(id)
);

-- 5. USER SESSIONS TABLE
CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL,
  revoked_at TEXT DEFAULT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- 6. LOGIN HISTORY TABLE
CREATE TABLE IF NOT EXISTS login_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER DEFAULT NULL,
  username_attempted TEXT NOT NULL,
  success INTEGER NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  failure_reason TEXT DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 7. VISITORS TABLE
CREATE TABLE IF NOT EXISTS visitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  cnic_number TEXT NOT NULL UNIQUE,
  cnic_expiry_date TEXT NOT NULL,
  company_name TEXT NOT NULL,
  designation TEXT DEFAULT '',
  contact_number TEXT NOT NULL,
  email TEXT DEFAULT '',
  visitor_type TEXT NOT NULL CHECK(visitor_type IN ('Contractor', 'Vendor', 'Customer', 'Auditor', 'Government Official', 'Guest', 'Other')),
  cnic_scan_data TEXT DEFAULT NULL,
  photo_data TEXT DEFAULT NULL,
  is_blacklisted INTEGER NOT NULL DEFAULT 0,
  total_visits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 8. VEHICLES TABLE
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_number TEXT NOT NULL UNIQUE,
  vehicle_type TEXT NOT NULL,
  vehicle_company TEXT DEFAULT '',
  driver_name TEXT DEFAULT '',
  driver_cnic TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 9. VISITOR REQUESTS TABLE
CREATE TABLE IF NOT EXISTS requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_number TEXT NOT NULL UNIQUE,
  entry_date TEXT NOT NULL,
  entry_time TEXT NOT NULL,
  requestor_user_id INTEGER DEFAULT NULL,
  requestor_name TEXT NOT NULL,
  department TEXT NOT NULL,
  requestor_employee_id TEXT NOT NULL,
  visitor_id INTEGER DEFAULT NULL,
  visitor_name TEXT NOT NULL,
  visitor_host_user_id INTEGER DEFAULT NULL,
  visitor_host_name TEXT NOT NULL,
  visitor_company_name TEXT NOT NULL,
  visitor_designation TEXT DEFAULT '',
  visitor_contact_number TEXT NOT NULL,
  visitor_email TEXT DEFAULT '',
  cnic_number TEXT NOT NULL,
  cnic_expiry_date TEXT NOT NULL,
  cnic_scan_data TEXT DEFAULT NULL,
  visitor_photo_data TEXT DEFAULT NULL,
  visitor_type TEXT NOT NULL CHECK(visitor_type IN ('Contractor', 'Vendor', 'Customer', 'Auditor', 'Government Official', 'Guest', 'Other')),
  arrival_date TEXT NOT NULL,
  arrival_time TEXT NOT NULL,
  departure_date TEXT NOT NULL,
  departure_time TEXT NOT NULL,
  purpose_of_visit TEXT NOT NULL,
  meeting_subject TEXT NOT NULL,
  number_of_visitors INTEGER NOT NULL DEFAULT 1 CHECK(number_of_visitors >= 1),
  duration_of_visit TEXT NOT NULL,
  priority_level TEXT NOT NULL CHECK(priority_level IN ('Low', 'Medium', 'High', 'Emergency')),
  vehicle_id INTEGER DEFAULT NULL,
  vehicle_number TEXT DEFAULT '',
  vehicle_type TEXT DEFAULT '',
  driver_name TEXT DEFAULT '',
  driver_cnic TEXT DEFAULT '',
  vehicle_company TEXT DEFAULT '',
  vehicle_entry_time TEXT DEFAULT '',
  vehicle_exit_time TEXT DEFAULT '',
  visiting_area TEXT NOT NULL,
  building TEXT NOT NULL,
  floor TEXT DEFAULT '',
  specific_office TEXT DEFAULT '',
  restricted_area_required INTEGER NOT NULL DEFAULT 0,
  safety_induction_required INTEGER NOT NULL DEFAULT 0,
  ppe_required INTEGER NOT NULL DEFAULT 0,
  meal_required INTEGER NOT NULL DEFAULT 0,
  tea_coffee_required INTEGER NOT NULL DEFAULT 0,
  guest_house_required INTEGER NOT NULL DEFAULT 0,
  transportation_required INTEGER NOT NULL DEFAULT 0,
  special_instructions TEXT DEFAULT '',
  security_remarks TEXT DEFAULT '',
  host_remarks TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Submitted' CHECK(status IN (
    'Draft', 'Submitted', 'Under Review', 'Site Manager Approved', 'Security Officer Approved',
    'Approved', 'Rejected', 'Visitor Arrived', 'Checked In', 'In Meeting', 'Checked Out', 'Closed'
  )),
  reviewed_by INTEGER DEFAULT NULL,
  reviewed_at TEXT DEFAULT NULL,
  approved_by INTEGER DEFAULT NULL,
  approved_at TEXT DEFAULT NULL,
  site_manager_approved_by INTEGER DEFAULT NULL,
  site_manager_approved_by_name TEXT DEFAULT '',
  site_manager_approved_at TEXT DEFAULT NULL,
  security_officer_approved_by INTEGER DEFAULT NULL,
  security_officer_approved_by_name TEXT DEFAULT '',
  security_officer_approved_at TEXT DEFAULT NULL,
  rejected_by INTEGER DEFAULT NULL,
  rejected_by_name TEXT DEFAULT '',
  rejected_by_role TEXT DEFAULT '',
  rejected_at TEXT DEFAULT NULL,
  pass_code TEXT DEFAULT NULL UNIQUE,
  client_offline_id TEXT DEFAULT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (requestor_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE SET NULL,
  FOREIGN KEY (visitor_host_user_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (vehicle_id) REFERENCES vehicles(id) ON DELETE SET NULL,
  FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
);

-- 10. CHECKIN CHECKOUT TABLE
CREATE TABLE IF NOT EXISTS checkin_checkout (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL UNIQUE,
  visitor_id INTEGER DEFAULT NULL,
  cnic_verified INTEGER NOT NULL DEFAULT 0,
  qr_code_token TEXT NOT NULL,
  barcode_value TEXT NOT NULL,
  badge_number TEXT NOT NULL,
  badge_printed INTEGER NOT NULL DEFAULT 0,
  captured_photo TEXT DEFAULT NULL,
  digital_signature TEXT DEFAULT NULL,
  checked_in_by INTEGER DEFAULT NULL,
  check_in_time TEXT DEFAULT NULL,
  vehicle_entry_time TEXT DEFAULT NULL,
  host_arrival_confirmed INTEGER NOT NULL DEFAULT 0,
  host_arrival_confirmed_at TEXT DEFAULT NULL,
  host_arrival_confirmed_by INTEGER DEFAULT NULL,
  host_departure_confirmed INTEGER NOT NULL DEFAULT 0,
  host_departure_confirmed_at TEXT DEFAULT NULL,
  host_departure_confirmed_by INTEGER DEFAULT NULL,
  checked_out_by INTEGER DEFAULT NULL,
  check_out_time TEXT DEFAULT NULL,
  vehicle_exit_time TEXT DEFAULT NULL,
  gate_notes TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
  FOREIGN KEY (visitor_id) REFERENCES visitors(id) ON DELETE SET NULL,
  FOREIGN KEY (checked_in_by) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (checked_out_by) REFERENCES users(id) ON DELETE SET NULL
);

-- 11. NOTIFICATIONS TABLE
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER DEFAULT NULL,
  target_role TEXT DEFAULT NULL,
  request_id INTEGER DEFAULT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('LOCAL', 'EMAIL', 'SMS')),
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  recipient_address TEXT DEFAULT '',
  delivery_status TEXT NOT NULL DEFAULT 'SENT' CHECK(delivery_status IN ('PENDING', 'SENT', 'QUEUED_OFFLINE', 'FAILED')),
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE
);

-- 12. AUDIT LOGS TABLE
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER DEFAULT NULL,
  username TEXT NOT NULL,
  role_code TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT DEFAULT '',
  details TEXT DEFAULT '',
  ip_address TEXT DEFAULT '',
  user_agent TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- 13. ATTACHMENTS TABLE
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id INTEGER NOT NULL,
  file_name TEXT NOT NULL,
  file_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('CNIC_SCAN', 'VISITOR_PHOTO', 'DOCUMENT')),
  data_url TEXT NOT NULL,
  uploaded_by INTEGER DEFAULT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (request_id) REFERENCES requests(id) ON DELETE CASCADE,
  FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
);

-- 14. SYSTEM CONFIG TABLE
CREATE TABLE IF NOT EXISTS system_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  description TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT DEFAULT 'system'
);

-- INDEXES FOR HIGH-SPEED LOCAL QUERIES
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
CREATE INDEX IF NOT EXISTS idx_requests_arrival_date ON requests(arrival_date);
CREATE INDEX IF NOT EXISTS idx_requests_cnic ON requests(cnic_number);
CREATE INDEX IF NOT EXISTS idx_requests_vehicle ON requests(vehicle_number);
CREATE INDEX IF NOT EXISTS idx_requests_company ON requests(visitor_company_name);
CREATE INDEX IF NOT EXISTS idx_requests_department ON requests(department);
CREATE INDEX IF NOT EXISTS idx_requests_host ON requests(visitor_host_name);
CREATE INDEX IF NOT EXISTS idx_visitors_cnic ON visitors(cnic_number);
CREATE INDEX IF NOT EXISTS idx_vehicles_number ON vehicles(vehicle_number);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_created ON login_history(created_at DESC);
`;

export async function initializeDatabase(): Promise<void> {
  if (dbInitialized) return;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    ensureStorageDirs();

    const initSqlJs =
      (initSqlJsModule as unknown as { default?: typeof initSqlJsModule }).default ||
      initSqlJsModule;
    const SQL = await initSqlJs();
    sqlJsModuleRef = SQL;
    innerDb = new SQL.Database();
    rawDb.pragma('foreign_keys = ON');

    if (IS_SERVERLESS && !fs.existsSync(EXCEL_DB_PATH) && fs.existsSync(SEED_EXCEL_DB_PATH)) {
      fs.copyFileSync(SEED_EXCEL_DB_PATH, EXCEL_DB_PATH);
      if (fs.existsSync(SEED_MEDIA_DIR)) {
        for (const file of fs.readdirSync(SEED_MEDIA_DIR)) {
          const srcFile = path.join(SEED_MEDIA_DIR, file);
          const destFile = path.join(MEDIA_DIR, file);
          if (fs.statSync(srcFile).isFile() && !fs.existsSync(destFile)) {
            fs.copyFileSync(srcFile, destFile);
          }
        }
      }
    }

    if (!fs.existsSync(EXCEL_DB_PATH) && fs.existsSync(LEGACY_EXCEL_DB_PATH)) {
      fs.copyFileSync(LEGACY_EXCEL_DB_PATH, EXCEL_DB_PATH);
    }

    isHydratingExcel = true;
    try {
      rawDb.exec(SQL_SCHEMA);

      if (fs.existsSync(EXCEL_DB_PATH)) {
        const buf = fs.readFileSync(EXCEL_DB_PATH);
        loadExcelBufferIntoDb(rawDb, buf, MEDIA_DIR, { preserveRedactedCredentials: false });
        const roleCount = (rawDb.prepare('SELECT COUNT(*) as c FROM roles').get() as { c: number }).c;
        if (roleCount === 0) {
          seedDatabaseIfEmpty();
        } else {
          syncRolesAndPermissions();
        }
        syncRevisionFromDb();
        writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
        if (!IS_SERVERLESS && fs.existsSync(LEGACY_EXCEL_DB_PATH)) {
          try {
            fs.unlinkSync(LEGACY_EXCEL_DB_PATH);
          } catch {
            // ignore cleanup failure
          }
        }
      } else {
        seedDatabaseIfEmpty();
        syncRevisionFromDb();
        writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
      }
      dbInitialized = true;
    } catch (err) {
      initPromise = null;
      throw err;
    } finally {
      isHydratingExcel = false;
    }
  })();

  return initPromise;
}

export function reloadFromExcelDisk(): { loadedSheets: string[]; totalRowsLoaded: number } {
  flushExcelNowIfNotStale();
  if (!fs.existsSync(EXCEL_DB_PATH)) {
    throw new Error('Excel database file does not exist on disk.');
  }
  isHydratingExcel = true;
  try {
    const buf = fs.readFileSync(EXCEL_DB_PATH);
    const res = loadExcelBufferIntoDb(rawDb, buf, MEDIA_DIR, { preserveRedactedCredentials: true });
    syncRolesAndPermissions();
    return res;
  } finally {
    isHydratingExcel = false;
  }
}

function flushExcelNowIfNotStale() {
  if (pendingExcelTimer) {
    clearTimeout(pendingExcelTimer);
    pendingExcelTimer = null;
  }
}

export async function importExcelWorkbook(buffer: Buffer): Promise<{ loadedSheets: string[]; totalRowsLoaded: number }> {
  await createDatabaseBackup('pre-excel-import');
  isHydratingExcel = true;
  try {
    const result = loadExcelBufferIntoDb(rawDb, buffer, MEDIA_DIR, {
      preserveRedactedCredentials: true,
    });
    syncRolesAndPermissions();
    writeDatabaseToExcel(rawDb, EXCEL_DB_PATH, MEDIA_DIR);
    return result;
  } finally {
    isHydratingExcel = false;
  }
}

export function getExcelInfo() {
  flushExcelNow();
  return getExcelWorkbookSummary(EXCEL_DB_PATH);
}

export function getExcelSheetData(sheetName: string) {
  flushExcelNow();
  return readExcelSheetForViewer(EXCEL_DB_PATH, sheetName);
}

export function getExcelDownloadBuffer(): Buffer {
  flushExcelNow();
  return buildAdminDownloadExcelBuffer(rawDb, MEDIA_DIR);
}

function syncRolesAndPermissions() {
  const rolesCatalog: [string, string, string, string][] = [
    ['SECURITY_ADMIN', 'Admin', 'Admin', 'Create user accounts, manage approver authority, view all requests (no approval actions), and maintain Excel database.'],
    ['SECURITY_OFFICER', 'White Hall Security', 'Security Officer', 'View all requests, approve requests only after CMC Security approval, and manage gate check-in/check-out.'],
    ['DEPT_REQUESTOR', 'Requester', 'User', 'Submit visitor access requests, track approval status and host details, and review request history.'],
    ['HOST_EMPLOYEE', 'Host', 'User', 'View visitors requested under own name, confirm arrivals/departures, and submit visitor requests.'],
    ['SITE_MANAGER', 'CMC Security', 'Site Manager', 'View all past and pending requests, submit requests, and grant first-stage CMC Security approval.'],
  ];

  for (const [code, name, accessLevel, description] of rolesCatalog) {
    const existing = rawDb.prepare('SELECT id FROM roles WHERE code = ?').get(code) as { id: number } | undefined;
    if (existing) {
      rawDb.prepare('UPDATE roles SET name = ?, access_level = ?, description = ? WHERE id = ?').run(name, accessLevel, description, existing.id);
    } else {
      rawDb.prepare('INSERT INTO roles (code, name, access_level, description) VALUES (?, ?, ?, ?)').run(code, name, accessLevel, description);
    }
  }

  // Remove unused legacy MGMT_READONLY role if no users reference it
  const mgmtRole = rawDb.prepare("SELECT id FROM roles WHERE code = 'MGMT_READONLY'").get() as { id: number } | undefined;
  if (mgmtRole) {
    const mgmtUsers = (rawDb.prepare('SELECT COUNT(*) as c FROM users WHERE role_id = ?').get(mgmtRole.id) as { c: number }).c;
    if (mgmtUsers === 0) {
      rawDb.prepare('DELETE FROM roles WHERE id = ?').run(mgmtRole.id);
    }
  }

  const permsData: [string, string, string][] = [
    ['requests:create', 'Requests', 'Create and submit visitor access requests'],
    ['requests:view_all', 'Requests', 'View all plant visitor requests'],
    ['requests:view_own', 'Requests', 'View own submitted requests'],
    ['requests:approve', 'Workflow', 'Review, approve, or reject visitor requests'],
    ['requests:approve_site_manager', 'Workflow', 'CMC Security first-stage approval/rejection of visitor requests'],
    ['requests:approve_security_officer', 'Workflow', 'White Hall Security final approval after CMC Security approval'],
    ['gate:checkin', 'Gate', 'Perform CNIC verification, photo/signature capture, and check-in'],
    ['gate:checkout', 'Gate', 'Record visitor & vehicle exit check-out'],
    ['gate:print_pass', 'Gate', 'Generate and print QR/Barcode visitor gate passes'],
    ['host:confirm', 'Host', 'Confirm visitor arrival and departure as host'],
    ['reports:view', 'Reports', 'View analytics dashboards and KPI summaries'],
    ['admin:users', 'Admin', 'Manage user accounts, roles, and approver permissions'],
    ['admin:config', 'Admin', 'Modify plant security configuration'],
    ['admin:audit', 'Admin', 'Inspect security audit trails and login history'],
    ['admin:backup', 'Admin', 'Maintain and inspect Excel database workbook and backups'],
  ];

  for (const [code, mod, desc] of permsData) {
    const existing = rawDb.prepare('SELECT id FROM permissions WHERE code = ?').get(code) as { id: number } | undefined;
    if (existing) {
      rawDb.prepare('UPDATE permissions SET module = ?, description = ? WHERE id = ?').run(mod, desc, existing.id);
    } else {
      rawDb.prepare('INSERT INTO permissions (code, module, description) VALUES (?, ?, ?)').run(code, mod, desc);
    }
  }

  const roleMap = new Map<string, number>();
  for (const row of rawDb.prepare('SELECT id, code FROM roles').all() as { id: number; code: string }[]) {
    roleMap.set(row.code, row.id);
  }
  const permMap = new Map<string, number>();
  for (const row of rawDb.prepare('SELECT id, code FROM permissions').all() as { id: number; code: string }[]) {
    permMap.set(row.code, row.id);
  }

  const matrix: Record<string, string[]> = {
    SECURITY_ADMIN: ['requests:view_all', 'reports:view', 'admin:users', 'admin:config', 'admin:audit', 'admin:backup'],
    SECURITY_OFFICER: [
      'requests:view_all',
      'requests:approve_security_officer',
      'gate:checkin',
      'gate:checkout',
      'gate:print_pass',
      'reports:view',
    ],
    SITE_MANAGER: ['requests:create', 'requests:view_all', 'requests:approve_site_manager', 'reports:view'],
    DEPT_REQUESTOR: ['requests:create', 'requests:view_own', 'reports:view'],
    HOST_EMPLOYEE: ['requests:create', 'requests:view_own', 'host:confirm', 'reports:view'],
  };

  for (const [roleCode, codes] of Object.entries(matrix)) {
    const rid = roleMap.get(roleCode);
    if (!rid) continue;
    rawDb.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(rid);
    for (const code of codes) {
      const pid = permMap.get(code);
      if (pid) {
        rawDb.prepare('INSERT OR IGNORE INTO role_permissions (role_id, permission_id) VALUES (?, ?)').run(rid, pid);
      }
    }
  }

  const userCols = rawDb.prepare('PRAGMA table_info(users)').all() as { name: string }[];
  if (!userCols.some((c) => c.name === 'assigned_roles')) {
    rawDb.exec("ALTER TABLE users ADD COLUMN assigned_roles TEXT DEFAULT ''");
  }

  const adminRoleId = roleMap.get('SECURITY_ADMIN');
  if (adminRoleId) {
    rawDb.prepare('UPDATE users SET can_approve = 0 WHERE role_id = ?').run(adminRoleId);
  }

  // Ensure exclusive roles keep single assigned_roles, while existing standard users (non-Admin/Site Manager/Security Officer)
  // without explicit multi-role configuration receive both Requester + Host roles at a time.
  const allUsersForRoleSync = rawDb.prepare(`
    SELECT u.id, u.assigned_roles, r.code as role_code
    FROM users u
    JOIN roles r ON r.id = u.role_id
  `).all() as { id: number; assigned_roles: string | null; role_code: string }[];

  for (const u of allUsersForRoleSync) {
    if (['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER'].includes(u.role_code)) {
      if (u.assigned_roles !== u.role_code) {
        rawDb.prepare('UPDATE users SET assigned_roles = ? WHERE id = ?').run(u.role_code, u.id);
      }
    } else {
      const current = String(u.assigned_roles || '').trim();
      if (!current) {
        rawDb.prepare("UPDATE users SET assigned_roles = 'DEPT_REQUESTOR,HOST_EMPLOYEE' WHERE id = ?").run(u.id);
      }
    }
  }

  rawDb
    .prepare(
      "INSERT OR IGNORE INTO system_config (key, value, description) VALUES ('admin_alert_email', 'binteaqeel2004@gmail.com', 'Destination email notified whenever a new visitor request is submitted')"
    )
    .run();

  // Migrate any legacy HPSL branding/prefixes inside persisted Excel rows to Hub Plant / HUB
  rawDb.prepare("UPDATE system_config SET value = REPLACE(value, 'HPSL', 'Hub Plant') WHERE value LIKE '%HPSL%'").run();
  rawDb.prepare("UPDATE users SET employee_id = REPLACE(employee_id, 'HPSL-', 'HUB-'), email = REPLACE(email, 'hpsl-plant.', 'hub-plant.') WHERE employee_id LIKE '%HPSL%' OR email LIKE '%hpsl-plant.%'").run();
  rawDb.prepare("UPDATE requests SET request_number = REPLACE(request_number, 'HPSL-VR-', 'HUB-VR-'), requestor_employee_id = REPLACE(requestor_employee_id, 'HPSL-', 'HUB-'), pass_code = REPLACE(pass_code, 'HPSL-PASS-', 'HUB-PASS-') WHERE request_number LIKE '%HPSL%' OR requestor_employee_id LIKE '%HPSL%' OR pass_code LIKE '%HPSL%'").run();
  rawDb.prepare("UPDATE requests SET pass_code = REPLACE(pass_code, 'HPSL-', 'HUB-') WHERE pass_code LIKE '%HPSL-%'").run();
  rawDb.prepare("UPDATE checkin_checkout SET qr_code_token = REPLACE(qr_code_token, 'HPSL-PASS-', 'HUB-PASS-'), barcode_value = REPLACE(barcode_value, 'HPSL', 'HUB') WHERE qr_code_token LIKE '%HPSL%' OR barcode_value LIKE '%HPSL%'").run();
  rawDb.prepare("UPDATE notifications SET title = REPLACE(title, 'HPSL', 'Hub Plant'), message = REPLACE(REPLACE(message, 'HPSL-VR-', 'HUB-VR-'), 'HPSL', 'Hub Plant'), recipient_address = REPLACE(recipient_address, 'hpsl-plant.local', 'hub-plant.local') WHERE title LIKE '%HPSL%' OR message LIKE '%HPSL%' OR recipient_address LIKE '%hpsl-plant.local%'").run();
  rawDb.prepare("UPDATE audit_logs SET entity_id = REPLACE(REPLACE(REPLACE(entity_id, 'HPSL-VR-', 'HUB-VR-'), 'HPSL-DB', 'HUB-DB'), 'hpsl_database.xlsx', 'hub_plant_database.xlsx'), details = REPLACE(REPLACE(details, 'HPSL-VR-', 'HUB-VR-'), 'HPSL', 'Hub Plant'), user_agent = REPLACE(user_agent, 'HPSL-Server', 'Hub-Plant-Server') WHERE entity_id LIKE '%HPSL%' OR entity_id LIKE '%hpsl%' OR details LIKE '%HPSL%' OR user_agent LIKE '%HPSL%'").run();
}

function seedDatabaseIfEmpty() {
  const roleCount = (db.prepare('SELECT COUNT(*) as c FROM roles').get() as { c: number }).c;
  if (roleCount > 0) return;

  syncRolesAndPermissions();

  // No hardcoded admin credentials or env vars required:
  // If no Excel workbook exists yet, the first-run Admin Setup flow claims the Admin account dynamically.

  // Seed System Config
  const insertConfig = db.prepare('INSERT OR IGNORE INTO system_config (key, value, description) VALUES (?, ?, ?)');
  const configs = [
    ['plant_name', 'Hub Plant Industrial Complex — Site A', 'Official facility name printed on gate passes and reports'],
    ['gate_identifier', 'MAIN-GATE-01', 'Primary security checkpoint identifier'],
    ['admin_alert_email', 'binteaqeel2004@gmail.com', 'Destination email notified whenever a new visitor request is submitted'],
    ['max_failed_logins', '5', 'Failed password attempts before temporary account lockout'],
    ['lockout_minutes', '15', 'Account lockout duration in minutes'],
    ['auto_backup_enabled', 'true', 'Automated daily hot Excel backup schedule'],
    ['auto_backup_retention_days', '30', 'Days to retain local snapshot backups'],
    ['smtp_relay_host', 'localhost:25 (Offline Outbox Mode)', 'Local intranet SMTP relay for email alerts'],
    ['sms_gateway_mode', 'Modular Queue (Ready for GSM/API)', 'SMS dispatch integration mode'],
    ['pass_validity_hours', '12', 'Default validity window for approved visitor passes'],
  ];
  for (const [k, v, d] of configs) insertConfig.run(k, v, d);

  // Seed realistic Visitors, Vehicles, Requests, CheckIns, Notifications, AuditLogs
  const now = new Date();
  const fmtDate = (offsetDays: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
  };
  const today = fmtDate(0);
  const yesterday = fmtDate(-1);
  const twoDaysAgo = fmtDate(-2);
  const tomorrow = fmtDate(1);
  const lastMonth = fmtDate(-25);

  const insertVisitor = db.prepare(`
    INSERT INTO visitors (full_name, cnic_number, cnic_expiry_date, company_name, designation, contact_number, email, visitor_type, total_visits)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const visitors = [
    ['Muhammad Usman Khan', '35202-4819203-1', '2030-08-14', 'Siemens Pakistan Engineering', 'Lead Turbine Engineer', '0300-4129881', 'usman.khan@siemens-partner.local', 'Contractor', 6],
    ['Zainab Tariq', '35201-7721904-2', '2029-11-20', 'SGS Inspection Services', 'ISO Lead Auditor', '0321-8891204', 'zainab.tariq@sgs-audit.local', 'Auditor', 4],
    ['Faisal Mehmood', '42101-9938122-5', '2031-03-11', 'Atlas Industrial Logistics', 'Fleet Supervisor', '0333-2190443', 'faisal.m@atlaslogistics.local', 'Vendor', 9],
    ['Brig (R) Hamid Raza', '61101-3349182-7', '2028-06-30', 'Provincial EPA Directorate', 'Chief Compliance Inspector', '0301-5519201', 'h.raza@epa-gov.local', 'Government Official', 2],
    ['Sanaullah Butt', '37405-6628190-3', '2027-01-19', 'Descon Automation Pvt Ltd', 'PLC Commissioning Specialist', '0345-6182930', 'sanaullah@descon-auto.local', 'Contractor', 5],
    ['Imran Haider', '35202-1192837-9', '2030-05-02', 'PetroChem Supply Corp', 'Regional Account Director', '0300-9918273', 'imran.h@petrochem.local', 'Customer', 3],
    ['Waqas Ali', '34101-8837162-1', '2026-10-01', 'National Fire & Safety', 'Hydrant Technician', '0312-7748192', 'waqas@nfs.local', 'Vendor', 7],
    ['Farhan Javed', '35201-5543219-5', '2029-09-15', 'Engro Polymer Solutions', 'Supply Chain Manager', '0322-4410982', 'farhan.j@engropolymer.local', 'Customer', 2],
  ];
  for (const v of visitors) insertVisitor.run(...v);

  const insertVehicle = db.prepare(`
    INSERT INTO vehicles (vehicle_number, vehicle_type, vehicle_company, driver_name, driver_cnic)
    VALUES (?, ?, ?, ?, ?)
  `);
  const vehicles = [
    ['LEA-24-8812', 'Pickup 4x4', 'Siemens Pakistan Engineering', 'Rashid Ali', '35202-1029384-1'],
    ['KHI-9042', 'Box Truck (5T)', 'Atlas Industrial Logistics', 'Faisal Mehmood', '42101-9938122-5'],
    ['ICT-551', 'Official Sedan', 'Provincial EPA Directorate', 'Ghulam Mustafa', '61101-8827161-3'],
    ['LHR-7109', 'Service Van', 'Descon Automation Pvt Ltd', 'Sanaullah Butt', '37405-6628190-3'],
  ];
  for (const vh of vehicles) insertVehicle.run(...vh);

  const insertRequest = db.prepare(`
    INSERT INTO requests (
      request_number, entry_date, entry_time, requestor_user_id, requestor_name, department, requestor_employee_id,
      visitor_id, visitor_name, visitor_host_user_id, visitor_host_name, visitor_company_name, visitor_designation,
      visitor_contact_number, visitor_email, cnic_number, cnic_expiry_date, visitor_type,
      arrival_date, arrival_time, departure_date, departure_time, purpose_of_visit, meeting_subject,
      number_of_visitors, duration_of_visit, priority_level,
      vehicle_id, vehicle_number, vehicle_type, driver_name, driver_cnic, vehicle_company, vehicle_entry_time, vehicle_exit_time,
      visiting_area, building, floor, specific_office, restricted_area_required, safety_induction_required, ppe_required,
      meal_required, tea_coffee_required, guest_house_required, transportation_required,
      special_instructions, security_remarks, host_remarks, status, reviewed_by, reviewed_at, approved_by, approved_at, pass_code
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
  `);

  const passToken = (suffix: string) => `HUB-PASS-${today.replace(/-/g, '')}-${suffix}`;

  const seedRequests = [
    [
      'HUB-VR-20261120-1001', today, '08:05', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      1, 'Muhammad Usman Khan', null, 'Bilal Ahmed', 'Siemens Pakistan Engineering', 'Lead Turbine Engineer',
      '0300-4129881', 'usman.khan@siemens-partner.local', '35202-4819203-1', '2030-08-14', 'Contractor',
      today, '09:00', today, '17:00', 'Steam turbine vibration diagnostics and governor calibration', 'Turbine Unit-2 Preventive Maintenance',
      2, '8 hours', 'High',
      1, 'LEA-24-8812', 'Pickup 4x4', 'Rashid Ali', '35202-1029384-1', 'Siemens Pakistan Engineering', '09:04', '',
      'Power House & Turbine Hall', 'Building B-02', 'Ground Floor', 'Control Bay 2', 1, 1, 1,
      1, 1, 0, 0,
      'Must wear FR coveralls, steel-toe boots, and ear protection.', 'CNIC verified at Main Gate; safety briefing completed.', 'Escort assigned for Turbine Bay.',
      'Checked In', null, `${today}T08:25:00`, null, `${today}T08:30:00`, passToken('1001')
    ],
    [
      'HUB-VR-20261120-1002', today, '08:20', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      2, 'Zainab Tariq', null, 'Nadia Farooq', 'SGS Inspection Services', 'ISO Lead Auditor',
      '0321-8891204', 'zainab.tariq@sgs-audit.local', '35201-7721904-2', '2029-11-20', 'Auditor',
      today, '10:00', today, '16:00', 'Annual ISO 45001 Occupational Health & Safety Surveillance Audit', 'ISO 45001 Surveillance Audit',
      1, '6 hours', 'High',
      null, '', '', '', '', '', '', '',
      'HSE Compliance Wing', 'Admin Block A', '2nd Floor', 'Conference Room 204', 0, 1, 0,
      1, 1, 0, 0,
      'Visitor requires escort to chemical storage perimeter during afternoon walkthrough.', 'Pre-cleared for Admin Block & HSE Lab.', 'Confirmed audit agenda.',
      'In Meeting', null, `${today}T08:40:00`, null, `${today}T08:45:00`, passToken('1002')
    ],
    [
      'HUB-VR-20261120-1003', today, '08:45', null, 'Plant Security Administrator', 'Utilities & Power Plant', 'HUB-0001',
      3, 'Faisal Mehmood', null, 'Bilal Ahmed', 'Atlas Industrial Logistics', 'Fleet Supervisor',
      '0333-2190443', 'faisal.m@atlaslogistics.local', '42101-9938122-5', '2031-03-11', 'Vendor',
      today, '11:30', today, '13:30', 'Delivery of high-pressure boiler feedwater valve assembly', 'Valve Spare Parts Delivery',
      2, '2 hours', 'Medium',
      2, 'KHI-9042', 'Box Truck (5T)', 'Faisal Mehmood', '42101-9938122-5', 'Atlas Industrial Logistics', '', '',
      'Central Warehouse', 'Warehouse W-04', 'Ground Floor', 'Receiving Bay 3', 0, 0, 1,
      0, 1, 0, 0,
      'Weighbridge inspection required before unloading.', 'Approved for Warehouse Gate B.', '',
      'Approved', null, `${today}T09:00:00`, null, `${today}T09:02:00`, passToken('1003')
    ],
    [
      'HUB-VR-20261120-1004', today, '09:10', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      4, 'Brig (R) Hamid Raza', null, 'Nadia Farooq', 'Provincial EPA Directorate', 'Chief Compliance Inspector',
      '0301-5519201', 'h.raza@epa-gov.local', '61101-3349182-7', '2028-06-30', 'Government Official',
      today, '13:00', today, '15:30', 'Stack emission and effluent treatment plant verification', 'Environmental Compliance Inspection',
      3, '2.5 hours', 'Emergency',
      3, 'ICT-551', 'Official Sedan', 'Ghulam Mustafa', '61101-8827161-3', 'Provincial EPA Directorate', '', '',
      'Effluent Treatment Plant', 'ETP Control Zone', 'Ground Floor', 'Lab & Stack Point 1', 1, 1, 1,
      1, 1, 0, 0,
      'Priority gate escort required by HSE Director.', '', '',
      'Submitted', null, null, null, null, null
    ],
    [
      'HUB-VR-20261120-1005', today, '09:20', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      5, 'Sanaullah Butt', null, 'Bilal Ahmed', 'Descon Automation Pvt Ltd', 'PLC Commissioning Specialist',
      '0345-6182930', 'sanaullah@descon-auto.local', '37405-6628190-3', '2027-01-19', 'Contractor',
      today, '12:00', today, '18:00', 'Emergency SCADA interlock firmware patch on Compressor Station', 'SCADA Interlock Update',
      1, '6 hours', 'Emergency',
      4, 'LHR-7109', 'Service Van', 'Sanaullah Butt', '37405-6628190-3', 'Descon Automation Pvt Ltd', '', '',
      'Compressor Control Room', 'Building C-01', '1st Floor', 'DCS Rack Room', 1, 1, 1,
      0, 1, 0, 0,
      'USB media scan mandatory at security desk before DCS room entry.', 'Under security vetting for restricted DCS zone.', '',
      'Under Review', null, `${today}T09:25:00`, null, null, null
    ],
    [
      'HUB-VR-20261120-1006', today, '07:50', null, 'Plant Security Administrator', 'Utilities & Power Plant', 'HUB-0001',
      6, 'Imran Haider', null, 'Bilal Ahmed', 'PetroChem Supply Corp', 'Regional Account Director',
      '0300-9918273', 'imran.h@petrochem.local', '35202-1192837-9', '2030-05-02', 'Customer',
      today, '10:30', today, '12:30', 'Q4 feedstock supply contract alignment', 'Annual Supply Agreement Review',
      1, '2 hours', 'Low',
      null, '', '', '', '', '', '', '',
      'Executive Administration', 'Admin Block A', '3rd Floor', 'Boardroom 301', 0, 0, 0,
      0, 1, 0, 0,
      'Waiting at Main Gate reception.', 'Visitor arrived at Gate 1 reception.', '',
      'Visitor Arrived', null, `${today}T08:00:00`, null, `${today}T08:05:00`, passToken('1006')
    ],
    [
      'HUB-VR-20261119-0991', yesterday, '09:00', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      7, 'Waqas Ali', null, 'Nadia Farooq', 'National Fire & Safety', 'Hydrant Technician',
      '0312-7748192', 'waqas@nfs.local', '34101-8837162-1', '2026-10-01', 'Vendor',
      yesterday, '10:00', yesterday, '16:00', 'Fire hydrant pressure testing across Tank Farm', 'Quarterly Hydrant Pressure Test',
      2, '6 hours', 'Medium',
      null, '', '', '', '', '', '', '',
      'Tank Farm Perimeter', 'Safety Zone S-1', 'Outdoor', 'Hydrant Loop B', 1, 1, 1,
      0, 1, 0, 0,
      'Work permit #PTW-882 attached.', 'Rejected: Visitor CNIC expired on 2026-10-01. Renewal required.', '',
      'Rejected', null, `${yesterday}T09:15:00`, null, null, null
    ],
    [
      'HUB-VR-20261118-0974', twoDaysAgo, '08:30', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      8, 'Farhan Javed', null, 'Bilal Ahmed', 'Engro Polymer Solutions', 'Supply Chain Manager',
      '0322-4410982', 'farhan.j@engropolymer.local', '35201-5543219-5', '2029-09-15', 'Customer',
      twoDaysAgo, '09:30', twoDaysAgo, '14:00', 'Bulk resin dispatch scheduling and packaging audit', 'Dispatch Operations Audit',
      1, '4.5 hours', 'Low',
      null, '', '', '', '', '', '', '',
      'Packaging & Dispatch', 'Building D-01', 'Ground Floor', 'Logistics Office', 0, 0, 1,
      1, 1, 0, 0,
      'Completed without incident.', 'Badge returned at Main Gate.', 'Departure confirmed by host.',
      'Closed', null, `${twoDaysAgo}T08:40:00`, null, `${twoDaysAgo}T08:45:00`, `HUB-PASS-${twoDaysAgo.replace(/-/g, '')}-0974`
    ],
    [
      'HUB-VR-20261119-0995', yesterday, '13:00', null, 'Plant Security Administrator', 'Utilities & Power Plant', 'HUB-0001',
      1, 'Muhammad Usman Khan', null, 'Bilal Ahmed', 'Siemens Pakistan Engineering', 'Lead Turbine Engineer',
      '0300-4129881', 'usman.khan@siemens-partner.local', '35202-4819203-1', '2030-08-14', 'Contractor',
      yesterday, '14:00', yesterday, '17:00', 'Pre-maintenance walkdown for Unit-2', 'Turbine Walkdown',
      1, '3 hours', 'Medium',
      1, 'LEA-24-8812', 'Pickup 4x4', 'Rashid Ali', '35202-1029384-1', 'Siemens Pakistan Engineering', '14:02', '17:10',
      'Power House & Turbine Hall', 'Building B-02', 'Ground Floor', 'Control Bay 2', 1, 1, 1,
      0, 1, 0, 0,
      '', 'Checked out cleanly.', 'Confirmed exit.',
      'Checked Out', null, `${yesterday}T13:10:00`, null, `${yesterday}T13:12:00`, `HUB-PASS-${yesterday.replace(/-/g, '')}-0995`
    ],
    [
      'HUB-VR-20261025-0812', lastMonth, '09:00', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      3, 'Faisal Mehmood', null, 'Bilal Ahmed', 'Atlas Industrial Logistics', 'Fleet Supervisor',
      '0333-2190443', 'faisal.m@atlaslogistics.local', '42101-9938122-5', '2031-03-11', 'Vendor',
      lastMonth, '10:00', lastMonth, '12:00', 'Catalyst drum delivery', 'Catalyst Delivery',
      1, '2 hours', 'Medium',
      2, 'KHI-9042', 'Box Truck (5T)', 'Faisal Mehmood', '42101-9938122-5', 'Atlas Industrial Logistics', '', '',
      'Central Warehouse', 'Warehouse W-04', 'Ground Floor', 'Receiving Bay 1', 0, 0, 1,
      0, 0, 0, 0,
      'Approval expired without visitor arrival.', 'Auto-flagged as expired approval.', '',
      'Approved', null, `${lastMonth}T09:10:00`, null, `${lastMonth}T09:12:00`, `HUB-PASS-${lastMonth.replace(/-/g, '')}-0812`
    ],
    [
      'HUB-VR-20261121-1010', tomorrow, '10:00', null, 'Plant Security Administrator', 'Process Engineering', 'HUB-0001',
      5, 'Sanaullah Butt', null, 'Bilal Ahmed', 'Descon Automation Pvt Ltd', 'PLC Commissioning Specialist',
      '0345-6182930', 'sanaullah@descon-auto.local', '37405-6628190-3', '2027-01-19', 'Contractor',
      tomorrow, '09:30', tomorrow, '16:30', 'Draft request for scheduled DCS backup testing', 'DCS Failover Drill',
      2, '7 hours', 'Medium',
      null, '', '', '', '', '', '', '',
      'Compressor Control Room', 'Building C-01', '1st Floor', 'DCS Rack Room', 1, 1, 1,
      1, 1, 0, 0,
      'Awaiting final engineer names.', '', '',
      'Draft', null, null, null, null, null
    ]
  ];

  for (const r of seedRequests) {
    insertRequest.run(...r);
  }

  // Seed Check-in records for Checked In, In Meeting, Checked Out, Closed
  const insertCheckIn = db.prepare(`
    INSERT INTO checkin_checkout (
      request_id, visitor_id, cnic_verified, qr_code_token, barcode_value, badge_number, badge_printed,
      checked_in_by, check_in_time, vehicle_entry_time, host_arrival_confirmed, host_arrival_confirmed_at,
      host_arrival_confirmed_by, host_departure_confirmed, host_departure_confirmed_at, host_departure_confirmed_by,
      checked_out_by, check_out_time, vehicle_exit_time, gate_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertCheckIn.run(
    1, 1, 1, passToken('1001'), 'HUB1001', 'GATE-B-041', 1,
    null, `${today}T09:04:00`, `${today}T09:04:00`, 1, `${today}T09:09:00`, null,
    0, null, null, null, null, null, 'CNIC original inspected. Hardhat & FR suit verified.'
  );
  insertCheckIn.run(
    2, 2, 1, passToken('1002'), 'HUB1002', 'GATE-A-019', 1,
    null, `${today}T09:52:00`, '', 1, `${today}T09:58:00`, null,
    0, null, null, null, null, null, 'Audit escort met visitor at Admin reception.'
  );
  insertCheckIn.run(
    8, 8, 1, `HUB-PASS-${twoDaysAgo.replace(/-/g, '')}-0974`, 'HUB0974', 'GATE-A-004', 1,
    null, `${twoDaysAgo}T09:28:00`, '', 1, `${twoDaysAgo}T09:32:00`, null,
    1, `${twoDaysAgo}T13:55:00`, null, null, `${twoDaysAgo}T14:04:00`, '', 'Badge returned.'
  );
  insertCheckIn.run(
    9, 1, 1, `HUB-PASS-${yesterday.replace(/-/g, '')}-0995`, 'HUB0995', 'GATE-B-038', 1,
    null, `${yesterday}T14:02:00`, `${yesterday}T14:02:00`, 1, `${yesterday}T14:06:00`, null,
    1, `${yesterday}T17:02:00`, null, null, `${yesterday}T17:10:00`, `${yesterday}T17:10:00`, 'Vehicle inspected on exit.'
  );

  // Seed Notifications
  const insertNotif = db.prepare(`
    INSERT INTO notifications (user_id, target_role, request_id, channel, event_type, title, message, recipient_address, delivery_status, is_read)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertNotif.run(null, 'SECURITY_ADMIN', 1, 'LOCAL', 'VISITOR_ARRIVAL', 'Visitor Checked In: Muhammad Usman Khan', 'Siemens Pakistan Engineering visitor checked in at Main Gate for Turbine Unit-2 Preventive Maintenance.', 'binteaqeel2004@gmail.com', 'SENT', 0);
  insertNotif.run(null, 'SECURITY_OFFICER', 4, 'LOCAL', 'NEW_REQUEST', 'Emergency Priority Request Submitted', 'HUB-VR-20261120-1004 (Provincial EPA Directorate) requires immediate security review.', 'gate-security@hub-plant.local', 'SENT', 0);
  insertNotif.run(null, 'HOST_EMPLOYEE', 6, 'LOCAL', 'VISITOR_ARRIVED_GATE', 'Visitor Waiting at Gate: Imran Haider', 'PetroChem Supply Corp visitor has arrived at Gate 1 Reception for Boardroom 301.', '', 'SENT', 0);
  insertNotif.run(null, 'DEPT_REQUESTOR', 7, 'EMAIL', 'REQUEST_REJECTED', 'Visitor Request Rejected: Waqas Ali', 'Request HUB-VR-20261119-0991 rejected due to expired CNIC (2026-10-01).', '', 'SENT', 1);

  // Seed Audit Logs
  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (user_id, username, role_code, action, entity_type, entity_id, details, ip_address, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAudit.run(null, 'system', 'SECURITY_ADMIN', 'SYSTEM_INIT', 'SYSTEM', 'HUB-DB', 'Initialized Excel-backed database schema, RBAC roles, and Admin-only account provisioning policy.', '127.0.0.1', 'Hub-Plant-Server');
}

export async function createDatabaseBackup(label = 'manual'): Promise<{ fileName: string; filePath: string; sizeBytes: number }> {
  flushExcelNow();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, '');
  const fileName = `hub_plant_backup_${safeLabel}_${stamp}.xlsx`;
  const filePath = path.join(BACKUP_DIR, fileName);
  fs.copyFileSync(EXCEL_DB_PATH, filePath);
  const stat = fs.statSync(filePath);
  return { fileName, filePath, sizeBytes: stat.size };
}

export async function ensureDailyAutoBackup() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const prefix = `hub_plant_backup_daily_${todayStr}`;
  const files = fs.readdirSync(BACKUP_DIR);
  const alreadyDone = files.some((f) => f.startsWith(prefix));
  if (!alreadyDone) {
    try {
      await createDatabaseBackup('daily');
    } catch (err) {
      console.error('Daily auto-backup error:', err);
    }
  }
}
