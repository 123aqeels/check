import crypto from 'node:crypto';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { db, hashPassword, IS_SERVERLESS, verifyPassword } from './db.js';

const SESSION_COOKIE_NAME = 'hub_plant_session';
const SESSION_TTL_HOURS = 12;
const REVOKED_SESSIONS = new Set<string>();
let cachedSessionSecret: string | null = null;

function getSessionSecret(): string {
  if (process.env.SESSION_SECRET) {
    return process.env.SESSION_SECRET;
  }
  if (cachedSessionSecret) {
    return cachedSessionSecret;
  }
  try {
    const firstUser = db
      .prepare('SELECT password_salt FROM users ORDER BY id ASC LIMIT 1')
      .get() as { password_salt?: string } | undefined;
    const plantCfg = db
      .prepare("SELECT value FROM system_config WHERE key = 'plant_name'")
      .get() as { value?: string } | undefined;
    if (firstUser?.password_salt) {
      cachedSessionSecret = crypto
        .createHmac('sha256', firstUser.password_salt)
        .update(`${plantCfg?.value || 'Hub Plant'}|hub-plant-session-v1`)
        .digest('hex');
      return cachedSessionSecret;
    }
    if (plantCfg?.value) {
      return crypto
        .createHash('sha256')
        .update(`${plantCfg.value}|hub-plant-bootstrap-v1`)
        .digest('hex');
    }
  } catch {
    // fallback if called before tables exist
  }
  cachedSessionSecret = crypto.randomBytes(32).toString('hex');
  return cachedSessionSecret;
}

export interface AuthenticatedUser {
  id: number;
  employee_id: string;
  username: string;
  full_name: string;
  cnic: string;
  email: string;
  department: string;
  phone: string;
  role_id: number;
  role_code: string;
  role_name: string;
  assigned_roles: string;
  role_codes: string[];
  role_names: string[];
  access_level: 'Admin' | 'Site Manager' | 'Security Officer' | 'User';
  can_approve: number;
  permissions: string[];
}

const EXCLUSIVE_ROLE_CODES = new Set(['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER']);
const ROLE_LABEL_MAP: Record<string, string> = {
  SECURITY_ADMIN: 'Admin',
  SITE_MANAGER: 'CMC Security',
  SECURITY_OFFICER: 'White Hall Security',
  DEPT_REQUESTOR: 'Requester',
  HOST_EMPLOYEE: 'Host',
};

export function resolveAssignedRoles(
  primaryRoleCode: string,
  primaryRoleName: string,
  assignedRolesRaw?: string | null
): {
  assigned_roles: string;
  role_codes: string[];
  role_names: string[];
  display_role_name: string;
} {
  if (EXCLUSIVE_ROLE_CODES.has(primaryRoleCode)) {
    return {
      assigned_roles: primaryRoleCode,
      role_codes: [primaryRoleCode],
      role_names: [ROLE_LABEL_MAP[primaryRoleCode] || primaryRoleName],
      display_role_name: ROLE_LABEL_MAP[primaryRoleCode] || primaryRoleName,
    };
  }

  const parsed = String(assignedRolesRaw || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s === 'DEPT_REQUESTOR' || s === 'HOST_EMPLOYEE');

  const unique = Array.from(new Set(parsed.length > 0 ? parsed : ['DEPT_REQUESTOR', 'HOST_EMPLOYEE']));
  const ordered = ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'].filter((code) => unique.includes(code));
  const finalCodes = ordered.length > 0 ? ordered : ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'];
  const roleNames = finalCodes.map((c) => ROLE_LABEL_MAP[c] || c);

  return {
    assigned_roles: finalCodes.join(','),
    role_codes: finalCodes,
    role_names: roleNames,
    display_role_name: roleNames.join(' & '),
  };
}

export interface AuthedRequest extends Request {
  user?: AuthenticatedUser;
  sessionId?: string;
  sessionToken?: string;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '127.0.0.1';
}

export function logAudit(params: {
  user?: AuthenticatedUser | null;
  action: string;
  entityType: string;
  entityId?: string | number;
  details?: string;
  req?: Request;
}) {
  const ip = params.req ? getClientIp(params.req) : '127.0.0.1';
  const ua = params.req ? String(params.req.headers['user-agent'] || '').slice(0, 200) : 'system';
  db.prepare(`
    INSERT INTO audit_logs (user_id, username, role_code, action, entity_type, entity_id, details, ip_address, user_agent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    params.user?.id ?? null,
    params.user?.username ?? 'anonymous',
    params.user?.role_code ?? 'PUBLIC',
    params.action,
    params.entityType,
    String(params.entityId ?? ''),
    params.details ?? '',
    ip,
    ua
  );
}

interface SessionTokenPayload {
  uid: number;
  sid: string;
  jti: string;
  exp: number;
}

function signToken(payload: SessionTokenPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

function verifySignedToken(cookieValue: string): { encoded: string; payload: SessionTokenPayload } | null {
  const dotIdx = cookieValue.lastIndexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = cookieValue.slice(0, dotIdx);
  const sig = cookieValue.slice(dotIdx + 1);
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('hex');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionTokenPayload;
    if (
      typeof parsed?.uid !== 'number' ||
      typeof parsed?.sid !== 'string' ||
      typeof parsed?.jti !== 'string' ||
      typeof parsed?.exp !== 'number'
    ) {
      return null;
    }
    if (parsed.exp <= Date.now()) {
      return null;
    }
    return { encoded, payload: parsed };
  } catch {
    return null;
  }
}

export function revokeSessionToken(sessionId: string) {
  REVOKED_SESSIONS.add(sessionId);
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function loadUserWithPermissions(userId: number): AuthenticatedUser | null {
  const userRow = db.prepare(`
    SELECT u.id, u.employee_id, u.username, u.full_name, u.cnic, u.email, u.department, u.phone,
           u.role_id, u.assigned_roles, u.can_approve, u.is_active,
           r.code as role_code, r.name as role_name, r.access_level
    FROM users u
    JOIN roles r ON r.id = u.role_id
    WHERE u.id = ?
  `).get(userId) as (AuthenticatedUser & { is_active: number; assigned_roles?: string | null }) | undefined;

  if (!userRow || !userRow.is_active) return null;

  const resolved = resolveAssignedRoles(userRow.role_code, userRow.role_name, userRow.assigned_roles);
  const placeholders = resolved.role_codes.map(() => '?').join(', ');
  const permRows = db.prepare(`
    SELECT DISTINCT p.code
    FROM role_permissions rp
    JOIN permissions p ON p.id = rp.permission_id
    JOIN roles r ON r.id = rp.role_id
    WHERE r.code IN (${placeholders})
  `).all(...resolved.role_codes) as { code: string }[];

  return {
    id: userRow.id,
    employee_id: userRow.employee_id,
    username: userRow.username,
    full_name: userRow.full_name,
    cnic: userRow.cnic || '',
    email: userRow.email,
    department: userRow.department,
    phone: userRow.phone,
    role_id: userRow.role_id,
    role_code: resolved.role_codes[0] || userRow.role_code,
    role_name: resolved.display_role_name,
    assigned_roles: resolved.assigned_roles,
    role_codes: resolved.role_codes,
    role_names: resolved.role_names,
    access_level: userRow.access_level,
    can_approve: userRow.can_approve ?? 1,
    permissions: permRows.map((p) => p.code),
  };
}

export function authenticateCredentials(username: string, password: string, req: Request): {
  ok: boolean;
  error?: string;
  lockedUntil?: string | null;
  user?: AuthenticatedUser;
  signedCookie?: string;
} {
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const cleanUsername = username.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  const row = db.prepare(`
    SELECT id, username, password_hash, password_salt, is_active, failed_login_attempts, locked_until
    FROM users
    WHERE lower(username) = ?
  `).get(cleanUsername) as {
    id: number;
    username: string;
    password_hash: string;
    password_salt: string;
    is_active: number;
    failed_login_attempts: number;
    locked_until: string | null;
  } | undefined;

  const recordLogin = (userId: number | null, success: boolean, reason: string | null) => {
    db.prepare(`
      INSERT INTO login_history (user_id, username_attempted, success, ip_address, user_agent, failure_reason)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, cleanUsername, success ? 1 : 0, ip, ua, reason);
  };

  if (!row) {
    recordLogin(null, false, 'Invalid username');
    return { ok: false, error: 'Invalid username or password.' };
  }

  if (!row.is_active) {
    recordLogin(row.id, false, 'Account deactivated');
    return { ok: false, error: 'Account is deactivated. Contact Security Administrator.' };
  }

  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    recordLogin(row.id, false, 'Account locked');
    return {
      ok: false,
      error: `Account temporarily locked due to failed attempts. Try again after ${new Date(row.locked_until).toLocaleTimeString()}.`,
      lockedUntil: row.locked_until,
    };
  }

  const valid = verifyPassword(password, row.password_hash, row.password_salt);
  if (!valid) {
    const maxAttemptsCfg = db.prepare("SELECT value FROM system_config WHERE key = 'max_failed_logins'").get() as { value: string } | undefined;
    const lockoutMinsCfg = db.prepare("SELECT value FROM system_config WHERE key = 'lockout_minutes'").get() as { value: string } | undefined;
    const maxAttempts = Number(maxAttemptsCfg?.value || 5);
    const lockoutMins = Number(lockoutMinsCfg?.value || 15);

    const nextAttempts = row.failed_login_attempts + 1;
    let lockUntil: string | null = null;
    if (nextAttempts >= maxAttempts) {
      lockUntil = new Date(Date.now() + lockoutMins * 60 * 1000).toISOString();
    }
    db.prepare(`
      UPDATE users SET failed_login_attempts = ?, locked_until = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(nextAttempts, lockUntil, row.id);

    recordLogin(row.id, false, lockUntil ? 'Lockout triggered' : 'Invalid password');
    if (lockUntil) {
      return {
        ok: false,
        error: `Account locked for ${lockoutMins} minutes after ${maxAttempts} failed login attempts.`,
        lockedUntil: lockUntil,
      };
    }
    return {
      ok: false,
      error: `Invalid username or password. (${maxAttempts - nextAttempts} attempts remaining)`,
    };
  }

  // Successful login
  db.prepare(`
    UPDATE users
    SET failed_login_attempts = 0, locked_until = NULL, last_login_at = datetime('now'), last_login_ip = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(ip, row.id);

  recordLogin(row.id, true, null);

  const { authedUser, signedCookie, sessionId } = issueSessionForUser(row.id, req);
  logAudit({
    user: authedUser,
    action: 'LOGIN_SUCCESS',
    entityType: 'SESSION',
    entityId: sessionId,
    details: `Authenticated via web portal (${authedUser.role_code})`,
    req,
  });

  return {
    ok: true,
    user: authedUser,
    signedCookie,
  };
}

function issueSessionForUser(userId: number, req: Request): {
  authedUser: AuthenticatedUser;
  signedCookie: string;
  sessionId: string;
} {
  const ip = getClientIp(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 200);
  const sessionId = crypto.randomUUID();
  const jti = crypto.randomBytes(16).toString('hex');
  const expMs = Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000;
  const expiresAt = new Date(expMs).toISOString();
  const tokenHash = hashToken(jti);

  db.prepare(`
    INSERT INTO user_sessions (id, user_id, token_hash, ip_address, user_agent, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionId, userId, tokenHash, ip, ua, expiresAt);

  const authedUser = loadUserWithPermissions(userId)!;
  return {
    authedUser,
    signedCookie: signToken({ uid: userId, sid: sessionId, jti, exp: expMs }),
    sessionId,
  };
}

export function getBootstrapStatus(): { needsAdminSetup: boolean } {
  const row = db
    .prepare(
      "SELECT COUNT(*) as c FROM users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'SECURITY_ADMIN'"
    )
    .get() as { c: number };
  return { needsAdminSetup: row.c === 0 };
}

export function bootstrapInitialAdmin(
  input: {
    full_name: string;
    username: string;
    email: string;
    phone?: string;
    password: string;
  },
  req: Request
): { ok: boolean; error?: string; user?: AuthenticatedUser; signedCookie?: string } {
  const { needsAdminSetup } = getBootstrapStatus();
  if (!needsAdminSetup) {
    return { ok: false, error: 'Administrator account already exists. Please sign in.' };
  }

  const fullName = String(input.full_name || '').trim();
  const username = String(input.username || '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  const email = String(input.email || '').trim().toLowerCase();
  const phone = String(input.phone || '').trim();
  const password = String(input.password || '');

  if (fullName.length < 2) {
    return { ok: false, error: 'Full name must be at least 2 characters.' };
  }
  if (!/^[a-z0-9_.-]{3,30}$/.test(username)) {
    return {
      ok: false,
      error: 'Username must be 3-30 characters using letters, numbers, dots, underscores, or hyphens.',
    };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, error: 'Please provide a valid email address.' };
  }
  if (password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters long.' };
  }

  const adminRole = db
    .prepare("SELECT id FROM roles WHERE code = 'SECURITY_ADMIN'")
    .get() as { id: number } | undefined;
  if (!adminRole) {
    return { ok: false, error: 'Admin role is not initialized.' };
  }

  const { hash, salt } = hashPassword(password);
  const insertRes = db
    .prepare(`
      INSERT INTO users (employee_id, username, full_name, cnic, email, department, phone, role_id, can_approve, password_hash, password_salt)
      VALUES ('HUB-0001', ?, ?, '', ?, 'Plant Security HQ', ?, ?, 0, ?, ?)
    `)
    .run(username, fullName, email, phone, adminRole.id, hash, salt);

  const userId = Number(insertRes.lastInsertRowid);
  const { authedUser, signedCookie, sessionId } = issueSessionForUser(userId, req);
  logAudit({
    user: authedUser,
    action: 'BOOTSTRAP_ADMIN',
    entityType: 'USER',
    entityId: String(userId),
    details: `Initial Plant Security Administrator claimed (${username})`,
    req,
  });

  return { ok: true, user: authedUser, signedCookie };
}

export function changeOwnCredentials(
  userId: number,
  input: { current_password: string; new_username?: string; new_password?: string },
  req: Request
): { ok: boolean; error?: string; user?: AuthenticatedUser } {
  const row = db
    .prepare('SELECT id, username, password_hash, password_salt FROM users WHERE id = ?')
    .get(userId) as
    | { id: number; username: string; password_hash: string; password_salt: string }
    | undefined;

  if (!row) {
    return { ok: false, error: 'Account not found.' };
  }

  if (!input.current_password || !verifyPassword(input.current_password, row.password_hash, row.password_salt)) {
    return { ok: false, error: 'Current password is incorrect.' };
  }

  const cleanNewUsername = input.new_username
    ? input.new_username.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    : '';
  const newPassword = input.new_password ? String(input.new_password) : '';

  if (!cleanNewUsername && !newPassword) {
    return { ok: false, error: 'Provide a new username or a new password to update.' };
  }

  if (cleanNewUsername) {
    if (row.username.toLowerCase() === 'admin' && cleanNewUsername !== 'admin') {
      return { ok: false, error: 'The primary admin username cannot be changed.' };
    }
    if (!/^[a-z0-9_.-]{3,30}$/.test(cleanNewUsername)) {
      return {
        ok: false,
        error: 'New username must be 3-30 characters using letters, numbers, dots, underscores, or hyphens.',
      };
    }
    const taken = db
      .prepare('SELECT id FROM users WHERE lower(username) = ? AND id != ?')
      .get(cleanNewUsername, userId) as { id: number } | undefined;
    if (taken) {
      return { ok: false, error: 'That username is already in use by another account.' };
    }
    db.prepare("UPDATE users SET username = ?, updated_at = datetime('now') WHERE id = ?").run(cleanNewUsername, userId);
  }

  if (newPassword) {
    if (newPassword.length < 6) {
      return { ok: false, error: 'New password must be at least 6 characters long.' };
    }
    const { hash, salt } = hashPassword(newPassword);
    db.prepare("UPDATE users SET password_hash = ?, password_salt = ?, updated_at = datetime('now') WHERE id = ?").run(
      hash,
      salt,
      userId
    );
  }

  const updatedUser = loadUserWithPermissions(userId)!;
  logAudit({
    user: updatedUser,
    action: 'CHANGE_OWN_CREDENTIALS',
    entityType: 'USER',
    entityId: String(userId),
    details: `User updated ${cleanNewUsername ? 'username ' : ''}${newPassword ? 'password' : ''}`.trim(),
    req,
  });

  return { ok: true, user: updatedUser };
}

function isHttpsRequest(req?: Request): boolean {
  if (!req) return IS_SERVERLESS;
  if (req.secure || IS_SERVERLESS) return true;
  const proto = req.headers['x-forwarded-proto'];
  return typeof proto === 'string' && proto.split(',')[0].trim() === 'https';
}

export function setSessionCookie(res: Response, signedCookie: string, req?: Request) {
  const https = isHttpsRequest(req);
  const opts: CookieOptions & { partitioned?: boolean } = {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    partitioned: https,
    path: '/',
    maxAge: SESSION_TTL_HOURS * 60 * 60 * 1000,
  };
  res.cookie(SESSION_COOKIE_NAME, signedCookie, opts);
}

export function clearSessionCookie(res: Response, req?: Request) {
  const https = isHttpsRequest(req);
  const opts: CookieOptions & { partitioned?: boolean } = {
    httpOnly: true,
    secure: https,
    sameSite: https ? 'none' : 'lax',
    partitioned: https,
    path: '/',
  };
  res.clearCookie(SESSION_COOKIE_NAME, opts);
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  const bearerToken =
    typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')
      ? authHeader.slice(7).trim()
      : null;
  const cookieVal = bearerToken || req.cookies?.[SESSION_COOKIE_NAME] || req.headers['x-hub-plant-session'];
  if (!cookieVal || typeof cookieVal !== 'string') {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const verified = verifySignedToken(cookieVal);
  if (!verified) {
    res.status(401).json({ error: 'Invalid or expired session token.' });
    return;
  }

  const { payload } = verified;
  if (REVOKED_SESSIONS.has(payload.sid)) {
    res.status(401).json({ error: 'Session revoked. Please sign in again.' });
    return;
  }

  const tokenHash = hashToken(payload.jti);
  const session = db.prepare(`
    SELECT id, user_id, expires_at, revoked_at
    FROM user_sessions
    WHERE token_hash = ?
  `).get(tokenHash) as { id: string; user_id: number; expires_at: string; revoked_at: string | null } | undefined;

  if (session) {
    if (session.revoked_at || new Date(session.expires_at).getTime() <= Date.now()) {
      res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
      return;
    }
  } else if (!IS_SERVERLESS) {
    res.status(401).json({ error: 'Session expired or revoked. Please sign in again.' });
    return;
  }

  const user = loadUserWithPermissions(session ? session.user_id : payload.uid);
  if (!user) {
    res.status(401).json({ error: 'Account inactive or unavailable.' });
    return;
  }

  req.user = user;
  req.sessionId = session ? session.id : payload.sid;
  req.sessionToken = cookieVal;
  next();
}

export function requirePermission(permissionCode: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!req.user.permissions.includes(permissionCode)) {
      logAudit({
        user: req.user,
        action: 'ACCESS_DENIED',
        entityType: 'PERMISSION',
        entityId: permissionCode,
        details: `Role ${req.user.role_code} attempted unauthorized action on ${req.method} ${req.originalUrl}`,
        req,
      });
      res.status(403).json({ error: `Permission denied: ${permissionCode} required.` });
      return;
    }
    next();
  };
}
