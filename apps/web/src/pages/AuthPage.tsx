import React, { useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { apiRequest, ApiClientError } from '../lib/api.js';
import { Link, useRouter } from '../lib/router.js';
import { useAuth } from '../state/auth.js';

export function AuthPage({ mode }: { mode: 'login' | 'signup' }) {
  const { t, locale, setLocale } = useI18n();
  const { login, signup, authConfig } = useAuth();
  const { navigate, search } = useRouter();

  const searchParams = new URLSearchParams(search);
  const resetToken = searchParams.get('resetToken');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetMessage(null);
    setSubmitting(true);

    try {
      if (resetToken) {
        await apiRequest('/api/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ token: resetToken, password }),
        });
        navigate('/login', { replace: true });
        return;
      }

      if (forgotMode) {
        await apiRequest('/api/auth/forgot-password', {
          method: 'POST',
          body: JSON.stringify({ email }),
        });
        setResetMessage(t('auth.resetSent'));
        return;
      }

      if (mode === 'signup') {
        await signup(email, password, locale);
      } else {
        await login(email, password);
      }
      navigate('/', { replace: true });
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to complete request. Please try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center items-center px-4 py-10 bg-app text-primary">
      <div className="w-full max-w-md flex justify-end mb-3 gap-2">
        <button
          type="button"
          onClick={() => setLocale(locale === 'en' ? 'id' : 'en')}
          className="px-3 py-1.5 rounded-lg border border-border bg-surface text-xs font-semibold text-secondary hover:text-primary min-h-[36px]"
        >
          {locale === 'en' ? 'Bahasa Indonesia' : 'English'}
        </button>
      </div>

      <main
        id="main-content"
        className="w-full max-w-md rounded-2xl bg-surface border border-border shadow-sm p-6 sm:p-8"
      >
        <div className="flex items-center gap-2.5 mb-4">
          <span className="w-9 h-9 rounded-xl bg-accent text-accent-fg inline-flex items-center justify-center font-extrabold text-lg">
            S
          </span>
          <span className="font-bold text-xl">{t('app.name')}</span>
        </div>

        <h1 className="text-2xl font-bold text-primary mb-1">
          {resetToken
            ? t('auth.resetPasswordTitle')
            : forgotMode
              ? t('auth.forgotPassword')
              : mode === 'signup'
                ? t('auth.signUpTitle')
                : t('auth.signInTitle')}
        </h1>
        <p className="text-sm text-secondary mb-6">{t('auth.subtitle')}</p>

        {error && (
          <div
            role="alert"
            className="mb-4 px-3.5 py-2.5 rounded-lg bg-danger-soft border border-danger text-danger text-sm"
          >
            {error}
          </div>
        )}

        {resetMessage && (
          <div
            role="status"
            className="mb-4 px-3.5 py-2.5 rounded-lg bg-success-soft border border-success text-success text-sm"
          >
            {resetMessage}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {!resetToken && (
            <div>
              <label
                htmlFor="auth-email"
                className="block text-sm font-medium text-primary mb-1"
              >
                {t('auth.email')}
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="rina@student.ac.id"
                className="w-full min-h-touch px-3.5 py-2 rounded-lg bg-app border border-border text-primary"
              />
            </div>
          )}

          {!forgotMode && (
            <div>
              <label
                htmlFor="auth-password"
                className="block text-sm font-medium text-primary mb-1"
              >
                {resetToken ? t('auth.newPassword') : t('auth.password')}
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'signup' || Boolean(resetToken) ? 8 : 1}
                autoComplete={
                  mode === 'signup' || resetToken ? 'new-password' : 'current-password'
                }
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full min-h-touch px-3.5 py-2 rounded-lg bg-app border border-border text-primary"
              />
              {(mode === 'signup' || resetToken) && (
                <p className="text-xs text-muted mt-1">{t('auth.passwordHint')}</p>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full min-h-touch px-4 py-2.5 rounded-lg bg-accent text-accent-fg font-semibold hover:bg-accent-hover disabled:opacity-60"
          >
            {submitting
              ? t('common.loading')
              : resetToken
                ? t('auth.updatePassword')
                : forgotMode
                  ? t('auth.sendResetLink')
                  : mode === 'signup'
                    ? t('auth.signUp')
                    : t('auth.signIn')}
          </button>
        </form>

        <div className="mt-5 pt-4 border-t border-border flex flex-col gap-2 text-sm text-secondary">
          {authConfig?.smtpEnabled && mode === 'login' && !forgotMode && !resetToken && (
            <button
              type="button"
              onClick={() => setForgotMode(true)}
              className="text-left text-accent font-medium hover:underline"
            >
              {t('auth.forgotPassword')}
            </button>
          )}

          {(forgotMode || resetToken) ? (
            <button
              type="button"
              onClick={() => {
                setForgotMode(false);
                navigate('/login');
              }}
              className="text-left text-accent font-medium hover:underline"
            >
              {t('auth.backToLogin')}
            </button>
          ) : mode === 'login' ? (
            <p>
              {t('auth.noAccount')}{' '}
              <Link to="/signup" className="text-accent font-semibold hover:underline">
                {t('auth.signUp')}
              </Link>
            </p>
          ) : (
            <p>
              {t('auth.haveAccount')}{' '}
              <Link to="/login" className="text-accent font-semibold hover:underline">
                {t('auth.signIn')}
              </Link>
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
