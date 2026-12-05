import React, { useState } from 'react';
import { CheckCircle2, ClipboardList, LogOut, UserCheck, Users } from 'lucide-react';
import { enqueueOfflineAction } from '../lib/offlineStore';
import { apiFetch } from '../lib/apiClient';
import type { AnalyticsData, User, VisitorRequest } from '../types';
import { StatusIndicator } from './StatusIndicator';

interface HostPortalViewProps {
  user: User;
  requests: VisitorRequest[];
  analytics: AnalyticsData | null;
  isOnline: boolean;
  onRefresh: () => void;
}

export const HostPortalView: React.FC<HostPortalViewProps> = ({
  user,
  requests,
  analytics,
  isOnline,
  onRefresh,
}) => {
  const [remarksByReq, setRemarksByReq] = useState<Record<number, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  const myVisitors = requests.filter(
    (r) =>
      r.status !== 'Draft' &&
      (r.visitor_host_user_id === user.id ||
        r.visitor_host_name.toLowerCase() === user.full_name.toLowerCase())
  );

  const totalPeople =
    analytics?.securityMetrics.hostRequestedPeople ??
    myVisitors.reduce((acc, r) => acc + Math.max(1, Number(r.number_of_visitors || 1)), 0);

  const handleConfirm = async (reqId: number, confirmType: 'arrival' | 'departure') => {
    const hostRemarks = remarksByReq[reqId] || '';
    if (!isOnline) {
      enqueueOfflineAction({
        type: 'HOST_CONFIRM',
        payload: { requestId: reqId, confirmType, host_remarks: hostRemarks },
      });
      setFeedback(`Offline: Host ${confirmType} confirmation queued for sync.`);
      return;
    }

    const res = await apiFetch(`/api/checkin/${reqId}/host-confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: confirmType, host_remarks: hostRemarks }),
    });
    if (res.ok) {
      setFeedback(`Visitor ${confirmType} confirmed successfully.`);
      onRefresh();
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Host Employee Portal
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
          View visitors requested under {user.full_name} and confirm meeting arrival / departure
        </p>
      </div>

      {/* Host KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>People Requested Under Your Name</span>
            <Users className="w-4 h-4 text-amber-600" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-amber-700 dark:text-amber-400 tabular-nums">
            {totalPeople}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>Assigned Visitor Requests</span>
            <ClipboardList className="w-4 h-4 text-slate-400" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
            {myVisitors.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
            <span>White Hall Security Approved</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 font-mono text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
            {myVisitors.filter((r) => ['Security Officer Approved', 'Approved', 'Checked In', 'In Meeting'].includes(r.status)).length}
          </p>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          {feedback}
        </div>
      )}

      {myVisitors.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center text-sm text-slate-500">
          No visitor requests are currently assigned under your name.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {myVisitors.map((r) => (
            <div
              key={r.id}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {r.request_number}
                    </span>
                    {r.requestor_user_id === user.id && (
                      <span className="inline-flex items-center rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        Requester &amp; Host
                      </span>
                    )}
                  </div>
                  <StatusIndicator
                    status={r.status}
                    rejectedByName={r.rejected_by_name}
                    rejectedByRole={r.rejected_by_role}
                  />
                </div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  {r.visitor_name}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  {r.visitor_company_name} · {r.visitor_type} · CNIC {r.cnic_number}
                </p>
                <p className="text-xs text-slate-700 dark:text-slate-300">
                  Subject: {r.meeting_subject} · Area: {r.visiting_area} ({r.building})
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Requested by: {r.requestor_name} · Dates: <span className="font-mono">{r.arrival_date} to {r.departure_date}</span>
                </p>
              </div>

              <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                <input
                  type="text"
                  value={remarksByReq[r.id] || ''}
                  onChange={(e) => setRemarksByReq((prev) => ({ ...prev, [r.id]: e.target.value }))}
                  placeholder="Optional host remarks..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={Boolean(r.host_arrival_confirmed)}
                    onClick={() => handleConfirm(r.id, 'arrival')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-45 cursor-pointer"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    {r.host_arrival_confirmed ? 'Arrival Confirmed' : 'Confirm Arrival'}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(r.host_departure_confirmed)}
                    onClick={() => handleConfirm(r.id, 'departure')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-45 cursor-pointer"
                  >
                    {r.host_departure_confirmed ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Departure Confirmed
                      </>
                    ) : (
                      <>
                        <LogOut className="w-3.5 h-3.5" />
                        Confirm Departure
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
