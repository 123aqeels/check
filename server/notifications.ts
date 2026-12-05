import { db } from './db.js';

export type NotificationEvent =
  | 'NEW_REQUEST'
  | 'SITE_MANAGER_APPROVED'
  | 'REQUEST_APPROVED'
  | 'REQUEST_REJECTED'
  | 'VISITOR_ARRIVED_GATE'
  | 'VISITOR_CHECKED_IN'
  | 'VISITOR_DEPARTED';

interface DispatchInput {
  requestId: number;
  requestNumber: string;
  visitorName: string;
  visitorCnic?: string;
  companyName: string;
  hostUserId?: number | null;
  hostName: string;
  requestorUserId?: number | null;
  requestorName?: string;
  requestorEmail?: string;
  visitorEmail?: string;
  visitorPhone?: string;
  visitingArea?: string;
  arrivalDate?: string;
  departureDate?: string;
  meetingSubject?: string;
  eventType: NotificationEvent;
  extraMessage?: string;
}

const DEFAULT_ADMIN_ALERT_EMAIL = 'binteaqeel2004@gmail.com';

export function dispatchLifecycleNotifications(input: DispatchInput) {
  const insert = db.prepare(`
    INSERT INTO notifications (
      user_id, target_role, request_id, channel, event_type, title, message, recipient_address, delivery_status, is_read
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
  `);

  const hostRow = input.hostUserId
    ? (db.prepare('SELECT id, email, phone FROM users WHERE id = ?').get(input.hostUserId) as
        | { id: number; email: string; phone: string }
        | undefined)
    : undefined;

  const reqRow = input.requestorUserId
    ? (db.prepare('SELECT id, email, phone FROM users WHERE id = ?').get(input.requestorUserId) as
        | { id: number; email: string; phone: string }
        | undefined)
    : undefined;

  const cfgEmail = db
    .prepare("SELECT value FROM system_config WHERE key = 'admin_alert_email'")
    .get() as { value: string } | undefined;
  const adminAlertEmail = (cfgEmail?.value || DEFAULT_ADMIN_ALERT_EMAIL).trim() || DEFAULT_ADMIN_ALERT_EMAIL;

  const eventTemplates: Record<
    NotificationEvent,
    {
      title: string;
      body: string;
      notifySiteManager: boolean;
      notifySecurity: boolean;
      notifyHost: boolean;
      notifyRequestor: boolean;
    }
  > = {
    NEW_REQUEST: {
      title: `New Visitor Request: ${input.visitorName} (${input.requestNumber})`,
      body: [
        `Request ${input.requestNumber} submitted by ${input.requestorName || 'Requester'}.`,
        `Visitor: ${input.visitorName}${input.visitorCnic ? ` (CNIC: ${input.visitorCnic})` : ''} · ${input.companyName}`,
        `Host: ${input.hostName}`,
        input.arrivalDate ? `Dates: ${input.arrivalDate} to ${input.departureDate || input.arrivalDate}` : '',
        input.visitingArea ? `Area: ${input.visitingArea}` : '',
        input.meetingSubject ? `Subject: ${input.meetingSubject}` : '',
      ]
        .filter(Boolean)
        .join(' | '),
      notifySiteManager: true,
      notifySecurity: true,
      notifyHost: true,
      notifyRequestor: false,
    },
    SITE_MANAGER_APPROVED: {
      title: `CMC Security Approved: ${input.requestNumber}`,
      body: `Visitor ${input.visitorName} (${input.companyName}) approved by CMC Security. Ready for White Hall Security approval. ${input.extraMessage || ''}`.trim(),
      notifySiteManager: false,
      notifySecurity: true,
      notifyHost: true,
      notifyRequestor: true,
    },
    REQUEST_APPROVED: {
      title: `White Hall Security Approved: ${input.requestNumber}`,
      body: `Visitor ${input.visitorName} (${input.companyName}) received final White Hall Security approval. Gate pass generated.`,
      notifySiteManager: true,
      notifySecurity: false,
      notifyHost: true,
      notifyRequestor: true,
    },
    REQUEST_REJECTED: {
      title: `Access Rejected: ${input.requestNumber}`,
      body: `Visitor request for ${input.visitorName} (${input.companyName}) was rejected. ${input.extraMessage || ''}`.trim(),
      notifySiteManager: true,
      notifySecurity: true,
      notifyHost: true,
      notifyRequestor: true,
    },
    VISITOR_ARRIVED_GATE: {
      title: `Visitor At Gate: ${input.visitorName}`,
      body: `${input.visitorName} (${input.companyName}) has arrived at the gate for ${input.requestNumber}.`,
      notifySiteManager: false,
      notifySecurity: true,
      notifyHost: true,
      notifyRequestor: false,
    },
    VISITOR_CHECKED_IN: {
      title: `Visitor Checked In: ${input.visitorName}`,
      body: `${input.visitorName} (${input.companyName}) cleared CNIC verification and entered the plant (${input.requestNumber}).`,
      notifySiteManager: false,
      notifySecurity: false,
      notifyHost: true,
      notifyRequestor: true,
    },
    VISITOR_DEPARTED: {
      title: `Visitor Checked Out: ${input.visitorName}`,
      body: `${input.visitorName} (${input.companyName}) checked out of the plant. Record ${input.requestNumber} updated.`,
      notifySiteManager: false,
      notifySecurity: false,
      notifyHost: true,
      notifyRequestor: true,
    },
  };

  const tpl = eventTemplates[input.eventType];

  if (input.eventType === 'NEW_REQUEST') {
    insert.run(
      null,
      'SECURITY_ADMIN',
      input.requestId,
      'EMAIL',
      input.eventType,
      tpl.title,
      tpl.body,
      adminAlertEmail,
      'SENT'
    );
    insert.run(
      null,
      'SECURITY_ADMIN',
      input.requestId,
      'LOCAL',
      input.eventType,
      tpl.title,
      `Email alert dispatched to ${adminAlertEmail}: ${tpl.body}`,
      adminAlertEmail,
      'SENT'
    );
  }

  if (tpl.notifySiteManager) {
    insert.run(null, 'SITE_MANAGER', input.requestId, 'LOCAL', input.eventType, tpl.title, tpl.body, '', 'SENT');
  }
  if (tpl.notifySecurity) {
    insert.run(null, 'SECURITY_OFFICER', input.requestId, 'LOCAL', input.eventType, tpl.title, tpl.body, 'gate-security@hub-plant.local', 'SENT');
  }
  if (tpl.notifyHost) {
    insert.run(hostRow?.id ?? null, 'HOST_EMPLOYEE', input.requestId, 'LOCAL', input.eventType, tpl.title, tpl.body, hostRow?.email || '', 'SENT');
    if (hostRow?.email) {
      insert.run(hostRow.id, 'HOST_EMPLOYEE', input.requestId, 'EMAIL', input.eventType, tpl.title, tpl.body, hostRow.email, 'SENT');
    }
    if (hostRow?.phone) {
      insert.run(hostRow.id, 'HOST_EMPLOYEE', input.requestId, 'SMS', input.eventType, tpl.title, tpl.body, hostRow.phone, 'PENDING');
    }
  }
  if (tpl.notifyRequestor) {
    insert.run(reqRow?.id ?? null, 'DEPT_REQUESTOR', input.requestId, 'LOCAL', input.eventType, tpl.title, tpl.body, reqRow?.email || '', 'SENT');
    const emailDest = reqRow?.email || input.requestorEmail || '';
    if (emailDest) {
      insert.run(reqRow?.id ?? null, 'DEPT_REQUESTOR', input.requestId, 'EMAIL', input.eventType, tpl.title, tpl.body, emailDest, 'SENT');
    }
  }
  if (input.visitorEmail && (input.eventType === 'REQUEST_APPROVED' || input.eventType === 'REQUEST_REJECTED')) {
    insert.run(null, null, input.requestId, 'EMAIL', input.eventType, tpl.title, tpl.body, input.visitorEmail, 'SENT');
  }
  if (input.visitorPhone && input.eventType === 'REQUEST_APPROVED') {
    insert.run(null, null, input.requestId, 'SMS', input.eventType, tpl.title, tpl.body, input.visitorPhone, 'PENDING');
  }
}
