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

async function fetchAuthState(): Promise<AuthState> {
  // Signed-out visitors: nothing to ask the API, so no 401s in the console.
  if (!hasSessionHint()) return { status: 'anonymous' };
  try {
    return { status: 'authenticated', ...(await api<Me>('/auth/me')) };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return { status: 'anonymous' };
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
