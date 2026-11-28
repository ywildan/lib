import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_USER_SETTINGS,
  type AuthConfig,
  type Locale,
  type ThemeMode,
  type User,
  type UserSettings,
} from '@studyshelf/shared';
import { apiRequest, setCsrfToken } from '../lib/api.js';
import { I18nProvider } from '../i18n/index.js';

interface AuthContextValue {
  user: User | null;
  authConfig: AuthConfig | null;
  loading: boolean;
  locale: Locale;
  theme: ThemeMode;
  settings: UserSettings;
  login: (email: string, password: string) => Promise<void>;
  signup: (email: string, password: string, locale?: Locale) => Promise<void>;
  logout: () => Promise<void>;
  updatePreferences: (patch: {
    locale?: Locale;
    theme?: ThemeMode;
    settings?: Partial<UserSettings>;
  }) => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function applyDomPreferences(theme: ThemeMode, settings: UserSettings) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const resolvedTheme =
    theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;

  root.dataset.theme = resolvedTheme;
  root.dataset.contrast = settings.highContrast ? 'high' : 'normal';
  root.dataset.fontSize = settings.fontSize;
  root.dataset.lineSpacing = settings.lineSpacing;
  root.dataset.dyslexia = settings.dyslexiaFont ? 'true' : 'false';
  root.dataset.reduceMotion = settings.reduceMotion ? 'true' : 'false';
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authConfig, setAuthConfig] = useState<AuthConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [guestLocale, setGuestLocale] = useState<Locale>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('ss_locale') : null;
    if (saved === 'id' || saved === 'en') return saved;
    return typeof navigator !== 'undefined' && navigator.language?.startsWith('id') ? 'id' : 'en';
  });
  const [guestTheme, setGuestTheme] = useState<ThemeMode>(() => {
    const saved = typeof localStorage !== 'undefined' ? localStorage.getItem('ss_theme') : null;
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  });

  const locale = user?.locale ?? guestLocale;
  const theme = user?.theme ?? guestTheme;
  const settings = user?.settings ?? DEFAULT_USER_SETTINGS;

  useEffect(() => {
    applyDomPreferences(theme, settings);
    if (theme !== 'system') return;
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const listener = () => applyDomPreferences('system', settings);
    mq.addEventListener('change', listener);
    return () => mq.removeEventListener('change', listener);
  }, [theme, settings]);

  const refreshUser = useCallback(async () => {
    try {
      const [cfg, me] = await Promise.all([
        apiRequest<AuthConfig>('/api/auth/config'),
        apiRequest<{ user: User | null; csrfToken: string | null }>('/api/auth/me'),
      ]);
      setAuthConfig(cfg);
      setCsrfToken(me.csrfToken);
      setUser(me.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiRequest<{ user: User; csrfToken: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setCsrfToken(res.csrfToken);
    setUser(res.user);
  }, []);

  const signup = useCallback(
    async (email: string, password: string, signupLocale?: Locale) => {
      const res = await apiRequest<{ user: User; csrfToken: string }>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({ email, password, locale: signupLocale ?? guestLocale }),
      });
      setCsrfToken(res.csrfToken);
      setUser(res.user);
    },
    [guestLocale]
  );

  const logout = useCallback(async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
    setCsrfToken(null);
    setUser(null);
  }, []);

  const updatePreferences = useCallback(
    async (patch: {
      locale?: Locale;
      theme?: ThemeMode;
      settings?: Partial<UserSettings>;
    }) => {
      if (!user) {
        if (patch.locale) {
          setGuestLocale(patch.locale);
          localStorage.setItem('ss_locale', patch.locale);
        }
        if (patch.theme) {
          setGuestTheme(patch.theme);
          localStorage.setItem('ss_theme', patch.theme);
        }
        return;
      }

      // Optimistic update
      setUser((prev) =>
        prev
          ? {
              ...prev,
              locale: patch.locale ?? prev.locale,
              theme: patch.theme ?? prev.theme,
              settings: { ...prev.settings, ...(patch.settings ?? {}) },
            }
          : null
      );

      const res = await apiRequest<{ user: User }>('/api/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setUser(res.user);
    },
    [user]
  );

  const deleteAccount = useCallback(async (password: string) => {
    await apiRequest('/api/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({ password }),
    });
    setCsrfToken(null);
    setUser(null);
  }, []);

  const handleLocaleChange = useCallback(
    (next: Locale) => {
      void updatePreferences({ locale: next });
    },
    [updatePreferences]
  );

  const value = useMemo(
    () => ({
      user,
      authConfig,
      loading,
      locale,
      theme,
      settings,
      login,
      signup,
      logout,
      updatePreferences,
      deleteAccount,
      refreshUser,
    }),
    [
      user,
      authConfig,
      loading,
      locale,
      theme,
      settings,
      login,
      signup,
      logout,
      updatePreferences,
      deleteAccount,
      refreshUser,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      <I18nProvider locale={locale} onLocaleChange={handleLocaleChange}>
        {children}
      </I18nProvider>
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
