import React from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Mail,
  ShieldCheck,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import type { AnalyticsData, User, VisitorRequest } from '../types';
import type { NavTab } from './AppShell';
import { StatusIndicator } from './StatusIndicator';

interface DashboardViewProps {
  user: User;
  analytics: AnalyticsData | null;
  requests: VisitorRequest[];
  loading: boolean;
  onNavigate: (tab: NavTab) => void;
  onSelectRequest: (req: VisitorRequest) => void;
}

function getUserParticipation(
  r: VisitorRequest,
  user: User
): 'Requester & Host' | 'Requester' | 'Host' | null {
  const isRequester = r.requestor_user_id === user.id;
  const isHost =
    r.visitor_host_user_id === user.id ||
    (r.visitor_host_name || '').trim().toLowerCase() === user.full_name.trim().toLowerCase();
  if (isRequester && isHost) return 'Requester & Host';
  if (isRequester) return 'Requester';
  if (isHost) return 'Host';
  return null;
}

const PARTICIPATION_BADGE_STYLES: Record<'Requester & Host' | 'Requester' | 'Host', string> = {
  'Requester & Host':
    'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  Requester:
    'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
  Host:
    'border-indigo-300 bg-indigo-50 text-indigo-900 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
};

export const DashboardView: React.FC<DashboardViewProps> = ({
  user,
  analytics,
  requests,
  loading,
  onNavigate,
  onSelectRequest,
}) => {
  if (loading && !analytics) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
            />
          ))}
        </div>
        <div className="h-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
      </div>
    );
  }

  const sec = analytics?.securityMetrics ?? {
    totalRequests: 0,
    todaysVisitors: 0,
    insidePlant: 0,
    pendingSiteManager: 0,
    siteManagerApproved: 0,
    secOfficerApproved: 0,
    approvedRequests: 0,
    pendingRequests: 0,
    rejectedRequests: 0,
    expiredApprovals: 0,
    hostRequestedPeople: 0,
    hostAssignedRequests: 0,
  };

  const role = user.role_code;
  const roleCodes = user.role_codes && user.role_codes.length > 0 ? user.role_codes : [user.role_code];
  const isRequesterRole = roleCodes.includes('DEPT_REQUESTOR');
  const isHostRole = roleCodes.includes('HOST_EMPLOYEE');
  const isDualRequesterHost =
    isRequesterRole &&
    isHostRole &&
    role !== 'SECURITY_ADMIN' &&
    role !== 'SITE_MANAGER' &&
    role !== 'SECURITY_OFFICER';

  const requesterSubmittedCount =
    sec.requesterSubmittedCount ??
    requests.filter((r) => r.status !== 'Draft' && r.requestor_user_id === user.id).length;

  const kpiCards = (() => {
    if (isDualRequesterHost) {
      return [
        {
          label: 'Submitted as Requester',
          value: requesterSubmittedCount,
          sub: 'Visitor requests you submitted',
          Icon: Users,
          tone: 'text-sky-700 dark:text-sky-400',
        },
        {
          label: 'Requests as Host',
          value: sec.hostAssignedRequests,
          sub: `${sec.hostRequestedPeople} visitor(s) under your name`,
          Icon: UserCheck,
          tone: 'text-amber-700 dark:text-amber-400',
        },
        {
          label: 'Awaiting CMC Security',
          value: sec.pendingSiteManager,
          sub: 'Submitted / Under Review',
          Icon: Clock,
          tone: 'text-slate-900 dark:text-white',
        },
        {
          label: 'CMC Security Approved',
          value: sec.siteManagerApproved,
          sub: 'Awaiting White Hall Security',
          Icon: UserCheck,
          tone: 'text-indigo-700 dark:text-indigo-400',
        },
        {
          label: 'White Hall Security Approved',
          value: sec.secOfficerApproved,
          sub: 'Cleared for plant entry',
          Icon: ShieldCheck,
          tone: 'text-emerald-700 dark:text-emerald-400',
        },
        {
          label: 'Rejected Requests',
          value: sec.rejectedRequests,
          sub: 'Denied gate access',
          Icon: XCircle,
          tone: 'text-red-700 dark:text-red-400',
        },
      ];
    }

    if (role === 'HOST_EMPLOYEE') {
      return [
        {
          label: 'People Requested Under Your Name',
          value: sec.hostRequestedPeople,
          sub: 'Total visitors assigned to you',
          Icon: Users,
          tone: 'text-amber-700 dark:text-amber-400',
        },
        {
          label: 'Requests Under Your Name',
          value: sec.hostAssignedRequests,
          sub: 'Visitor requests listing you as Host',
          Icon: UserCheck,
          tone: 'text-slate-900 dark:text-white',
        },
        {
          label: 'Awaiting CMC Security',
          value: sec.pendingSiteManager,
          sub: 'Submitted stage',
          Icon: Clock,
          tone: 'text-sky-700 dark:text-sky-400',
        },
        {
          label: 'CMC Security Approved',
          value: sec.siteManagerApproved,
          sub: 'Awaiting White Hall Security',
          Icon: UserCheck,
          tone: 'text-indigo-700 dark:text-indigo-400',
        },
        {
          label: 'White Hall Security Approved',
          value: sec.secOfficerApproved,
          sub: 'Cleared for plant entry',
          Icon: ShieldCheck,
          tone: 'text-emerald-700 dark:text-emerald-400',
        },
        {
          label: 'Rejected Requests',
          value: sec.rejectedRequests,
          sub: 'Denied gate access',
          Icon: XCircle,
          tone: 'text-red-700 dark:text-red-400',
        },
      ];
    }

    if (role === 'DEPT_REQUESTOR') {
      return [
        {
          label: 'Total My Requests',
          value: sec.totalRequests,
          sub: 'All submitted visitor requests',
          Icon: Users,
          tone: 'text-slate-900 dark:text-white',
        },
        {
          label: 'Submitted (Pending CMC)',
          value: sec.pendingSiteManager,
          sub: 'Awaiting CMC Security review',
          Icon: Clock,
          tone: 'text-sky-700 dark:text-sky-400',
        },
        {
          label: 'CMC Security Approved',
          value: sec.siteManagerApproved,
          sub: 'Awaiting White Hall Security',
          Icon: UserCheck,
          tone: 'text-indigo-700 dark:text-indigo-400',
        },
        {
          label: 'White Hall Security Approved',
          value: sec.secOfficerApproved,
          sub: 'Final pass approved',
          Icon: ShieldCheck,
          tone: 'text-emerald-700 dark:text-emerald-400',
        },
        {
          label: 'Visitors Inside Plant',
          value: sec.insidePlant,
          sub: 'Checked In / In Meeting',
          Icon: CheckCircle2,
          tone: 'text-emerald-700 dark:text-emerald-400',
        },
        {
          label: 'Rejected Requests',
          value: sec.rejectedRequests,
          sub: 'Denied gate access',
          Icon: XCircle,
          tone: 'text-red-700 dark:text-red-400',
        },
      ];
    }

    return [
      {
        label: 'Total Requests',
        value: sec.totalRequests,
        sub: 'All non-draft requests',
        Icon: Users,
        tone: 'text-slate-900 dark:text-white',
      },
      {
        label: 'Awaiting CMC Security',
        value: sec.pendingSiteManager,
        sub: 'Submitted / Under Review',
        Icon: Clock,
        tone: 'text-sky-700 dark:text-sky-400',
      },
      {
        label: 'CMC Security Approved',
        value: sec.siteManagerApproved,
        sub: 'Ready for White Hall Security',
        Icon: UserCheck,
        tone: 'text-indigo-700 dark:text-indigo-400',
      },
      {
        label: 'White Hall Security Approved',
        value: sec.secOfficerApproved,
        sub: 'Final access granted',
        Icon: ShieldCheck,
        tone: 'text-emerald-700 dark:text-emerald-400',
      },
      {
        label: 'Inside Plant',
        value: sec.insidePlant,
        sub: 'Checked In & In Meeting',
        Icon: CheckCircle2,
        tone: 'text-emerald-700 dark:text-emerald-400',
      },
      {
        label: 'Rejected',
        value: sec.rejectedRequests,
        sub: 'Denied requests',
        Icon: XCircle,
        tone: 'text-red-700 dark:text-red-400',
      },
    ];
  })();

  const pendingForSiteManager = requests.filter((r) =>
    ['Submitted', 'Under Review'].includes(r.status)
  );
  const readyForSecOfficer = requests.filter((r) => r.status === 'Site Manager Approved');
  const recentHistory = requests.filter((r) => r.status !== 'Draft').slice(0, 12);

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {isDualRequesterHost
              ? 'Requester & Host Portal Overview'
              : role === 'DEPT_REQUESTOR'
                ? 'Requester Portal & Request History'
                : role === 'HOST_EMPLOYEE'
                  ? 'Host Employee Overview'
                  : role === 'SITE_MANAGER'
                    ? 'CMC Security Approval & Request Dashboard'
                    : role === 'SECURITY_OFFICER'
                      ? 'White Hall Security Operations Dashboard'
                      : 'Plant Security Admin Overview (View-Only)'}
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Signed in as {user.full_name} · {user.role_name} · {user.department}
          </p>
        </div>

        {role === 'SECURITY_ADMIN' && (
          <div className="inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-800 px-3.5 py-2 text-xs font-medium text-amber-900 dark:text-amber-200">
            <Mail className="w-4 h-4 shrink-0" />
            Admin view-only · New request emails sent to binteaqeel2004@gmail.com
          </div>
        )}
      </div>

      {/* 6-Card KPI Strip */}
      <section aria-label="Key Performance Indicators" className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        {kpiCards.map(({ label, value, sub, Icon, tone }) => (
          <div
            key={label}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
              <Icon className="w-4 h-4 text-slate-400 shrink-0" />
            </div>
            <p className={`mt-3 font-mono text-2xl font-semibold tabular-nums ${tone}`}>{value}</p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{sub}</p>
          </div>
        ))}
      </section>

      {/* CMC Security: Pending First-Stage Approvals */}
      {role === 'SITE_MANAGER' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Pending Requests (Awaiting CMC Security Approval)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Click any request to inspect and grant CMC Security approval before White Hall Security review
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Manage All Requests
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {pendingForSiteManager.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No requests currently awaiting CMC Security approval.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">Request ID</th>
                    <th className="py-2.5 px-4">Visitor &amp; CNIC</th>
                    <th className="py-2.5 px-4">Company &amp; Dept</th>
                    <th className="py-2.5 px-4">Host Employee</th>
                    <th className="py-2.5 px-4">Visit Dates</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {pendingForSiteManager.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => onSelectRequest(r)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {r.request_number}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.visitor_name}</div>
                        <div className="font-mono text-xs text-slate-500">{r.cnic_number}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{r.visitor_company_name}</div>
                        <div className="text-xs text-slate-500">{r.department}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{r.visitor_host_name}</div>
                        {r.host_email && <div className="text-xs text-slate-500">{r.host_email}</div>}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {r.arrival_date} to {r.departure_date}
                      </td>
                      <td className="py-3 px-4">
                        <StatusIndicator
                          status={r.status}
                          rejectedByName={r.rejected_by_name}
                          rejectedByRole={r.rejected_by_role}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* White Hall Security: Ready for Final Security Approval */}
      {role === 'SECURITY_OFFICER' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Ready for White Hall Security Final Approval ({readyForSecOfficer.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Only requests already approved by CMC Security can be approved by White Hall Security
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('requests')}
              className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
            >
              Open Full Queue
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {readyForSecOfficer.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No requests currently awaiting White Hall Security approval (waiting on CMC Security approvals).
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">Request ID</th>
                    <th className="py-2.5 px-4">Visitor &amp; CNIC</th>
                    <th className="py-2.5 px-4">Host &amp; Area</th>
                    <th className="py-2.5 px-4">CMC Security Sign-off</th>
                    <th className="py-2.5 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {readyForSecOfficer.map((r) => (
                    <tr
                      key={r.id}
                      onClick={() => onSelectRequest(r)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        {r.request_number}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.visitor_name}</div>
                        <div className="font-mono text-xs text-slate-500">{r.cnic_number}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{r.visitor_host_name}</div>
                        <div className="text-xs text-slate-500">{r.visiting_area}</div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                        {r.site_manager_approved_by_name || 'CMC Security'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusIndicator
                          status={r.status}
                          rejectedByName={r.rejected_by_name}
                          rejectedByRole={r.rejected_by_role}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Request History & Host Details Ledger (All Roles) */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {isDualRequesterHost
                ? 'My Requests & Hosted Visitors History'
                : role === 'DEPT_REQUESTOR'
                  ? 'My Request History & Host Details'
                  : role === 'HOST_EMPLOYEE'
                    ? 'Requests Under Your Name & Submitted Requests'
                    : 'All Past & Current Visitor Requests'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Workflow trail: Submitted → CMC Security Approved → White Hall Security Approved (or Rejected)
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('requests')}
            className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap cursor-pointer"
          >
            View All Records
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {recentHistory.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            No visitor requests recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-4">Request ID</th>
                  <th className="py-2.5 px-4">My Role</th>
                  <th className="py-2.5 px-4">Entry Date</th>
                  <th className="py-2.5 px-4">Visitor &amp; CNIC</th>
                  <th className="py-2.5 px-4">Company &amp; Subject</th>
                  <th className="py-2.5 px-4">Host Employee Details</th>
                  <th className="py-2.5 px-4">Visit Window</th>
                  <th className="py-2.5 px-4">Approval Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentHistory.map((r) => {
                  const participation = getUserParticipation(r, user);
                  return (
                    <tr
                      key={r.id}
                      onClick={() => onSelectRequest(r)}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors cursor-pointer"
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                          {r.request_number}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          Req: {r.requestor_name}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        {participation ? (
                          <span
                            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${PARTICIPATION_BADGE_STYLES[participation]}`}
                          >
                            {participation}
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400 dark:text-slate-500">-</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {r.entry_date}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.visitor_name}</div>
                        <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{r.cnic_number}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{r.visitor_company_name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 truncate max-w-[200px]">
                          {r.meeting_subject}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-800 dark:text-slate-200">
                          {r.visitor_host_name}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {[r.host_department, r.host_phone, r.host_email].filter(Boolean).join(' · ') || r.visiting_area}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {r.arrival_date} → {r.departure_date}
                      </td>
                      <td className="py-3 px-4">
                        <StatusIndicator
                          status={r.status}
                          rejectedByName={r.rejected_by_name}
                          rejectedByRole={r.rejected_by_role}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
