import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import {
  clearDraftLocal,
  enqueueOfflineAction,
  loadDraftLocal,
  saveDraftLocal,
} from '../lib/offlineStore';
import { formatCnicInput, isValidCnic } from '../lib/validation';
import type { HostOption, User, VisitorType } from '../types';

interface RequestFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  hosts: HostOption[];
  isOnline: boolean;
  onSubmitted: (offlineQueued?: boolean) => void;
}

const VISITOR_TYPES: VisitorType[] = [
  'Contractor',
  'Vendor',
  'Customer',
  'Auditor',
  'Government Official',
  'Guest',
  'Other',
];

export const RequestFormModal: React.FC<RequestFormModalProps> = ({
  isOpen,
  onClose,
  user,
  hosts,
  isOnline,
  onSubmitted,
}) => {
  const today = new Date().toISOString().slice(0, 10);

  const buildInitialForm = () => ({
    entry_date: today,
    department: user.department || '',
    visitor_name: '',
    visitor_host_user_id: hosts[0]?.id ? String(hosts[0].id) : '',
    visitor_company_name: '',
    visitor_designation: '',
    visitor_contact_number: '',
    cnic_number: '',
    visitor_type: 'Contractor' as VisitorType,
    arrival_date: today,
    departure_date: today,
    meeting_subject: '',
    vehicle_number: '',
    visiting_area: 'Power House & Turbine Hall',
    building: 'Admin Block A',
    floor: 'Ground Floor',
    specific_office: '',
    restricted_area_required: false,
    safety_induction_required: true,
    ppe_required: true,
    meal_required: false,
    tea_coffee_required: true,
    guest_house_required: false,
    transportation_required: false,
  });

  const [form, setForm] = useState(buildInitialForm);
  const [dupWarning, setDupWarning] = useState<string | null>(null);
  const [allowDuplicate, setAllowDuplicate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Restore draft on open (scoped per user)
  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSuccessBanner(null);
    const saved = loadDraftLocal(user.id);
    if (saved) {
      setForm((prev) => ({
        ...prev,
        entry_date: (saved.entry_date as string) || today,
        department: (saved.department as string) || user.department || '',
        visitor_name: (saved.visitor_name as string) || '',
        visitor_host_user_id: (saved.visitor_host_user_id as string) || prev.visitor_host_user_id,
        visitor_company_name: (saved.visitor_company_name as string) || '',
        visitor_designation: (saved.visitor_designation as string) || '',
        visitor_contact_number: (saved.visitor_contact_number as string) || '',
        cnic_number: (saved.cnic_number as string) || '',
        visitor_type: (saved.visitor_type as VisitorType) || 'Contractor',
        arrival_date: (saved.arrival_date as string) || today,
        departure_date: (saved.departure_date as string) || today,
        meeting_subject: (saved.meeting_subject as string) || '',
        vehicle_number: (saved.vehicle_number as string) || '',
        visiting_area: (saved.visiting_area as string) || 'Power House & Turbine Hall',
        building: (saved.building as string) || 'Admin Block A',
        floor: (saved.floor as string) || 'Ground Floor',
        specific_office: (saved.specific_office as string) || '',
        restricted_area_required: Boolean(saved.restricted_area_required),
        safety_induction_required:
          saved.safety_induction_required !== undefined ? Boolean(saved.safety_induction_required) : true,
        ppe_required: saved.ppe_required !== undefined ? Boolean(saved.ppe_required) : true,
        meal_required: Boolean(saved.meal_required),
        tea_coffee_required:
          saved.tea_coffee_required !== undefined ? Boolean(saved.tea_coffee_required) : true,
        guest_house_required: Boolean(saved.guest_house_required),
        transportation_required: Boolean(saved.transportation_required),
      }));
    } else {
      setForm(buildInitialForm());
    }
  }, [isOpen, user.id, user.department]);

  // Populate default host if hosts load after mount
  useEffect(() => {
    if (!isOpen || hosts.length === 0) return;
    setForm((prev) => {
      if (prev.visitor_host_user_id && hosts.some((h) => String(h.id) === prev.visitor_host_user_id)) {
        return prev;
      }
      return {
        ...prev,
        visitor_host_user_id: String(hosts[0].id),
      };
    });
  }, [isOpen, hosts]);

  // Auto-save form state locally
  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      saveDraftLocal(form, user.id);
    }, 450);
    return () => clearTimeout(timer);
  }, [form, isOpen, user.id]);

  // Duplicate visitor / vehicle check
  useEffect(() => {
    if (!isOpen || !isOnline) return;
    const cleanCnic = form.cnic_number.trim();
    const cleanVeh = form.vehicle_number.trim();
    if (!isValidCnic(cleanCnic) && cleanVeh.length < 3) {
      setDupWarning(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({
          cnic: isValidCnic(cleanCnic) ? cleanCnic : '',
          vehicle: cleanVeh,
          arrival_date: form.arrival_date,
        });
        const res = await apiFetch(`/api/check-duplicate?${params.toString()}`);
        if (!res.ok) return;
        const data = await res.json();
        const warnings: string[] = [];
        if (data.knownVisitor?.is_blacklisted) {
          warnings.push(`ALERT: CNIC ${cleanCnic} is flagged on the plant security watchlist.`);
        }
        if (data.duplicateVisitorRequest) {
          warnings.push(
            `Duplicate visitor request detected: ${data.duplicateVisitorRequest.request_number} (${data.duplicateVisitorRequest.status}) for this CNIC on ${form.arrival_date}.`
          );
        }
        if (data.duplicateVehicleRequest) {
          warnings.push(
            `Duplicate vehicle request detected: ${data.duplicateVehicleRequest.request_number} for vehicle ${data.duplicateVehicleRequest.vehicle_number}.`
          );
        }
        setDupWarning(warnings.length > 0 ? warnings.join(' ') : null);
      } catch {
        // ignore offline check
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [form.cnic_number, form.vehicle_number, form.arrival_date, isOpen, isOnline]);

  if (!isOpen) return null;

  const updateField = <K extends keyof typeof form>(key: K, val: (typeof form)[K]) => {
    setForm((prev) => ({ ...prev, [key]: val }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessBanner(null);

    const selectedHost = hosts.find((h) => String(h.id) === form.visitor_host_user_id);
    if (!selectedHost) {
      setError('Please select a registered Host Employee from the dropdown.');
      return;
    }

    const requiredChecks: [string, string][] = [
      [form.entry_date, 'Entry Date'],
      [form.department, 'Department'],
      [form.visitor_name, 'Visitor Full Name'],
      [form.visitor_company_name, 'Visitor Company Name'],
      [form.visitor_contact_number, 'Contact'],
      [form.cnic_number, 'CNIC'],
      [form.arrival_date, 'Visitor Date In'],
      [form.departure_date, 'Visitor Date Out'],
      [form.meeting_subject, 'Meeting Subject'],
      [form.visiting_area, 'Visiting Area'],
      [form.building, 'Building'],
    ];

    for (const [val, label] of requiredChecks) {
      if (!String(val || '').trim()) {
        setError(`${label} is mandatory before submitting.`);
        return;
      }
    }

    if (!isValidCnic(form.cnic_number)) {
      setError('CNIC must match format XXXXX-XXXXXXX-X (13 digits).');
      return;
    }
    if (form.departure_date < form.arrival_date) {
      setError('Visitor Date Out cannot be earlier than Visitor Date In.');
      return;
    }

    const payload = {
      ...form,
      visitor_host_user_id: selectedHost.id,
      visitor_host_name: selectedHost.full_name,
      purpose_of_visit: form.meeting_subject,
      status: 'Submitted' as const,
      allow_duplicate: allowDuplicate,
    };

    const retainAllExceptThree = () => {
      const nextState = {
        ...form,
        visitor_name: '',
        visitor_contact_number: '',
        cnic_number: '',
      };
      setForm(nextState);
      saveDraftLocal(nextState, user.id);
      setAllowDuplicate(false);
      setDupWarning(null);
    };

    setSubmitting(true);
    try {
      if (!isOnline) {
        enqueueOfflineAction({ type: 'CREATE_REQUEST', payload });
        retainAllExceptThree();
        setSuccessBanner(
          'Offline Mode: Request queued locally. All form details retained except Visitor Name, Contact & CNIC.'
        );
        onSubmitted(true);
        return;
      }

      const res = await apiFetch('/api/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const rawText = await res.text();
      let data: { error?: string; code?: string; request?: { request_number?: string } } = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        if (data.code === 'DUPLICATE_VISITOR') {
          setDupWarning(data.error || null);
        }
        setError(data.error || `Failed to save request (HTTP ${res.status}).`);
        return;
      }

      retainAllExceptThree();
      setSuccessBanner(
        `Request ${data.request?.request_number || ''} submitted and emailed. Enter the next visitor's Full Name, Contact & CNIC or close.`
      );
      onSubmitted(false);
    } catch {
      enqueueOfflineAction({ type: 'CREATE_REQUEST', payload });
      retainAllExceptThree();
      setSuccessBanner(
        'Offline Mode: Request queued locally. All form details retained except Visitor Name, Contact & CNIC.'
      );
      onSubmitted(true);
    } finally {
      setSubmitting(false);
    }
  };

  const inputCls =
    'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500';
  const labelCls = 'block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-4xl max-h-[92vh] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              Visitor Plant Access Request Form
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              On submit, all fields remain populated except Visitor Name, Contact &amp; CNIC for quick multi-visitor entry.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex-1 flex flex-col overflow-hidden">
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/60 dark:border-red-800 px-4 py-3 text-sm text-red-800 dark:text-red-200"
              >
                {error}
              </div>
            )}

            {successBanner && (
              <div
                role="status"
                className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 dark:border-emerald-800 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{successBanner}</span>
              </div>
            )}

            {dupWarning && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/50 dark:border-amber-700 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{dupWarning}</span>
                </div>
                <label className="flex items-center gap-1.5 font-semibold whitespace-nowrap cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowDuplicate}
                    onChange={(e) => setAllowDuplicate(e.target.checked)}
                  />
                  Override &amp; Allow
                </label>
              </div>
            )}

            {/* Main Request Details Grid */}
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className={labelCls}>Entry Date *</label>
                <input
                  type="date"
                  required
                  className={inputCls}
                  value={form.entry_date}
                  onChange={(e) => updateField('entry_date', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Department *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Process Engineering"
                  className={inputCls}
                  value={form.department}
                  onChange={(e) => updateField('department', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Host Employee (Registered) *</label>
                <select
                  required
                  className={inputCls}
                  value={form.visitor_host_user_id}
                  onChange={(e) => updateField('visitor_host_user_id', e.target.value)}
                >
                  {hosts.length === 0 ? (
                    <option value="">No registered Host Employees found</option>
                  ) : (
                    hosts.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.full_name} ({h.department})
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div>
                <label className={labelCls}>Visitor Full Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Muhammad Ali"
                  className={inputCls}
                  value={form.visitor_name}
                  onChange={(e) => updateField('visitor_name', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Contact *</label>
                <input
                  type="tel"
                  required
                  placeholder="0300-1234567"
                  className={`${inputCls} font-mono`}
                  value={form.visitor_contact_number}
                  onChange={(e) => updateField('visitor_contact_number', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>CNIC (XXXXX-XXXXXXX-X) *</label>
                <input
                  type="text"
                  required
                  placeholder="35202-1234567-1"
                  className={`${inputCls} font-mono`}
                  value={form.cnic_number}
                  onChange={(e) => updateField('cnic_number', formatCnicInput(e.target.value))}
                />
              </div>

              <div>
                <label className={labelCls}>Visitor Company Name *</label>
                <input
                  type="text"
                  required
                  placeholder="Organization / Vendor"
                  className={inputCls}
                  value={form.visitor_company_name}
                  onChange={(e) => updateField('visitor_company_name', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Designation</label>
                <input
                  type="text"
                  placeholder="Optional job title"
                  className={inputCls}
                  value={form.visitor_designation}
                  onChange={(e) => updateField('visitor_designation', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Visitor Type *</label>
                <select
                  required
                  className={inputCls}
                  value={form.visitor_type}
                  onChange={(e) => updateField('visitor_type', e.target.value as VisitorType)}
                >
                  {VISITOR_TYPES.map((vt) => (
                    <option key={vt} value={vt}>
                      {vt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={labelCls}>Visitor Date In *</label>
                <input
                  type="date"
                  required
                  className={inputCls}
                  value={form.arrival_date}
                  onChange={(e) => updateField('arrival_date', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Visitor Date Out *</label>
                <input
                  type="date"
                  required
                  className={inputCls}
                  value={form.departure_date}
                  onChange={(e) => updateField('departure_date', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Vehicle No.</label>
                <input
                  type="text"
                  placeholder="LEA-24-8812"
                  className={`${inputCls} font-mono uppercase`}
                  value={form.vehicle_number}
                  onChange={(e) => updateField('vehicle_number', e.target.value.toUpperCase())}
                />
              </div>

              <div className="sm:col-span-2 lg:col-span-3">
                <label className={labelCls}>Meeting Subject *</label>
                <input
                  type="text"
                  required
                  placeholder="Brief meeting or work order subject"
                  className={inputCls}
                  value={form.meeting_subject}
                  onChange={(e) => updateField('meeting_subject', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Visiting Area *</label>
                <input
                  type="text"
                  required
                  className={inputCls}
                  value={form.visiting_area}
                  onChange={(e) => updateField('visiting_area', e.target.value)}
                />
              </div>

              <div>
                <label className={labelCls}>Building *</label>
                <input
                  type="text"
                  required
                  className={inputCls}
                  value={form.building}
                  onChange={(e) => updateField('building', e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Floor</label>
                  <input
                    type="text"
                    className={inputCls}
                    value={form.floor}
                    onChange={(e) => updateField('floor', e.target.value)}
                  />
                </div>
                <div>
                  <label className={labelCls}>Office / Unit</label>
                  <input
                    type="text"
                    placeholder="Unit / Room"
                    className={inputCls}
                    value={form.specific_office}
                    onChange={(e) => updateField('specific_office', e.target.value)}
                  />
                </div>
              </div>
            </section>

            {/* Access Requirements */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Access
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  ['restricted_area_required', 'Restricted Area Access Required'],
                  ['safety_induction_required', 'Safety Induction Required'],
                  ['ppe_required', 'PPE Gear Required'],
                ].map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-xs font-medium cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(form[key as keyof typeof form])}
                      onChange={(e) => updateField(key as keyof typeof form, e.target.checked as never)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </section>

            {/* Additional Requirements */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Additional
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  ['meal_required', 'Meal Required'],
                  ['tea_coffee_required', 'Tea / Coffee Required'],
                  ['guest_house_required', 'Guest House Required'],
                  ['transportation_required', 'Plant Transport Required'],
                ].map(([key, label]) => (
                  <label
                    key={key}
                    className="flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 text-xs font-medium cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(form[key as keyof typeof form])}
                      onChange={(e) => updateField(key as keyof typeof form, e.target.checked as never)}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </section>
          </div>

          {/* Footer Actions */}
          <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                clearDraftLocal(user.id);
                setForm(buildInitialForm());
                setSuccessBanner(null);
                setError(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
            >
              Reset All Fields
            </button>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-60 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                {submitting ? 'Submitting...' : isOnline ? 'Submit Request' : 'Queue Offline Submission'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
