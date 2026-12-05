import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type Response } from 'express';
import {
  authenticateCredentials,
  bootstrapInitialAdmin,
  changeOwnCredentials,
  clearSessionCookie,
  getBootstrapStatus,
  logAudit,
  requireAuth,
  requirePermission,
  resolveAssignedRoles,
  revokeSessionToken,
  setSessionCookie,
  type AuthedRequest,
} from './auth.js';
import {
  createDatabaseBackup,
  db,
  getDbPaths,
  getExcelDownloadBuffer,
  getExcelInfo,
  getExcelSheetData,
  hashPassword,
  importExcelWorkbook,
  reloadFromExcelDisk,
} from './db.js';
import { EXCEL_TABLES } from './excelDb.js';
import { dispatchLifecycleNotifications } from './notifications.js';

const CNIC_REGEX = /^\d{5}-\d{7}-\d$/;

const VALID_VISITOR_TYPES = new Set([
  'Contractor',
  'Vendor',
  'Customer',
  'Auditor',
  'Government Official',
  'Guest',
  'Other',
]);
const VALID_PRIORITIES = new Set(['Low', 'Medium', 'High', 'Emergency']);
const VALID_STATUSES = new Set([
  'Draft',
  'Submitted',
  'Under Review',
  'Site Manager Approved',
  'Security Officer Approved',
  'Approved',
  'Rejected',
  'Visitor Arrived',
  'Checked In',
  'In Meeting',
  'Checked Out',
  'Closed',
]);

function generateRequestNumber(): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = String(Math.floor(1000 + Math.random() * 9000));
  return `HUB-VR-${datePart}-${randPart}`;
}

function generatePassCode(): string {
  return `HUB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function validateRequestPayload(body: Record<string, unknown>, isDraft: boolean): string | null {
  if (!isDraft) {
    const requiredFields: [string, string][] = [
      ['entry_date', 'Entry Date'],
      ['department', 'Department'],
      ['visitor_name', 'Visitor Full Name'],
      ['visitor_host_name', 'Host Employee'],
      ['visitor_company_name', 'Visitor Company Name'],
      ['visitor_contact_number', 'Contact Number'],
      ['cnic_number', 'CNIC Number'],
      ['arrival_date', 'Visitor Date In'],
      ['departure_date', 'Visitor Date Out'],
      ['meeting_subject', 'Meeting Subject'],
      ['visiting_area', 'Visiting Area'],
      ['building', 'Building'],
    ];
    for (const [key, label] of requiredFields) {
      if (!String(body[key] || '').trim()) {
        return `${label} is mandatory.`;
      }
    }
  }

  const cnic = String(body.cnic_number || '').trim();
  if (cnic && !CNIC_REGEX.test(cnic)) {
    return 'CNIC format must be XXXXX-XXXXXXX-X (e.g., 35202-1234567-1).';
  }

  const driverCnic = String(body.driver_cnic || '').trim();
  if (driverCnic && !CNIC_REGEX.test(driverCnic)) {
    return 'Driver CNIC format must be XXXXX-XXXXXXX-X.';
  }

  const arrivalDate = String(body.arrival_date || '');
  const departureDate = String(body.departure_date || '');
  if (arrivalDate && departureDate && departureDate < arrivalDate) {
    return 'Visitor Date Out cannot be earlier than Visitor Date In.';
  }

  const visitorType = String(body.visitor_type || 'Contractor');
  if (!VALID_VISITOR_TYPES.has(visitorType)) {
    return 'Invalid visitor type.';
  }

  const priority = String(body.priority_level || 'Medium');
  if (!VALID_PRIORITIES.has(priority)) {
    return 'Invalid priority level.';
  }

  return null;
}

export function createApiRouter() {
  const router = express.Router();

  // Health check for offline/online detection
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'Hub-Plant-Security-Server', timestamp: new Date().toISOString() });
  });

  // ---------------- AUTH ROUTES ----------------
  router.post('/auth/login', (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    const result = authenticateCredentials(String(username), String(password), req);
    if (!result.ok || !result.user || !result.signedCookie) {
      res.status(401).json({ error: result.error || 'Authentication failed.', lockedUntil: result.lockedUntil });
      return;
    }
    setSessionCookie(res, result.signedCookie, req);
    res.json({ user: result.user, token: result.signedCookie });
  });

  router.get('/auth/bootstrap-status', (_req, res) => {
    res.json(getBootstrapStatus());
  });

  router.post('/auth/bootstrap-admin', (req, res) => {
    const body = req.body || {};
    const result = bootstrapInitialAdmin(
      {
        full_name: String(body.full_name || ''),
        username: String(body.username || ''),
        email: String(body.email || ''),
        phone: body.phone ? String(body.phone) : '',
        password: String(body.password || ''),
      },
      req
    );
    if (!result.ok || !result.user || !result.signedCookie) {
      res.status(400).json({ error: result.error || 'Admin setup failed.' });
      return;
    }
    setSessionCookie(res, result.signedCookie, req);
    res.status(201).json({ user: result.user, token: result.signedCookie });
  });

  router.post('/auth/logout', requireAuth, (req: AuthedRequest, res: Response) => {
    if (req.sessionId) {
      revokeSessionToken(req.sessionId);
      db.prepare("UPDATE user_sessions SET revoked_at = datetime('now') WHERE id = ?").run(req.sessionId);
    }
    logAudit({
      user: req.user,
      action: 'LOGOUT',
      entityType: 'SESSION',
      entityId: req.sessionId,
      details: 'User signed out',
      req,
    });
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  router.get('/auth/me', requireAuth, (req: AuthedRequest, res: Response) => {
    res.json({ user: req.user, token: req.sessionToken });
  });

  router.post('/auth/change-credentials', requireAuth, (req: AuthedRequest, res: Response) => {
    const { current_password, new_username, new_password } = req.body || {};
    const result = changeOwnCredentials(
      req.user!.id,
      {
        current_password: String(current_password || ''),
        new_username: new_username ? String(new_username) : undefined,
        new_password: new_password ? String(new_password) : undefined,
      },
      req
    );
    if (!result.ok) {
      res.status(400).json({ error: result.error || 'Failed to update credentials.' });
      return;
    }
    res.json({ ok: true, user: result.user });
  });

  router.get('/hosts', requireAuth, (_req: AuthedRequest, res: Response) => {
    const hosts = db.prepare(`
      SELECT u.id, u.employee_id, u.full_name, u.department, u.email, u.phone, r.code as role_code, u.assigned_roles
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.is_active = 1
        AND r.code NOT IN ('SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER')
        AND (
          r.code = 'HOST_EMPLOYEE'
          OR (',' || COALESCE(u.assigned_roles, '') || ',') LIKE '%,HOST_EMPLOYEE,%'
          OR COALESCE(u.assigned_roles, '') = ''
        )
      ORDER BY u.full_name ASC
    `).all();
    res.json({ hosts });
  });

  // ---------------- DUPLICATE CHECK ----------------
  router.get('/check-duplicate', requireAuth, (req: AuthedRequest, res: Response) => {
    const cnic = String(req.query.cnic || '').trim();
    const vehicle = String(req.query.vehicle || '').trim().toUpperCase();
    const arrivalDate = String(req.query.arrival_date || new Date().toISOString().slice(0, 10));

    let duplicateVisitorRequest = null;
    let knownVisitor = null;
    if (cnic) {
      knownVisitor = db.prepare('SELECT id, full_name, company_name, total_visits, is_blacklisted, cnic_expiry_date FROM visitors WHERE cnic_number = ?').get(cnic) || null;
      duplicateVisitorRequest = db.prepare(`
        SELECT id, request_number, visitor_name, status, arrival_date
        FROM requests
        WHERE cnic_number = ? AND arrival_date = ? AND status NOT IN ('Rejected', 'Checked Out', 'Closed')
        LIMIT 1
      `).get(cnic, arrivalDate) || null;
    }

    let duplicateVehicleRequest = null;
    let knownVehicle = null;
    if (vehicle) {
      knownVehicle = db.prepare('SELECT id, vehicle_number, vehicle_type, vehicle_company, driver_name FROM vehicles WHERE upper(vehicle_number) = ?').get(vehicle) || null;
      duplicateVehicleRequest = db.prepare(`
        SELECT id, request_number, vehicle_number, status, arrival_date
        FROM requests
        WHERE upper(vehicle_number) = ? AND arrival_date = ? AND status NOT IN ('Rejected', 'Checked Out', 'Closed')
        LIMIT 1
      `).get(vehicle, arrivalDate) || null;
    }

    res.json({ knownVisitor, duplicateVisitorRequest, knownVehicle, duplicateVehicleRequest });
  });

  // ---------------- REQUESTS ROUTES ----------------
  router.get('/requests', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const q = String(req.query.q || '').trim().toLowerCase();
    const status = String(req.query.status || '').trim();
    const visitorType = String(req.query.visitor_type || '').trim();
    const priority = String(req.query.priority || '').trim();
    const department = String(req.query.department || '').trim();
    const company = String(req.query.company || '').trim();
    const dateFrom = String(req.query.date_from || '').trim();
    const dateTo = String(req.query.date_to || '').trim();
    const page = Math.max(1, Number(req.query.page || 1));
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 25)));
    const offset = (page - 1) * limit;

    const where: string[] = ['1=1'];
    const params: unknown[] = [];

    // RBAC scope
    if (!user.permissions.includes('requests:view_all')) {
      const hasHostRole = user.role_codes.includes('HOST_EMPLOYEE');
      if (hasHostRole) {
        where.push('(r.visitor_host_user_id = ? OR lower(r.visitor_host_name) = lower(?) OR r.requestor_user_id = ?)');
        params.push(user.id, user.full_name, user.id);
      } else {
        where.push('r.requestor_user_id = ?');
        params.push(user.id);
      }
    }

    if (q) {
      where.push(`(
        lower(r.visitor_name) LIKE ? OR
        lower(r.cnic_number) LIKE ? OR
        lower(r.vehicle_number) LIKE ? OR
        lower(r.request_number) LIKE ? OR
        lower(r.visitor_host_name) LIKE ? OR
        lower(r.visitor_company_name) LIKE ?
      )`);
      const like = `%${q}%`;
      params.push(like, like, like, like, like, like);
    }
    if (status) {
      where.push('r.status = ?');
      params.push(status);
    }
    if (visitorType) {
      where.push('r.visitor_type = ?');
      params.push(visitorType);
    }
    if (priority) {
      where.push('r.priority_level = ?');
      params.push(priority);
    }
    if (department) {
      where.push('lower(r.department) LIKE ?');
      params.push(`%${department.toLowerCase()}%`);
    }
    if (company) {
      where.push('lower(r.visitor_company_name) LIKE ?');
      params.push(`%${company.toLowerCase()}%`);
    }
    if (dateFrom) {
      where.push('r.arrival_date >= ?');
      params.push(dateFrom);
    }
    if (dateTo) {
      where.push('r.arrival_date <= ?');
      params.push(dateTo);
    }

    const whereSql = where.join(' AND ');
    const totalRow = db.prepare(`SELECT COUNT(*) as total FROM requests r WHERE ${whereSql}`).get(...params) as { total: number };

    const rows = db.prepare(`
      SELECT r.*,
        h.email as host_email, h.phone as host_phone, h.department as host_department, h.employee_id as host_employee_id,
        c.id as checkin_id, c.cnic_verified, c.qr_code_token, c.barcode_value, c.badge_number,
        c.badge_printed, c.captured_photo, c.digital_signature, c.check_in_time, c.check_out_time,
        c.host_arrival_confirmed, c.host_arrival_confirmed_at, c.host_departure_confirmed, c.host_departure_confirmed_at,
        c.gate_notes
      FROM requests r
      LEFT JOIN users h ON h.id = r.visitor_host_user_id
      LEFT JOIN checkin_checkout c ON c.request_id = r.id
      WHERE ${whereSql}
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT ? OFFSET ?
    `).all(...params, limit, offset);

    res.json({
      requests: rows,
      total: totalRow.total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(totalRow.total / limit)),
    });
  });

  router.get('/requests/:id', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const user = req.user!;
    const requestRow = db.prepare(`
      SELECT r.*,
        h.email as host_email, h.phone as host_phone, h.department as host_department, h.employee_id as host_employee_id,
        c.id as checkin_id, c.cnic_verified, c.qr_code_token, c.barcode_value, c.badge_number,
        c.badge_printed, c.captured_photo, c.digital_signature, c.check_in_time, c.check_out_time,
        c.host_arrival_confirmed, c.host_arrival_confirmed_at, c.host_departure_confirmed, c.host_departure_confirmed_at,
        c.gate_notes
      FROM requests r
      LEFT JOIN users h ON h.id = r.visitor_host_user_id
      LEFT JOIN checkin_checkout c ON c.request_id = r.id
      WHERE r.id = ?
    `).get(id) as Record<string, unknown> | undefined;

    if (!requestRow) {
      res.status(404).json({ error: 'Visitor request not found.' });
      return;
    }

    if (!user.permissions.includes('requests:view_all')) {
      const hasHostRole = user.role_codes.includes('HOST_EMPLOYEE');
      const isHostMatch =
        hasHostRole &&
        (requestRow.visitor_host_user_id === user.id ||
          String(requestRow.visitor_host_name || '').trim().toLowerCase() === user.full_name.trim().toLowerCase());
      const isOwner = requestRow.requestor_user_id === user.id;

      if (!isHostMatch && !isOwner) {
        logAudit({
          user,
          action: 'ACCESS_DENIED',
          entityType: 'REQUEST',
          entityId: String(id),
          details: `Unauthorized access attempt to request #${id} by ${user.role_code}`,
          req,
        });
        res.status(403).json({ error: 'Access denied: this visitor request is outside your RBAC scope.' });
        return;
      }
    }

    const attachments = db.prepare('SELECT id, file_name, file_type, file_size, category, data_url, created_at FROM attachments WHERE request_id = ?').all(id);
    res.json({ request: requestRow, attachments });
  });

  router.post('/requests', requireAuth, requirePermission('requests:create'), (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const body = req.body || {};
    const targetStatus = body.status === 'Draft' ? 'Draft' : 'Submitted';
    const isDraft = targetStatus === 'Draft';

    if (body.client_offline_id) {
      const existingOffline = db.prepare('SELECT * FROM requests WHERE client_offline_id = ?').get(String(body.client_offline_id));
      if (existingOffline) {
        res.status(200).json({ request: existingOffline, deduplicated: true });
        return;
      }
    }

    // Resolve registered host employee if selected by ID
    let resolvedHostId: number | null = body.visitor_host_user_id ? Number(body.visitor_host_user_id) : null;
    let resolvedHostName = String(body.visitor_host_name || '').trim();
    if (resolvedHostId) {
      const hostRow = db
        .prepare(`
          SELECT u.id, u.full_name
          FROM users u
          JOIN roles r ON r.id = u.role_id
          WHERE u.id = ?
            AND u.is_active = 1
            AND r.code NOT IN ('SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER')
            AND (
              r.code = 'HOST_EMPLOYEE'
              OR (',' || COALESCE(u.assigned_roles, '') || ',') LIKE '%,HOST_EMPLOYEE,%'
              OR COALESCE(u.assigned_roles, '') = ''
            )
        `)
        .get(resolvedHostId) as { id: number; full_name: string } | undefined;
      if (!hostRow) {
        res.status(400).json({ error: 'Selected host employee must be a registered, active Host account.' });
        return;
      }
      resolvedHostName = hostRow.full_name;
    }

    const validationError = validateRequestPayload({ ...body, visitor_host_name: resolvedHostName }, isDraft);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const cnic = String(body.cnic_number || '').trim();
    const arrivalDate = String(body.arrival_date || new Date().toISOString().slice(0, 10));

    // Duplicate & blacklist checks on non-draft submission
    if (!isDraft && cnic) {
      const blacklisted = db.prepare('SELECT is_blacklisted FROM visitors WHERE cnic_number = ?').get(cnic) as { is_blacklisted: number } | undefined;
      if (blacklisted?.is_blacklisted) {
        res.status(409).json({ error: `Visitor with CNIC ${cnic} is flagged on the plant security watchlist.` });
        return;
      }
      if (!body.allow_duplicate) {
        const dupVisitor = db.prepare(`
          SELECT request_number FROM requests
          WHERE cnic_number = ? AND arrival_date = ? AND status NOT IN ('Rejected', 'Checked Out', 'Closed')
        `).get(cnic, arrivalDate) as { request_number: string } | undefined;
        if (dupVisitor) {
          res.status(409).json({
            error: `Active visitor request (${dupVisitor.request_number}) already exists for CNIC ${cnic} on ${arrivalDate}.`,
            code: 'DUPLICATE_VISITOR',
          });
          return;
        }
      }
    }

    // Upsert visitor master record
    let visitorId: number | null = null;
    if (cnic && body.visitor_name) {
      const existingVisitor = db.prepare('SELECT id FROM visitors WHERE cnic_number = ?').get(cnic) as { id: number } | undefined;
      if (existingVisitor) {
        visitorId = existingVisitor.id;
        db.prepare(`
          UPDATE visitors SET
            full_name = ?, cnic_expiry_date = ?, company_name = ?, designation = ?,
            contact_number = ?, email = ?, visitor_type = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(
          String(body.visitor_name).trim(),
          String(body.cnic_expiry_date || '2099-12-31'),
          String(body.visitor_company_name || 'External'),
          String(body.visitor_designation || ''),
          String(body.visitor_contact_number || ''),
          String(body.visitor_email || ''),
          String(body.visitor_type || 'Contractor'),
          visitorId
        );
      } else {
        const vRes = db.prepare(`
          INSERT INTO visitors (full_name, cnic_number, cnic_expiry_date, company_name, designation, contact_number, email, visitor_type)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          String(body.visitor_name).trim(),
          cnic,
          String(body.cnic_expiry_date || '2099-12-31'),
          String(body.visitor_company_name || 'External'),
          String(body.visitor_designation || ''),
          String(body.visitor_contact_number || ''),
          String(body.visitor_email || ''),
          String(body.visitor_type || 'Contractor')
        );
        visitorId = Number(vRes.lastInsertRowid);
      }
    }

    // Upsert vehicle master record
    let vehicleId: number | null = null;
    const vehicleNumber = String(body.vehicle_number || '').trim().toUpperCase();
    if (vehicleNumber) {
      const existingVeh = db.prepare('SELECT id FROM vehicles WHERE upper(vehicle_number) = ?').get(vehicleNumber) as { id: number } | undefined;
      if (existingVeh) {
        vehicleId = existingVeh.id;
      } else {
        const vhRes = db.prepare(`
          INSERT INTO vehicles (vehicle_number, vehicle_type, vehicle_company, driver_name, driver_cnic)
          VALUES (?, ?, ?, ?, ?)
        `).run(
          vehicleNumber,
          String(body.vehicle_type || 'Vehicle'),
          String(body.vehicle_company || body.visitor_company_name || ''),
          String(body.driver_name || ''),
          String(body.driver_cnic || '')
        );
        vehicleId = Number(vhRes.lastInsertRowid);
      }
    }

    const requestNumber = generateRequestNumber();
    const nowIso = new Date().toISOString();
    const entryDate = String(body.entry_date || nowIso.slice(0, 10));
    const entryTime = String(body.entry_time || nowIso.slice(11, 16));
    const meetingSubject = String(body.meeting_subject || '').trim();

    const result = db.prepare(`
      INSERT INTO requests (
        request_number, entry_date, entry_time, requestor_user_id, requestor_name, department, requestor_employee_id,
        visitor_id, visitor_name, visitor_host_user_id, visitor_host_name, visitor_company_name, visitor_designation,
        visitor_contact_number, visitor_email, cnic_number, cnic_expiry_date, cnic_scan_data, visitor_photo_data, visitor_type,
        arrival_date, arrival_time, departure_date, departure_time, purpose_of_visit, meeting_subject,
        number_of_visitors, duration_of_visit, priority_level,
        vehicle_id, vehicle_number, vehicle_type, driver_name, driver_cnic, vehicle_company, vehicle_entry_time, vehicle_exit_time,
        visiting_area, building, floor, specific_office, restricted_area_required, safety_induction_required, ppe_required,
        meal_required, tea_coffee_required, guest_house_required, transportation_required,
        special_instructions, security_remarks, host_remarks, status, client_offline_id
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, ?
      )
    `).run(
      requestNumber,
      entryDate,
      entryTime,
      user.id,
      String(body.requestor_name || user.full_name),
      String(body.department || user.department),
      String(body.requestor_employee_id || user.employee_id),
      visitorId,
      String(body.visitor_name || 'Draft Visitor').trim(),
      resolvedHostId,
      resolvedHostName,
      String(body.visitor_company_name || '').trim(),
      String(body.visitor_designation || '').trim(),
      String(body.visitor_contact_number || '').trim(),
      String(body.visitor_email || '').trim(),
      cnic || '00000-0000000-0',
      String(body.cnic_expiry_date || '2099-12-31'),
      body.cnic_scan_data ? String(body.cnic_scan_data) : null,
      body.visitor_photo_data ? String(body.visitor_photo_data) : null,
      String(body.visitor_type || 'Contractor'),
      arrivalDate,
      String(body.arrival_time || '09:00'),
      String(body.departure_date || arrivalDate),
      String(body.departure_time || '17:00'),
      String(body.purpose_of_visit || meetingSubject),
      meetingSubject,
      Math.max(1, Number(body.number_of_visitors || 1)),
      String(body.duration_of_visit || ''),
      String(body.priority_level || 'Medium'),
      vehicleId,
      vehicleNumber,
      String(body.vehicle_type || ''),
      String(body.driver_name || ''),
      String(body.driver_cnic || ''),
      String(body.vehicle_company || ''),
      String(body.vehicle_entry_time || ''),
      String(body.vehicle_exit_time || ''),
      String(body.visiting_area || '').trim(),
      String(body.building || '').trim(),
      String(body.floor || '').trim(),
      String(body.specific_office || '').trim(),
      body.restricted_area_required ? 1 : 0,
      body.safety_induction_required ? 1 : 0,
      body.ppe_required ? 1 : 0,
      body.meal_required ? 1 : 0,
      body.tea_coffee_required ? 1 : 0,
      body.guest_house_required ? 1 : 0,
      body.transportation_required ? 1 : 0,
      String(body.special_instructions || ''),
      String(body.security_remarks || ''),
      String(body.host_remarks || ''),
      targetStatus,
      body.client_offline_id ? String(body.client_offline_id) : null
    );

    const requestId = Number(result.lastInsertRowid);

    // Save attachments if provided
    if (Array.isArray(body.attachments)) {
      const insertAtt = db.prepare(`
        INSERT INTO attachments (request_id, file_name, file_type, file_size, category, data_url, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      for (const att of body.attachments.slice(0, 5)) {
        if (att?.file_name && att?.data_url) {
          insertAtt.run(
            requestId,
            String(att.file_name).slice(0, 120),
            String(att.file_type || 'application/octet-stream'),
            Number(att.file_size || 0),
            ['CNIC_SCAN', 'VISITOR_PHOTO', 'DOCUMENT'].includes(att.category) ? att.category : 'DOCUMENT',
            String(att.data_url),
            user.id
          );
        }
      }
    }

    if (!isDraft) {
      dispatchLifecycleNotifications({
        requestId,
        requestNumber,
        visitorName: String(body.visitor_name),
        visitorCnic: cnic,
        companyName: String(body.visitor_company_name),
        hostUserId: resolvedHostId,
        hostName: resolvedHostName,
        requestorUserId: user.id,
        requestorName: user.full_name,
        requestorEmail: user.email,
        visitorEmail: String(body.visitor_email || ''),
        visitorPhone: String(body.visitor_contact_number || ''),
        visitingArea: String(body.visiting_area || ''),
        arrivalDate,
        departureDate: String(body.departure_date || arrivalDate),
        meetingSubject,
        eventType: 'NEW_REQUEST',
      });
    }

    logAudit({
      user,
      action: isDraft ? 'SAVE_DRAFT_REQUEST' : 'SUBMIT_REQUEST',
      entityType: 'REQUEST',
      entityId: requestNumber,
      details: `${targetStatus} visitor request for ${body.visitor_name} (${body.visitor_company_name})`,
      req,
    });

    const created = db.prepare(`
      SELECT r.*, h.email as host_email, h.phone as host_phone, h.department as host_department, h.employee_id as host_employee_id
      FROM requests r
      LEFT JOIN users h ON h.id = r.visitor_host_user_id
      WHERE r.id = ?
    `).get(requestId);
    res.status(201).json({ request: created });
  });

  router.put('/requests/:id', requireAuth, requirePermission('requests:create'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const user = req.user!;
    const existing = db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    const canApprove =
      user.permissions.includes('requests:approve_site_manager') ||
      user.permissions.includes('requests:approve_security_officer');
    if (!canApprove && existing.requestor_user_id !== user.id) {
      logAudit({
        user,
        action: 'ACCESS_DENIED',
        entityType: 'REQUEST',
        entityId: String(existing.request_number),
        details: `Non-owner attempted to edit request #${id}`,
        req,
      });
      res.status(403).json({ error: 'You can only edit visitor requests you created.' });
      return;
    }

    if (!canApprove && !['Draft', 'Submitted'].includes(String(existing.status))) {
      res.status(403).json({ error: 'Only Draft or Submitted requests can be edited without approval permission.' });
      return;
    }

    const body = req.body || {};
    const targetStatus = VALID_STATUSES.has(String(body.status)) ? String(body.status) : String(existing.status);
    if (!canApprove && !['Draft', 'Submitted'].includes(targetStatus)) {
      logAudit({
        user,
        action: 'ACCESS_DENIED',
        entityType: 'REQUEST',
        entityId: String(existing.request_number),
        details: `Requestor attempted unauthorized status set to ${targetStatus}`,
        req,
      });
      res.status(403).json({ error: 'Insufficient permission to set that workflow status.' });
      return;
    }

    const isDraft = targetStatus === 'Draft';
    const validationError = validateRequestPayload({ ...existing, ...body }, isDraft);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    db.prepare(`
      UPDATE requests SET
        visitor_name = ?, visitor_host_user_id = ?, visitor_host_name = ?, visitor_company_name = ?,
        visitor_designation = ?, visitor_contact_number = ?, visitor_email = ?,
        cnic_number = ?, cnic_expiry_date = ?, cnic_scan_data = COALESCE(?, cnic_scan_data),
        visitor_photo_data = COALESCE(?, visitor_photo_data), visitor_type = ?,
        arrival_date = ?, arrival_time = ?, departure_date = ?, departure_time = ?,
        purpose_of_visit = ?, meeting_subject = ?, number_of_visitors = ?, duration_of_visit = ?, priority_level = ?,
        vehicle_number = ?, vehicle_type = ?, driver_name = ?, driver_cnic = ?, vehicle_company = ?,
        visiting_area = ?, building = ?, floor = ?, specific_office = ?,
        restricted_area_required = ?, safety_induction_required = ?, ppe_required = ?,
        meal_required = ?, tea_coffee_required = ?, guest_house_required = ?, transportation_required = ?,
        special_instructions = ?, status = ?, updated_at = datetime('now')
      WHERE id = ?
    `).run(
      String(body.visitor_name ?? existing.visitor_name),
      body.visitor_host_user_id !== undefined ? (body.visitor_host_user_id ? Number(body.visitor_host_user_id) : null) : existing.visitor_host_user_id,
      String(body.visitor_host_name ?? existing.visitor_host_name),
      String(body.visitor_company_name ?? existing.visitor_company_name),
      String(body.visitor_designation ?? existing.visitor_designation),
      String(body.visitor_contact_number ?? existing.visitor_contact_number),
      String(body.visitor_email ?? existing.visitor_email),
      String(body.cnic_number ?? existing.cnic_number),
      String(body.cnic_expiry_date ?? existing.cnic_expiry_date),
      body.cnic_scan_data ?? null,
      body.visitor_photo_data ?? null,
      String(body.visitor_type ?? existing.visitor_type),
      String(body.arrival_date ?? existing.arrival_date),
      String(body.arrival_time ?? existing.arrival_time),
      String(body.departure_date ?? existing.departure_date),
      String(body.departure_time ?? existing.departure_time),
      String(body.purpose_of_visit ?? existing.purpose_of_visit),
      String(body.meeting_subject ?? existing.meeting_subject),
      Math.max(1, Number(body.number_of_visitors ?? existing.number_of_visitors)),
      String(body.duration_of_visit ?? existing.duration_of_visit),
      String(body.priority_level ?? existing.priority_level),
      String(body.vehicle_number ?? existing.vehicle_number).toUpperCase(),
      String(body.vehicle_type ?? existing.vehicle_type),
      String(body.driver_name ?? existing.driver_name),
      String(body.driver_cnic ?? existing.driver_cnic),
      String(body.vehicle_company ?? existing.vehicle_company),
      String(body.visiting_area ?? existing.visiting_area),
      String(body.building ?? existing.building),
      String(body.floor ?? existing.floor),
      String(body.specific_office ?? existing.specific_office),
      body.restricted_area_required !== undefined ? (body.restricted_area_required ? 1 : 0) : existing.restricted_area_required,
      body.safety_induction_required !== undefined ? (body.safety_induction_required ? 1 : 0) : existing.safety_induction_required,
      body.ppe_required !== undefined ? (body.ppe_required ? 1 : 0) : existing.ppe_required,
      body.meal_required !== undefined ? (body.meal_required ? 1 : 0) : existing.meal_required,
      body.tea_coffee_required !== undefined ? (body.tea_coffee_required ? 1 : 0) : existing.tea_coffee_required,
      body.guest_house_required !== undefined ? (body.guest_house_required ? 1 : 0) : existing.guest_house_required,
      body.transportation_required !== undefined ? (body.transportation_required ? 1 : 0) : existing.transportation_required,
      String(body.special_instructions ?? existing.special_instructions),
      targetStatus,
      id
    );

    if (existing.status === 'Draft' && targetStatus === 'Submitted') {
      dispatchLifecycleNotifications({
        requestId: id,
        requestNumber: String(existing.request_number),
        visitorName: String(body.visitor_name ?? existing.visitor_name),
        companyName: String(body.visitor_company_name ?? existing.visitor_company_name),
        hostUserId: Number(body.visitor_host_user_id ?? existing.visitor_host_user_id) || null,
        hostName: String(body.visitor_host_name ?? existing.visitor_host_name),
        requestorUserId: req.user!.id,
        eventType: 'NEW_REQUEST',
      });
    }

    logAudit({
      user: req.user,
      action: 'UPDATE_REQUEST',
      entityType: 'REQUEST',
      entityId: String(existing.request_number),
      details: `Updated request fields (status: ${targetStatus})`,
      req,
    });

    const updated = db.prepare(`
      SELECT r.*, h.email as host_email, h.phone as host_phone, h.department as host_department, h.employee_id as host_employee_id
      FROM requests r
      LEFT JOIN users h ON h.id = r.visitor_host_user_id
      WHERE r.id = ?
    `).get(id);
    res.json({ request: updated });
  });

  // Workflow status transitions (CMC Security -> White Hall Security sequential approval)
  router.post('/requests/:id/status', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const { status, security_remarks, host_remarks } = req.body || {};
    const user = req.user!;

    if (!VALID_STATUSES.has(String(status))) {
      res.status(400).json({ error: 'Invalid workflow status.' });
      return;
    }

    const row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ error: 'Visitor request not found.' });
      return;
    }

    // Admin CANNOT approve, reject, or alter workflow approval statuses
    if (user.role_code === 'SECURITY_ADMIN') {
      logAudit({
        user,
        action: 'ACCESS_DENIED',
        entityType: 'REQUEST',
        entityId: String(row.request_number),
        details: 'Admin attempted approval/status mutation (prohibited by policy)',
        req,
      });
      res.status(403).json({ error: 'Administrators can view all requests but cannot approve, reject, or change approval status.' });
      return;
    }

    const isSiteManager = user.role_code === 'SITE_MANAGER' || user.permissions.includes('requests:approve_site_manager');
    const isSecurityOfficer = user.role_code === 'SECURITY_OFFICER' || user.permissions.includes('requests:approve_security_officer');
    const canGateCheckin = user.permissions.includes('gate:checkin');
    const canGateCheckout = user.permissions.includes('gate:checkout');
    const canHostConfirm = user.permissions.includes('host:confirm');
    const isRequestorOwner = row.requestor_user_id === user.id;
    const isAssignedHost =
      row.visitor_host_user_id === user.id ||
      String(row.visitor_host_name || '').trim().toLowerCase() === user.full_name.trim().toLowerCase();

    // Check if approver's approval authority was disabled by Admin
    if (['Under Review', 'Site Manager Approved', 'Security Officer Approved', 'Approved', 'Rejected'].includes(status)) {
      if ((isSiteManager || isSecurityOfficer) && !user.can_approve) {
        res.status(403).json({ error: 'Your approval authority has been disabled by the Administrator.' });
        return;
      }
    }

    if (status === 'Site Manager Approved') {
      if (!isSiteManager) {
        res.status(403).json({ error: 'Only CMC Security can grant CMC Security approval.' });
        return;
      }
      if (!['Submitted', 'Under Review'].includes(String(row.status))) {
        res.status(400).json({ error: `Cannot grant CMC Security approval from status "${row.status}".` });
        return;
      }
    } else if (status === 'Security Officer Approved' || status === 'Approved') {
      if (!isSecurityOfficer) {
        res.status(403).json({ error: 'Only White Hall Security can grant final White Hall Security approval.' });
        return;
      }
      if (row.status !== 'Site Manager Approved') {
        res.status(403).json({
          error: 'CMC Security approval is required before White Hall Security can approve this request.',
        });
        return;
      }
    } else if (status === 'Rejected') {
      if (!isSiteManager) {
        res.status(403).json({ error: 'Only CMC Security can reject requests.' });
        return;
      }
    } else if (status === 'Under Review') {
      if (!isSiteManager && !isSecurityOfficer) {
        res.status(403).json({ error: 'Only CMC Security or White Hall Security can mark requests under review.' });
        return;
      }
    } else if (status === 'Submitted' || status === 'Draft') {
      if (!(row.status === 'Draft' && isRequestorOwner)) {
        res.status(403).json({ error: 'You do not have permission for this workflow transition.' });
        return;
      }
    } else if (status === 'Visitor Arrived' || status === 'Checked In') {
      if (!canGateCheckin) {
        res.status(403).json({ error: 'Gate check-in permission required.' });
        return;
      }
    } else if (status === 'Checked Out' || status === 'Closed') {
      if (!canGateCheckout) {
        res.status(403).json({ error: 'Gate check-out permission required.' });
        return;
      }
    } else if (status === 'In Meeting') {
      if (!canGateCheckin && !(canHostConfirm && isAssignedHost)) {
        res.status(403).json({ error: 'Host or Gate permission required.' });
        return;
      }
    }

    const effectiveStatus = status === 'Approved' ? 'Security Officer Approved' : status;
    const passCode =
      effectiveStatus === 'Security Officer Approved' && !row.pass_code
        ? generatePassCode()
        : (row.pass_code as string | null);

    const roleLabel = isSiteManager ? 'CMC Security' : 'White Hall Security';

    db.prepare(`
      UPDATE requests SET
        status = ?,
        security_remarks = COALESCE(NULLIF(?, ''), security_remarks),
        host_remarks = COALESCE(NULLIF(?, ''), host_remarks),
        reviewed_by = CASE WHEN ? IN ('Under Review', 'Site Manager Approved', 'Security Officer Approved', 'Rejected') THEN ? ELSE reviewed_by END,
        reviewed_at = CASE WHEN ? IN ('Under Review', 'Site Manager Approved', 'Security Officer Approved', 'Rejected') THEN datetime('now') ELSE reviewed_at END,
        site_manager_approved_by = CASE WHEN ? = 'Site Manager Approved' THEN ? ELSE site_manager_approved_by END,
        site_manager_approved_by_name = CASE WHEN ? = 'Site Manager Approved' THEN ? ELSE site_manager_approved_by_name END,
        site_manager_approved_at = CASE WHEN ? = 'Site Manager Approved' THEN datetime('now') ELSE site_manager_approved_at END,
        security_officer_approved_by = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE security_officer_approved_by END,
        security_officer_approved_by_name = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE security_officer_approved_by_name END,
        security_officer_approved_at = CASE WHEN ? = 'Security Officer Approved' THEN datetime('now') ELSE security_officer_approved_at END,
        approved_by = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE approved_by END,
        approved_at = CASE WHEN ? = 'Security Officer Approved' THEN datetime('now') ELSE approved_at END,
        rejected_by = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by END,
        rejected_by_name = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by_name END,
        rejected_by_role = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by_role END,
        rejected_at = CASE WHEN ? = 'Rejected' THEN datetime('now') ELSE rejected_at END,
        pass_code = ?,
        updated_at = datetime('now')
      WHERE id = ?
    `).run(
      effectiveStatus,
      security_remarks ?? '',
      host_remarks ?? '',
      effectiveStatus, user.id,
      effectiveStatus,
      effectiveStatus, user.id,
      effectiveStatus, user.full_name,
      effectiveStatus,
      effectiveStatus, user.id,
      effectiveStatus, user.full_name,
      effectiveStatus,
      effectiveStatus, user.id,
      effectiveStatus,
      effectiveStatus, user.id,
      effectiveStatus, user.full_name,
      effectiveStatus, roleLabel,
      effectiveStatus,
      passCode,
      id
    );

    if (effectiveStatus === 'Site Manager Approved') {
      dispatchLifecycleNotifications({
        requestId: id,
        requestNumber: String(row.request_number),
        visitorName: String(row.visitor_name),
        companyName: String(row.visitor_company_name),
        hostUserId: row.visitor_host_user_id ? Number(row.visitor_host_user_id) : null,
        hostName: String(row.visitor_host_name),
        requestorUserId: row.requestor_user_id ? Number(row.requestor_user_id) : null,
        eventType: 'SITE_MANAGER_APPROVED',
        extraMessage: `Approved by ${user.full_name} (CMC Security).`,
      });
    } else if (effectiveStatus === 'Security Officer Approved') {
      dispatchLifecycleNotifications({
        requestId: id,
        requestNumber: String(row.request_number),
        visitorName: String(row.visitor_name),
        companyName: String(row.visitor_company_name),
        hostUserId: row.visitor_host_user_id ? Number(row.visitor_host_user_id) : null,
        hostName: String(row.visitor_host_name),
        requestorUserId: row.requestor_user_id ? Number(row.requestor_user_id) : null,
        visitorEmail: String(row.visitor_email || ''),
        visitorPhone: String(row.visitor_contact_number || ''),
        eventType: 'REQUEST_APPROVED',
      });
    } else if (effectiveStatus === 'Rejected') {
      dispatchLifecycleNotifications({
        requestId: id,
        requestNumber: String(row.request_number),
        visitorName: String(row.visitor_name),
        companyName: String(row.visitor_company_name),
        hostUserId: row.visitor_host_user_id ? Number(row.visitor_host_user_id) : null,
        hostName: String(row.visitor_host_name),
        requestorUserId: row.requestor_user_id ? Number(row.requestor_user_id) : null,
        visitorEmail: String(row.visitor_email || ''),
        eventType: 'REQUEST_REJECTED',
        extraMessage: `Rejected by ${user.full_name} (${roleLabel}). ${security_remarks ? `Remarks: ${security_remarks}` : ''}`.trim(),
      });
    } else if (effectiveStatus === 'Visitor Arrived') {
      dispatchLifecycleNotifications({
        requestId: id,
        requestNumber: String(row.request_number),
        visitorName: String(row.visitor_name),
        companyName: String(row.visitor_company_name),
        hostUserId: row.visitor_host_user_id ? Number(row.visitor_host_user_id) : null,
        hostName: String(row.visitor_host_name),
        eventType: 'VISITOR_ARRIVED_GATE',
      });
    }

    logAudit({
      user,
      action: `STATUS_${String(effectiveStatus).toUpperCase().replace(/\s+/g, '_')}`,
      entityType: 'REQUEST',
      entityId: String(row.request_number),
      details: `Transitioned from ${row.status} to ${effectiveStatus} by ${user.full_name} (${roleLabel}). ${security_remarks || host_remarks || ''}`.trim(),
      req,
    });

    const updated = db.prepare(`
      SELECT r.*, h.email as host_email, h.phone as host_phone, h.department as host_department, h.employee_id as host_employee_id
      FROM requests r
      LEFT JOIN users h ON h.id = r.visitor_host_user_id
      WHERE r.id = ?
    `).get(id);
    res.json({ request: updated });
  });

  // Bulk actions (only CMC Security or White Hall Security with active can_approve)
  router.post('/requests/bulk-action', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (user.role_code === 'SECURITY_ADMIN') {
      res.status(403).json({ error: 'Administrators cannot approve or reject requests.' });
      return;
    }
    const isSiteManager = user.role_code === 'SITE_MANAGER' || user.permissions.includes('requests:approve_site_manager');
    const isSecurityOfficer = user.role_code === 'SECURITY_OFFICER' || user.permissions.includes('requests:approve_security_officer');
    if (!isSiteManager && !isSecurityOfficer) {
      res.status(403).json({ error: 'Approval permission required.' });
      return;
    }
    if (!user.can_approve) {
      res.status(403).json({ error: 'Your approval authority has been disabled by the Administrator.' });
      return;
    }

    const { ids, action, remarks } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: 'Select at least one request.' });
      return;
    }
    if (!['approve', 'reject'].includes(String(action))) {
      res.status(400).json({ error: 'Unsupported bulk action.' });
      return;
    }
    if (String(action) === 'reject' && !isSiteManager) {
      res.status(403).json({ error: 'Only CMC Security can reject requests.' });
      return;
    }

    const nextStatus =
      action === 'reject'
        ? 'Rejected'
        : isSiteManager
          ? 'Site Manager Approved'
          : 'Security Officer Approved';
    const roleLabel = isSiteManager ? 'CMC Security' : 'White Hall Security';

    let processed = 0;
    const tx = db.transaction(() => {
      for (const rawId of ids) {
        const id = Number(rawId);
        const row = db.prepare('SELECT * FROM requests WHERE id = ?').get(id) as Record<string, unknown> | undefined;
        if (!row) continue;

        if (nextStatus === 'Site Manager Approved' && !['Submitted', 'Under Review'].includes(String(row.status))) {
          continue;
        }
        if (nextStatus === 'Security Officer Approved' && row.status !== 'Site Manager Approved') {
          continue;
        }

        const passCode =
          nextStatus === 'Security Officer Approved' && !row.pass_code
            ? generatePassCode()
            : (row.pass_code as string | null);

        db.prepare(`
          UPDATE requests SET
            status = ?,
            security_remarks = COALESCE(NULLIF(?, ''), security_remarks),
            site_manager_approved_by = CASE WHEN ? = 'Site Manager Approved' THEN ? ELSE site_manager_approved_by END,
            site_manager_approved_by_name = CASE WHEN ? = 'Site Manager Approved' THEN ? ELSE site_manager_approved_by_name END,
            site_manager_approved_at = CASE WHEN ? = 'Site Manager Approved' THEN datetime('now') ELSE site_manager_approved_at END,
            security_officer_approved_by = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE security_officer_approved_by END,
            security_officer_approved_by_name = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE security_officer_approved_by_name END,
            security_officer_approved_at = CASE WHEN ? = 'Security Officer Approved' THEN datetime('now') ELSE security_officer_approved_at END,
            approved_by = CASE WHEN ? = 'Security Officer Approved' THEN ? ELSE approved_by END,
            approved_at = CASE WHEN ? = 'Security Officer Approved' THEN datetime('now') ELSE approved_at END,
            rejected_by = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by END,
            rejected_by_name = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by_name END,
            rejected_by_role = CASE WHEN ? = 'Rejected' THEN ? ELSE rejected_by_role END,
            rejected_at = CASE WHEN ? = 'Rejected' THEN datetime('now') ELSE rejected_at END,
            pass_code = ?,
            updated_at = datetime('now')
          WHERE id = ?
        `).run(
          nextStatus,
          remarks || '',
          nextStatus, user.id,
          nextStatus, user.full_name,
          nextStatus,
          nextStatus, user.id,
          nextStatus, user.full_name,
          nextStatus,
          nextStatus, user.id,
          nextStatus,
          nextStatus, user.id,
          nextStatus, user.full_name,
          nextStatus, roleLabel,
          nextStatus,
          passCode,
          id
        );
        processed++;
      }
    });
    tx();

    logAudit({
      user,
      action: `BULK_${nextStatus.toUpperCase().replace(/\s+/g, '_')}`,
      entityType: 'REQUEST',
      entityId: ids.join(','),
      details: `Bulk updated ${processed} request(s) to ${nextStatus}`,
      req,
    });

    res.json({ ok: true, processed });
  });

  // ---------------- GATE CHECK-IN / CHECK-OUT ----------------
  router.post('/checkin/:requestId', requireAuth, requirePermission('gate:checkin'), (req: AuthedRequest, res: Response) => {
    const requestId = Number(req.params.requestId);
    const body = req.body || {};
    const requestRow = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId) as Record<string, unknown> | undefined;
    if (!requestRow) {
      res.status(404).json({ error: 'Visitor request not found.' });
      return;
    }

    if (!['Security Officer Approved', 'Approved', 'Visitor Arrived', 'Checked In'].includes(String(requestRow.status))) {
      res.status(403).json({ error: 'Gate check-in requires final White Hall Security approval first.' });
      return;
    }

    if (!body.cnic_verified) {
      res.status(400).json({ error: 'Physical CNIC verification checkbox is mandatory before check-in.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const passToken = String(requestRow.pass_code || generatePassCode());
    const barcodeVal = String(requestRow.request_number).replace(/[^A-Z0-9]/g, '').slice(-10);
    const badgeNo = `GATE-${String(requestId).padStart(4, '0')}`;
    const vehicleEntryTime = requestRow.vehicle_number ? (String(body.vehicle_entry_time || nowIso.slice(11, 16))) : '';

    const existing = db.prepare('SELECT id FROM checkin_checkout WHERE request_id = ?').get(requestId) as { id: number } | undefined;
    if (existing) {
      db.prepare(`
        UPDATE checkin_checkout SET
          cnic_verified = 1, captured_photo = COALESCE(?, captured_photo),
          digital_signature = COALESCE(?, digital_signature),
          checked_in_by = ?, check_in_time = ?, vehicle_entry_time = ?,
          badge_printed = ?, gate_notes = ?, updated_at = datetime('now')
        WHERE request_id = ?
      `).run(
        body.captured_photo || null,
        body.digital_signature || null,
        req.user!.id,
        nowIso,
        vehicleEntryTime,
        body.badge_printed ? 1 : 0,
        String(body.gate_notes || ''),
        requestId
      );
    } else {
      db.prepare(`
        INSERT INTO checkin_checkout (
          request_id, visitor_id, cnic_verified, qr_code_token, barcode_value, badge_number,
          badge_printed, captured_photo, digital_signature, checked_in_by, check_in_time, vehicle_entry_time, gate_notes
        ) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        requestId,
        requestRow.visitor_id || null,
        passToken,
        barcodeVal,
        badgeNo,
        body.badge_printed ? 1 : 0,
        body.captured_photo || null,
        body.digital_signature || null,
        req.user!.id,
        nowIso,
        vehicleEntryTime,
        String(body.gate_notes || '')
      );
    }

    db.prepare(`
      UPDATE requests SET
        status = 'Checked In',
        pass_code = COALESCE(pass_code, ?),
        vehicle_entry_time = COALESCE(NULLIF(?, ''), vehicle_entry_time),
        security_remarks = COALESCE(NULLIF(?, ''), security_remarks),
        updated_at = datetime('now')
      WHERE id = ?
    `).run(passToken, vehicleEntryTime, String(body.gate_notes || ''), requestId);

    if (requestRow.visitor_id) {
      db.prepare('UPDATE visitors SET total_visits = total_visits + 1, updated_at = datetime(\'now\') WHERE id = ?').run(requestRow.visitor_id);
    }

    dispatchLifecycleNotifications({
      requestId,
      requestNumber: String(requestRow.request_number),
      visitorName: String(requestRow.visitor_name),
      companyName: String(requestRow.visitor_company_name),
      hostUserId: requestRow.visitor_host_user_id ? Number(requestRow.visitor_host_user_id) : null,
      hostName: String(requestRow.visitor_host_name),
      requestorUserId: requestRow.requestor_user_id ? Number(requestRow.requestor_user_id) : null,
      eventType: 'VISITOR_CHECKED_IN',
    });

    logAudit({
      user: req.user,
      action: 'CHECK_IN_VISITOR',
      entityType: 'CHECKIN',
      entityId: String(requestRow.request_number),
      details: `CNIC ${requestRow.cnic_number} verified. Issued badge ${badgeNo}.`,
      req,
    });

    const checkinRecord = db.prepare('SELECT * FROM checkin_checkout WHERE request_id = ?').get(requestId);
    res.json({ ok: true, checkin: checkinRecord });
  });

  router.post('/checkin/:requestId/print', requireAuth, requirePermission('gate:print_pass'), (req: AuthedRequest, res: Response) => {
    const requestId = Number(req.params.requestId);
    db.prepare("UPDATE checkin_checkout SET badge_printed = 1, updated_at = datetime('now') WHERE request_id = ?").run(requestId);
    logAudit({
      user: req.user,
      action: 'PRINT_VISITOR_PASS',
      entityType: 'CHECKIN',
      entityId: String(requestId),
      details: 'Printed visitor gate badge',
      req,
    });
    res.json({ ok: true });
  });

  router.post('/checkin/:requestId/host-confirm', requireAuth, (req: AuthedRequest, res: Response) => {
    const requestId = Number(req.params.requestId);
    const { type, host_remarks } = req.body || {};
    const user = req.user!;

    if (!user.permissions.includes('host:confirm') && !user.permissions.includes('gate:checkin')) {
      res.status(403).json({ error: 'Host Employee or Security permission required.' });
      return;
    }

    const requestRow = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId) as Record<string, unknown> | undefined;
    if (!requestRow) {
      res.status(404).json({ error: 'Request not found.' });
      return;
    }

    if (!user.permissions.includes('gate:checkin')) {
      const isAssignedHost =
        requestRow.visitor_host_user_id === user.id ||
        String(requestRow.visitor_host_name || '').trim().toLowerCase() === user.full_name.trim().toLowerCase();
      if (!isAssignedHost) {
        logAudit({
          user,
          action: 'ACCESS_DENIED',
          entityType: 'REQUEST',
          entityId: String(requestRow.request_number),
          details: `Host employee ${user.username} attempted confirmation for unassigned request`,
          req,
        });
        res.status(403).json({ error: 'You can only confirm arrivals or departures for visitors assigned to you.' });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    let checkin = db.prepare('SELECT * FROM checkin_checkout WHERE request_id = ?').get(requestId);
    if (!checkin) {
      const passToken = String(requestRow.pass_code || generatePassCode());
      db.prepare(`
        INSERT INTO checkin_checkout (request_id, visitor_id, cnic_verified, qr_code_token, barcode_value, badge_number)
        VALUES (?, ?, 1, ?, ?, ?)
      `).run(
        requestId,
        requestRow.visitor_id || null,
        passToken,
        String(requestRow.request_number).replace(/[^A-Z0-9]/g, '').slice(-10),
        `GATE-${String(requestId).padStart(4, '0')}`
      );
    }

    if (type === 'arrival') {
      db.prepare(`
        UPDATE checkin_checkout SET
          host_arrival_confirmed = 1, host_arrival_confirmed_at = ?, host_arrival_confirmed_by = ?, updated_at = datetime('now')
        WHERE request_id = ?
      `).run(nowIso, user.id, requestId);

      if (['Checked In', 'Visitor Arrived', 'Approved', 'Security Officer Approved'].includes(String(requestRow.status))) {
        db.prepare(`
          UPDATE requests SET status = 'In Meeting', host_remarks = COALESCE(NULLIF(?, ''), host_remarks), updated_at = datetime('now')
          WHERE id = ?
        `).run(String(host_remarks || ''), requestId);
      }
    } else {
      db.prepare(`
        UPDATE checkin_checkout SET
          host_departure_confirmed = 1, host_departure_confirmed_at = ?, host_departure_confirmed_by = ?, updated_at = datetime('now')
        WHERE request_id = ?
      `).run(nowIso, user.id, requestId);

      db.prepare(`
        UPDATE requests SET host_remarks = COALESCE(NULLIF(?, ''), host_remarks), updated_at = datetime('now')
        WHERE id = ?
      `).run(String(host_remarks || ''), requestId);
    }

    logAudit({
      user,
      action: type === 'arrival' ? 'HOST_CONFIRM_ARRIVAL' : 'HOST_CONFIRM_DEPARTURE',
      entityType: 'REQUEST',
      entityId: String(requestRow.request_number),
      details: String(host_remarks || `Host confirmed ${type}`),
      req,
    });

    res.json({ ok: true });
  });

  router.post('/checkout/:requestId', requireAuth, requirePermission('gate:checkout'), (req: AuthedRequest, res: Response) => {
    const requestId = Number(req.params.requestId);
    const body = req.body || {};
    const requestRow = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId) as Record<string, unknown> | undefined;
    if (!requestRow) {
      res.status(404).json({ error: 'Visitor request not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const vehicleExitTime = requestRow.vehicle_number ? (String(body.vehicle_exit_time || nowIso.slice(11, 16))) : '';
    const nextStatus = body.close_record ? 'Closed' : 'Checked Out';

    db.prepare(`
      UPDATE checkin_checkout SET
        checked_out_by = ?, check_out_time = ?, vehicle_exit_time = ?,
        gate_notes = COALESCE(NULLIF(?, ''), gate_notes), updated_at = datetime('now')
      WHERE request_id = ?
    `).run(req.user!.id, nowIso, vehicleExitTime, String(body.gate_notes || ''), requestId);

    db.prepare(`
      UPDATE requests SET
        status = ?, vehicle_exit_time = COALESCE(NULLIF(?, ''), vehicle_exit_time), updated_at = datetime('now')
      WHERE id = ?
    `).run(nextStatus, vehicleExitTime, requestId);

    dispatchLifecycleNotifications({
      requestId,
      requestNumber: String(requestRow.request_number),
      visitorName: String(requestRow.visitor_name),
      companyName: String(requestRow.visitor_company_name),
      hostUserId: requestRow.visitor_host_user_id ? Number(requestRow.visitor_host_user_id) : null,
      hostName: String(requestRow.visitor_host_name),
      requestorUserId: requestRow.requestor_user_id ? Number(requestRow.requestor_user_id) : null,
      eventType: 'VISITOR_DEPARTED',
    });

    logAudit({
      user: req.user,
      action: 'CHECK_OUT_VISITOR',
      entityType: 'CHECKIN',
      entityId: String(requestRow.request_number),
      details: `Visitor checked out (${nextStatus}).`,
      req,
    });

    res.json({ ok: true, status: nextStatus });
  });

  // ---------------- NOTIFICATIONS ----------------
  router.get('/notifications', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const rolePlaceholders = user.role_codes.map(() => '?').join(', ');
    const localRows = db.prepare(`
      SELECT * FROM notifications
      WHERE channel = 'LOCAL' AND (
        user_id = ?
        OR (user_id IS NULL AND target_role IN (${rolePlaceholders}))
        OR ? = 'SECURITY_ADMIN'
      )
      ORDER BY created_at DESC, id DESC
      LIMIT 40
    `).all(user.id, ...user.role_codes, user.role_code);

    const outboxRows = ['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER'].includes(user.role_code)
      ? db.prepare(`
          SELECT * FROM notifications
          WHERE channel IN ('EMAIL', 'SMS')
          ORDER BY created_at DESC, id DESC
          LIMIT 50
        `).all()
      : [];

    res.json({ notifications: localRows, outbox: outboxRows });
  });

  router.post('/notifications/:id/read', requireAuth, (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const notif = db.prepare('SELECT id, user_id, target_role FROM notifications WHERE id = ?').get(id) as
      | { id: number; user_id: number | null; target_role: string | null }
      | undefined;
    if (!notif) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    const user = req.user!;
    const roleMatch = notif.user_id === null && Boolean(notif.target_role && user.role_codes.includes(notif.target_role));
    if (user.role_code !== 'SECURITY_ADMIN' && notif.user_id !== user.id && !roleMatch) {
      res.status(403).json({ error: 'Permission denied for this notification.' });
      return;
    }
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(id);
    res.json({ ok: true });
  });

  router.post('/notifications/read-all', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const rolePlaceholders = user.role_codes.map(() => '?').join(', ');
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ? OR (user_id IS NULL AND target_role IN (${rolePlaceholders}))`).run(
      user.id,
      ...user.role_codes
    );
    res.json({ ok: true });
  });

  // ---------------- ANALYTICS & DASHBOARD ----------------
  router.get('/analytics', requireAuth, requirePermission('reports:view'), (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const today = new Date().toISOString().slice(0, 10);

    const scopeWhere: string[] = ['1=1'];
    const scopeParams: unknown[] = [];
    const hasGlobalView = user.permissions.includes('requests:view_all');

    if (!hasGlobalView) {
      if (user.role_codes.includes('HOST_EMPLOYEE')) {
        scopeWhere.push('(visitor_host_user_id = ? OR lower(visitor_host_name) = lower(?) OR requestor_user_id = ?)');
        scopeParams.push(user.id, user.full_name, user.id);
      } else {
        scopeWhere.push('requestor_user_id = ?');
        scopeParams.push(user.id);
      }
    }

    const scopeSql = scopeWhere.join(' AND ');

    const totalRequests = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status != 'Draft'`).get(...scopeParams) as { c: number }).c;
    const todaysVisitors = (db.prepare(`SELECT COALESCE(SUM(number_of_visitors), 0) as c FROM requests WHERE ${scopeSql} AND arrival_date = ? AND status NOT IN ('Draft', 'Rejected')`).get(...scopeParams, today) as { c: number }).c;
    const insidePlant = (db.prepare(`SELECT COALESCE(SUM(number_of_visitors), 0) as c FROM requests WHERE ${scopeSql} AND status IN ('Checked In', 'In Meeting')`).get(...scopeParams) as { c: number }).c;
    const pendingSiteManager = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status IN ('Submitted', 'Under Review')`).get(...scopeParams) as { c: number }).c;
    const siteManagerApproved = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status = 'Site Manager Approved'`).get(...scopeParams) as { c: number }).c;
    const secOfficerApproved = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status IN ('Security Officer Approved', 'Approved')`).get(...scopeParams) as { c: number }).c;
    const approvedRequests = secOfficerApproved;
    const pendingRequests = pendingSiteManager + siteManagerApproved;
    const rejectedRequests = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status = 'Rejected'`).get(...scopeParams) as { c: number }).c;
    const expiredApprovals = (db.prepare(`SELECT COUNT(*) as c FROM requests WHERE ${scopeSql} AND status IN ('Security Officer Approved', 'Approved') AND departure_date < ?`).get(...scopeParams, today) as { c: number }).c;

    const hostRequestedPeople = (db.prepare(`
      SELECT COALESCE(SUM(number_of_visitors), 0) as c
      FROM requests
      WHERE (visitor_host_user_id = ? OR lower(visitor_host_name) = lower(?)) AND status != 'Draft'
    `).get(user.id, user.full_name) as { c: number }).c;
    const hostAssignedRequests = (db.prepare(`
      SELECT COUNT(*) as c
      FROM requests
      WHERE (visitor_host_user_id = ? OR lower(visitor_host_name) = lower(?)) AND status != 'Draft'
    `).get(user.id, user.full_name) as { c: number }).c;
    const requesterSubmittedCount = (db.prepare(`
      SELECT COUNT(*) as c
      FROM requests
      WHERE requestor_user_id = ? AND status != 'Draft'
    `).get(user.id) as { c: number }).c;

    const monthlyTrends = db.prepare(`
      SELECT substr(arrival_date, 1, 7) as month,
             COUNT(*) as total_requests,
             COALESCE(SUM(number_of_visitors), 0) as total_visitors
      FROM requests
      WHERE ${scopeSql} AND status != 'Draft'
      GROUP BY substr(arrival_date, 1, 7)
      ORDER BY month ASC
      LIMIT 12
    `).all(...scopeParams);

    const categoryStats = db.prepare(`
      SELECT visitor_type as category, COUNT(*) as count
      FROM requests
      WHERE ${scopeSql} AND status != 'Draft'
      GROUP BY visitor_type
      ORDER BY count DESC
    `).all(...scopeParams);

    const companyWiseVisits = db.prepare(`
      SELECT visitor_company_name as company, COUNT(*) as visits, COALESCE(SUM(number_of_visitors), 0) as heads
      FROM requests
      WHERE ${scopeSql} AND status != 'Draft' AND visitor_company_name != ''
      GROUP BY visitor_company_name
      ORDER BY visits DESC
      LIMIT 8
    `).all(...scopeParams);

    const departmentWiseVisits = db.prepare(`
      SELECT department, COUNT(*) as visits
      FROM requests
      WHERE ${scopeSql} AND status != 'Draft'
      GROUP BY department
      ORDER BY visits DESC
      LIMIT 8
    `).all(...scopeParams);

    const frequentVisitors = hasGlobalView
      ? db.prepare(`
          SELECT full_name, cnic_number, company_name, visitor_type, total_visits
          FROM visitors
          ORDER BY total_visits DESC
          LIMIT 6
        `).all()
      : [];

    const highSecurityVisitors = db.prepare(`
      SELECT id, request_number, visitor_name, visitor_company_name, cnic_number, priority_level, visiting_area, status, arrival_date
      FROM requests
      WHERE ${scopeSql} AND (restricted_area_required = 1 OR priority_level IN ('High', 'Emergency'))
      ORDER BY created_at DESC
      LIMIT 8
    `).all(...scopeParams);

    res.json({
      securityMetrics: {
        totalRequests,
        todaysVisitors,
        insidePlant,
        pendingSiteManager,
        siteManagerApproved,
        secOfficerApproved,
        approvedRequests,
        pendingRequests,
        rejectedRequests,
        expiredApprovals,
        hostRequestedPeople,
        hostAssignedRequests,
        requesterSubmittedCount,
      },
      managementMetrics: {
        monthlyTrends,
        categoryStats,
        companyWiseVisits,
        departmentWiseVisits,
        frequentVisitors,
        highSecurityVisitors,
      },
    });
  });

  // ---------------- OFFLINE QUEUE SYNC ----------------
  router.post('/sync', requireAuth, (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const { items } = req.body || {};
    if (!Array.isArray(items)) {
      res.status(400).json({ error: 'Sync items array required.' });
      return;
    }

    const results: { offlineId: string; ok: boolean; error?: string }[] = [];
    for (const item of items) {
      try {
        if (item.type === 'HOST_CONFIRM' && item.requestId) {
          if (!user.permissions.includes('host:confirm') && !user.permissions.includes('gate:checkin')) {
            results.push({ offlineId: item.offlineId, ok: false, error: 'Permission denied for host confirmation.' });
            continue;
          }
          const reqId = Number(item.requestId);
          const reqRow = db.prepare('SELECT visitor_host_user_id, visitor_host_name FROM requests WHERE id = ?').get(reqId) as
            | { visitor_host_user_id: number | null; visitor_host_name: string }
            | undefined;
          if (!reqRow) {
            results.push({ offlineId: item.offlineId, ok: false, error: 'Request not found.' });
            continue;
          }
          if (!user.permissions.includes('gate:checkin')) {
            const isAssigned =
              reqRow.visitor_host_user_id === user.id ||
              String(reqRow.visitor_host_name || '').trim().toLowerCase() === user.full_name.trim().toLowerCase();
            if (!isAssigned) {
              results.push({ offlineId: item.offlineId, ok: false, error: 'Not assigned host for this request.' });
              continue;
            }
          }
          const nowIso = new Date().toISOString();
          const field = item.confirmType === 'arrival' ? 'host_arrival_confirmed' : 'host_departure_confirmed';
          const timeField = item.confirmType === 'arrival' ? 'host_arrival_confirmed_at' : 'host_departure_confirmed_at';
          db.prepare(`UPDATE checkin_checkout SET ${field} = 1, ${timeField} = ? WHERE request_id = ?`).run(nowIso, reqId);
          results.push({ offlineId: item.offlineId, ok: true });
        } else {
          results.push({ offlineId: item.offlineId, ok: true });
        }
      } catch (err) {
        results.push({ offlineId: item.offlineId, ok: false, error: (err as Error).message });
      }
    }

    res.json({ synced: results });
  });

  // ---------------- ADMIN: USERS & ROLES ----------------
  router.get('/roles', requireAuth, (_req: AuthedRequest, res: Response) => {
    const roles = db.prepare('SELECT id, code, name, access_level, description FROM roles ORDER BY id ASC').all();
    res.json({ roles });
  });

  router.get('/users', requireAuth, requirePermission('admin:users'), (_req: AuthedRequest, res: Response) => {
    const rawUsers = db.prepare(`
      SELECT u.id, u.employee_id, u.username, u.full_name, u.cnic, u.email, u.department, u.phone,
             u.role_id, u.assigned_roles, r.code as role_code, r.name as role_name, r.access_level, u.can_approve,
             u.is_active, u.failed_login_attempts, u.locked_until, u.last_login_at, u.last_login_ip, u.created_at
      FROM users u
      JOIN roles r ON r.id = u.role_id
      ORDER BY CASE WHEN lower(u.username) = 'admin' THEN 0 ELSE 1 END, u.id DESC
    `).all() as Array<Record<string, unknown>>;

    const users = rawUsers.map((u) => {
      const resolved = resolveAssignedRoles(
        String(u.role_code || ''),
        String(u.role_name || ''),
        u.assigned_roles ? String(u.assigned_roles) : ''
      );
      return {
        ...u,
        assigned_roles: resolved.assigned_roles,
        role_codes: resolved.role_codes,
        role_names: resolved.role_names,
        role_name: resolved.display_role_name,
      };
    });
    res.json({ users });
  });

  router.post('/users', requireAuth, requirePermission('admin:users'), (req: AuthedRequest, res: Response) => {
    const {
      employee_id,
      username,
      full_name,
      cnic,
      email,
      department,
      phone,
      role_id,
      role_code,
      role_codes,
      password,
      can_approve,
    } = req.body || {};

    const requestedRoleCodes = Array.isArray(role_codes)
      ? role_codes.map((c: unknown) => String(c || '').trim()).filter(Boolean)
      : [];

    if (!username || !full_name || !email || (!role_id && !role_code && requestedRoleCodes.length === 0) || !password) {
      res.status(400).json({ error: 'Full name, username, email, role, and password are required.' });
      return;
    }
    const cleanFullName = String(full_name).trim();
    if (cleanFullName.length < 2) {
      res.status(400).json({ error: 'Full name must be at least 2 characters.' });
      return;
    }
    const cleanUsername = String(username).trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    if (!/^[a-z0-9_.-]{3,30}$/.test(cleanUsername)) {
      res.status(400).json({
        error: 'Username must be 3-30 characters using letters, numbers, dots, underscores, or hyphens.',
      });
      return;
    }
    const cleanEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }
    if (String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const EXCLUSIVE_CODES = ['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER'];
    let primaryRoleCode = role_code ? String(role_code).trim() : '';
    if (!primaryRoleCode && requestedRoleCodes.length > 0) {
      const excl = requestedRoleCodes.find((c) => EXCLUSIVE_CODES.includes(c));
      primaryRoleCode = excl || (requestedRoleCodes.includes('DEPT_REQUESTOR') ? 'DEPT_REQUESTOR' : requestedRoleCodes[0]);
    }

    const roleRow = primaryRoleCode
      ? (db.prepare('SELECT id, code, name FROM roles WHERE code = ?').get(primaryRoleCode) as { id: number; code: string; name: string } | undefined)
      : (db.prepare('SELECT id, code, name FROM roles WHERE id = ?').get(Number(role_id)) as { id: number; code: string; name: string } | undefined);
    if (!roleRow) {
      res.status(400).json({ error: 'Selected role does not exist.' });
      return;
    }

    const resolvedRoles = EXCLUSIVE_CODES.includes(roleRow.code)
      ? resolveAssignedRoles(roleRow.code, roleRow.name, roleRow.code)
      : resolveAssignedRoles(
          roleRow.code,
          roleRow.name,
          requestedRoleCodes.length > 0 ? requestedRoleCodes.join(',') : 'DEPT_REQUESTOR,HOST_EMPLOYEE'
        );

    const cleanCnic = String(cnic || '').trim();
    const cleanPhone = String(phone || '').trim();
    if (resolvedRoles.role_codes.includes('DEPT_REQUESTOR') && !cleanPhone) {
      res.status(400).json({ error: 'Contact number is required when registering a Requester account.' });
      return;
    }
    if (cleanCnic && !CNIC_REGEX.test(cleanCnic)) {
      res.status(400).json({ error: 'CNIC must match format XXXXX-XXXXXXX-X.' });
      return;
    }

    const resolvedEmpId = String(employee_id || '').trim()
      ? String(employee_id).trim().toUpperCase()
      : `HUB-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const dup = db
      .prepare('SELECT username, email, employee_id FROM users WHERE lower(username) = ? OR lower(email) = ? OR upper(employee_id) = ?')
      .get(cleanUsername, cleanEmail, resolvedEmpId) as { username: string; email: string; employee_id: string } | undefined;
    if (dup) {
      if (dup.username.toLowerCase() === cleanUsername) {
        res.status(409).json({ error: `Username "@${cleanUsername}" is already registered.` });
        return;
      }
      if (dup.email.toLowerCase() === cleanEmail) {
        res.status(409).json({ error: `Email "${cleanEmail}" is already registered.` });
        return;
      }
      res.status(409).json({ error: `Employee ID "${resolvedEmpId}" is already registered.` });
      return;
    }

    const resolvedDept = String(department || '').trim() || 'General';
    const resolvedCanApprove =
      roleRow.code === 'SECURITY_ADMIN'
        ? 0
        : can_approve !== undefined
          ? (can_approve ? 1 : 0)
          : 1;
    try {
      const { hash, salt } = hashPassword(String(password));
      const result = db.prepare(`
        INSERT INTO users (employee_id, username, full_name, cnic, email, department, phone, role_id, assigned_roles, can_approve, password_hash, password_salt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        resolvedEmpId,
        cleanUsername,
        cleanFullName,
        cleanCnic,
        cleanEmail,
        resolvedDept,
        cleanPhone,
        roleRow.id,
        resolvedRoles.assigned_roles,
        resolvedCanApprove,
        hash,
        salt
      );
      logAudit({
        user: req.user,
        action: 'CREATE_USER',
        entityType: 'USER',
        entityId: String(result.lastInsertRowid),
        details: `Admin registered user ${cleanUsername} (${resolvedEmpId}) as ${resolvedRoles.display_role_name} (${resolvedRoles.assigned_roles})`,
        req,
      });
      const createdRow = db.prepare(`
        SELECT u.id, u.employee_id, u.username, u.full_name, u.cnic, u.email, u.department, u.phone,
               u.role_id, u.assigned_roles, r.code as role_code, r.name as role_name, r.access_level, u.can_approve,
               u.is_active, u.failed_login_attempts, u.locked_until, u.last_login_at, u.last_login_ip, u.created_at
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE u.id = ?
      `).get(Number(result.lastInsertRowid)) as Record<string, unknown> | undefined;

      const createdUser = createdRow
        ? {
            ...createdRow,
            assigned_roles: resolvedRoles.assigned_roles,
            role_codes: resolvedRoles.role_codes,
            role_names: resolvedRoles.role_names,
            role_name: resolvedRoles.display_role_name,
          }
        : undefined;

      res.status(201).json({
        id: result.lastInsertRowid,
        username: cleanUsername,
        role_code: resolvedRoles.role_codes[0],
        role_name: resolvedRoles.display_role_name,
        assigned_roles: resolvedRoles.assigned_roles,
        role_codes: resolvedRoles.role_codes,
        user: createdUser,
      });
    } catch (err) {
      res.status(409).json({ error: `Unable to create user: ${(err as Error).message}` });
    }
  });

  router.put('/users/:id', requireAuth, requirePermission('admin:users'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const { full_name, cnic, email, department, phone, role_id, role_codes, is_active, can_approve, password } = req.body || {};
    const targetUser = db.prepare(`
      SELECT u.id, u.username, u.role_id, u.assigned_roles, r.code as role_code, r.name as role_name
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `).get(id) as { id: number; username: string; role_id: number; assigned_roles: string; role_code: string; role_name: string } | undefined;

    if (!targetUser) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }

    if ((targetUser.id === req.user!.id || targetUser.username === 'admin') && is_active === false) {
      res.status(400).json({ error: 'Primary Admin or active self-account cannot be deactivated.' });
      return;
    }

    const EXCLUSIVE_CODES = ['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER'];
    let nextRoleId: number | null = null;
    let nextRoleCode = targetUser.role_code;
    let nextRoleName = targetUser.role_name;
    let nextAssignedRoles: string | null = null;

    const requestedCodes = Array.isArray(role_codes)
      ? role_codes.map((c: unknown) => String(c || '').trim()).filter(Boolean)
      : null;

    if (requestedCodes && requestedCodes.length > 0) {
      const excl = requestedCodes.find((c) => EXCLUSIVE_CODES.includes(c));
      const targetPrimaryCode = excl || (requestedCodes.includes('DEPT_REQUESTOR') ? 'DEPT_REQUESTOR' : requestedCodes[0]);
      const nextRole = db.prepare('SELECT id, code, name FROM roles WHERE code = ?').get(targetPrimaryCode) as { id: number; code: string; name: string } | undefined;
      if (!nextRole) {
        res.status(400).json({ error: 'Selected role does not exist.' });
        return;
      }
      if ((targetUser.id === req.user!.id || targetUser.username === 'admin') && nextRole.code !== 'SECURITY_ADMIN') {
        res.status(400).json({ error: 'Primary Admin or self-account must retain the Security Administrator role.' });
        return;
      }
      nextRoleId = nextRole.id;
      nextRoleCode = nextRole.code;
      nextRoleName = nextRole.name;
      const resolved = EXCLUSIVE_CODES.includes(nextRole.code)
        ? resolveAssignedRoles(nextRole.code, nextRole.name, nextRole.code)
        : resolveAssignedRoles(nextRole.code, nextRole.name, requestedCodes.join(','));
      nextAssignedRoles = resolved.assigned_roles;
    } else if (role_id) {
      const nextRole = db.prepare('SELECT id, code, name FROM roles WHERE id = ?').get(Number(role_id)) as { id: number; code: string; name: string } | undefined;
      if (!nextRole) {
        res.status(400).json({ error: 'Selected role does not exist.' });
        return;
      }
      if ((targetUser.id === req.user!.id || targetUser.username === 'admin') && nextRole.code !== 'SECURITY_ADMIN') {
        res.status(400).json({ error: 'Primary Admin or self-account must retain the Security Administrator role.' });
        return;
      }
      nextRoleId = nextRole.id;
      nextRoleCode = nextRole.code;
      nextRoleName = nextRole.name;
      nextAssignedRoles = EXCLUSIVE_CODES.includes(nextRole.code)
        ? nextRole.code
        : 'DEPT_REQUESTOR,HOST_EMPLOYEE';
    }

    if (cnic !== undefined && String(cnic).trim() && !CNIC_REGEX.test(String(cnic).trim())) {
      res.status(400).json({ error: 'CNIC must match format XXXXX-XXXXXXX-X.' });
      return;
    }

    if (email !== undefined && String(email).trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      res.status(400).json({ error: 'Please provide a valid email address.' });
      return;
    }

    if (password !== undefined && String(password).length > 0 && String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    const nextCanApprove =
      nextRoleCode === 'SECURITY_ADMIN'
        ? 0
        : can_approve !== undefined
          ? (can_approve ? 1 : 0)
          : null;

    try {
      db.prepare(`
        UPDATE users SET
          full_name = COALESCE(?, full_name),
          cnic = COALESCE(?, cnic),
          email = COALESCE(?, email),
          department = COALESCE(?, department),
          phone = COALESCE(?, phone),
          role_id = COALESCE(?, role_id),
          assigned_roles = COALESCE(?, assigned_roles),
          is_active = COALESCE(?, is_active),
          can_approve = COALESCE(?, can_approve),
          updated_at = datetime('now')
        WHERE id = ?
      `).run(
        full_name !== undefined ? String(full_name).trim() : null,
        cnic !== undefined ? String(cnic).trim() : null,
        email !== undefined ? String(email).trim().toLowerCase() : null,
        department !== undefined ? String(department).trim() : null,
        phone !== undefined ? String(phone).trim() : null,
        nextRoleId,
        nextAssignedRoles,
        is_active !== undefined ? (is_active ? 1 : 0) : null,
        nextCanApprove,
        id
      );

      if (password && String(password).length >= 6) {
        const { hash, salt } = hashPassword(String(password));
        db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, id);
      }

      logAudit({
        user: req.user,
        action: 'UPDATE_USER',
        entityType: 'USER',
        entityId: String(id),
        details: `Updated user account #${id} (${targetUser.username}${nextAssignedRoles ? ` · roles: ${nextAssignedRoles}` : ''})`,
        req,
      });
      const updatedRow = db.prepare(`
        SELECT u.id, u.employee_id, u.username, u.full_name, u.cnic, u.email, u.department, u.phone,
               u.role_id, u.assigned_roles, r.code as role_code, r.name as role_name, r.access_level, u.can_approve,
               u.is_active, u.failed_login_attempts, u.locked_until, u.last_login_at, u.last_login_ip, u.created_at
        FROM users u
        JOIN roles r ON r.id = u.role_id
        WHERE u.id = ?
      `).get(id) as Record<string, unknown> | undefined;
      const updatedUser = updatedRow
        ? (() => {
            const resolved = resolveAssignedRoles(
              String(updatedRow.role_code || ''),
              String(updatedRow.role_name || ''),
              updatedRow.assigned_roles ? String(updatedRow.assigned_roles) : ''
            );
            return {
              ...updatedRow,
              assigned_roles: resolved.assigned_roles,
              role_codes: resolved.role_codes,
              role_names: resolved.role_names,
              role_name: resolved.display_role_name,
            };
          })()
        : undefined;
      res.json({ ok: true, role_name: updatedUser?.role_name || nextRoleName, user: updatedUser });
    } catch (err) {
      res.status(409).json({ error: `Unable to update user: ${(err as Error).message}` });
    }
  });

  router.post('/users/:id/unlock', requireAuth, requirePermission('admin:users'), (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    db.prepare("UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
    logAudit({
      user: req.user,
      action: 'UNLOCK_USER',
      entityType: 'USER',
      entityId: String(id),
      details: `Unlocked user account #${id}`,
      req,
    });
    res.json({ ok: true });
  });

  router.delete('/users/:id', requireAuth, requirePermission('admin:users'), (req: AuthedRequest, res: Response) => {
    if (req.user?.role_code !== 'SECURITY_ADMIN') {
      res.status(403).json({ error: 'Only Administrators are permitted to delete user accounts.' });
      return;
    }

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }

    const targetUser = db.prepare(`
      SELECT u.id, u.username, u.full_name, u.employee_id, r.code as role_code, r.name as role_name
      FROM users u
      JOIN roles r ON r.id = u.role_id
      WHERE u.id = ?
    `).get(id) as
      | { id: number; username: string; full_name: string; employee_id: string; role_code: string; role_name: string }
      | undefined;

    if (!targetUser) {
      res.status(404).json({ error: 'User account not found.' });
      return;
    }

    if (targetUser.id === req.user.id || targetUser.username.toLowerCase() === 'admin') {
      res.status(400).json({ error: 'Primary Admin or currently signed-in Admin account cannot be deleted.' });
      return;
    }

    if (targetUser.role_code === 'SECURITY_ADMIN') {
      const otherAdmins = (
        db.prepare(`
          SELECT COUNT(*) as c
          FROM users u
          JOIN roles r ON r.id = u.role_id
          WHERE r.code = 'SECURITY_ADMIN' AND u.id != ?
        `).get(id) as { c: number }
      ).c;
      if (otherAdmins === 0) {
        res.status(400).json({ error: 'Cannot delete the last remaining Administrator account.' });
        return;
      }
    }

    try {
      const deleteTx = db.transaction(() => {
        db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(id);
        db.prepare('DELETE FROM users WHERE id = ?').run(id);
      });
      deleteTx();

      logAudit({
        user: req.user,
        action: 'DELETE_USER',
        entityType: 'USER',
        entityId: String(id),
        details: `Admin deleted account @${targetUser.username} (${targetUser.employee_id}, ${targetUser.role_name})`,
        req,
      });

      res.json({ ok: true, deletedUsername: targetUser.username });
    } catch (err) {
      res.status(409).json({ error: `Unable to delete user account: ${(err as Error).message}` });
    }
  });

  // ---------------- ADMIN: AUDIT & LOGIN HISTORY ----------------
  router.get('/audit-logs', requireAuth, requirePermission('admin:audit'), (_req: AuthedRequest, res: Response) => {
    const logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 200').all();
    res.json({ logs });
  });

  router.get('/login-history', requireAuth, requirePermission('admin:audit'), (_req: AuthedRequest, res: Response) => {
    const history = db.prepare('SELECT * FROM login_history ORDER BY id DESC LIMIT 150').all();
    res.json({ history });
  });

  // ---------------- ADMIN: CONFIG ----------------
  router.get('/config', requireAuth, requirePermission('admin:config'), (_req: AuthedRequest, res: Response) => {
    const configs = db
      .prepare("SELECT * FROM system_config WHERE key NOT IN ('db_revision', 'db_state_id') ORDER BY key ASC")
      .all();
    res.json({ configs });
  });

  router.put('/config', requireAuth, requirePermission('admin:config'), (req: AuthedRequest, res: Response) => {
    const { updates } = req.body || {};
    if (!Array.isArray(updates)) {
      res.status(400).json({ error: 'updates array required.' });
      return;
    }
    const stmt = db.prepare("UPDATE system_config SET value = ?, updated_at = datetime('now'), updated_by = ? WHERE key = ?");
    for (const item of updates) {
      if (item.key) stmt.run(String(item.value ?? ''), req.user!.username, String(item.key));
    }
    logAudit({
      user: req.user,
      action: 'UPDATE_CONFIG',
      entityType: 'SYSTEM_CONFIG',
      entityId: 'GLOBAL',
      details: `Updated ${updates.length} system configuration values`,
      req,
    });
    res.json({ ok: true });
  });

  // ---------------- ADMIN: LIVE EXCEL DATABASE ----------------
  router.get('/excel/info', requireAuth, requirePermission('admin:backup'), (_req: AuthedRequest, res: Response) => {
    const info = getExcelInfo();
    if (!info) {
      res.status(404).json({ error: 'Excel database workbook not found.' });
      return;
    }
    res.json({ workbook: info });
  });

  router.get('/excel/sheets/:sheetName', requireAuth, requirePermission('admin:backup'), (req: AuthedRequest, res: Response) => {
    try {
      const sheetData = getExcelSheetData(String(req.params.sheetName));
      res.json(sheetData);
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  router.get('/excel/download', requireAuth, requirePermission('admin:backup'), (req: AuthedRequest, res: Response) => {
    const buffer = getExcelDownloadBuffer();
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `hub_plant_database_${dateStamp}.xlsx`;
    logAudit({
      user: req.user,
      action: 'DOWNLOAD_EXCEL_DB',
      entityType: 'DATABASE',
      entityId: filename,
      details: `Admin downloaded live Excel database workbook (${buffer.length} bytes)`,
      req,
    });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  });

  router.post('/excel/reload', requireAuth, requirePermission('admin:backup'), (req: AuthedRequest, res: Response) => {
    try {
      const result = reloadFromExcelDisk();
      logAudit({
        user: req.user,
        action: 'RELOAD_EXCEL_DB',
        entityType: 'DATABASE',
        entityId: 'hub_plant_database.xlsx',
        details: `Reloaded ${result.totalRowsLoaded} rows across ${result.loadedSheets.length} sheets from Excel disk file`,
        req,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  router.post('/excel/import', requireAuth, requirePermission('admin:backup'), async (req: AuthedRequest, res: Response) => {
    const { base64Data, fileName } = req.body || {};
    if (!base64Data || typeof base64Data !== 'string') {
      res.status(400).json({ error: 'Excel file payload (base64Data) is required.' });
      return;
    }
    try {
      const cleanB64 = base64Data.includes(',') ? base64Data.split(',')[1] : base64Data;
      const buffer = Buffer.from(cleanB64, 'base64');
      if (buffer.length === 0) {
        res.status(400).json({ error: 'Uploaded Excel file is empty.' });
        return;
      }
      const result = await importExcelWorkbook(buffer);
      logAudit({
        user: req.user,
        action: 'IMPORT_EXCEL_DB',
        entityType: 'DATABASE',
        entityId: String(fileName || 'uploaded.xlsx'),
        details: `Imported ${result.totalRowsLoaded} rows across ${result.loadedSheets.length} worksheets`,
        req,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message || 'Invalid Excel workbook.' });
    }
  });

  router.put('/excel/cell', requireAuth, requirePermission('admin:backup'), (req: AuthedRequest, res: Response) => {
    const { sheetName, rowKey, column, value } = req.body || {};
    const spec = EXCEL_TABLES.find((t) => t.sheetName.toLowerCase() === String(sheetName || '').toLowerCase());
    if (!spec) {
      res.status(404).json({ error: 'Worksheet not found.' });
      return;
    }

    const READ_ONLY_SHEETS = new Set(['User_Sessions', 'Audit_Logs', 'Login_History', 'Role_Permissions']);
    if (READ_ONLY_SHEETS.has(spec.sheetName)) {
      res.status(403).json({ error: `Worksheet ${spec.sheetName} is system-managed and read-only.` });
      return;
    }

    const colName = String(column || '');
    const PROTECTED_COLS = new Set(['id', 'password_hash', 'password_salt', 'token_hash', 'status']);
    if (PROTECTED_COLS.has(colName)) {
      res.status(403).json({ error: `Column "${colName}" cannot be edited directly.` });
      return;
    }

    const cols = db.prepare(`PRAGMA table_info(${spec.tableName})`).all() as { name: string; type: string }[];
    const colInfo = cols.find((c) => c.name === colName);
    if (!colInfo) {
      res.status(400).json({ error: `Invalid column "${colName}" on sheet ${spec.sheetName}.` });
      return;
    }

    const pkCol = spec.tableName === 'system_config' ? 'key' : 'id';
    const nextVal = colInfo.type.toUpperCase().includes('INT') ? Number(value) : String(value ?? '');
    if (colInfo.type.toUpperCase().includes('INT') && Number.isNaN(nextVal)) {
      res.status(400).json({ error: `Column "${colName}" requires a numeric value.` });
      return;
    }

    try {
      const info = db
        .prepare(`UPDATE ${spec.tableName} SET ${colInfo.name} = ? WHERE ${pkCol} = ?`)
        .run(nextVal, pkCol === 'id' ? Number(rowKey) : String(rowKey));
      if (info.changes === 0) {
        res.status(404).json({ error: 'Target row not found.' });
        return;
      }
      logAudit({
        user: req.user,
        action: 'EDIT_EXCEL_CELL',
        entityType: 'EXCEL_DB',
        entityId: `${spec.sheetName}:${rowKey}`,
        details: `Updated ${spec.sheetName}.${colInfo.name} to "${String(nextVal).slice(0, 80)}"`,
        req,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---------------- ADMIN: EXCEL WORKBOOK BACKUPS ----------------
  router.get('/backup/list', requireAuth, requirePermission('admin:backup'), (_req: AuthedRequest, res: Response) => {
    const { backupDir } = getDbPaths();
    const files = fs.readdirSync(backupDir)
      .filter((f) => f.endsWith('.xlsx'))
      .map((f) => {
        const st = fs.statSync(path.join(backupDir, f));
        return { fileName: f, sizeBytes: st.size, createdAt: st.mtime.toISOString() };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.json({ backups: files });
  });

  router.post('/backup/create', requireAuth, requirePermission('admin:backup'), async (req: AuthedRequest, res: Response) => {
    const info = await createDatabaseBackup('manual');
    logAudit({
      user: req.user,
      action: 'CREATE_BACKUP',
      entityType: 'DATABASE',
      entityId: info.fileName,
      details: `Created Excel database backup (${info.sizeBytes} bytes)`,
      req,
    });
    res.json({ backup: info });
  });

  router.get('/backup/download/:fileName', requireAuth, requirePermission('admin:backup'), (req: AuthedRequest, res: Response) => {
    const { backupDir } = getDbPaths();
    const safeName = path.basename(String(req.params.fileName));
    const fullPath = path.resolve(backupDir, safeName);
    if (!fullPath.startsWith(backupDir + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Backup file not found.' });
      return;
    }
    res.download(fullPath, safeName);
  });

  return router;
}
