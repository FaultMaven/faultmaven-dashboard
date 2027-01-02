import { useEffect, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

vi.mock('../../../config', () => ({ default: { apiUrl: 'https://api.example.com', inputLimits: {} } }));

// The app's `window.browser.storage`, over `localStorage`, as `main.tsx` installs it.
import '../../../lib/storage';
import { ProtectedRoute } from '../../../components/ProtectedRoute';
import { AuthProvider, useAuth } from '../../../context/AuthContext';
import { useTeamSharing } from '../../../hooks/useTeamSharing';
import { AuthManager, authManager } from '../../../lib/auth/AuthManager';
import { AUTH_STATE_STORAGE_KEY as ROW } from '../../../lib/auth/crossTab';
import { readDockCollapsed, writeDockCollapsed } from '../../../lib/cases/dockPreference';
import LoginPage from '../../../pages/LoginPage';
import SSOCallbackPage from '../../../pages/SSOCallbackPage';
import TeamsPage from '../../../pages/TeamsPage';
import { OTHER_AUTH_STATE, STANDALONE_AUTH_CONFIG, TEST_AUTH_STATE } from '../../support/authFixtures';

/**
 * Signing out removes what the chat panel stored, with no panel mounted
 * (faultmaven#3681): the REAL AuthManager over the REAL storage adapter.
 */

// Spelled out, not imported: what is in people's browsers does not follow a rename. The
// first is a former build's, which stays until a panel opens or the account leaves.
const PANEL_KEYS = ['conversations', 'faultmaven_case_cache', 'faultmaven_current_case', 'faultmaven_panel_state', 'sessionId'].map((k) => `fm.copilot.${k}`);
const panelKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('fm.copilot.')).sort();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  for (const key of PANEL_KEYS) localStorage.setItem(key, '{"case-1":"Checkout is slow"}');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** A signed-in tab, and what its listeners found stored when they were told. */
async function signedIn(state = TEST_AUTH_STATE) {
  const manager = new AuthManager();
  await manager.saveAuthState(state);
  const seen: string[][] = [];
  manager.onAuthCleared(() => seen.push(panelKeys()));
  return { manager, seen };
}

describe('a sign-out with no panel mounted', () => {
  it('Sign out on the Teams page leaves nothing of the panel in the browser', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/auth/config')) return json(STANDALONE_AUTH_CONFIG);
      if (pathname.endsWith('/auth/logout')) return json({ all_sessions_ended: true });
      return pathname.endsWith('/teams') || pathname.endsWith('/invitations') ? json([]) : json({});
    }));
    await authManager.saveAuthState(TEST_AUTH_STATE);
    render(
      <MemoryRouter initialEntries={['/teams']}>
        <AuthProvider>
          <Routes>
            <Route path="/login" element={<p>login page</p>} />
            <Route path="/teams" element={<ProtectedRoute><TeamsPage /></ProtectedRoute>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Account: Ada L' }));
    expect(panelKeys()).toEqual(PANEL_KEYS);

    fireEvent.click(screen.getByRole('button', { name: /sign out|log ?out/i }));

    expect(await screen.findByText('login page')).toBeInTheDocument();
    expect(panelKeys()).toEqual([]);
    expect(localStorage.getItem(ROW)).toBeNull();
  });

  it('is done before the listeners are told, and touches no key of anyone else', async () => {
    const { manager, seen } = await signedIn();
    writeDockCollapsed(true);
    const others = ['faultmaven_chatSurface', 'fm.copilotish', 'fm_other', 'theme'];
    for (const key of others) localStorage.setItem(key, 'kept');

    await manager.clearAuthState();

    expect(seen).toEqual([[]]);
    expect(readDockCollapsed()).toBe(true);
    expect(Object.keys(localStorage).sort()).toEqual(['faultmaven_caseDockCollapsed', ...others].sort());
  });

  it('a session the server refuses to renew removes it too', async () => {
    const { manager, seen } = await signedIn({ ...TEST_AUTH_STATE, expires_at: Date.now() - 1000 });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })));

    expect(await manager.getAccessToken()).toBeNull();

    expect(seen).toEqual([[]]);
  });
});

describe('whose data it is', () => {
  it('the listeners are told who left, once, here and for a sign-out in another tab', async () => {
    const { manager } = await signedIn();
    const told = vi.fn();
    manager.onAuthCleared(told);
    await manager.clearAuthState();
    await manager.clearAuthState();
    expect(told.mock.calls).toEqual([['u1'], [null]]);

    await manager.saveAuthState(OTHER_AUTH_STATE);
    const stop = manager.watchCrossTabAuthChanges();
    window.dispatchEvent(new StorageEvent('storage', { key: ROW, newValue: null }));
    stop();
    expect(told).toHaveBeenLastCalledWith('u2');
  });

  it("another account's stored session keeps its keys, and the listeners are still told", async () => {
    const { manager, seen } = await signedIn();
    localStorage.setItem(ROW, JSON.stringify(OTHER_AUTH_STATE));

    await manager.clearAuthState();

    expect(seen).toEqual([PANEL_KEYS]);
    expect(panelKeys()).toEqual(PANEL_KEYS);
    expect(JSON.parse(localStorage.getItem(ROW)!)).toEqual(OTHER_AUTH_STATE);
  });

  it('a row that cannot be read is no other account’s: the keys go', async () => {
    const { manager, seen } = await signedIn();
    const read = vi.spyOn(window.browser!.storage.local, 'get').mockRejectedValue(new Error('storage hiccup'));

    await manager.clearAuthState();

    expect(seen).toEqual([[]]);
    // One read, one answer: for the row and for the keys.
    expect(read).toHaveBeenCalledTimes(1);
  });

  it.each([['signs out', null], ['signs another account in', JSON.stringify(OTHER_AUTH_STATE)]])(
    'when another tab %s, this tab removes nothing',
    async (_name, newValue) => {
      const { manager, seen } = await signedIn();
      const stop = manager.watchCrossTabAuthChanges();

      window.dispatchEvent(new StorageEvent('storage', { key: ROW, newValue }));
      stop();

      expect(seen).toEqual([PANEL_KEYS]);
      expect(panelKeys()).toEqual(PANEL_KEYS);
    },
  );
});

describe('another account signs in where one is signed in', () => {
  const BOB = OTHER_AUTH_STATE.user;
  const tokens = { access_token: 'tok-bob', refresh_token: 'r-bob', expires_in: 900, session_id: 's-bob', user: BOB };
  function Page({ named }: { named: string }) {
    const { loading, authState } = useAuth();
    renders.push(loading ? 'loading' : (authState?.user.user_id ?? 'nobody'));
    return <p>{named}</p>;
  }
  let renders: string[] = [];

  it.each([
    ['the login page', '/login', () => {
      fireEvent.change(screen.getByLabelText(/username/i), { target: { value: 'bob' } });
      fireEvent.click(screen.getByRole('button', { name: /^(sign|log) ?in$/i }));
    }],
    ['the single sign-on callback', '/auth/sso/callback?code=c1', () => {}],
  ])('through %s: the former leaves, the sign-in stands, and it goes where it was to', async (_name, path, submit) => {
    renders = [];
    await authManager.saveAuthState(TEST_AUTH_STATE);
    sessionStorage.setItem('oauth_redirect_after_login', '/auth/authorize?client_id=ext');
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/auth/config')) return json(STANDALONE_AUTH_CONFIG);
      return /dev-login|exchange/.test(pathname) ? json(tokens) : json({});
    }));
    const told: unknown[] = [];
    const stop = authManager.onAuthCleared((leaving) => {
      // What a listener can read: the data gone, nobody signed in here, Bob not stored yet.
      const row = JSON.parse(localStorage.getItem(ROW)!) as typeof TEST_AUTH_STATE;
      told.push([leaving, panelKeys(), row.user.user_id, authManager.holdsSessionFor('u1'), authManager.holdsSessionFor('u2')]);
    });
    render(
      <MemoryRouter initialEntries={[path]}>
        <AuthProvider>
          <Page named="shell" />
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/auth/sso/callback" element={<SSOCallbackPage />} />
            <Route path="/auth/authorize" element={<ProtectedRoute><p>consent</p></ProtectedRoute>} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    );
    if (path === '/login') await screen.findByLabelText(/username/i);
    submit();
    expect(await screen.findByText('consent')).toBeInTheDocument();
    stop();
    const [[leaving, keys, row, alice, bob], ...more] = told as [string, string[], string, Promise<boolean>, Promise<boolean>][];
    expect([leaving, keys, row, more]).toEqual(['u1', [], 'u1', []]);
    await expect(Promise.all([alice, bob])).resolves.toEqual([false, false]);
    // No render says signed out between the two: no page that reads the scopes is mounted.
    expect([...new Set(renders)].join()).toMatch(/^loading,(u1,)?u2$/);
    expect(authManager.isSigningOut()).toBe(false);
    await expect(authManager.peekAccessToken()).resolves.toBe('tok-bob');
    expect(panelKeys()).toEqual([]);
  });

  describe('the saved destination', () => {
    const KEY = 'oauth_redirect_after_login';
    const SAVED = '/auth/authorize?client_id=ext';
    /** Answers the sign-in, which waits for it. */
    let answer: (response: Response) => void;
    let here = '';
    let go: (delta: number) => void;
    function Address() {
      const { pathname, search } = useLocation();
      const navigate = useNavigate();
      useEffect(() => {
        here = pathname + search;
        go = navigate;
      });
      return null;
    }
    /** A page of an account: behind the guard, and it lists teams. */
    function CasePage() {
      useTeamSharing();
      return <p>a case</p>;
    }
    let mounts = 0;
    function Mounted({ children }: { children: ReactNode }) {
      useEffect(() => { mounts++; }, []);
      return children;
    }
    const openApp = (path: string) => {
      vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input));
        if (pathname.endsWith('/auth/config')) return json(STANDALONE_AUTH_CONFIG);
        if (/dev-login|exchange/.test(pathname)) return new Promise<Response>((resolve) => { answer = resolve; });
        return json(pathname.endsWith('/available-scopes') ? { scopes: ['personal'] } : {});
      }));
      render(
        <MemoryRouter initialEntries={[path, '/cases/alices-case']} initialIndex={0}>
          <AuthProvider>
            <Address />
            <Routes>
              <Route path="/login" element={<Mounted><LoginPage /></Mounted>} />
              <Route path="/auth/sso/callback" element={<SSOCallbackPage />} />
              <Route path="/cases/alices-case" element={<ProtectedRoute><CasePage /></ProtectedRoute>} />
              <Route path="*" element={<p>landed</p>} />
            </Routes>
          </AuthProvider>
        </MemoryRouter>,
      );
    };
    const signInAsBob = async () => {
      fireEvent.change(await screen.findByLabelText(/username/i), { target: { value: 'bob' } });
      fireEvent.click(screen.getByRole('button', { name: /^sign in$/i }));
      await waitFor(() => expect(answer).toBeDefined());
    };
    const messagesToTheExtension = () => {
      const post = vi.spyOn(window, 'postMessage');
      return () => post.mock.calls.filter(([message]) => (message as { type?: string }).type === 'FM_AUTH_SUCCESS');
    };
    beforeEach(() => { answer = undefined!; });

    it.each([
      ['the login page', '/login', null, /^\/(?!login|cases\/)/],
      ['the login page, with one saved before', '/login', SAVED, /^\/auth\/authorize\?client_id=ext$/],
      ["the extension's sign-in", '/login?source=extension&via=popup', null, /^\/login\?source=extension&via=popup$/],
      ['the single sign-on callback', '/auth/sso/callback?code=c1', null, /^\/(?!login|cases\/)/],
    ])('%s: Forward to a page of the former account before the answer does not send the next one there', async (_name, path, saved, landed) => {
      await authManager.saveAuthState(TEST_AUTH_STATE);
      if (saved) sessionStorage.setItem(KEY, saved);
      openApp(path);
      if (path.startsWith('/login')) await signInAsBob();
      else await waitFor(() => expect(answer).toBeDefined());
      act(() => go(1));
      expect(await screen.findByText('a case')).toBeInTheDocument();
      const messages = messagesToTheExtension();
      const saves: string[] = [];
      const real = sessionStorage;
      vi.stubGlobal('sessionStorage', {
        getItem: (key: string) => real.getItem(key),
        removeItem: (key: string) => real.removeItem(key),
        setItem: (key: string, value: string) => { saves.push(`${key} ${value}`); real.setItem(key, value); },
      });

      answer(json(tokens));

      await waitFor(() => expect(here).toMatch(landed));
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(here).toMatch(landed);
      // The sequence this is about: the former account's page did save its address.
      expect(saves).toContain(`${KEY} /cases/alices-case`);
      expect(sessionStorage.getItem(KEY)).toBeNull();
      await expect(authManager.peekAccessToken()).resolves.toBe('tok-bob');
      expect(screen.queryByText('Sign in Successful!') !== null).toBe(path.includes('source=extension'));
      expect(messages()).toHaveLength(path.startsWith('/login') ? 1 : 0);
    });

    it("the extension's sign-in, with no page opened meanwhile: the card comes once, in place, and the extension is told once", async () => {
      openApp('/login?source=extension');
      await signInAsBob();
      const messages = messagesToTheExtension();
      const mounted = mounts;
      const card: boolean[] = [];
      const watch = new MutationObserver(() => card.push(screen.queryByText('Sign in Successful!') !== null));
      watch.observe(document.body, { childList: true, subtree: true });
      answer(json(tokens));
      expect(await screen.findByText('Sign in Successful!')).toBeInTheDocument();
      await act(() => new Promise((r) => setTimeout(r, 20)));
      watch.disconnect();
      expect(card.slice(card.indexOf(true))).not.toContain(false);
      expect(mounts).toBe(mounted);
      expect(here).toBe('/login?source=extension');
      expect(messages()).toHaveLength(1);
      // The entry after it is still there: none was added.
      act(() => go(1));
      expect(here).toBe('/cases/alices-case');
    });

    it('is kept by a sign-in that fails, and the next try goes there', async () => {
      sessionStorage.setItem(KEY, SAVED);
      openApp('/login');
      await signInAsBob();
      answer(json({}, 401));
      expect(await screen.findByText('Login failed')).toBeInTheDocument();
      expect(sessionStorage.getItem(KEY)).toBe(SAVED);

      answer = undefined!;
      await signInAsBob();
      answer(json(tokens));
      expect(await screen.findByText('landed')).toBeInTheDocument();
      expect(here).toBe(SAVED);
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });
  });

  it.each([
    ['cannot be read', () => { vi.spyOn(window.browser!.storage.local, 'get').mockRejectedValue(new Error('storage hiccup')); }],
    ['is gone', () => { localStorage.removeItem(ROW); }],
  ])('where the stored row %s, it goes by whom this tab had signed in', async (_name, lose) => {
    const { manager, seen } = await signedIn();
    const told = vi.fn();
    manager.onAuthCleared(told);
    lose();

    await manager.saveAuthState(OTHER_AUTH_STATE);

    expect(seen).toEqual([[]]);
    expect(told.mock.calls).toEqual([['u1']]);
  });
});

describe('a localStorage that fails', () => {
  it('one key that cannot be removed does not keep the others', async () => {
    const { manager, seen } = await signedIn();
    const removeItem = (key: string) => {
      if (key === PANEL_KEYS[0]) throw new DOMException('refused', 'SecurityError');
      Reflect.deleteProperty(real, key);
    };
    const real = localStorage;
    vi.stubGlobal('localStorage', new Proxy(real, {
      get: (target, prop) => (prop === 'removeItem' ? removeItem : (Reflect.get(target, prop) as unknown)),
    }));

    await manager.clearAuthState();

    expect(seen).toEqual([[PANEL_KEYS[0]]]);
  });

  it.each([
    ['blocked', { get: () => { throw new DOMException('blocked', 'SecurityError'); } }],
    ['missing', { value: undefined }],
  ])('a %s localStorage does not stop the sign-out', async (_name, descriptor) => {
    const { manager } = await signedIn();
    const told = vi.fn();
    manager.onAuthCleared(told);
    const real = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor });
    try {
      await expect(manager.clearAuthState()).resolves.toBeUndefined();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', real);
    }

    expect(told).toHaveBeenCalledTimes(1);
  });
});
