import React, { useEffect, useState } from 'react';
import {
  Database,
  Download,
  Edit3,
  Eye,
  EyeOff,
  LockOpen,
  Mail,
  RefreshCw,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/apiClient';
import { formatCnicInput } from '../lib/validation';
import { ExcelDatabasePanel } from './ExcelDatabasePanel';
import type {
  AuditLogEntry,
  BackupFileInfo,
  LoginHistoryEntry,
  NotificationItem,
  SystemConfigItem,
  User,
} from '../types';

interface AdminConsoleViewProps {
  outbox: NotificationItem[];
  currentUser: User;
}

interface RoleRow {
  id: number;
  code: string;
  name: string;
  access_level: string;
  description: string;
}

const ROLE_ORDER = [
  'DEPT_REQUESTOR',
  'HOST_EMPLOYEE',
  'SITE_MANAGER',
  'SECURITY_OFFICER',
  'SECURITY_ADMIN',
];

export const AdminConsoleView: React.FC<AdminConsoleViewProps> = ({ outbox, currentUser }) => {
  const [subTab, setSubTab] = useState<'users' | 'excel' | 'audit' | 'outbox' | 'config' | 'backup'>('users');
  const [users, setUsers] = useState<User[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loginHistory, setLoginHistory] = useState<LoginHistoryEntry[]>([]);
  const [configs, setConfigs] = useState<SystemConfigItem[]>([]);
  const [backups, setBackups] = useState<BackupFileInfo[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [showNewPassword, setShowNewPassword] = useState(false);

  const [newUser, setNewUser] = useState({
    employee_id: '',
    username: '',
    full_name: '',
    email: '',
    department: '',
    phone: '',
    role_codes: ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'] as string[],
    can_approve: true,
    password: '',
  });

  const [editingUser, setEditingUser] = useState<{
    id: number;
    username: string;
    full_name: string;
    cnic: string;
    phone: string;
    email: string;
    department: string;
    password: string;
  } | null>(null);
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<User | null>(null);
  const [deletingUserId, setDeletingUserId] = useState<number | null>(null);
  const [creatingUser, setCreatingUser] = useState(false);
  const [refreshingList, setRefreshingList] = useState(false);
  const [recentUserId, setRecentUserId] = useState<number | null>(null);

  const sortUsersNewestFirst = (list: User[]): User[] => {
    return list.slice().sort((a, b) => {
      const aAdmin = a.username.toLowerCase() === 'admin' ? 0 : 1;
      const bAdmin = b.username.toLowerCase() === 'admin' ? 0 : 1;
      if (aAdmin !== bAdmin) return aAdmin - bAdmin;
      return Number(b.id) - Number(a.id);
    });
  };

  const loadAll = async (ensureUser?: User) => {
    setRefreshingList(true);
    try {
      const uRes = await apiFetch('/api/users');
      if (uRes.ok) {
        const fetched = ((await uRes.json()).users || []) as User[];
        if (ensureUser && !fetched.some((item) => item.id === ensureUser.id)) {
          setUsers(sortUsersNewestFirst([ensureUser, ...fetched]));
        } else {
          setUsers(sortUsersNewestFirst(fetched));
        }
      } else if (ensureUser) {
        setUsers((prev) =>
          prev.some((item) => item.id === ensureUser.id)
            ? sortUsersNewestFirst(prev)
            : sortUsersNewestFirst([ensureUser, ...prev])
        );
      }

      const rRes = await apiFetch('/api/roles');
      if (rRes.ok) {
        const roleData = ((await rRes.json()).roles as RoleRow[]).slice().sort((a, b) => {
          const ia = ROLE_ORDER.indexOf(a.code);
          const ib = ROLE_ORDER.indexOf(b.code);
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
        });
        setRoles(roleData);
      }

      const aRes = await apiFetch('/api/audit-logs');
      if (aRes.ok) setAuditLogs((await aRes.json()).logs);

      const lRes = await apiFetch('/api/login-history');
      if (lRes.ok) setLoginHistory((await lRes.json()).history);

      const cRes = await apiFetch('/api/config');
      if (cRes.ok) setConfigs((await cRes.json()).configs);

      const bRes = await apiFetch('/api/backup/list');
      if (bRes.ok) setBackups((await bRes.json()).backups);
    } catch {
      // ignore offline
    } finally {
      setRefreshingList(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const isExclusiveRoleSelected = newUser.role_codes.some((c) =>
    ['SECURITY_ADMIN', 'SITE_MANAGER', 'SECURITY_OFFICER'].includes(c)
  );
  const isRequesterSelected = newUser.role_codes.includes('DEPT_REQUESTOR');
  const isHostSelected = newUser.role_codes.includes('HOST_EMPLOYEE');
  const isApproverSelected =
    newUser.role_codes.includes('SITE_MANAGER') || newUser.role_codes.includes('SECURITY_OFFICER');

  const selectedRoleLabel = (() => {
    if (newUser.role_codes.includes('SECURITY_ADMIN')) return 'Admin';
    if (newUser.role_codes.includes('SITE_MANAGER')) return 'CMC Security';
    if (newUser.role_codes.includes('SECURITY_OFFICER')) return 'White Hall Security';
    if (isRequesterSelected && isHostSelected) return 'Requester & Host';
    if (isHostSelected) return 'Host';
    return 'Requester';
  })();

  const toggleStandardRole = (code: 'DEPT_REQUESTOR' | 'HOST_EMPLOYEE') => {
    setNewUser((prev) => {
      const standardOnly = prev.role_codes.filter(
        (c) => c === 'DEPT_REQUESTOR' || c === 'HOST_EMPLOYEE'
      );
      const exists = standardOnly.includes(code);
      let next: string[];
      if (exists) {
        next = standardOnly.filter((c) => c !== code);
        if (next.length === 0) {
          next = [code];
        }
      } else {
        next = [...standardOnly, code];
      }
      const ordered = ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'].filter((c) => next.includes(c));
      return {
        ...prev,
        role_codes: ordered,
        can_approve: true,
      };
    });
  };

  const selectExclusiveRole = (code: string) => {
    setNewUser((prev) => ({
      ...prev,
      role_codes: [code],
      can_approve: code !== 'SECURITY_ADMIN',
    }));
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creatingUser) return;
    setErr(null);
    setMsg(null);
    setCreatingUser(true);
    try {
      const res = await apiFetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          employee_id: newUser.employee_id,
          username: newUser.username,
          full_name: newUser.full_name,
          email: newUser.email,
          department: newUser.department,
          phone: newUser.phone,
          role_codes: newUser.role_codes,
          can_approve: newUser.role_codes.includes('SECURITY_ADMIN') ? false : newUser.can_approve,
          password: newUser.password,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error || 'Failed to register account.');
        return;
      }
      const createdUser = data.user as User | undefined;
      if (createdUser) {
        setUsers((prev) => {
          const exists = prev.some((item) => item.id === createdUser.id);
          const next = exists
            ? prev.map((item) => (item.id === createdUser.id ? createdUser : item))
            : [createdUser, ...prev];
          return sortUsersNewestFirst(next);
        });
        setRecentUserId(createdUser.id);
      }
      setMsg(
        `Registered ${data.role_name || selectedRoleLabel} account "@${data.username || newUser.username}" and added to Registered Users.`
      );
      setNewUser({
        employee_id: '',
        username: '',
        full_name: '',
        email: '',
        department: '',
        phone: '',
        role_codes: ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'],
        can_approve: true,
        password: '',
      });
      void loadAll(createdUser);
    } catch {
      setErr('Unable to reach server while registering account.');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleSaveEditUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    setErr(null);
    setMsg(null);
    const payload: Record<string, unknown> = {
      full_name: editingUser.full_name,
      cnic: editingUser.cnic,
      phone: editingUser.phone,
      email: editingUser.email,
      department: editingUser.department,
    };
    if (editingUser.password.trim()) {
      payload.password = editingUser.password;
    }
    const res = await apiFetch(`/api/users/${editingUser.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Failed to update account details.');
      return;
    }
    if (data.user) {
      setUsers((prev) => prev.map((item) => (item.id === data.user.id ? data.user : item)));
    }
    setMsg(
      `Updated account "@${editingUser.username}"${editingUser.password.trim() ? ' (including new password)' : ''}.`
    );
    setEditingUser(null);
    void loadAll();
  };

  const handleToggleUser = async (u: User) => {
    setErr(null);
    setMsg(null);
    const res = await apiFetch(`/api/users/${u.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active: !u.is_active }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Could not update user status.');
      return;
    }
    if (data.user) {
      setUsers((prev) => prev.map((item) => (item.id === data.user.id ? data.user : item)));
    }
    setMsg(`${u.username} login ${u.is_active ? 'disabled' : 'enabled'}.`);
    void loadAll();
  };

  const handleToggleApprovalAuthority = async (u: User) => {
    setErr(null);
    setMsg(null);
    const nextCanApprove = !(u.can_approve !== 0);
    const res = await apiFetch(`/api/users/${u.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ can_approve: nextCanApprove }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Could not update approval authority.');
      return;
    }
    if (data.user) {
      setUsers((prev) => prev.map((item) => (item.id === data.user.id ? data.user : item)));
    }
    setMsg(
      `${u.username} request approval authority ${nextCanApprove ? 'enabled' : 'disabled'}.`
    );
    void loadAll();
  };

  const handleChangeRoleSelection = async (u: User, roleCodesValue: string) => {
    setErr(null);
    setMsg(null);
    const nextCodes = roleCodesValue
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await apiFetch(`/api/users/${u.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role_codes: nextCodes }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErr(data.error || 'Could not update user role.');
      return;
    }
    if (data.user) {
      setUsers((prev) => prev.map((item) => (item.id === data.user.id ? data.user : item)));
    }
    const labelMap: Record<string, string> = {
      'DEPT_REQUESTOR,HOST_EMPLOYEE': 'Requester & Host',
      DEPT_REQUESTOR: 'Requester',
      HOST_EMPLOYEE: 'Host',
      SITE_MANAGER: 'CMC Security',
      SECURITY_OFFICER: 'White Hall Security',
      SECURITY_ADMIN: 'Admin',
    };
    setMsg(`Assigned ${labelMap[roleCodesValue] || 'updated role'} to ${u.username}.`);
    void loadAll();
  };

  const handleUnlockUser = async (id: number) => {
    await apiFetch(`/api/users/${id}/unlock`, { method: 'POST' });
    setMsg('Account unlocked.');
    void loadAll();
  };

  const handleDeleteUser = async (u: User) => {
    setErr(null);
    setMsg(null);
    setDeletingUserId(u.id);
    try {
      const res = await apiFetch(`/api/users/${u.id}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) {
        setErr(data.error || 'Could not delete user account.');
        return;
      }
      if (editingUser?.id === u.id) {
        setEditingUser(null);
      }
      setUsers((prev) => prev.filter((item) => item.id !== u.id));
      setConfirmDeleteUser(null);
      setMsg(`Deleted account "@${u.username}" (${u.full_name}) from system and Excel database.`);
      void loadAll();
    } catch {
      setErr('Failed to reach server while deleting account.');
    } finally {
      setDeletingUserId(null);
    }
  };

  const handleSaveConfig = async () => {
    setErr(null);
    setMsg(null);
    const res = await apiFetch('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates: configs.map((c) => ({ key: c.key, value: c.value })) }),
    });
    if (res.ok) setMsg('System security configuration saved.');
  };

  const handleCreateBackup = async () => {
    setMsg(null);
    const res = await apiFetch('/api/backup/create', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      setMsg(`Created Excel database backup: ${data.backup.fileName}`);
      void loadAll();
    }
  };

  const handleDownloadBackup = async (fileName: string) => {
    setErr(null);
    try {
      const res = await apiFetch(`/api/backup/download/${encodeURIComponent(fileName)}`);
      if (!res.ok) {
        setErr('Failed to download backup file.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setErr('Download failed. Check server connection.');
    }
  };

  const inputCls =
    'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500';

  const labelCls = 'block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1';

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Security Administration &amp; Governance
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-0.5">
            Admin-only user registration across all 5 roles, approval authority controls, live Excel database, and email alert relay
          </p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-lg bg-slate-200/70 dark:bg-slate-800">
          {[
            ['users', 'Account Registration'],
            ['excel', 'Excel Database'],
            ['audit', 'Audit & Logins'],
            ['outbox', 'Email Alerts'],
            ['config', 'Configuration'],
            ['backup', 'Excel Backups'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id as typeof subTab)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {msg && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 dark:border-emerald-800 px-4 py-2.5 text-xs font-medium text-emerald-800 dark:text-emerald-200">
          {msg}
        </div>
      )}
      {err && (
        <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-950/40 dark:border-red-800 px-4 py-2.5 text-xs font-medium text-red-800 dark:text-red-200">
          {err}
        </div>
      )}

      {/* 1. ADMIN-ONLY ACCOUNT REGISTRATION & ROLE MANAGEMENT */}
      {subTab === 'users' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateUser}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-amber-600" />
                  Register New Account (Admin Only)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Public sign-up is disabled. Standard accounts can be assigned both Requester and Host roles together, or pick an exclusive CMC Security, White Hall Security, or Admin role.
                </p>
              </div>
            </div>

            {/* Role Selector Strip */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className={labelCls}>1. Select Account Role(s) *</label>
                {!isExclusiveRoleSelected && (
                  <button
                    type="button"
                    onClick={() =>
                      setNewUser((prev) => ({
                        ...prev,
                        role_codes: ['DEPT_REQUESTOR', 'HOST_EMPLOYEE'],
                        can_approve: true,
                      }))
                    }
                    className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    Assign Both Requester &amp; Host
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                {roles.map((r) => {
                  const isStandard = r.code === 'DEPT_REQUESTOR' || r.code === 'HOST_EMPLOYEE';
                  const active = newUser.role_codes.includes(r.code);
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        if (isStandard) {
                          toggleStandardRole(r.code as 'DEPT_REQUESTOR' | 'HOST_EMPLOYEE');
                        } else {
                          selectExclusiveRole(r.code);
                        }
                      }}
                      className={`text-left rounded-lg border p-2.5 transition-colors cursor-pointer ${
                        active
                          ? 'border-amber-600 bg-amber-50 dark:bg-amber-950/40 dark:border-amber-500 text-slate-900 dark:text-white'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold">{r.name}</p>
                        {isStandard ? (
                          <span
                            className={`inline-flex items-center justify-center w-4 h-4 rounded border text-[10px] font-bold ${
                              active
                                ? 'border-amber-600 bg-amber-600 text-white'
                                : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-transparent'
                            }`}
                          >
                            ✓
                          </span>
                        ) : (
                          <span className="text-[10px] font-medium text-slate-400">Exclusive</span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 line-clamp-2">
                        {r.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Account Registration Fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label htmlFor="reg-fullname" className={labelCls}>
                  Full Name *
                </label>
                <input
                  id="reg-fullname"
                  required
                  placeholder="Full Name"
                  className={inputCls}
                  value={newUser.full_name}
                  onChange={(e) => setNewUser({ ...newUser, full_name: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="reg-empid" className={labelCls}>
                  Employee ID (Auto if blank)
                </label>
                <input
                  id="reg-empid"
                  placeholder="e.g. HUB-0210"
                  className={`${inputCls} font-mono uppercase`}
                  value={newUser.employee_id}
                  onChange={(e) => setNewUser({ ...newUser, employee_id: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="reg-phone" className={labelCls}>
                  Contact Number {isRequesterSelected ? '*' : '(Optional)'}
                </label>
                <input
                  id="reg-phone"
                  required={isRequesterSelected}
                  placeholder="0300-1234567"
                  className={inputCls}
                  value={newUser.phone}
                  onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="reg-email" className={labelCls}>
                  Email Address *
                </label>
                <input
                  id="reg-email"
                  required
                  type="email"
                  placeholder="user@hub-plant.com"
                  className={inputCls}
                  value={newUser.email}
                  onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="reg-username" className={labelCls}>
                  Login Username / ID *
                </label>
                <input
                  id="reg-username"
                  required
                  placeholder="e.g. ali.host"
                  className={`${inputCls} font-mono`}
                  value={newUser.username}
                  onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                />
              </div>

              <div>
                <label htmlFor="reg-password" className={labelCls}>
                  Initial Password (min 6) *
                </label>
                <div className="relative">
                  <input
                    id="reg-password"
                    required
                    type={showNewPassword ? 'text' : 'password'}
                    minLength={6}
                    placeholder="Minimum 6 characters"
                    className={`${inputCls} pr-8`}
                    value={newUser.password}
                    onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showNewPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="sm:col-span-2 lg:col-span-2">
                <label htmlFor="reg-department" className={labelCls}>
                  Department (Optional)
                </label>
                <input
                  id="reg-department"
                  placeholder="Defaults to General"
                  className={inputCls}
                  value={newUser.department}
                  onChange={(e) => setNewUser({ ...newUser, department: e.target.value })}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              {isApproverSelected ? (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newUser.can_approve}
                    onChange={(e) => setNewUser({ ...newUser, can_approve: e.target.checked })}
                    className="rounded border-slate-300 text-amber-600 focus:ring-amber-500"
                  />
                  Grant request approval authority immediately for this {selectedRoleLabel}
                </label>
              ) : (
                <span className="text-xs text-slate-500">
                  {newUser.role_codes.includes('SECURITY_ADMIN')
                    ? 'Admin accounts can register users and view all requests, without request approval actions.'
                    : isRequesterSelected && isHostSelected
                      ? 'Dual-role account: user can submit visitor requests as Requester and host/confirm visitors as Host.'
                      : isHostSelected
                        ? 'Hosts can sign in, change their own ID/password, view visitors under their name, and submit requests.'
                        : 'Requesters can change their password anytime and submit visitor access requests.'}
                </span>
              )}

              <button
                type="submit"
                disabled={creatingUser}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-60 cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                {creatingUser ? 'Registering Account...' : `Register ${selectedRoleLabel} Account`}
              </button>
            </div>
          </form>

          {/* Inline Edit / Reset Password Drawer */}
          {editingUser && (
            <form
              onSubmit={handleSaveEditUser}
              className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-950/20 p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Edit Account / Reset Password: @{editingUser.username}
                </h3>
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="p-1 text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Full Name</label>
                  <input
                    required
                    className={inputCls}
                    value={editingUser.full_name}
                    onChange={(e) => setEditingUser({ ...editingUser, full_name: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelCls}>CNIC</label>
                  <input
                    className={`${inputCls} font-mono`}
                    value={editingUser.cnic}
                    onChange={(e) =>
                      setEditingUser({ ...editingUser, cnic: formatCnicInput(e.target.value) })
                    }
                  />
                </div>
                <div>
                  <label className={labelCls}>Contact Number</label>
                  <input
                    className={inputCls}
                    value={editingUser.phone}
                    onChange={(e) => setEditingUser({ ...editingUser, phone: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelCls}>Email</label>
                  <input
                    required
                    type="email"
                    className={inputCls}
                    value={editingUser.email}
                    onChange={(e) => setEditingUser({ ...editingUser, email: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelCls}>Department</label>
                  <input
                    className={inputCls}
                    value={editingUser.department}
                    onChange={(e) => setEditingUser({ ...editingUser, department: e.target.value })}
                  />
                </div>
                <div>
                  <label className={labelCls}>Reset Password (leave blank to keep current)</label>
                  <input
                    type="password"
                    minLength={6}
                    placeholder="New password (min 6)"
                    className={inputCls}
                    value={editingUser.password}
                    onChange={(e) => setEditingUser({ ...editingUser, password: e.target.value })}
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingUser(null)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-1.5 text-xs font-semibold text-white cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Account Changes
                </button>
              </div>
            </form>
          )}

          {/* Admin-Only Delete Confirmation Banner */}
          {confirmDeleteUser && currentUser.role_code === 'SECURITY_ADMIN' && (
            <div
              role="alertdialog"
              aria-labelledby="delete-account-title"
              className="rounded-xl border border-red-300 dark:border-red-800 bg-red-50/90 dark:bg-red-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="space-y-1">
                <h3 id="delete-account-title" className="text-sm font-semibold text-red-900 dark:text-red-200 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-red-600 dark:text-red-400" />
                  Confirm Permanent Account Deletion
                </h3>
                <p className="text-xs text-red-800 dark:text-red-300">
                  Are you sure you want to permanently delete <strong>{confirmDeleteUser.full_name}</strong> (
                  <span className="font-mono">@{confirmDeleteUser.username}</span>, {confirmDeleteUser.role_name})? This revokes their access immediately and removes the account from the Excel workbook.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteUser(null)}
                  disabled={deletingUserId === confirmDeleteUser.id}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteUser(confirmDeleteUser)}
                  disabled={deletingUserId === confirmDeleteUser.id}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deletingUserId === confirmDeleteUser.id ? 'Deleting...' : 'Delete Account'}
                </button>
              </div>
            </div>
          )}

          {/* Registered Users Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Registered Users ({users.length})
              </h3>
              <button
                type="button"
                disabled={refreshingList}
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${refreshingList ? 'animate-spin' : ''}`} />
                {refreshingList ? 'Refreshing...' : 'Refresh List'}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 font-semibold text-slate-600 dark:text-slate-400">
                    <th className="py-2.5 px-4">User &amp; Employee ID</th>
                    <th className="py-2.5 px-4">Assigned Role</th>
                    <th className="py-2.5 px-4">Contact / Dept</th>
                    <th className="py-2.5 px-4">Login Status</th>
                    <th className="py-2.5 px-4">Approval Authority</th>
                    <th className="py-2.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {users.map((u) => {
                    const isLocked = Boolean(u.locked_until && new Date(u.locked_until).getTime() > Date.now());
                    const isPrimaryAdmin = u.username.toLowerCase() === 'admin';
                    const isSelf = u.id === currentUser.id;
                    const isApproverRole = u.role_code === 'SITE_MANAGER' || u.role_code === 'SECURITY_OFFICER';
                    const canApproveEnabled = u.can_approve !== 0;
                    const isRecentlyAdded = recentUserId === u.id;

                    return (
                      <tr
                        key={u.id}
                        className={isRecentlyAdded ? 'bg-emerald-50/70 dark:bg-emerald-950/25' : undefined}
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                            <span>{u.full_name}</span>
                            {isRecentlyAdded && (
                              <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">
                                New
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-slate-500">
                            @{u.username} · {u.email}
                          </div>
                          <div className="font-mono text-[11px] text-slate-400">
                            ID: {u.employee_id}{u.cnic ? ` · CNIC: ${u.cnic}` : ''}
                          </div>
                        </td>
                        <td className="py-2.5 px-4">
                          <select
                            aria-label={`Role for ${u.username}`}
                            disabled={isPrimaryAdmin}
                            value={u.assigned_roles || u.role_code}
                            onChange={(e) => handleChangeRoleSelection(u, e.target.value)}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs font-medium text-slate-800 dark:text-slate-100 disabled:opacity-60"
                          >
                            <option value="DEPT_REQUESTOR,HOST_EMPLOYEE">Requester &amp; Host</option>
                            <option value="DEPT_REQUESTOR">Requester Only</option>
                            <option value="HOST_EMPLOYEE">Host Only</option>
                            <option value="SITE_MANAGER">CMC Security</option>
                            <option value="SECURITY_OFFICER">White Hall Security</option>
                            <option value="SECURITY_ADMIN">Admin</option>
                          </select>
                        </td>
                        <td className="py-2.5 px-4">
                          <div>{u.phone || '-'}</div>
                          <div className="text-slate-500">{u.department}</div>
                        </td>
                        <td className="py-2.5 px-4">
                          {isLocked ? (
                            <span className="text-red-600 font-semibold">Locked ({u.failed_login_attempts} fails)</span>
                          ) : u.is_active ? (
                            <span className="text-emerald-700 dark:text-emerald-400 font-medium">Active</span>
                          ) : (
                            <span className="text-slate-400">Disabled</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4">
                          {u.role_code === 'SECURITY_ADMIN' ? (
                            <span className="text-slate-500">View-Only</span>
                          ) : isApproverRole ? (
                            <button
                              type="button"
                              onClick={() => handleToggleApprovalAuthority(u)}
                              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-semibold border cursor-pointer ${
                                canApproveEnabled
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
                                  : 'border-red-300 bg-red-50 text-red-700 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300'
                              }`}
                            >
                              {canApproveEnabled ? (
                                <>
                                  <ShieldCheck className="w-3 h-3" />
                                  Approval Enabled
                                </>
                              ) : (
                                <>
                                  <ShieldAlert className="w-3 h-3" />
                                  Approval Disabled
                                </>
                              )}
                            </button>
                          ) : (
                            <span className="text-slate-400">N/A</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setEditingUser({
                                id: u.id,
                                username: u.username,
                                full_name: u.full_name,
                                cnic: u.cnic || '',
                                phone: u.phone || '',
                                email: u.email,
                                department: u.department,
                                password: '',
                              })
                            }
                            className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit / Pass
                          </button>
                          {isLocked && (
                            <button
                              type="button"
                              onClick={() => handleUnlockUser(u.id)}
                              className="inline-flex items-center gap-1 rounded border border-amber-400 px-2 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 cursor-pointer"
                            >
                              <LockOpen className="w-3 h-3" />
                              Unlock
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isPrimaryAdmin}
                            onClick={() => handleToggleUser(u)}
                            className="rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-medium disabled:opacity-50 cursor-pointer"
                          >
                            {u.is_active ? 'Disable Login' : 'Enable Login'}
                          </button>
                          {currentUser.role_code === 'SECURITY_ADMIN' && (
                            <button
                              type="button"
                              disabled={isPrimaryAdmin || isSelf}
                              onClick={() => setConfirmDeleteUser(u)}
                              title={
                                isPrimaryAdmin || isSelf
                                  ? 'Primary Admin and active self-account cannot be deleted'
                                  : `Delete account @${u.username}`
                              }
                              className="inline-flex items-center gap-1 rounded border border-red-300 dark:border-red-800 px-2 py-1 text-[11px] font-medium text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. LIVE EXCEL DATABASE VIEWER & EDITOR */}
      {subTab === 'excel' && <ExcelDatabasePanel />}

      {/* 3. AUDIT LOGS & LOGIN HISTORY */}
      {subTab === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-600" />
              <h2 className="text-sm font-semibold">Security Audit Trail</h2>
            </div>
            <div className="max-h-[500px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-4 py-2.5 space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {log.action} · {log.entity_type} {log.entity_id}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">{log.created_at}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">{log.details}</p>
                  <p className="font-mono text-[11px] text-slate-400">
                    User: {log.username} ({log.role_code}) · IP: {log.ip_address}
                  </p>
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-sm font-semibold">Authentication &amp; IP Login History</h2>
            </div>
            <div className="max-h-[500px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {loginHistory.map((h) => (
                <div key={h.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {h.username_attempted}
                    </span>
                    <span className={`ml-2 font-medium ${h.success ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600'}`}>
                      {h.success ? 'Success' : `Failed (${h.failure_reason || 'Denied'})`}
                    </span>
                    <p className="font-mono text-[11px] text-slate-400 mt-0.5">
                      IP: {h.ip_address}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">{h.created_at}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* 4. EMAIL & SMS NOTIFICATION OUTBOX */}
      {subTab === 'outbox' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold">Email Alert Log (binteaqeel2004@gmail.com &amp; Plant Relay)</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Every submitted visitor request dispatches an automatic alert to the configured admin email (binteaqeel2004@gmail.com) without external API keys.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 font-semibold text-slate-600 dark:text-slate-400">
                  <th className="py-2.5 px-4">Channel</th>
                  <th className="py-2.5 px-4">Event</th>
                  <th className="py-2.5 px-4">Recipient</th>
                  <th className="py-2.5 px-4">Message</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Created</th>
                  <th className="py-2.5 px-4 text-right">Mail Client</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {outbox.map((item) => {
                  const recipient = (item.recipient_address || '').trim();
                  const canMailto = item.channel === 'EMAIL' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient);
                  const mailtoHref = canMailto
                    ? `mailto:${encodeURIComponent(recipient)}?subject=${encodeURIComponent(
                        `[Hub Plant Access] ${item.title}`
                      )}&body=${encodeURIComponent(item.message)}`
                    : '';

                  return (
                    <tr key={item.id}>
                      <td className="py-2.5 px-4 font-mono font-semibold">{item.channel}</td>
                      <td className="py-2.5 px-4 font-mono">{item.event_type}</td>
                      <td className="py-2.5 px-4 font-mono">{recipient || '-'}</td>
                      <td className="py-2.5 px-4">{item.message}</td>
                      <td className="py-2.5 px-4 font-mono">{item.delivery_status}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-400">{item.created_at}</td>
                      <td className="py-2.5 px-4 text-right">
                        {canMailto ? (
                          <a
                            href={mailtoHref}
                            className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                          >
                            <Mail className="w-3 h-3" />
                            Send
                          </a>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 5. SYSTEM CONFIGURATION */}
      {subTab === 'config' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Plant Security &amp; Email Relay Configuration</h2>
            <button
              type="button"
              onClick={handleSaveConfig}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              Save Settings
            </button>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {configs.map((c, idx) => (
              <div key={c.key} className="py-3 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                <div className="md:col-span-5">
                  <p className="font-mono text-xs font-semibold text-slate-900 dark:text-white">{c.key}</p>
                  <p className="text-xs text-slate-500">{c.description}</p>
                </div>
                <div className="md:col-span-7">
                  <input
                    type="text"
                    value={c.value}
                    onChange={(e) => {
                      const next = [...configs];
                      next[idx] = { ...c, value: e.target.value };
                      setConfigs(next);
                    }}
                    className={inputCls}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 6. EXCEL WORKBOOK BACKUPS */}
      {subTab === 'backup' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Database className="w-4 h-4 text-amber-600" />
                Excel Workbook Backup Archives (.xlsx)
              </h2>
              <p className="text-xs text-slate-500 mt-1">
                All operational data is stored and maintained directly in data/hub_plant_database.xlsx. Create or download workbook backups below.
              </p>
            </div>
            <button
              type="button"
              onClick={handleCreateBackup}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              <Database className="w-3.5 h-3.5" />
              Create Excel Backup Now
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-sm font-semibold">
              Local Excel Backup Archives (data/backups/)
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {backups.map((b) => (
                <div key={b.fileName} className="px-4 py-3 flex items-center justify-between gap-4">
                  <div>
                    <p className="font-mono font-semibold text-slate-900 dark:text-white">{b.fileName}</p>
                    <p className="font-mono text-slate-500">
                      {(b.sizeBytes / 1024).toFixed(1)} KB · Created {new Date(b.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleDownloadBackup(b.fileName)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-3 py-1.5 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download .xlsx
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
