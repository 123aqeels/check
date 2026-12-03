import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSXModule from 'xlsx';

export interface SqliteStatementLike {
  run(...args: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get(...args: unknown[]): unknown;
  all(...args: unknown[]): unknown[];
}

export interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  exec(sql: string): unknown;
  pragma(pragma: string): unknown;
  transaction<T>(fn: () => T): () => T;
}

const XLSX = (XLSXModule as unknown as { default?: typeof XLSXModule }).default || XLSXModule;

const EXCEL_CELL_LIMIT = 30000;

export interface ExcelTableSpec {
  tableName: string;
  sheetName: string;
  redactedColumns?: string[];
}

export const EXCEL_TABLES: ExcelTableSpec[] = [
  { tableName: 'roles', sheetName: 'Roles' },
  { tableName: 'permissions', sheetName: 'Permissions' },
  { tableName: 'role_permissions', sheetName: 'Role_Permissions' },
  { tableName: 'users', sheetName: 'Users', redactedColumns: ['password_hash', 'password_salt'] },
  { tableName: 'user_sessions', sheetName: 'User_Sessions', redactedColumns: ['token_hash'] },
  { tableName: 'login_history', sheetName: 'Login_History' },
  { tableName: 'visitors', sheetName: 'Visitors' },
  { tableName: 'vehicles', sheetName: 'Vehicles' },
  { tableName: 'requests', sheetName: 'Requests' },
  { tableName: 'checkin_checkout', sheetName: 'CheckIn_CheckOut' },
  { tableName: 'notifications', sheetName: 'Notifications' },
  { tableName: 'audit_logs', sheetName: 'Audit_Logs' },
  { tableName: 'attachments', sheetName: 'Attachments' },
  { tableName: 'system_config', sheetName: 'System_Config' },
];

interface ColumnInfo {
  cid: number;
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
}

function getTableColumns(sqliteDb: SqliteDatabaseLike, tableName: string): ColumnInfo[] {
  return sqliteDb.prepare(`PRAGMA table_info(${tableName})`).all() as ColumnInfo[];
}

function externalizeCell(mediaDir: string, tableName: string, colName: string, val: unknown): unknown {
  if (typeof val !== 'string' || val.length <= EXCEL_CELL_LIMIT) {
    return val;
  }
  fs.mkdirSync(mediaDir, { recursive: true });
  const hash = crypto.createHash('sha256').update(val).digest('hex').slice(0, 16);
  const fileName = `${tableName}_${colName}_${hash}.txt`;
  const targetPath = path.resolve(mediaDir, fileName);
  if (!fs.existsSync(targetPath)) {
    fs.writeFileSync(targetPath, val, 'utf8');
  }
  return `__MEDIA__:${fileName}`;
}

function rehydrateCell(mediaDir: string, val: unknown): unknown {
  if (typeof val !== 'string' || !val.startsWith('__MEDIA__:')) {
    return val;
  }
  const safeName = path.basename(val.slice('__MEDIA__:'.length));
  const resolved = path.resolve(mediaDir, safeName);
  if (!resolved.startsWith(mediaDir + path.sep) || !fs.existsSync(resolved)) {
    return null;
  }
  return fs.readFileSync(resolved, 'utf8');
}

function cleanDefaultValue(dflt: string | null): string {
  if (!dflt) return '';
  const trimmed = dflt.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1);
  }
  if (trimmed.toLowerCase() === "datetime('now')") {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
  }
  return trimmed;
}

function coerceValue(col: ColumnInfo, rawVal: unknown, mediaDir: string): unknown {
  let val = rehydrateCell(mediaDir, rawVal);
  const isInt = col.type.toUpperCase().includes('INT');

  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    if (col.name.includes('date')) {
      val = val.toISOString().slice(0, 10);
    } else if (col.name.includes('time') && !col.name.includes('_at')) {
      val = val.toISOString().slice(11, 16);
    } else {
      val = val.toISOString();
    }
  }

  if (val === null || val === undefined || val === '') {
    if (col.notnull === 1) {
      if (isInt) {
        const parsed = Number(col.dflt_value);
        return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
      }
      return cleanDefaultValue(col.dflt_value);
    }
    return null;
  }

  if (isInt) {
    const n = Number(val);
    if (Number.isFinite(n)) return Math.trunc(n);
    return col.notnull === 1 ? 0 : null;
  }

  return String(val);
}

function buildWorkbookFromDb(
  sqliteDb: SqliteDatabaseLike,
  mediaDir: string,
  redactSensitive: boolean
): XLSXModule.WorkBook {
  const wb = XLSX.utils.book_new();

  for (const spec of EXCEL_TABLES) {
    const colsInfo = getTableColumns(sqliteDb, spec.tableName);
    const colNames = colsInfo.map((c) => c.name);
    const rows = sqliteDb.prepare(`SELECT * FROM ${spec.tableName}`).all() as Record<string, unknown>[];
    const redactedSet = new Set(redactSensitive ? spec.redactedColumns || [] : []);

    const mappedRows = rows.map((row) => {
      const out: Record<string, unknown> = {};
      for (const col of colNames) {
        if (redactedSet.has(col)) {
          out[col] = '[PROTECTED]';
        } else {
          out[col] = externalizeCell(mediaDir, spec.tableName, col, row[col]);
        }
      }
      return out;
    });

    const ws = XLSX.utils.json_to_sheet(mappedRows, { header: colNames });
    ws['!cols'] = colNames.map((col) => {
      let maxLen = col.length + 2;
      for (const r of mappedRows.slice(0, 50)) {
        const s = String(r[col] ?? '');
        maxLen = Math.max(maxLen, Math.min(48, s.length + 2));
      }
      return { wch: Math.max(12, maxLen) };
    });

    XLSX.utils.book_append_sheet(wb, ws, spec.sheetName);
  }

  return wb;
}

export function writeDatabaseToExcel(
  sqliteDb: SqliteDatabaseLike,
  excelPath: string,
  mediaDir: string
): void {
  const wb = buildWorkbookFromDb(sqliteDb, mediaDir, false);
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const dir = path.dirname(excelPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${excelPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, buffer);
  fs.renameSync(tmpPath, excelPath);
}

export function buildAdminDownloadExcelBuffer(
  sqliteDb: SqliteDatabaseLike,
  mediaDir: string
): Buffer {
  const wb = buildWorkbookFromDb(sqliteDb, mediaDir, true);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export function loadExcelBufferIntoDb(
  sqliteDb: SqliteDatabaseLike,
  buffer: Buffer,
  mediaDir: string,
  options: { preserveRedactedCredentials?: boolean } = {}
): { loadedSheets: string[]; totalRowsLoaded: number } {
  const wb = XLSX.read(buffer, { type: 'buffer', raw: true, cellDates: true });
  const specBySheet = new Map(EXCEL_TABLES.map((s) => [s.sheetName.toLowerCase(), s]));

  const recognizedSheets = wb.SheetNames.filter((name) => specBySheet.has(name.toLowerCase()));
  if (recognizedSheets.length === 0) {
    throw new Error('No recognized Hub Plant database worksheets found in Excel workbook.');
  }

  // Snapshot existing credentials in case uploaded sheet has [PROTECTED] placeholders
  const existingUsersCreds = new Map<string, { password_hash: string; password_salt: string }>();
  const existingSessions = new Map<string, string>();
  if (options.preserveRedactedCredentials) {
    try {
      const uRows = sqliteDb
        .prepare('SELECT username, password_hash, password_salt FROM users')
        .all() as { username: string; password_hash: string; password_salt: string }[];
      for (const u of uRows) {
        existingUsersCreds.set(u.username.toLowerCase(), {
          password_hash: u.password_hash,
          password_salt: u.password_salt,
        });
      }
      const sRows = sqliteDb
        .prepare('SELECT id, token_hash FROM user_sessions')
        .all() as { id: string; token_hash: string }[];
      for (const s of sRows) {
        existingSessions.set(s.id, s.token_hash);
      }
    } catch {
      // ignore if empty
    }
  }

  let totalRowsLoaded = 0;
  const loadedSheets: string[] = [];

  sqliteDb.pragma('foreign_keys = OFF');
  try {
    const tx = sqliteDb.transaction(() => {
      for (const spec of EXCEL_TABLES) {
        const matchedName = wb.SheetNames.find(
          (name) => name.toLowerCase() === spec.sheetName.toLowerCase()
        );
        if (!matchedName) continue;

        const ws = wb.Sheets[matchedName];
        if (!ws) continue;

        const colsInfo = getTableColumns(sqliteDb, spec.tableName);
        if (colsInfo.length === 0) continue;

        const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
          defval: null,
          raw: true,
        });

        sqliteDb.prepare(`DELETE FROM ${spec.tableName}`).run();

        const colNames = colsInfo.map((c) => c.name);
        const placeholders = colNames.map(() => '?').join(', ');
        const insertStmt = sqliteDb.prepare(
          `INSERT INTO ${spec.tableName} (${colNames.join(', ')}) VALUES (${placeholders})`
        );

        for (const rawRow of rawRows) {
          const hasAnyValue = colNames.some((col) => {
            const cell = rawRow[col];
            return cell !== null && cell !== undefined && String(cell).trim() !== '';
          });
          if (!hasAnyValue) continue;

          // Handle redacted credentials preservation when re-importing Admin-downloaded Excel
          if (options.preserveRedactedCredentials && spec.tableName === 'users') {
            const uname = String(rawRow.username || '').toLowerCase();
            const existing = existingUsersCreds.get(uname);
            if (existing) {
              if (!rawRow.password_hash || rawRow.password_hash === '[PROTECTED]') {
                rawRow.password_hash = existing.password_hash;
              }
              if (!rawRow.password_salt || rawRow.password_salt === '[PROTECTED]') {
                rawRow.password_salt = existing.password_salt;
              }
            }
          }
          if (options.preserveRedactedCredentials && spec.tableName === 'user_sessions') {
            const sid = String(rawRow.id || '');
            const existingHash = existingSessions.get(sid);
            if (existingHash && (!rawRow.token_hash || rawRow.token_hash === '[PROTECTED]')) {
              rawRow.token_hash = existingHash;
            }
          }

          const values = colsInfo.map((col) => coerceValue(col, rawRow[col.name], mediaDir));
          insertStmt.run(...values);
          totalRowsLoaded++;
        }

        if (colsInfo.some((c) => c.name === 'id' && c.pk === 1)) {
          try {
            sqliteDb
              .prepare(
                `INSERT OR REPLACE INTO sqlite_sequence (name, seq)
                 VALUES (?, COALESCE((SELECT MAX(id) FROM ${spec.tableName}), 0))`
              )
              .run(spec.tableName);
          } catch {
            // sqlite_sequence may not exist yet if no AUTOINCREMENT insert happened
          }
        }

        loadedSheets.push(spec.sheetName);
      }
    });
    tx();
  } finally {
    sqliteDb.pragma('foreign_keys = ON');
  }

  return { loadedSheets, totalRowsLoaded };
}

export function getExcelWorkbookSummary(excelPath: string) {
  if (!fs.existsSync(excelPath)) {
    return null;
  }
  const stat = fs.statSync(excelPath);
  const buffer = fs.readFileSync(excelPath);
  const wb = XLSX.read(buffer, { type: 'buffer', raw: true });

  const sheets = EXCEL_TABLES.map((spec) => {
    const ws = wb.Sheets[spec.sheetName];
    if (!ws) {
      return {
        sheetName: spec.sheetName,
        tableName: spec.tableName,
        rowCount: 0,
        columns: [] as string[],
      };
    }
    const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null });
    const headerRow = Array.isArray(rows[0]) ? rows[0].map((c) => String(c ?? '')) : [];
    const dataRowCount = Math.max(0, rows.length - 1);
    return {
      sheetName: spec.sheetName,
      tableName: spec.tableName,
      rowCount: dataRowCount,
      columns: headerRow,
    };
  });

  return {
    fileName: path.basename(excelPath),
    relativePath: 'data/hub_plant_database.xlsx',
    sizeBytes: stat.size,
    lastModified: stat.mtime.toISOString(),
    sheets,
  };
}

export function readExcelSheetForViewer(excelPath: string, requestedSheet: string) {
  const spec = EXCEL_TABLES.find(
    (s) => s.sheetName.toLowerCase() === requestedSheet.trim().toLowerCase()
  );
  if (!spec) {
    throw new Error(`Unknown Excel worksheet: ${requestedSheet}`);
  }
  if (!fs.existsSync(excelPath)) {
    throw new Error('Excel database file not initialized yet.');
  }

  const stat = fs.statSync(excelPath);
  const wb = XLSX.read(fs.readFileSync(excelPath), { type: 'buffer', raw: true });
  const ws = wb.Sheets[spec.sheetName];

  if (!ws) {
    return {
      sheetName: spec.sheetName,
      tableName: spec.tableName,
      columns: [] as string[],
      rows: [] as Record<string, unknown>[],
      totalRows: 0,
      lastModified: stat.mtime.toISOString(),
    };
  }

  const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null });
  const columns = Array.isArray(matrix[0]) ? matrix[0].map((c) => String(c ?? '')) : [];
  const rawObjects = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '', raw: true });
  const redactedSet = new Set(spec.redactedColumns || []);

  const rows = rawObjects.map((row) => {
    const clean: Record<string, unknown> = {};
    for (const col of columns) {
      if (redactedSet.has(col)) {
        clean[col] = '••••••••';
      } else {
        const val = row[col];
        if (typeof val === 'string' && val.startsWith('__MEDIA__:')) {
          clean[col] = '[Media Attachment Stored]';
        } else {
          clean[col] = val;
        }
      }
    }
    return clean;
  });

  return {
    sheetName: spec.sheetName,
    tableName: spec.tableName,
    columns,
    rows,
    totalRows: rows.length,
    lastModified: stat.mtime.toISOString(),
  };
}
