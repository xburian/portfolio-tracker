import React, { useEffect, useState } from 'react';
import { Lock, Mail, User as UserIcon, PieChart, ShieldCheck, AlertCircle, ArrowRight, Sparkles, Eye, EyeOff } from 'lucide-react';
import { useAuthStore } from '@/lib/stores/useAuthStore';

export const AuthPage: React.FC = () => {
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const loginAsDemo = useAuthStore((s) => s.loginAsDemo);
  const checkAuthCapabilities = useAuthStore((s) => s.checkAuthCapabilities);
  const demoLoginAvailable = useAuthStore((s) => s.demoLoginAvailable);
  const isSubmitting = useAuthStore((s) => s.isSubmitting);
  const error = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);

  useEffect(() => {
    checkAuthCapabilities();
  }, [checkAuthCapabilities]);

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [name, setName] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setLocalError(null);
    clearError();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    if (mode === 'register') {
      if (password.length < 8) {
        setLocalError('Heslo musí mít alespoň 8 znaků.');
        return;
      }
      await register(email, password, name.trim() || undefined);
      return;
    }

    await login(email, password);
  };

  const activeError = localError || error;

  return (
    <div className="min-h-screen bg-[#0B0E14] text-slate-100 flex items-center justify-center p-4 relative overflow-hidden antialiased">
      {/* Ambient background glow */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[640px] h-[420px] rounded-full bg-indigo-600/15 blur-[120px]" />
        <div className="absolute -bottom-32 right-1/4 w-[420px] h-[320px] rounded-full bg-cyan-500/10 blur-[120px]" />
      </div>

      <div className="w-full max-w-md relative z-10 flex flex-col gap-6">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center gap-3">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-indigo-600 to-cyan-500 p-[1.5px] shadow-xl shadow-indigo-500/20">
            <div className="w-full h-full bg-[#0B0E14] rounded-[14px] flex items-center justify-center">
              <PieChart className="w-7 h-7 text-indigo-400" />
            </div>
          </div>
          <div>
            <div className="flex items-center justify-center gap-2">
              <h1 className="text-xl font-bold text-white tracking-tight">Portfolio Tracker</h1>
              <span className="px-2 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                PRO • FIRE
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1.5 max-w-xs mx-auto">
              Přihlaste se ke svému účtu. Veškerá data jsou izolována a ukládána výhradně pod přihlášeným uživatelem.
            </p>
          </div>
        </div>

        {/* Auth Card */}
        <div className="glass-panel rounded-3xl p-6 sm:p-7 border border-slate-800/90 shadow-2xl">
          {/* Tab Switcher */}
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-950/80 border border-slate-800 mb-5 text-xs">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`flex-1 py-2 px-3 rounded-lg font-semibold transition-colors ${
                mode === 'login'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Přihlášení
            </button>
            <button
              type="button"
              onClick={() => switchMode('register')}
              className={`flex-1 py-2 px-3 rounded-lg font-semibold transition-colors ${
                mode === 'register'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Nová registrace
            </button>
          </div>

          {/* Error Banner */}
          {activeError && (
            <div
              role="alert"
              className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex items-start gap-2.5 text-xs text-rose-300"
            >
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{activeError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            {mode === 'register' && (
              <div>
                <label htmlFor="auth-name" className="text-xs font-medium text-slate-300 mb-1.5 block">
                  Jméno / Přezdívka
                </label>
                <div className="relative">
                  <UserIcon className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-name"
                    type="text"
                    required
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Jan Novák"
                    className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950/90 border border-slate-800 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="text-xs font-medium text-slate-300 mb-1.5 block">
                Email
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="vas@email.cz"
                  className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-950/90 border border-slate-800 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div>
              <label htmlFor="auth-password" className="text-xs font-medium text-slate-300 mb-1.5 block">
                {mode === 'register' ? 'Heslo (min. 8 znaků)' : 'Heslo'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pl-9 pr-10 py-2.5 rounded-xl bg-slate-950/90 border border-slate-800 text-sm text-slate-100 placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Skrýt heslo' : 'Zobrazit heslo'}
                  className="p-1 rounded-md text-slate-500 hover:text-slate-200 absolute right-2.5 top-1/2 -translate-y-1/2 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full mt-2 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white font-semibold text-sm shadow-lg shadow-indigo-600/25 transition-all flex items-center justify-center gap-2"
            >
              <span>
                {isSubmitting
                  ? mode === 'register'
                    ? 'Vytvářím účet...'
                    : 'Ověřuji...'
                  : mode === 'register'
                    ? 'Vytvořit účet a přihlásit se'
                    : 'Přihlásit se'}
              </span>
              {!isSubmitting && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          {demoLoginAvailable && (
            <div className="mt-4 pt-4 border-t border-slate-800/80">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => loginAsDemo()}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/30 disabled:opacity-50 text-emerald-300 font-semibold text-xs transition-all flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4 text-emerald-400" />
                <span>Demo / Host (lokální režim bez DB)</span>
              </button>
            </div>
          )}

          <div className="mt-5 pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>JWT + HttpOnly Refresh Rotation</span>
            </span>
            <span>Účet vyžadován</span>
          </div>
        </div>
      </div>
    </div>
  );
};
