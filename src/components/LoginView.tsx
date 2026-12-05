import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Lock, Mail, Phone, Shield, UserCheck, UserCog } from 'lucide-react';
import type { User } from '../types';
import { apiFetch, setSessionToken } from '../lib/apiClient';

interface LoginViewProps {
  onLoginSuccess: (user: User) => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLoginSuccess, theme, onToggleTheme }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imgError, setImgError] = useState(false);

  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [setupFullName, setSetupFullName] = useState('');
  const [setupUsername, setSetupUsername] = useState('admin');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPhone, setSetupPhone] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [setupConfirm, setSetupConfirm] = useState('');

  useEffect(() => {
    apiFetch('/api/auth/bootstrap-status')
      .then(async (res) => {
        if (res.ok) {
          const data = (await res.json()) as { needsAdminSetup?: boolean };
          setNeedsAdminSetup(Boolean(data.needsAdminSetup));
        }
      })
      .catch(() => {
        // ignore offline check
      });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const rawText = await res.text();
      let data: { error?: string; user?: User; token?: string } = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        setError(data.error || `Authentication error (HTTP ${res.status}).`);
      } else if (data.user) {
        setSessionToken(data.token || null);
        onLoginSuccess(data.user);
      } else {
        setError('Invalid server response during sign-in.');
      }
    } catch {
      setError('Cannot reach plant API server. Verify network or deployment status.');
    } finally {
      setLoading(false);
    }
  };

  const handleBootstrapAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (setupPassword.length < 6) {
      setError('Administrator password must be at least 6 characters.');
      return;
    }
    if (setupPassword !== setupConfirm) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch('/api/auth/bootstrap-admin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: setupFullName,
          username: setupUsername,
          email: setupEmail,
          phone: setupPhone,
          password: setupPassword,
        }),
      });
      const data = (await res.json()) as { error?: string; user?: User; token?: string };
      if (!res.ok || !data.user) {
        setError(data.error || 'Could not complete initial Administrator setup.');
        return;
      }
      setSessionToken(data.token || null);
      onLoginSuccess(data.user);
    } catch {
      setError('Cannot reach plant API server. Verify network or deployment status.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col lg:flex-row">
      {/* Left Visual Column — Plant Gatehouse */}
      <div className="relative lg:w-1/2 min-h-[260px] lg:min-h-screen bg-slate-900 overflow-hidden flex flex-col justify-between p-8 lg:p-12">
        {!imgError ? (
          <img
            src="/src/assets/images/hpsl_plant_gate_1795166148859.jpg"
            alt="Hub Plant Industrial Plant Main Security Gatehouse"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-65"
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-slate-900 via-slate-800 to-amber-950/60" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-slate-950 via-slate-950/55 to-slate-950/40" />

        <div className="relative z-10 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img
              src="/src/assets/images/hpsl_security_emblem_1795166148541.jpg"
              alt="Hub Plant Security Emblem"
              referrerPolicy="no-referrer"
              className="w-11 h-11 rounded-lg object-cover border border-amber-500/40"
            />
            <div>
              <p className="text-sm font-semibold tracking-tight text-white">Hub Plant Security</p>
              <p className="text-xs text-slate-300">Site A · Main Gate Control</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleTheme}
            className="rounded-lg border border-white/20 bg-slate-900/60 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
          >
            {theme === 'dark' ? 'Light Theme' : 'Dark Theme'}
          </button>
        </div>

        <div className="relative z-10 max-w-xl mt-12 lg:mt-0">
          <h1 className="text-3xl lg:text-4xl font-bold tracking-tight text-white [text-wrap:balance]">
            Plant Access Security &amp; Visitor Notification System
          </h1>
          <p className="mt-4 text-sm lg:text-base text-slate-200 leading-relaxed">
            Centralized gate access control, CNIC verification, two-stage CMC Security &amp; White Hall Security
            approval, host confirmation, and live Excel-backed plant security ledger.
          </p>

          <div className="mt-8 grid grid-cols-3 gap-4 border-t border-white/15 pt-6 text-xs text-slate-200">
            <div>
              <p className="font-mono text-lg font-semibold text-amber-400 tabular-nums">Admin-Only</p>
              <p className="mt-0.5 text-slate-300">Controlled account issuance</p>
            </div>
            <div>
              <p className="font-mono text-lg font-semibold text-amber-400 tabular-nums">Excel DB</p>
              <p className="mt-0.5 text-slate-300">Live workbook &amp; offline sync</p>
            </div>
            <div>
              <p className="font-mono text-lg font-semibold text-amber-400 tabular-nums">5 RBAC Roles</p>
              <p className="mt-0.5 text-slate-300">Sequential approval tiers</p>
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Form Column */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12 overflow-y-auto">
        <div className="w-full max-w-md space-y-6">
          {needsAdminSetup ? (
            <>
              <div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2">
                  <UserCog className="w-6 h-6 text-amber-600" />
                  Initial Administrator Setup
                </h2>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                  Create the primary Plant Security Administrator account to initialize role-based registration.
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

              <form onSubmit={handleBootstrapAdmin} className="space-y-4">
                <div>
                  <label htmlFor="setup-fullname" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Administrator Full Name *
                  </label>
                  <input
                    id="setup-fullname"
                    type="text"
                    required
                    value={setupFullName}
                    onChange={(e) => setSetupFullName(e.target.value)}
                    placeholder="e.g. Plant Security Administrator"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="setup-username" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Admin Username *
                  </label>
                  <input
                    id="setup-username"
                    type="text"
                    required
                    value={setupUsername}
                    onChange={(e) => setSetupUsername(e.target.value)}
                    placeholder="admin"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="setup-email" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Email *
                    </label>
                    <div className="relative">
                      <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="setup-email"
                        type="email"
                        required
                        value={setupEmail}
                        onChange={(e) => setSetupEmail(e.target.value)}
                        placeholder="admin@company.com"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="setup-phone" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Contact Number
                    </label>
                    <div className="relative">
                      <Phone className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        id="setup-phone"
                        type="text"
                        value={setupPhone}
                        onChange={(e) => setSetupPhone(e.target.value)}
                        placeholder="0300-0000000"
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="setup-password" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Password (min 6) *
                    </label>
                    <input
                      id="setup-password"
                      type="password"
                      required
                      minLength={6}
                      value={setupPassword}
                      onChange={(e) => setSetupPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="setup-confirm" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Confirm Password *
                    </label>
                    <input
                      id="setup-confirm"
                      type="password"
                      required
                      minLength={6}
                      value={setupConfirm}
                      onChange={(e) => setSetupConfirm(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <Shield className="w-4 h-4" />
                  {loading ? 'Creating Administrator...' : 'Initialize Administrator Account'}
                </button>
              </form>
            </>
          ) : (
            <>
              <div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                  Security Portal Sign In
                </h2>
                <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-400">
                  Sign in with credentials issued by the Plant Administrator. Self-registration is disabled.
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

              <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Username / ID
                  </label>
                  <div className="relative">
                    <UserCheck className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-username"
                      type="text"
                      required
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Enter issued username"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-3 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter password"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 pl-9 pr-10 py-2.5 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-slate-900 dark:bg-amber-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 dark:hover:bg-amber-500 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  <Shield className="w-4 h-4" />
                  {loading ? 'Verifying Credentials...' : 'Sign In to Plant Control'}
                </button>
              </form>

              <div className="border-t border-slate-200 dark:border-slate-800 pt-4 text-center text-xs text-slate-600 dark:text-slate-400">
                Accounts for Requester, Host, CMC Security, White Hall Security, and Admin are created exclusively by the Administrator inside the Admin Portal.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
