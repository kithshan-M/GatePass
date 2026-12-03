import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, api, hasSessionHint } from '../api/client';
import type { Me } from '../api/types';

type AuthState =
  { status: 'loading' } | { status: 'anonymous' } | ({ status: 'authenticated' } & Me);

interface AuthContextValue {
  state: AuthState;
  login(email: string, password: string): Promise<void>;
  register(name: string, email: string, password: string): Promise<void>;
  logout(): Promise<void>;
  /** Re-reads the user and memberships, e.g. after creating or leaving an org. */
  reload(): Promise<void>;
}

/**
 * The last profile the API confirmed, so a door scanner opened without a
 * connection stays signed in. Only names and memberships: no tokens (those
 * stay in httpOnly cookies). Cleared on sign-out and whenever the API says
 * the session is gone.
 */
const ME_KEY = 'gp_me';
const remember = (me: Me | null) => {
  try {
    if (me) localStorage.setItem(ME_KEY, JSON.stringify(me));
    else localStorage.removeItem(ME_KEY);
  } catch {
    // Storage unavailable: offline sign-in just isn't remembered.
  }
};
const remembered = (): Me | null => {
  try {
    const raw = localStorage.getItem(ME_KEY);
    return raw ? (JSON.parse(raw) as Me) : null;
  } catch {
    return null;
  }
};

async function fetchAuthState(): Promise<AuthState> {
  // Signed-out visitors: nothing to ask the API, so no 401s in the console.
  if (!hasSessionHint()) {
    remember(null);
    return { status: 'anonymous' };
  }
  try {
    const me = await api<Me>('/auth/me');
    remember(me);
    return { status: 'authenticated', ...me };
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.status === 401) {
        remember(null);
        return { status: 'anonymous' };
      }
      throw err;
    }
    // No connection: carry on as the last confirmed user.
    const me = remembered();
    if (me) return { status: 'authenticated', ...me };
    throw err;
  }
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: 'loading' });

  const reload = useCallback(async () => {
    setState(await fetchAuthState());
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchAuthState()
      .catch((): AuthState => ({ status: 'anonymous' }))
      .then((next) => {
        if (!cancelled) setState(next);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      state,
      reload,
      login: async (email, password) => {
        await api('/auth/login', { method: 'POST', body: { email, password } });
        await reload();
      },
      register: async (name, email, password) => {
        await api('/auth/register', { method: 'POST', body: { name, email, password } });
        await reload();
      },
      logout: async () => {
        remember(null);
        await api('/auth/logout', { method: 'POST' });
        setState({ status: 'anonymous' });
      },
    }),
    [state, reload],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
