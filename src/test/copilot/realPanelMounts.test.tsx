import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// NO `vi.mock('@faultmaven/copilot-ui')`. That is the entire point of this file.
import CopilotPanel, {
  setApiTransport,
  setHostEndpoints,
  setHostStore,
  clearApiTransport,
  clearHostEndpoints,
  clearHostStore,
  type WiredHost,
} from '@faultmaven/copilot-ui';
import { useAppStore } from '@faultmaven/copilot-ui/lib/state/store';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createWebHostCapabilities } from '../../copilot/webHost';
import { PANEL_STORAGE_NAMESPACE } from '../../lib/copilot/panelStorage';
import { putCaseList, putDataOwner, putOpenCase, putPanelState } from '../support/panelState';
import { setViewport } from '../support/viewport';
import { resetPageSingletonsForTests } from '../../copilot/pageSingletons';
import type { WebSession } from '../../copilot/webSession';
import type { components } from '../../types/api.generated';

// For the mint tests below, which mount through `CopilotPanelMount`: the host
// session it builds is real, and only what that session reads is stubbed, the
// credential store and the `/auth/me` profile.
const auth = vi.hoisted(() => ({
  /** What the page's own requests are sent with. */
  getAccessToken: async () => 'tok-live',
  getAccessTokenFor: vi.fn(),
  peekAccessToken: vi.fn(),
  refreshTokens: vi.fn(),
  onAuthCleared: vi.fn(),
  isSigningOut: vi.fn(),
  holdsSessionFor: vi.fn(),
}));
vi.mock('../../lib/auth/AuthManager', () => ({ authManager: auth }));
vi.mock('../../lib/auth/functions', async () => ({
  getAccountProfile: vi.fn().mockResolvedValue((await import('../support/authFixtures')).TEST_PROFILE),
}));

/** AuthManager holds the session until a refresh renews nothing, which ends it. */
function sessionUntilRefused() {
  auth.holdsSessionFor.mockReset().mockResolvedValue(true);
  auth.refreshTokens.mockReset().mockImplementation(async () => {
    auth.holdsSessionFor.mockResolvedValue(false);
    return null;
  });
}

/** Every session the real mount builds, unchanged but for a spy on `onUnauthorized`. */
const builtSessions = vi.hoisted((): WebSession[] => []);
vi.mock('../../copilot/webSession', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../copilot/webSession')>();
  return {
    ...real,
    createWebSession: (...args: Parameters<typeof real.createWebSession>) => {
      const session = real.createWebSession(...args);
      vi.spyOn(session, 'onUnauthorized');
      builtSessions.push(session);
      return session;
    },
  };
});

/**
 * The REAL panel, mounted once, against this repository's own host adapter.
 *
 * Every other test in this directory mocks `@faultmaven/copilot-ui`, which is
 * right for asserting the wiring — but it means the whole suite was green while
 * the panel crashed on every mount in a browser with
 * "No QueryClient set, use QueryClientProvider": the package needs TanStack
 * Query and nothing installed a provider. A mocked package cannot have that
 * class of defect, because a mocked package has no dependencies.
 *
 * So this test asserts the one thing mocks structurally cannot: that the
 * PACKAGE AT THE PINNED SHA and THIS HOST fit together well enough to render.
 * It is a smoke test on purpose — it does not check what the panel shows, only
 * that mounting it produces the panel rather than an error boundary — because
 * anything finer belongs in the package's own repository, and this one has to
 * keep passing across package revisions that change the UI.
 *
 * The backend is stubbed at `fetch`. The panel mints a session, asks for
 * capabilities and lists cases before it can show anything, so a mount with no
 * backend would fail for reasons that have nothing to do with the boundary
 * under test.
 */

/** Error-boundary fallbacks the panel renders when its subtree throws. */
const BOUNDARY_FALLBACKS = [/nav error/i, /chat error/i, /something went wrong/i];

const consoleErrors: unknown[][] = [];

type SentRequest = { path: string; method: string; headers: Headers };

const isMint = (r: SentRequest) => r.method === 'POST' && r.path === '/api/v1/sessions';
const isHeartbeat = (r: SentRequest) => r.method === 'POST' && r.path.endsWith('/heartbeat');

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/**
 * The backend, recording each request into `sent`; `answer` goes first, and
 * whatever it leaves goes to the defaults. The mint answers a session for the
 * host's user, `u1`: the panel keeps only a session minted for its own user.
 */
function stubBackend(sent: SentRequest[] = [], answer: (r: SentRequest) => Response | undefined = () => undefined) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const request = { path: url.pathname, method: init?.method ?? 'GET', headers: new Headers(init?.headers) };
    sent.push(request);
    const answered = answer(request);
    if (answered) return answered;
    if (url.pathname.endsWith('/capabilities')) {
      return json({ features: {}, dashboardUrl: 'http://localhost:3333' });
    }
    if (isMint(request)) return json({ session_id: 'sess-1', user_id: 'u1', created_at: new Date().toISOString() });
    if (url.pathname.startsWith('/api/v1/cases')) return json({ cases: [], total_count: 0 });
    if (/\/(knowledge|documents)/.test(url.pathname)) return json({ documents: [], total_count: 0 });
    return json({});
  });
}

const TEST_HOST_USER = { id: 'u1', username: 'ada', displayName: 'Ada L', email: 'ada@example.com', roles: ['user'] };

function stubHost(): WiredHost {
  const capabilities = createWebHostCapabilities(() => {});
  return {
    ...capabilities,
    session: {
      user: TEST_HOST_USER,
      accessToken: async () => 'tok-live',
      onUnauthorized: () => 'ended' as const,
      signedInUser: async () => TEST_HOST_USER,
      signOut: null,
      subscribeAuthState: (onChange) => {
        signOutTheSession = () => onChange(null);
        return () => {
          signOutTheSession = () => {};
        };
      },
    },
  };
}

/** Fires the host's "nobody is signed in" notification at the real panel. */
let signOutTheSession: () => void = () => {};

beforeEach(() => {
  resetPageSingletonsForTests();
  localStorage.clear();
  consoleErrors.length = 0;
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleErrors.push(args);
  });
  vi.stubGlobal('fetch', stubBackend());
  // happy-dom ships neither of these and the shared UI uses both.
  Element.prototype.scrollIntoView ??= () => {};
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  clearApiTransport();
  clearHostEndpoints();
  clearHostStore();
});

/** `says nothing`: of what to open, so the panel opens what it stored. */
async function mountRealPanel({ host: says = 'a new chat' }: { host?: 'a new chat' | 'says nothing' } = {}) {
  const host = stubHost();
  setHostStore(host.store);
  setHostEndpoints(host.endpoints);
  setApiTransport({
    baseUrl: () => host.endpoints.apiUrl(),
    accessToken: () => host.session.accessToken(),
    sessionId: async () => null,
    clearSession: async () => {},
    onUnauthorized: () => host.session.onUnauthorized(),
  });
  // The host asserts the environment is ready, exactly as CopilotPanelMount does.
  await host.store.set({ hasCompletedFirstRun: true });

  const view = render(<CopilotPanel host={host} initialCase={says === 'a new chat' ? { kind: 'new' } : undefined} />);
  // It shows nothing until the stored data is its account's.
  if (says === 'a new chat') await waitFor(() => expect(view.container.querySelector('textarea')).not.toBeNull());
  return view;
}

describe('the real @faultmaven/copilot-ui panel, in this host', () => {
  it('mounts without a missing-provider crash', async () => {
    const { container } = await mountRealPanel();

    await waitFor(() => {
      expect(container.textContent).not.toMatch(/connecting to faultmaven/i);
    });

    const errorText = consoleErrors.map((args) => args.map(String).join(' ')).join('\n');
    expect(
      errorText,
      'the package threw for want of a React context this host did not install',
    ).not.toMatch(/QueryClient|Provider/i);
  });

  it('renders the panel, not an error boundary', async () => {
    const { container } = await mountRealPanel();

    await waitFor(() => {
      expect(container.textContent).not.toMatch(/connecting to faultmaven/i);
    });

    for (const fallback of BOUNDARY_FALLBACKS) {
      expect(screen.queryByText(fallback), `error boundary fallback ${fallback}`).toBeNull();
    }
    // Something of the panel is actually on screen — so "no fallback" is not
    // being satisfied by an empty tree.
    expect(container.textContent?.length ?? 0).toBeGreaterThan(0);
    // And it holds a session, kept for this host's user. A mint the panel
    // refused renders nothing (its error is never shown), so without this the
    // smoke test stays green over a panel that has no session.
    await waitFor(() => {
      expect(localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}sessionId`)).toBe('"sess-1"');
      expect(localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}sessionUserId`)).toBe('"u1"');
    });
  });
});


describe('sign-out leaves nothing of the previous user behind', () => {
  /**
   * The residue defect, asserted through the REAL package.
   *
   * `signOut` is null here — the Dashboard's own account menu owns it — so the
   * panel learns the session ended only as a notification. That path used to
   * bump an epoch and stop, leaving the previous user's conversations, titles,
   * pins, active case and session id in `fm.copilot.*`. The next person to sign
   * in on the same browser hydrated them and sent the previous user's
   * `X-Session-Id`.
   *
   * A mocked package cannot show this: the purge is the package's, and what is
   * being checked is that this host's namespace is what gets purged.
   */
  function panelNamespaceKeys(): string[] {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(PANEL_STORAGE_NAMESPACE))
      .map((k) => k.slice(PANEL_STORAGE_NAMESPACE.length))
      // Not a person's data: an onboarding flag, and the record of whose the rest was,
      // which the package leaves and `AuthManager.clearAuthState`, not run here, removes.
      .filter((k) => k !== 'hasCompletedFirstRun' && k !== 'faultmaven_data_owner_id')
      .sort();
  }

  it('empties fm.copilot.* when the host reports the session ended', async () => {
    const { container } = await mountRealPanel();
    await waitFor(() => {
      expect(container.textContent).not.toMatch(/connecting to faultmaven/i);
    });

    // State a signed-in session would have accumulated.
    putPanelState('u1', { conversations: { 'case-1': [] }, conversationTitles: { 'case-1': 'A' }, pinnedCases: ['case-1'] });
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}sessionId`, JSON.stringify('sess-1'));
    putOpenCase('u1', 'case-1');
    putCaseList('u1', [{ case_id: 'case-1', title: 'PREVIOUS USER SECRET CASE' }]);
    expect(panelNamespaceKeys().length).toBeGreaterThan(0);

    await act(async () => {
      signOutTheSession();
    });

    await waitFor(() => {
      expect(panelNamespaceKeys()).toEqual([]);
    });
  });

  it('does the same when the sign-out came from ANOTHER TAB', async () => {
    // Same channel, because AuthManager funnels every kind of session end onto
    // `onAuthCleared` — so a cross-tab sign-out cannot leave residue that a
    // local one clears.
    const { container } = await mountRealPanel();
    await waitFor(() => {
      expect(container.textContent).not.toMatch(/connecting to faultmaven/i);
    });
    putPanelState('u1', { conversations: { 'case-9': [] } });

    await act(async () => {
      signOutTheSession();
    });

    await waitFor(() => {
      expect(panelNamespaceKeys()).toEqual([]);
    });
  });

  it('leaves no CONTENT of the previous user anywhere in the namespace', async () => {
    // The assertion that matters, phrased over VALUES rather than key names: a
    // key list can be extended without anyone remembering to extend the purge,
    // and that is exactly what happened — `faultmaven_case_cache` holds
    // `UserCase[]`, case ids and titles included, and is not in the list
    // `clearAllPersistenceData` removes.
    const { container } = await mountRealPanel();
    await waitFor(() => {
      expect(container.textContent).not.toMatch(/connecting to faultmaven/i);
    });

    putCaseList('u1', [{ case_id: 'case-1', title: 'PREVIOUS USER SECRET CASE' }]);

    await act(async () => {
      signOutTheSession();
    });

    await waitFor(() => {
      const surviving = Object.keys(localStorage)
        .filter((k) => k.startsWith(PANEL_STORAGE_NAMESPACE))
        .map((k) => localStorage.getItem(k) ?? '')
        .join('\n');
      expect(surviving).not.toMatch(/PREVIOUS USER SECRET CASE/);
    });
  });
});

describe("what is stored under a record that names this account, in the panel's full shell", () => {
  // This app mounts the panel embedded and always says what to open, so the case list, its
  // pins and the open case are on screen only here. A late save of another browser process
  // leaves another account's beside this one's (faultmaven#3681).
  const row = (id: string, title: string) => ({ case_id: id, title, state: 'investigating', user_id: 'u1', driver_id: 'u1',
    enterprise_id: 'ent-1', created_at: '2027-01-02T00:00:00Z', updated_at: '2027-01-02T00:00:00Z' });

  async function mountOver(owner: string) {
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent, (r) => {
      if (r.path === '/api/v1/cases') return json({ cases: [row('case-own', 'Own, of the server')], total_count: 1 });
      if (r.path === '/api/v1/cases/case-open') return json(row('case-open', 'The open case'));
      return undefined;
    }));
    putDataOwner('u1');
    putPanelState('u1', { pinnedCases: ['case-own', 'case-open'] });
    putOpenCase(owner, 'case-open');
    putCaseList(owner, [row('case-open', 'Of the stored list')]);
    // As a page that has just loaded: a test before this one left a new chat open.
    useAppStore.setState({ activeCaseId: null, activeCase: null, hasUnsavedNewChat: false });
    await mountRealPanel({ host: 'says nothing' });
    return () => sent.map((r) => r.path);
  }

  it("another account's case list and open case are neither shown nor asked for, and this one's pin is there", async () => {
    const asked = await mountOver('u2');
    const pinned = await screen.findByRole('region', { name: /^pinned/i });
    expect(pinned).toHaveTextContent('Own, of the server');
    expect(document.body).not.toHaveTextContent('Of the stored list');
    expect(asked().filter((path) => path.includes('case-open'))).toEqual([]);
  });

  it("this account's own are taken", async () => {
    const asked = await mountOver('u1');
    expect(await screen.findByRole('region', { name: /^pinned/i })).toHaveTextContent('Of the stored list');
    await waitFor(() => expect(asked()).toContain('/api/v1/cases/case-open'));
  });
});

describe('the session mint, through this host’s real mount (faultmaven#1460)', () => {
  /**
   * Only with a bearer, only for the signed-in user, and never a sign-out the
   * Dashboard did not decide.
   *
   * Mounted through `CopilotPanelMount`, so the session is the one this host
   * builds and the transport is the one it installs, which hands a refused
   * bearer to `onUnauthorized`. Each test loads its own copy of the package:
   * the store, the session epoch and the timers are module state, and the
   * package exports no reset.
   */

  /** Long enough that no heartbeat runs on its own: a test runs the tick it means. */
  const HEARTBEAT_MS = 3_600_000;

  /** One of the panel's keys, as this host's store holds it. */
  const stored = (key: string) => localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}${key}`);

  /** Lets every continuation already queued run, so an absence is not merely "not yet". */
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

  const credential = (token: string | null) =>
    auth.getAccessTokenFor.mockResolvedValue(token ? { kind: 'token', token } : { kind: 'none' });

  beforeEach(() => {
    builtSessions.length = 0;
    credential('tok-live');
    auth.peekAccessToken.mockReset().mockResolvedValue(null);
    sessionUntilRefused();
    auth.isSigningOut.mockReset().mockReturnValue(false);
    auth.onAuthCleared.mockReset().mockReturnValue(() => {});
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}hasCompletedFirstRun`, 'true');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function mountThroughHost() {
    vi.resetModules();
    // Read when the session slice loads, so before the import below.
    vi.stubEnv('VITE_HEARTBEAT_INTERVAL_MS', String(HEARTBEAT_MS));
    const intervals = vi.spyOn(globalThis, 'setInterval');
    // Loaded before the render, so the waits below are not spent loading it.
    await import('@faultmaven/copilot-ui');
    const { default: CopilotPanelMount } = await import('../../copilot/CopilotPanelMount');
    const result = render(
      <MemoryRouter>
        <CopilotPanelMount initialCase={{ kind: 'new' }} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(builtSessions).toHaveLength(1));
    const heartbeat = () => intervals.mock.calls.find(([, ms]) => ms === HEARTBEAT_MS)?.[0];
    // Started by the session's init, before its first ensure.
    await waitFor(() => expect(heartbeat()).toBeTypeOf('function'));
    /** One heartbeat tick, run now and awaited to its end. */
    const beat = () => act(async () => (heartbeat() as () => Promise<void>)());
    return { ...result, beat };
  }

  /** The verdict the host gave the panel's first 401. */
  const firstVerdict = () => vi.mocked(builtSessions[0].onUnauthorized).mock.results[0]?.value;

  it('(a) sends no mint while the host has no credential to give, and mints with the first it has', async () => {
    credential(null);
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent));

    const { beat } = await mountThroughHost();
    await settle();

    expect(sent.filter(isMint)).toEqual([]);
    expect(builtSessions[0].onUnauthorized).not.toHaveBeenCalled();
    expect(auth.refreshTokens).not.toHaveBeenCalled();
    expect(stored('sessionId')).toBeNull();

    // The absence above is the mint declining, not a mint that never ran: the
    // next ensure sends it, as soon as there is a bearer to send it with.
    credential('tok-live');
    await settle();
    expect(sent.filter(isMint)).toEqual([]);
    await beat();

    const mints = sent.filter(isMint);
    expect(mints).toHaveLength(1);
    expect(mints[0].headers.get('Authorization')).toBe('Bearer tok-live');
    expect(stored('sessionUserId')).toBe('"u1"');
  });

  it('(b) mints with the bearer, keeps the session for its user, and sends it next', async () => {
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent));

    const { container } = await mountThroughHost();
    await waitFor(() => expect(stored('sessionUserId')).toBe('"u1"'));

    const mints = sent.filter(isMint);
    expect(mints).toHaveLength(1);
    expect(mints[0].headers.get('Authorization')).toBe('Bearer tok-live');
    expect(stored('sessionId')).toBe('"sess-1"');

    // The next `/cases` request, a question asked, carries that session.
    const before = sent.length;
    await userEvent.type(container.querySelector('textarea') as HTMLTextAreaElement, 'why is checkout slow{Enter}');
    await waitFor(() => expect(sent.slice(before).some((r) => r.path.startsWith('/api/v1/cases'))).toBe(true));
    const next = sent.slice(before).find((r) => r.path.startsWith('/api/v1/cases'));
    expect(next?.headers.get('X-Session-Id')).toBe('sess-1');
    expect(next?.headers.get('Authorization')).toBe('Bearer tok-live');
  });

  it('(c) takes a session minted for another user as a refused bearer, and keeps none', async () => {
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent, (r) => (isMint(r) ? json({ session_id: 'sess-1', user_id: 'someone-else' }) : undefined)));

    await mountThroughHost();
    await waitFor(() => expect(builtSessions[0].onUnauthorized).toHaveBeenCalled());
    await settle();

    expect(sent.filter(isMint)).toHaveLength(1);
    expect(builtSessions[0].onUnauthorized).toHaveBeenCalledExactlyOnceWith('tok-live');
    expect(auth.refreshTokens).toHaveBeenCalledWith('tok-live');
    expect(stored('sessionId')).toBeNull();
    expect(stored('sessionUserId')).toBeNull();
  });

  it("(d) a renewal that fails for now keeps the panel signed in: 'unavailable', not a sign-out", async () => {
    // The API refuses the bearer, and the refresh renews nothing while
    // AuthManager keeps the session (a 5xx or offline renewal).
    auth.refreshTokens.mockResolvedValue(null);
    const sent: SentRequest[] = [];
    const refused = (r: SentRequest) => isMint(r) || r.path.startsWith('/api/v1/cases');
    vi.stubGlobal('fetch', stubBackend(sent, (r) => (refused(r) ? json({ detail: 'Unauthorized' }, 401) : undefined)));

    const { container } = await mountThroughHost();
    await waitFor(() => expect(builtSessions[0].onUnauthorized).toHaveBeenCalledWith('tok-live'));
    await expect(firstVerdict()).resolves.toBe('unavailable');

    // A question refused the same way is not sent, and the panel says so as a
    // connection problem: no expired session, no sign-in. It shows once the
    // client's own retries (1 s, then 2 s) are spent.
    await userEvent.type(container.querySelector('textarea') as HTMLTextAreaElement, 'why is checkout slow{Enter}');
    await waitFor(() => expect(document.body.textContent).toMatch(/Unable to reach FaultMaven server.*Send again to retry/), {
      timeout: 10_000,
    });
    expect(document.body.textContent).not.toMatch(/sign in|session has expired/i);
  }, 15_000);

  it("(e) retries a refused mint once with the credential the host renewed: 'refreshed'", async () => {
    let token = 'tok-live';
    auth.getAccessTokenFor.mockImplementation(async () => ({ kind: 'token', token }));
    auth.refreshTokens.mockImplementation(async () => (token = 'tok-new'));
    const sent: SentRequest[] = [];
    const renewedOnly = (r: SentRequest) =>
      r.headers.get('Authorization') === 'Bearer tok-new'
        ? json({ session_id: 'sess-1', user_id: 'u1' })
        : json({ detail: 'Unauthorized' }, 401);
    vi.stubGlobal('fetch', stubBackend(sent, (r) => (isMint(r) ? renewedOnly(r) : undefined)));

    await mountThroughHost();
    await waitFor(() => expect(stored('sessionUserId')).toBe('"u1"'));

    expect(sent.filter(isMint).map((r) => r.headers.get('Authorization'))).toEqual(['Bearer tok-live', 'Bearer tok-new']);
    expect(auth.refreshTokens).toHaveBeenCalledExactlyOnceWith('tok-live');
    await expect(firstVerdict()).resolves.toBe('refreshed');
    expect(stored('sessionId')).toBe('"sess-1"');
  });

  it('(f) re-mints at once when a heartbeat finds the session gone, not at the next beat', async () => {
    let minted = 0;
    const sent: SentRequest[] = [];
    vi.stubGlobal(
      'fetch',
      stubBackend(sent, (r) => {
        if (isMint(r)) return json({ session_id: `sess-${++minted}`, user_id: 'u1' });
        // An API restart: standalone's in-process store forgot `sess-1`.
        if (isHeartbeat(r) && r.path.includes('/sess-1/')) return json({ detail: 'Session not found' }, 404);
      }),
    );

    const { beat } = await mountThroughHost();
    await waitFor(() => expect(stored('sessionId')).toBe('"sess-1"'));

    await beat();

    expect(sent.filter((r) => isMint(r) || isHeartbeat(r)).map((r) => r.path)).toEqual([
      '/api/v1/sessions',
      '/api/v1/sessions/sess-1/heartbeat',
      '/api/v1/sessions',
    ]);
    expect(stored('sessionId')).toBe('"sess-2"');
    expect(stored('sessionUserId')).toBe('"u1"');
  });
});

// The sign-out-plus-unmount RACE lives in `signOutRace.test.tsx`, which mounts
// through `CopilotPanelMount` so the cleanup effect under test is actually in
// the tree. A version of it here rendered `CopilotPanel` directly and therefore
// passed against the very ordering it was written to catch.

describe('a dock turn refused while a delete of its case runs (faultmaven-dashboard#276)', () => {
  /**
   * Contract 14.14.0: while a delete of the case runs, `POST /cases/{id}/turns`
   * answers 409 `CASE_DELETE_IN_PROGRESS`, with no `Retry-After`, and nothing
   * of the turn ran. The Dashboard learns the code only through the copilot-ui
   * it bundles (faultmaven-copilot#383), so it is asserted against the REAL
   * package, mounted as the dock mounts it: the refused turn's bubble says why
   * (the copy ruled on faultmaven-copilot#383), and the host is told the case
   * changed, which is what re-reads it (`CaseDetailPage.handleCaseChanged`).
   * Against a package that predates the code, neither happens.
   */
  const CASE_ID = 'case-1';
  const isTurn = (r: SentRequest) => r.method === 'POST' && r.path === `/api/v1/cases/${CASE_ID}/turns`;
  const AT = '2026-11-05T08:00:00Z';
  /** The server's row: an investigating case the signed-in user (`u1`) created and drives. */
  const CASE_ROW: components['schemas']['CaseDetail'] = {
    case_id: CASE_ID,
    deleting: false,
    title: 'Checkout latency after the cache deploy',
    description: 'p99 checkout latency tripled after the 08:00 deploy',
    state: 'investigating',
    created_at: AT,
    updated_at: AT,
    last_activity_at: AT,
    resolved_at: null,
    closed_at: null,
    closure_reason: null,
    user_id: 'u1',
    driver_id: 'u1',
    enterprise_id: 'ent-1',
    organization_id: null,
    current_turn: 1,
    source: 'dashboard',
    is_terminal: false,
    turns_without_progress: 0,
    current_stage: 'diagnosis',
    milestones_completed: [],
    pending_milestones: [],
    evidence_count: 0,
    hypothesis_count: 0,
    solution_count: 0,
    escalated: false,
    use_runbooks: true,
    use_builtin_runbooks: true,
  };
  /** The same case as the panel's header reads it (`GET /cases/{id}/ui`). */
  const CASE_UI: components['schemas']['CaseUIResponse_Investigating'] = {
    case_id: CASE_ID,
    title: CASE_ROW.title,
    state: 'investigating',
    agent_status: 'idle',
    created_at: AT,
    updated_at: AT,
    current_turn: 1,
    uploaded_files_count: 0,
    progress: { active_hypotheses: 0, current_stage: 'diagnosis', total_evidence: 0, turns_without_progress: 0 },
  };
  /** Set once the panel has read the body of a case row it was served. */
  let caseRowBodyRead = false;
  const caseRow = () => {
    const response = json(CASE_ROW);
    const readBody = response.json.bind(response);
    response.json = async () => {
      const body: unknown = await readBody();
      caseRowBodyRead = true;
      return body;
    };
    return response;
  };
  const answerCase = (r: SentRequest) => {
    if (isTurn(r)) return deleteInProgress();
    if (r.method !== 'GET') return undefined;
    if (r.path === `/api/v1/cases/${CASE_ID}`) return caseRow();
    if (r.path === `/api/v1/cases/${CASE_ID}/ui`) return json(CASE_UI);
    return undefined;
  };
  const deleteInProgress = () =>
    new Response(JSON.stringify({ detail: 'A delete of this case is in progress.' }), {
      status: 409,
      headers: { 'Content-Type': 'application/json', 'x-error-code': 'CASE_DELETE_IN_PROGRESS' },
    });

  beforeEach(() => {
    caseRowBodyRead = false;
    builtSessions.length = 0;
    auth.getAccessTokenFor.mockReset().mockResolvedValue({ kind: 'token', token: 'tok-live' });
    auth.peekAccessToken.mockReset().mockResolvedValue(null);
    sessionUntilRefused();
    auth.isSigningOut.mockReset().mockReturnValue(false);
    auth.onAuthCleared.mockReset().mockReturnValue(() => {});
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}hasCompletedFirstRun`, 'true');
  });

  it('shows why the message was not added, and tells the host the case changed', async () => {
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent, answerCase));
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A fresh copy of the package: its store is module state, and the tests above leave theirs behind.
    vi.resetModules();
    await import('@faultmaven/copilot-ui');
    const { CasePanelMount } = await import('../../components/CasePanelMount');
    const onCaseChanged = vi.fn();
    const { container } = render(
      <MemoryRouter>
        <CasePanelMount caseId={CASE_ID} readOnly={false} place="dock" visible onCaseChanged={onCaseChanged} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(container.querySelector('textarea')).not.toBeNull());
    // Before the turn is sent: the case row has been read, and no read of it failed. The composer
    // does not wait for that read, so wait for its body, then one tick for the panel to handle it.
    await waitFor(() => expect(caseRowBodyRead).toBe(true));
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(sent.filter((r) => r.method === 'GET' && r.path === `/api/v1/cases/${CASE_ID}`).length).toBeGreaterThan(0);
    const warned = warnings.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(warned).not.toMatch(/Active-case refresh failed/);

    await userEvent.type(container.querySelector('textarea') as HTMLTextAreaElement, 'why is checkout slow{Enter}');

    await waitFor(() => expect(onCaseChanged).toHaveBeenCalledWith(CASE_ID));
    expect(sent.filter(isTurn), 'a refused turn is not resent').toHaveLength(1);
    // The bubble, not the toast (`role="status"`), which carries the same sentence as its message.
    const bubbles = screen
      .getAllByText("This case is being deleted, so your message wasn't added.")
      .filter((el) => !el.closest('[role="status"]'));
    expect(bubbles).toHaveLength(1);
  });
});

describe('the dock’s Case Closed card for a case closed mitigation_sufficient (faultmaven#2638)', () => {
  /**
   * The card and the header pill read the closure's labels from the case's outcome record, as
   * the server publishes them (`CaseDetail.outcome.closure`, contract 16.12.0, #2615): the
   * bundled copilot-ui keeps no label table of its own. Asserted against the REAL package,
   * mounted as the dock mounts it, on the panel a closed case renders: header, card and
   * transcript. The labels are synthetic, so only the server's fields can produce them.
   */
  const CASE_ID = 'case-1';
  const AT = '2026-11-08T08:00:00Z';
  const CLOSED_AT = '2026-11-08T09:30:00Z';
  const CASE_ROW: components['schemas']['CaseDetail'] = {
    case_id: CASE_ID,
    deleting: false,
    title: 'Checkout latency after the cache deploy',
    description: 'p99 checkout latency tripled after the 08:00 deploy',
    state: 'closed',
    created_at: AT,
    updated_at: CLOSED_AT,
    last_activity_at: CLOSED_AT,
    resolved_at: null,
    closed_at: CLOSED_AT,
    closure_reason: 'mitigation_sufficient',
    outcome: {
      closure: {
        reason: 'mitigation_sufficient',
        label: 'Server label: the case closed on its mitigation.',
        title: 'Server title',
        short_label: 'Server Short',
        statement: null,
      },
      solution_label: 'Not verified',
    },
    user_id: 'u1',
    driver_id: 'u1',
    enterprise_id: 'ent-1',
    organization_id: null,
    current_turn: 4,
    source: 'dashboard',
    is_terminal: true,
    turns_without_progress: 0,
    current_stage: 'mitigation',
    milestones_completed: ['mitigation_accepted', 'mitigation_verified'],
    pending_milestones: [],
    evidence_count: 1,
    hypothesis_count: 1,
    solution_count: 0,
    escalated: false,
    use_runbooks: true,
    use_builtin_runbooks: true,
  };
  /**
   * The terminal `/ui` read as core's `case_ui_adapter.py` serves a CLOSED case: the resolved
   * shape with `state: 'closed'`, its defaults where the case recorded no cause or solution, and
   * no duration (it is measured to `resolved_at`, which a closed case lacks).
   */
  const CASE_UI: components['schemas']['CaseUIResponse_Resolved'] = {
    case_id: CASE_ID,
    title: CASE_ROW.title,
    state: 'closed',
    created_at: AT,
    updated_at: CLOSED_AT,
    resolved_at: CLOSED_AT,
    current_turn: 4,
    investigation_turn: 4,
    uploaded_files_count: 0,
    problem_statement: CASE_ROW.description,
    root_cause: { description: 'Root cause identified', root_cause_id: 'unknown', category: 'other', cause_assurance: 'no_root', cause_overclaim: false },
    solution_applied: { description: 'Solution applied and verified', applied_at: CLOSED_AT, applied_by: 'u1' },
    verification_status: { verified: true, verification_method: 'Post-resolution monitoring', details: 'Solution applied and verified effective' },
    resolution_summary: { total_duration_minutes: 0, milestones_completed: 2, hypotheses_tested: 1, evidence_collected: 1, key_insights: [] },
    reports_available: [{ report_type: 'closure_summary', status: 'auto_generated', reason: 'Auto-generated on closure' }],
    valid_next_states: [],
    disposition_eligibility: { resolved: 'not_eligible', closed: 'not_eligible' },
  };
  /** The case's four turns, as `GET /cases/{id}/messages` serves them. */
  const EXCHANGES = [
    ['p99 checkout latency tripled after the 08:00 deploy', 'Which change shipped in that deploy?'],
    ['The cache TTL change', 'Roll the TTL back as a mitigation, then watch p99.'],
    ['Rolled back, and p99 is back to baseline', 'The mitigation holds. Shall we keep looking for the cause?'],
    ['No, the mitigation is enough', 'Closing the case with the mitigation in place.'],
  ];
  const MESSAGES = EXCHANGES.flatMap(([asked, answered], i): components['schemas']['Message'][] => [
    { message_id: `m-${2 * i + 1}`, role: 'user', content: asked, created_at: AT, turn_number: i + 1 },
    { message_id: `m-${2 * i + 2}`, role: 'assistant', content: answered, created_at: AT, turn_number: i + 1 },
  ]);
  const MESSAGE_PAGE: components['schemas']['CaseMessagesResponse'] = {
    messages: MESSAGES,
    total_count: MESSAGES.length,
    retrieved_count: MESSAGES.length,
    has_more: false,
    next_offset: null,
  };
  const answerCase = (r: SentRequest) => {
    if (r.method !== 'GET') return undefined;
    if (r.path === `/api/v1/cases/${CASE_ID}`) return json(CASE_ROW);
    if (r.path === `/api/v1/cases/${CASE_ID}/ui`) return json(CASE_UI);
    if (r.path === `/api/v1/cases/${CASE_ID}/messages`) return json(MESSAGE_PAGE);
    return undefined;
  };

  beforeEach(() => {
    builtSessions.length = 0;
    auth.getAccessTokenFor.mockReset().mockResolvedValue({ kind: 'token', token: 'tok-live' });
    auth.peekAccessToken.mockReset().mockResolvedValue(null);
    sessionUntilRefused();
    auth.isSigningOut.mockReset().mockReturnValue(false);
    auth.onAuthCleared.mockReset().mockReturnValue(() => {});
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}hasCompletedFirstRun`, 'true');
  });

  it('reads the outcome record’s short label on the card and its title on the pill', async () => {
    vi.stubGlobal('fetch', stubBackend([], answerCase));
    // A fresh copy of the package: its store is module state, and the tests above leave theirs behind.
    vi.resetModules();
    await import('@faultmaven/copilot-ui');
    const { CasePanelMount } = await import('../../components/CasePanelMount');
    render(
      <MemoryRouter>
        <CasePanelMount caseId={CASE_ID} readOnly={false} place="dock" visible onCaseChanged={vi.fn()} />
      </MemoryRouter>,
    );

    // The card renders once the case row has put the closed state on the panel's active case.
    expect(await screen.findByText(/^Case Closed/)).toHaveTextContent(/^Case Closed · Server Short$/);
    // The header renders once `/ui` is read, with the title; the transcript, once `/messages` is.
    expect(await screen.findByText(/Closed - Server title/)).toBeInTheDocument();
    expect(await screen.findByText(EXCHANGES[3][1])).toBeInTheDocument();
    // Only now is the whole panel on screen for the negative check to scan: no client label.
    expect(document.body.textContent).not.toMatch(/Mitigated|Mitigation applied|Stabilized/);
  });

  it('archived while open: the page keeps the refused question until its "Open the record" is followed (faultmaven#3576)', async () => {
    let archived = false;
    const sent: SentRequest[] = [];
    vi.stubGlobal('fetch', stubBackend(sent, (r) => {
      if (r.path.endsWith('/driver-candidates')) return json({ candidates: [] });
      if (r.path === `/api/v1/cases/${CASE_ID}/record`) return json({ archived_at: AT, text: 'The whole record' });
      if (r.method === 'POST' && r.path === `/api/v1/cases/${CASE_ID}/turns`) archived = true;
      if (!archived || !r.path.startsWith(`/api/v1/cases/${CASE_ID}`)) return answerCase(r);
      if (r.path === `/api/v1/cases/${CASE_ID}`) return json({ ...CASE_ROW, archive: { archived_at: AT } });
      return new Response(JSON.stringify({ detail: 'This case is archived.' }), {
        status: 409,
        headers: { 'x-error-code': 'CASE_ARCHIVED' },
      });
    }));
    setViewport('wide');
    vi.resetModules();
    vi.doMock('../../context/AuthContext', () => ({
      useAuth: () => ({ authState: { user: { user_id: 'u1', username: 'ada' } }, deployment: 'cloud', clearAuthState: vi.fn() }),
    }));
    await import('@faultmaven/copilot-ui');
    const { default: CaseDetailPage } = await import('../../pages/CaseDetailPage');
    const { container } = render(
      <MemoryRouter initialEntries={[`/cases/${CASE_ID}`]}>
        <Routes>
          <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText(EXCHANGES[3][1]);
    await userEvent.type(container.querySelector('textarea') as HTMLTextAreaElement, 'did the TTL matter{Enter}');

    expect(await screen.findByText('Not sent. This case was archived and is read-only.')).toBeInTheDocument();
    // Coming back to the window, the page finds it out by itself, and leaves the question.
    act(() => { window.dispatchEvent(new Event('focus')); });
    const open = () => screen.getAllByRole('button', { name: 'Open the record' });
    await waitFor(() => expect(open()).toHaveLength(2)); // the page's own, and the panel's
    expect(screen.getByText('did the TTL matter')).toBeInTheDocument();
    expect(sent.filter((r) => r.path.endsWith('/record'))).toHaveLength(0);

    await userEvent.click(open()[1]);
    expect(await screen.findByText('The whole record')).toBeInTheDocument();
    expect(screen.queryByText('did the TTL matter')).not.toBeInTheDocument();
    vi.doUnmock('../../context/AuthContext');
  });
});
