import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ApiTransport, InitialCase, WiredHost } from '@faultmaven/copilot-ui';

/**
 * What the host installs before the shared UI renders (ADR-016 D2, D4).
 *
 * The package is mocked, not rendered. What is under test is the WIRING — the
 * module singletons, the transport, the session, the seeding and the
 * advertisement — and mounting 12K lines of shared UI to inspect it would test
 * the package instead of the boundary. The package's own repository renders it.
 */

const setHostStore = vi.fn();
const setHostEndpoints = vi.fn();
let currentTransport: ApiTransport | undefined;
const setApiTransport = vi.fn((t: ApiTransport) => {
  currentTransport = t;
});
const clearPersistedSession = vi.fn().mockResolvedValue(undefined);
const clearApiTransport = vi.fn();
/**
 * Real enough to exercise the identity guard in the cleanup: the mount clears
 * the transport only while the one installed is still the CURRENT one, so a
 * stub that returned nothing would take the "cannot compare" branch and never
 * test the guard at all.
 */
const getApiTransport = vi.fn(() => currentTransport);
const clearHostEndpoints = vi.fn();
const clearHostStore = vi.fn();
let lastHost: WiredHost | null = null;
let lastInitialCase: InitialCase | undefined;
let lastOnCaseChanged: ((id: string) => void) | undefined;

// Hoisted with the mock that returns it, so a test can name the class the
// mount must hand the session — the package's own, by identity.
const { SessionSwitchedErrorStub, CredentialUnavailableErrorStub } = vi.hoisted(() => ({
  SessionSwitchedErrorStub: class SessionSwitchedError extends Error {},
  CredentialUnavailableErrorStub: class CredentialUnavailableError extends Error {},
}));

vi.mock('@faultmaven/copilot-ui', () => ({
  setHostStore,
  setHostEndpoints,
  setApiTransport,
  clearPersistedSession,
  SessionSwitchedError: SessionSwitchedErrorStub,
  CredentialUnavailableError: CredentialUnavailableErrorStub,
  clearApiTransport,
  getApiTransport,
  clearHostEndpoints,
  clearHostStore,
  CopilotPanel: ({
    host,
    initialCase,
    onCaseChanged,
  }: {
    host: WiredHost;
    initialCase?: InitialCase;
    onCaseChanged?: (id: string) => void;
  }) => {
    lastHost = host;
    lastOnCaseChanged = onCaseChanged;
    lastInitialCase = initialCase;
    return <div data-testid="shared-copilot-ui">shared UI</div>;
  },
}));

const getAccountProfile = vi.fn();
vi.mock('../../lib/auth/functions', () => ({
  getAccountProfile: (...args: unknown[]) => getAccountProfile(...args),
}));

const getAccessTokenFor = vi.fn();
const refreshTokens = vi.fn();
const holdsSessionFor = vi.fn();
vi.mock('../../lib/auth/AuthManager', () => ({
  authManager: {
    getAccessTokenFor: (...args: unknown[]) => getAccessTokenFor(...args),
    holdsSessionFor: (...args: unknown[]) => holdsSessionFor(...args),
    isSigningOut: vi.fn().mockReturnValue(false),
    peekAccessToken: vi.fn().mockResolvedValue(null),
    refreshTokens: (...args: unknown[]) => refreshTokens(...args),
    onAuthCleared: vi.fn().mockReturnValue(() => {}),
  },
}));

vi.mock('../../config', () => ({
  default: { apiUrl: 'https://api.faultmaven.ai', inputLimits: {} },
}));

import CopilotPanelMount from '../../copilot/CopilotPanelMount';
import { PANEL_STORAGE_NAMESPACE } from '../../lib/copilot/panelStorage';
import {
  DASHBOARD_PANEL_MESSAGE,
  DASHBOARD_PANEL_WITHDRAWN_MESSAGE,
} from '../../copilot/advertisement';

const PROFILE = {
  user_id: 'u1',
  username: 'ada',
  display_name: 'Ada L',
  email: 'ada@example.com',
  roles: ['user'],
  is_dev_user: false,
  created_at: '2026-01-01T00:00:00Z',
  organization: { organization_id: 'org-1', name: 'Acme' },
};

function mount(initialCase: InitialCase) {
  return render(
    <MemoryRouter>
      <CopilotPanelMount initialCase={initialCase} />
    </MemoryRouter>,
  );
}

const NEW_INVESTIGATION: InitialCase = { kind: 'new' };

/** Namespaced keys this host has written to the viewer's storage. */
function hostWrittenKeys(): string[] {
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(PANEL_STORAGE_NAMESPACE))
    .map((key) => key.slice(PANEL_STORAGE_NAMESPACE.length))
    .sort();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  lastHost = null;
  lastInitialCase = undefined;
  lastOnCaseChanged = undefined;
  getAccountProfile.mockResolvedValue(PROFILE);
  getAccessTokenFor.mockResolvedValue({ kind: 'token', token: 'tok-live' });
});

describe('CopilotPanelMount', () => {
  it('installs the module singletons before the panel renders', async () => {
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    // Reads before installation THROW by design: a request that silently went
    // out unauthenticated, or to the wrong origin, is the failure the boundary
    // exists to prevent.
    expect(setHostStore).toHaveBeenCalledTimes(1);
    expect(setHostEndpoints).toHaveBeenCalledTimes(1);
    expect(setApiTransport).toHaveBeenCalledTimes(1);
  });

  it('gives the panel a host whose session is the Dashboard’s own', async () => {
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    expect(lastHost).not.toBeNull();
    const host = lastHost as unknown as WiredHost;
    // Exact: the host writes no tenant onto the session. `HostUser` carries no
    // `organizationId` since copilot#253, and nothing here invents one.
    expect(host.session.user).toEqual({
      id: 'u1',
      username: 'ada',
      displayName: 'Ada L',
      email: 'ada@example.com',
      roles: ['user'],
    });
    // The two properties ADR-016 D3 rests on, asserted at the mount rather than
    // only in the session's own suite: there is no host value without a session,
    // and the panel is given no sign-out of its own.
    expect(host.session.signOut).toBeNull();
    await expect(host.session.accessToken()).resolves.toBe('tok-live');
  });

  it('points the transport at the same backend and bearer the rest of the app uses', async () => {
    // This is the whole of "both hosts share the session, the case and the
    // transcript": one origin, one identity, one set of server-side rows. There
    // is nothing else for the two hosts to agree about.
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    const transport = setApiTransport.mock.calls[0][0];
    await expect(transport.baseUrl()).resolves.toBe('https://api.faultmaven.ai');
    await expect(transport.accessToken()).resolves.toBe('tok-live');
  });

  it("refuses a request for another account with the PACKAGE'S SessionSwitchedError (#212)", async () => {
    // The mount hands the session the class from the module it loaded: the
    // request path tells it apart with `instanceof`, so any other class sends
    // the request header-less instead of not at all.
    getAccessTokenFor.mockResolvedValue({ kind: 'anotherUser' });
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    const transport = setApiTransport.mock.calls[0][0];
    await expect(transport.accessToken()).rejects.toBeInstanceOf(SessionSwitchedErrorStub);
  });

  it("refuses a request with no token while the session is kept with the PACKAGE'S CredentialUnavailableError (fm#1460)", async () => {
    // Same reason: any other class sends the request header-less, and its 401
    // reads as "Sign in first" inside a signed-in Dashboard.
    getAccessTokenFor.mockResolvedValue({ kind: 'none' });
    holdsSessionFor.mockResolvedValue(true);
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    const transport = setApiTransport.mock.calls[0][0];
    await expect(transport.accessToken()).rejects.toBeInstanceOf(CredentialUnavailableErrorStub);
  });

  it('hands the refresh the bearer the refused request carried', async () => {
    // Not whatever storage holds by the time the 401 lands (copilot#348).
    refreshTokens.mockResolvedValue('tok-new');
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    const transport = setApiTransport.mock.calls[0][0];
    await expect(transport.onUnauthorized('tok-carried')).resolves.toBe('refreshed');
    expect(refreshTokens).toHaveBeenCalledExactlyOnceWith('tok-carried');
  });

  it('reads and clears the FaultMaven session id through the host store', async () => {
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');
    const transport = setApiTransport.mock.calls[0][0];

    await expect(transport.sessionId()).resolves.toBeNull();

    // Only this user's session is sent: never another account's, nor one
    // stored before sessions recorded an owner (fm#1460).
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}sessionId`, JSON.stringify('sess-1'));
    await expect(transport.sessionId()).resolves.toBeNull();
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}sessionUserId`, JSON.stringify('u2'));
    await expect(transport.sessionId()).resolves.toBeNull();
    localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}sessionUserId`, JSON.stringify('u1'));
    await expect(transport.sessionId()).resolves.toBe('sess-1');

    // Delegated to the package's own single writer of those keys rather than
    // restating the list — a fourth copy of it had already drifted over whether
    // `clientId` survives a session ending.
    await transport.clearSession();
    expect(clearPersistedSession).toHaveBeenCalledTimes(1);
  });

  it('writes NO onboarding flag — embedded chrome owns that now', async () => {
    // The host used to poke `hasCompletedFirstRun` into the panel's own storage
    // to get past an onboarding gate meant for the extension. The package skips
    // that gate for `chrome: 'embedded'`, so the host writes nothing at all.
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    expect(localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}hasCompletedFirstRun`)).toBeNull();
    expect(hostWrittenKeys()).toEqual([]);
  });

  it('tells the panel what to open, as an argument', async () => {
    mount({ kind: 'existing', caseId: 'case-42' });
    await screen.findByTestId('shared-copilot-ui');

    expect(lastInitialCase).toEqual({ kind: 'existing', caseId: 'case-42' });
  });

  it('opens a new investigation as an argument too', async () => {
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    expect(lastInitialCase).toEqual({ kind: 'new' });
  });

  it('writes NO storage to open a case', async () => {
    // The property that replaced the seeding. This host briefly expressed
    // "open on this case" by writing the panel's own active-case pointer into
    // storage before mounting it — which worked, and coupled this file to a key
    // name, an encoding and a race with the panel's hydrate that neither side
    // could see. The intent is an argument now, so the only key the host has
    // any business writing is its assertion that the environment is ready.
    mount({ kind: 'existing', caseId: 'case-42' });
    await screen.findByTestId('shared-copilot-ui');

    expect(hostWrittenKeys()).toEqual([]);
  });

  it('leaves the panel\u2019s own persisted pointer alone', async () => {
    // Nor does it DELETE one. Whatever the panel last persisted is the panel's;
    // `initialCase` wins over the restore inside the package, so a host that
    // reached in to clear it would be fighting a race it has already won.
    localStorage.setItem(
      `${PANEL_STORAGE_NAMESPACE}faultmaven_current_case`,
      JSON.stringify('case-old'),
    );

    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    expect(localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}faultmaven_current_case`)).toBe(
      JSON.stringify('case-old'),
    );
  });

  it('clears ONLY the transport when it unmounts', async () => {
    // The transport closes over this mount's credential, so a later mount must
    // not inherit it. The store and the endpoints describe the PAGE — its
    // localStorage and its build config — and are never cleared: the shell
    // unmounts the panel on sign-out while the package's purge of that user's
    // data is still running, and pulling the store out from under it made every
    // step throw and left the residue behind.
    const { unmount } = mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    unmount();

    await waitFor(() => {
      expect(clearApiTransport).toHaveBeenCalledTimes(1);
    });
    expect(clearHostEndpoints).not.toHaveBeenCalled();
    expect(clearHostStore).not.toHaveBeenCalled();
  });

  it('does NOT clear a transport a LATER mount has already installed', async () => {
    // The panel now moves between two mount points without the page unmounting
    // — crossing the dock's width breakpoint swaps it between the dock and the
    // Transcript tab (ADR-018 D2). The outgoing mount's cleanup clears the
    // transport ASYNCHRONOUSLY, so it can land after the incoming mount has
    // installed its own; an unguarded clear would delete the LIVE one and leave
    // the surviving panel unable to make a single request, silently.
    const { unmount } = mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');
    expect(setApiTransport).toHaveBeenCalledTimes(1);

    // A second mount wins the singleton before the first one's cleanup runs.
    // A distinct object is the whole point: the guard compares by identity.
    const later: ApiTransport = {
      baseUrl: async () => 'https://api.faultmaven.ai',
      accessToken: async () => 'tok-later',
      sessionId: async () => null,
      clearSession: async () => {},
      onUnauthorized: () => 'ended',
    };
    setApiTransport(later);

    unmount();
    await waitFor(() => expect(getApiTransport).toHaveBeenCalled());

    expect(clearApiTransport).not.toHaveBeenCalled();
    expect(getApiTransport()).toBe(later);
  });

  it('advertises the panel to the extension once it has mounted', async () => {
    // The other half of the ADR-016 D4 contract; the attribute in the initial
    // HTML is checked in indexHtmlAdvertisement.test.ts.
    const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    mount(NEW_INVESTIGATION);
    await screen.findByTestId('shared-copilot-ui');

    await waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith(
        { type: DASHBOARD_PANEL_MESSAGE },
        window.location.origin,
      );
    });
    postMessage.mockRestore();
  });

  it('does NOT advertise when the panel could not start — and withdraws instead', async () => {
    // A mount that failed is not showing a panel, so the claim must not be
    // made. Since ADR-018 D0 it must also be actively UNMADE: the extension
    // needs to know to keep its own side panel, and silence is not a
    // retraction. Asserted on the ADVERTISEMENT specifically rather than on
    // postMessage as a whole, because the withdrawal travels the same channel.
    const postMessage = vi.spyOn(window, 'postMessage').mockImplementation(() => {});

    getAccountProfile.mockRejectedValue(new Error('nope'));
    mount(NEW_INVESTIGATION);
    await screen.findByTestId('copilot-panel-error');

    // AWAITED, not sampled. The withdrawal is posted from an effect, which
    // commits AFTER the error element this test just found — so reading the
    // spy synchronously is a race that usually wins. It lost twice, with two
    // different symptoms: once a stray AVAILABLE, once no messages at all.
    const types = () =>
      postMessage.mock.calls.map((call) => (call[0] as { type?: unknown })?.type);

    await waitFor(() => expect(types()).toContain(DASHBOARD_PANEL_WITHDRAWN_MESSAGE));
    expect(types()).not.toContain(DASHBOARD_PANEL_MESSAGE);

    postMessage.mockRestore();
  });

  describe('onCaseChanged (faultmaven-dashboard#204)', () => {
    it('forwards the notification to the panel, and a new closure per render reaches the latest handler without rebuilding the host', async () => {
      const first = vi.fn();
      const second = vi.fn();
      const tree = (fn: (id: string) => void) => (
        <MemoryRouter>
          <CopilotPanelMount initialCase={NEW_INVESTIGATION} onCaseChanged={fn} />
        </MemoryRouter>
      );
      const { rerender } = render(tree(first));
      await screen.findByTestId('shared-copilot-ui');
      const hostBefore = lastHost;
      const handoverBefore = lastOnCaseChanged;
      expect(handoverBefore).toBeTypeOf('function');

      lastOnCaseChanged!('case-9');
      expect(first).toHaveBeenCalledWith('case-9');

      rerender(tree(second));
      expect(lastHost).toBe(hostBefore);
      expect(lastOnCaseChanged).toBe(handoverBefore);
      expect(setApiTransport).toHaveBeenCalledTimes(1);

      lastOnCaseChanged!('case-10');
      expect(second).toHaveBeenCalledWith('case-10');
      expect(first).toHaveBeenCalledTimes(1);
    });

    it('is harmless when the page passes no handler', async () => {
      mount(NEW_INVESTIGATION);
      await screen.findByTestId('shared-copilot-ui');
      expect(() => lastOnCaseChanged!('case-9')).not.toThrow();
    });
  });
});
