import React, { useState } from 'react';
import { Eye, EyeOff, Lock, Mail, Phone, ShieldPlus, User, UserCheck } from 'lucide-react';
import { apiFetch } from '../lib/apiClient';

interface SignupFormProps {
  onSignupSuccess: (username: string, roleName: string) => void;
  onSwitchToLogin: () => void;
}

const DEPARTMENTS = [
  'Process Engineering',
  'Utilities & Power Plant',
  'HSE & Compliance',
  'Maintenance & Reliability',
  'Logistics & Warehouse',
  'Quality Control & Lab',
  'IT & Plant Automation',
  'Executive Operations',
  'Human Resources & Admin',
];

const SIGNUP_ROLES = [
  {
    code: 'DEPT_REQUESTOR',
    label: 'Department Requestor',
    summary: 'Create and submit visitor access requests and track approvals',
  },
  {
    code: 'HOST_EMPLOYEE',
    label: 'Host Employee',
    summary: 'Confirm assigned visitor arrivals and departures at the plant',
  },
] as const;

export const SignupForm: React.FC<SignupFormProps> = ({ onSignupSuccess, onSwitchToLogin }) => {
  const [fullName, setFullName] = useState('');
  const [employeeId, setEmployeeId] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [department, setDepartment] = useState(DEPARTMENTS[0]);
  const [phone, setPhone] = useState('');
  const [roleCode, setRoleCode] = useState<'DEPT_REQUESTOR' | 'HOST_EMPLOYEE'>('DEPT_REQUESTOR');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter to confirm.');
      return;
    }

    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: fullName.trim(),
          employee_id: employeeId.trim().toUpperCase(),
          username: username.trim().toLowerCase(),
          email: email.trim().toLowerCase(),
          department,
          phone: phone.trim(),
          role_code: roleCode,
          password,
        }),
      });
      const rawText = await res.text();
      let data: { error?: string; username?: string; role_name?: string } = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        setError(data.error || `Registration error (HTTP ${res.status}).`);
      } else {
        onSignupSuccess(data.username || username.trim().toLowerCase(), data.role_name || roleCode);
      }
    } catch {
      setError('Cannot reach plant API server. Verify network or deployment status.');
    } finally {
      setLoading(false);
    }
  };

  const inputCls =
    'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500';

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Create Employee Account
        </h2>
        <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
          Register your HPSL employee profile. Accounts are saved directly to the plant Excel database.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/60 dark:text-red-200"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              htmlFor="signup-fullname"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Full Name
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-fullname"
                type="text"
                required
                minLength={2}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Hassan Raza"
                className={inputCls}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="signup-empid"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Employee ID
            </label>
            <div className="relative">
              <UserCheck className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-empid"
                type="text"
                required
                minLength={3}
                value={employeeId}
                onChange={(e) => setEmployeeId(e.target.value)}
                placeholder="e.g. HPSL-0512"
                className={`${inputCls} font-mono uppercase`}
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              htmlFor="signup-username"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Username
            </label>
            <div className="relative">
              <UserCheck className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-username"
                type="text"
                required
                minLength={3}
                pattern="[a-zA-Z0-9_.-]{3,30}"
                title="3-30 characters using letters, numbers, dots, underscores, or hyphens"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="hassan.raza"
                className={`${inputCls} font-mono`}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="signup-phone"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Phone Extension / Mobile
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-phone"
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+92-300-1234567"
                className={inputCls}
              />
            </div>
          </div>
        </div>

        <div>
          <label
            htmlFor="signup-email"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
          >
            Plant Work Email
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              id="signup-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="hassan.raza@hpsl-plant.local"
              className={inputCls}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              htmlFor="signup-dept"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Department
            </label>
            <select
              id="signup-dept"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {DEPARTMENTS.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="signup-role"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Portal Role
            </label>
            <select
              id="signup-role"
              value={roleCode}
              onChange={(e) => setRoleCode(e.target.value as 'DEPT_REQUESTOR' | 'HOST_EMPLOYEE')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {SIGNUP_ROLES.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400">
          {SIGNUP_ROLES.find((r) => r.code === roleCode)?.summary}. Security Officer and Administrator roles are assigned by Security Administration.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label
              htmlFor="signup-password"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Min 6 characters"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-9 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div>
            <label
              htmlFor="signup-confirm-password"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1"
            >
              Confirm Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                id="signup-confirm-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={6}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
                className={inputCls}
              />
            </div>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-60 transition-colors cursor-pointer whitespace-nowrap"
        >
          <ShieldPlus className="w-4 h-4" />
          {loading ? 'Registering Employee Account...' : 'Register Account'}
        </button>
      </form>

      <div className="border-t border-slate-200 dark:border-slate-800 pt-4 text-center text-xs text-slate-600 dark:text-slate-400">
        Already have an HPSL employee account?{' '}
        <button
          type="button"
          onClick={onSwitchToLogin}
          className="font-semibold text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
        >
          Sign in instead
        </button>
      </div>
    </div>
  );
};
