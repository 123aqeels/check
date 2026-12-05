import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Eye,
  Filter,
  ShieldCheck,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import type { AttachmentItem, User, VisitorRequest, VisitorType, WorkflowStatus } from '../types';
import { StatusIndicator } from './StatusIndicator';

interface RequestsListViewProps {
  user: User;
  requests: VisitorRequest[];
  globalSearch: string;
  selectedRequest: VisitorRequest | null;
  onSelectRequest: (req: VisitorRequest | null) => void;
  onRefresh: () => void;
  onOpenGatePass?: (req: VisitorRequest) => void;
}

const ALL_STATUSES: WorkflowStatus[] = [
  'Submitted',
  'Under Review',
  'Site Manager Approved',
  'Security Officer Approved',
  'Rejected',
  'Visitor Arrived',
  'Checked In',
  'In Meeting',
  'Checked Out',
  'Closed',
];

const VISITOR_TYPES: VisitorType[] = [
  'Contractor',
  'Vendor',
  'Customer',
  'Auditor',
  'Government Official',
  'Guest',
  'Other',
];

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

export const RequestsListView: React.FC<RequestsListViewProps> = ({
  user,
  requests,
  globalSearch,
  selectedRequest,
  onSelectRequest,
  onRefresh,
  onOpenGatePass,
}) => {
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<'' | 'requester' | 'host'>('');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [remarksInput, setRemarksInput] = useState('');
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [detailAttachments, setDetailAttachments] = useState<AttachmentItem[]>([]);
  const [fullRequest, setFullRequest] = useState<VisitorRequest | null>(null);
  const pageSize = 10;

  useEffect(() => {
    if (!selectedRequest) {
      setFullRequest(null);
      setDetailAttachments([]);
      setModalError(null);
      return;
    }
    setFullRequest(selectedRequest);
    setModalError(null);
    let cancelled = false;
    apiFetch(`/api/requests/${selectedRequest.id}`)
      .then(async (res) => {
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          if (data.request) setFullRequest(data.request);
          setDetailAttachments(Array.isArray(data.attachments) ? data.attachments : []);
        }
      })
      .catch(() => {
        // ignore offline detail fetch
      });
    return () => {
      cancelled = true;
    };
  }, [selectedRequest?.id]);

  const isAdmin = user.role_code === 'SECURITY_ADMIN';
  const isSiteManager =
    !isAdmin &&
    (user.role_code === 'SITE_MANAGER' || user.permissions.includes('requests:approve_site_manager'));
  const isSecurityOfficer =
    !isAdmin &&
    (user.role_code === 'SECURITY_OFFICER' || user.permissions.includes('requests:approve_security_officer'));
  const approvalAuthorityEnabled = user.can_approve !== 0;
  const canBulkAct = (isSiteManager || isSecurityOfficer) && approvalAuthorityEnabled;

  const filtered = useMemo(() => {
    const q = globalSearch.trim().toLowerCase();
    return requests.filter((r) => {
      if (statusFilter && r.status !== statusFilter) return false;
      if (typeFilter && r.visitor_type !== typeFilter) return false;
      if (roleFilter === 'requester' && r.requestor_user_id !== user.id) return false;
      if (
        roleFilter === 'host' &&
        r.visitor_host_user_id !== user.id &&
        (r.visitor_host_name || '').trim().toLowerCase() !== user.full_name.trim().toLowerCase()
      ) {
        return false;
      }
      if (q) {
        const hay = [
          r.request_number,
          r.requestor_name,
          r.visitor_name,
          r.cnic_number,
          r.vehicle_number,
          r.visitor_host_name,
          r.visitor_company_name,
          r.department,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [requests, statusFilter, typeFilter, roleFilter, globalSearch, user.id, user.full_name]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  const toggleSelectAll = () => {
    const pageIds = pageItems.map((r) => r.id);
    const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));
    if (allSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  };

  const toggleSelectOne = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleBulkAction = async (action: 'approve' | 'reject') => {
    if (selectedIds.length === 0) return;
    setActionMsg(null);
    try {
      const res = await apiFetch('/api/requests/bulk-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedIds, action, remarks: `Bulk ${action} by ${user.full_name}` }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setSelectedIds([]);
        setActionMsg(`Bulk ${action} processed ${data.processed ?? 0} request(s).`);
        onRefresh();
      } else {
        setActionMsg(data.error || 'Bulk action failed.');
      }
    } catch {
      setActionMsg('Unable to reach server for bulk action.');
    }
  };

  const handleStatusTransition = async (reqId: number, status: WorkflowStatus) => {
    setActionMsg(null);
    setModalError(null);
    try {
      const res = await apiFetch(`/api/requests/${reqId}/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          security_remarks: remarksInput,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setRemarksInput('');
        onSelectRequest(data.request);
        setFullRequest(data.request);
        onRefresh();
      } else {
        setModalError(data.error || 'Transition failed.');
      }
    } catch {
      setModalError('Unable to reach server to update status.');
    }
  };

  const activeDetail = fullRequest || selectedRequest;
  const canGatePass =
    isSecurityOfficer &&
    activeDetail &&
    ['Security Officer Approved', 'Approved', 'Visitor Arrived', 'Checked In', 'In Meeting'].includes(
      activeDetail.status
    );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Visitor Access Request Ledger
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            {filtered.length} matching records maintained in the live Excel database
          </p>
        </div>

        {isAdmin && (
          <span className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 self-start">
            Admin Mode: View-Only
          </span>
        )}
      </div>

      {/* Filters Toolbar */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400 mr-1">
          <Filter className="w-3.5 h-3.5" />
          Filters:
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          aria-label="Filter by Status"
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="">All Statuses</option>
          {ALL_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s === 'Site Manager Approved'
                ? 'CMC Security Approved'
                : s === 'Security Officer Approved'
                  ? 'White Hall Security Approved'
                  : s}
            </option>
          ))}
        </select>

        <select
          value={typeFilter}
          onChange={(e) => {
            setTypeFilter(e.target.value);
            setPage(1);
          }}
          aria-label="Filter by Visitor Type"
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="">All Visitor Types</option>
          {VISITOR_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>

        <select
          value={roleFilter}
          onChange={(e) => {
            setRoleFilter(e.target.value as '' | 'requester' | 'host');
            setPage(1);
          }}
          aria-label="Filter by My Role"
          className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-800 dark:text-slate-200"
        >
          <option value="">My Role: All Records</option>
          <option value="requester">Where I Was Requester</option>
          <option value="host">Where I Was Host</option>
        </select>

        {(statusFilter || typeFilter || roleFilter) && (
          <button
            type="button"
            onClick={() => {
              setStatusFilter('');
              setTypeFilter('');
              setRoleFilter('');
              setPage(1);
            }}
            className="text-xs font-medium text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
          >
            Reset Filters
          </button>
        )}

        {/* Bulk Action Bar (CMC Security & White Hall Security when enabled) */}
        {canBulkAct && selectedIds.length > 0 && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-300">
              {selectedIds.length} selected
            </span>
            <button
              type="button"
              onClick={() => handleBulkAction('approve')}
              className="rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-600 cursor-pointer"
            >
              {isSiteManager ? 'Bulk CMC Security Approve' : 'Bulk White Hall Security Approve'}
            </button>
            {isSiteManager && (
              <button
                type="button"
                onClick={() => handleBulkAction('reject')}
                className="rounded-md bg-red-700 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-600 cursor-pointer"
              >
                Bulk Reject
              </button>
            )}
          </div>
        )}
      </div>

      {actionMsg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          {actionMsg}
        </div>
      )}

      {/* Table */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        {pageItems.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500 dark:text-slate-400">
            No visitor requests match your current search or filter criteria.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400">
                  {canBulkAct && (
                    <th className="py-3 px-4 w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all visible rows"
                        checked={pageItems.length > 0 && pageItems.every((r) => selectedIds.includes(r.id))}
                        onChange={toggleSelectAll}
                      />
                    </th>
                  )}
                  <th className="py-3 px-4">Request ID</th>
                  <th className="py-3 px-4">My Role</th>
                  <th className="py-3 px-4">Visitor &amp; CNIC</th>
                  <th className="py-3 px-4">Company &amp; Type</th>
                  <th className="py-3 px-4">Host Details &amp; Area</th>
                  <th className="py-3 px-4">Date In / Out</th>
                  <th className="py-3 px-4">Vehicle</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Inspect</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {pageItems.map((r) => {
                  const participation = getUserParticipation(r, user);
                  return (
                    <tr
                      key={r.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                    >
                      {canBulkAct && (
                        <td className="py-3 px-4">
                          <input
                            type="checkbox"
                            aria-label={`Select ${r.request_number}`}
                            checked={selectedIds.includes(r.id)}
                            onChange={() => toggleSelectOne(r.id)}
                          />
                        </td>
                      )}
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100">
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
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{r.visitor_name}</div>
                        <div className="font-mono text-xs text-slate-500 dark:text-slate-400">{r.cnic_number}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-800 dark:text-slate-200">{r.visitor_company_name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {r.visitor_type} {r.visitor_designation && `· ${r.visitor_designation}`}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-800 dark:text-slate-200">{r.visitor_host_name}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {[r.host_phone, r.visiting_area].filter(Boolean).join(' · ')}
                        </div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        <div>In: {r.arrival_date}</div>
                        <div className="text-slate-400">Out: {r.departure_date}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                        {r.vehicle_number || '-'}
                      </td>
                      <td className="py-3 px-4">
                        <StatusIndicator
                          status={r.status}
                          rejectedByName={r.rejected_by_name}
                          rejectedByRole={r.rejected_by_role}
                        />
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => onSelectRequest(r)}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Details
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            Page {safePage} of {totalPages} ({filtered.length} records)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 disabled:opacity-40 cursor-pointer"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Request Inspection & Two-Stage Approval Modal */}
      {activeDetail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-4xl max-h-[90vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono text-base font-bold text-slate-900 dark:text-white">
                    {activeDetail.request_number}
                  </span>
                  <StatusIndicator
                    status={activeDetail.status}
                    rejectedByName={activeDetail.rejected_by_name}
                    rejectedByRole={activeDetail.rejected_by_role}
                  />
                  {(() => {
                    const participation = getUserParticipation(activeDetail, user);
                    if (!participation) return null;
                    return (
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-semibold ${PARTICIPATION_BADGE_STYLES[participation]}`}
                      >
                        Your Role: {participation}
                      </span>
                    );
                  })()}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Submitted on {activeDetail.entry_date} by {activeDetail.requestor_name} · {activeDetail.department}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectRequest(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                aria-label="Close detail dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6 text-sm">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                  <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Visitor &amp; Identification
                  </h3>
                  <p className="font-semibold text-slate-900 dark:text-white">{activeDetail.visitor_name}</p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {activeDetail.visitor_company_name} · {activeDetail.visitor_type}
                    {activeDetail.visitor_designation && ` · ${activeDetail.visitor_designation}`}
                  </p>
                  <p className="font-mono text-xs text-slate-700 dark:text-slate-300">
                    CNIC: {activeDetail.cnic_number}
                  </p>
                  <p className="font-mono text-xs text-slate-600 dark:text-slate-400">
                    Contact: {activeDetail.visitor_contact_number}
                  </p>
                </div>

                <div className="space-y-2 border border-slate-200 dark:border-slate-800 rounded-lg p-4">
                  <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Requester, Host &amp; Visiting Zone
                  </h3>
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-semibold text-slate-900 dark:text-white">Requested By:</span>{' '}
                    {activeDetail.requestor_name} ({activeDetail.department})
                  </p>
                  <p className="font-semibold text-slate-900 dark:text-white">
                    Host: {activeDetail.visitor_host_name}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {[activeDetail.host_department, activeDetail.host_phone, activeDetail.host_email]
                      .filter(Boolean)
                      .join(' · ') || 'Registered Host Employee'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Area: {activeDetail.visiting_area} · {activeDetail.building}
                    {activeDetail.floor && ` · ${activeDetail.floor}`}
                    {activeDetail.specific_office && ` · ${activeDetail.specific_office}`}
                  </p>
                  <p className="font-mono text-xs text-slate-600 dark:text-slate-400">
                    Date In: {activeDetail.arrival_date} · Date Out: {activeDetail.departure_date}
                  </p>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
                <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Meeting Subject, Vehicle &amp; Access Requirements
                </h3>
                <p className="font-medium text-slate-900 dark:text-white">{activeDetail.meeting_subject}</p>
                <div className="pt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
                  <span>Vehicle No: {activeDetail.vehicle_number || 'None'}</span>
                  <span>·</span>
                  <span>Restricted Area: {activeDetail.restricted_area_required ? 'Yes' : 'No'}</span>
                  <span>·</span>
                  <span>Safety Induction: {activeDetail.safety_induction_required ? 'Yes' : 'No'}</span>
                  <span>·</span>
                  <span>PPE Gear: {activeDetail.ppe_required ? 'Yes' : 'No'}</span>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                  <span>Meal: {activeDetail.meal_required ? 'Yes' : 'No'}</span>
                  <span>·</span>
                  <span>Tea/Coffee: {activeDetail.tea_coffee_required ? 'Yes' : 'No'}</span>
                  <span>·</span>
                  <span>Guest House: {activeDetail.guest_house_required ? 'Yes' : 'No'}</span>
                  <span>·</span>
                  <span>Plant Transport: {activeDetail.transportation_required ? 'Yes' : 'No'}</span>
                </div>
                {activeDetail.security_remarks && (
                  <p className="text-xs text-slate-700 dark:text-slate-300 pt-1">
                    Remarks: {activeDetail.security_remarks}
                  </p>
                )}
              </div>

              {/* Approval Trail */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2 text-xs">
                <h3 className="font-semibold text-slate-500 dark:text-slate-400">
                  Sequential Approval Trail
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-2.5 border border-slate-200 dark:border-slate-800">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">1. Submitted</p>
                    <p className="text-slate-500 mt-0.5">{activeDetail.requestor_name}</p>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-2.5 border border-slate-200 dark:border-slate-800">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">2. CMC Security Approval</p>
                    <p className="text-slate-500 mt-0.5">
                      {activeDetail.site_manager_approved_by_name
                        ? `Approved by ${activeDetail.site_manager_approved_by_name}`
                        : 'Pending'}
                    </p>
                  </div>
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-2.5 border border-slate-200 dark:border-slate-800">
                    <p className="font-semibold text-slate-700 dark:text-slate-300">3. White Hall Security Approval</p>
                    <p className="text-slate-500 mt-0.5">
                      {activeDetail.security_officer_approved_by_name
                        ? `Approved by ${activeDetail.security_officer_approved_by_name}`
                        : activeDetail.status === 'Rejected' && activeDetail.rejected_by_name
                          ? `Rejected by ${activeDetail.rejected_by_name}`
                          : 'Pending'}
                    </p>
                  </div>
                </div>
              </div>

              {detailAttachments.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-2">
                  <h3 className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                    Attachments
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {detailAttachments.map((att, i) => (
                      <span
                        key={att.id ?? i}
                        className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs font-mono text-slate-700 dark:text-slate-300"
                      >
                        {att.file_name} ({Math.max(1, Math.round(att.file_size / 1024))} KB)
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {modalError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/60 dark:border-red-800 px-4 py-2.5 text-xs font-medium text-red-800 dark:text-red-200"
                >
                  {modalError}
                </div>
              )}

              {/* Admin Read-Only Banner */}
              {isAdmin && (
                <div className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950/60 px-4 py-3 text-xs text-slate-600 dark:text-slate-300">
                  Admin View-Only: Administrators can view all requests but cannot approve, reject, or change approval status.
                </div>
              )}

              {/* CMC Security Workflow Actions */}
              {isSiteManager && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 bg-slate-50 dark:bg-slate-950/60">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    CMC Security Approval Controls
                  </h3>
                  {!approvalAuthorityEnabled && (
                    <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Your approval authority has been disabled by the Administrator.
                    </div>
                  )}
                  <input
                    type="text"
                    value={remarksInput}
                    onChange={(e) => setRemarksInput(e.target.value)}
                    placeholder="Add review or rejection remarks (optional)..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={
                        !approvalAuthorityEnabled ||
                        !['Submitted', 'Under Review'].includes(activeDetail.status)
                      }
                      onClick={() => handleStatusTransition(activeDetail.id, 'Site Manager Approved')}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-600 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <UserCheck className="w-3.5 h-3.5" />
                      CMC Security Approve
                    </button>
                    <button
                      type="button"
                      disabled={
                        !approvalAuthorityEnabled ||
                        ['Rejected', 'Checked Out', 'Closed'].includes(activeDetail.status)
                      }
                      onClick={() => handleStatusTransition(activeDetail.id, 'Rejected')}
                      className="inline-flex items-center gap-1 rounded-lg bg-red-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-600 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Reject Access
                    </button>
                  </div>
                </div>
              )}

              {/* White Hall Security Workflow Actions */}
              {isSecurityOfficer && (
                <div className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3 bg-slate-50 dark:bg-slate-950/60">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    White Hall Security Approval Controls
                  </h3>
                  {!approvalAuthorityEnabled && (
                    <div className="rounded-md border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      Your approval authority has been disabled by the Administrator.
                    </div>
                  )}
                  {approvalAuthorityEnabled && activeDetail.status !== 'Site Manager Approved' && ['Submitted', 'Under Review'].includes(activeDetail.status) && (
                    <div className="rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-700 px-3 py-2 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      CMC Security approval is required first — White Hall Security Approve is disabled until CMC Security approves.
                    </div>
                  )}
                  <input
                    type="text"
                    value={remarksInput}
                    onChange={(e) => setRemarksInput(e.target.value)}
                    placeholder="Add security review or gate remarks (optional)..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={
                        !approvalAuthorityEnabled ||
                        activeDetail.status !== 'Site Manager Approved'
                      }
                      onClick={() => handleStatusTransition(activeDetail.id, 'Security Officer Approved')}
                      className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <CheckSquare className="w-3.5 h-3.5" />
                      White Hall Security Approve
                    </button>
                    {onOpenGatePass && canGatePass && (
                      <button
                        type="button"
                        onClick={() => {
                          onSelectRequest(null);
                          onOpenGatePass(activeDetail);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-900 dark:bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Open in Gate Check-In
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
