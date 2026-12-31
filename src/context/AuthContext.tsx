/* eslint-disable react-refresh/only-export-components */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useRef,
  useMemo,
  ReactNode,
  useCallback,
} from 'react';
import { authManager, AuthState } from '../lib/api';
import config from '../config';
import { subscribeCrossTabAuthState } from '../lib/auth/crossTab';
import type { components } from '../types/api.generated';

// Deployment type: derived from the backend auth mode
export type Deployment = 'standalone' | 'cloud';

/**
 * Whether the deployment's `/auth/config` has been confirmed.
 *
 * Kept as a separate axis rather than widening `Deployment`: `deployment` is a
 * CLAIM about which backend this is, and it must only ever hold a value the
 * backend actually confirmed. When the config endpoint cannot be reached, the
 * dashboard does not know which deployment it fronts — and it must say so
 * instead of guessing. The previous behavior defaulted to 'standalone' on any
 * fetch failure, which rendered the standalone dev-login ("LOCAL MODE ACTIVE")
 * to cloud users whose browser blocked the cross-origin config fetch (e.g.
 * Chrome's Local Network Access blocking a public page from reaching an API
 * host that resolves to a private address), and silently demoted a signed-in
 * cloud admin's role to 'individual' on a transient failure.
 */
export type ConfigStatus = 'pending' | 'ok' | 'unreachable';

/**
 * Auto-retry backoff for the auth-config fetch: total attempts = 1 + length.
 * Covers a backend that is a moment away from ready (compose startup, pod
 * restart) without hammering; a genuine block (LNA, network) settles into
 * 'unreachable' after ~4s, where the login page offers a manual Retry.
 */
export const CONFIG_RETRY_DELAYS_MS = [1000, 3000];

/**
 * While 'unreachable', a low-frequency background probe keeps trying — the
 * self-heal for signed-in sessions, which have no login page and therefore no
 * Retry button: a cloud admin whose session started during an API blip would
 * otherwise keep a null deployment/role (hidden admin nav, redirected admin
 * routes) until a full reload.
 */
export const CONFIG_REPROBE_INTERVAL_MS = 30_000;

/**
 * Per-attempt bound. Without it a blackholed host (firewall DROP, unanswered
 * Chrome local-network prompt) hangs the fetch for the browser's TCP timeout
 * and the fail-closed 'unreachable' state — the whole point — is never
 * reached; the user sees an indefinite bare "Loading…" instead of the
 * retriable card.
 */
const CONFIG_FETCH_TIMEOUT_MS = 8_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Dashboard role: derived from the JWT roles array and deployment
export type DashboardRole = 'individual' | 'standard_user' | 'platform_admin';

/**
 * The backend distinguishes two roles that both used to read as "admin"
 * (ADR-012 D9), and only one of them is what this dashboard means by
 * `platform_admin`:
 *
 * - `platform_admin` — the DEPLOYMENT operator; cross-tenant reach.
 * - `admin`          — ORGANIZATION-scoped; full authority inside one tenant,
 *                      none outside it.
 *
 * This must key on `platform_admin` alone. Keying on `admin` (as it did while
 * the backend had only the one role string) would light up the operator UI for
 * every org admin in cloud, then 403 on every request behind it.
 */
export function deriveRole(deployment: Deployment, roles: string[]): DashboardRole {
  if (deployment === 'standalone') return 'individual';
  if (roles.includes('platform_admin')) return 'platform_admin';
  return 'standard_user';
}

interface AuthContextValue {
  authState: AuthState | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  deployment: Deployment | null;
  /** See ConfigStatus. `deployment` is non-null only when this is 'ok'. */
  configStatus: ConfigStatus;
  /**
   * Re-run deployment detection once (no backoff ladder — the human clicking
   * Retry is the backoff). Resolves when the attempt has settled either way;
   * callers can await it to drive a busy state.
   */
  retryConfigDetection: () => Promise<void>;
  role: DashboardRole | null;
  /**
   * Deployment-config-driven sign-in URL for cloud (OIDC) deployments, resolved
   * from the backend's `/auth/config`. `null` in standalone (passwordless
   * dev-login) or when the backend has not advertised an IdP authorize URL. The
   * dashboard never hardcodes the IdP (WorkOS) — it follows whatever the
   * deployment's auth config advertises.
   */
  loginUrl: string | null;
  /**
   * Whether `loginUrl` honours `?screen_hint=` (core contract 6.2.0).
   *
   * MECHANICS only. An API without it accepts the parameter, drops it, and
   * serves the sign-in screen — so a control gated on this renders, looks
   * right, and does nothing.
   */
  supportsScreenHint: boolean;
  /**
   * Whether someone with no account can actually finish signing up.
   *
   * POLICY, and not implied by the above: with self-service sign-up off an
   * org-less identity reaches the sign-up screen, completes it, and is
   * refused at the callback. Offer a sign-up control only when BOTH hold.
   */
  selfServiceSignupEnabled: boolean;
  /**
   * The stored session is KEPT but could not be renewed (`loadSession`'s
   * `renewalFailed`): `authState` is null, yet the guards show a retry card, not
   * sign-in (faultmaven#2999). Retried every CONFIG_REPROBE_INTERVAL_MS meanwhile,
   * and at once when another tab writes this tab's user's session.
   */
  sessionRenewalFailed: boolean;
  /** One more session load. Never touches `loading`, so the card stays mounted. */
  retrySessionLoad: () => Promise<void>;
  setAuthState: (state: AuthState | null) => Promise<void>;
  clearAuthState: () => Promise<void>;
}

type DetectedConfig = {
  dep: Deployment;
  resolvedLoginUrl: string | null;
  supportsScreenHint: boolean;
  selfServiceSignupEnabled: boolean;
};

/**
 * `GET /auth/config` as it arrives on the wire: every field optional.
 *
 * Derived from the generated contract types rather than hand-written, so a
 * field this app reads cannot quietly stop existing upstream — that is what
 * let `supports_screen_hint` be consumed while absent from the contract this
 * repo pinned, invisible to `api-types-drift` (#163).
 *
 * But DEEP-PARTIAL, not the generated response type itself. `openapi-typescript`
 * renders a field with a default as REQUIRED (`supports_screen_hint: boolean`),
 * because a conformant server always sends it — and this function's whole job
 * is to not assume conformance. It parses an unvalidated body from a server of
 * unknown version, which is why it already refuses an unknown `auth_mode` and
 * a 200 from a captive portal. Typing the parse as `AuthConfigResponse` would
 * assert what it is checking, and would make the `=== true` guards below look
 * redundant to the next reader — which is how the capability regression comes
 * back.
 */
type AuthConfigSchema = components['schemas']['AuthConfigResponse'];

type AuthConfigWire = Partial<Omit<AuthConfigSchema, 'oauth'>> & {
  // Indexed access, NOT a second reference to `OAuthConfigResponse` by name.
  // `Omit<T, 'oauth'>` legally no-ops when the key is gone, and an
  // independently-named arm would then supply `oauth` back — so renaming the
  // container upstream compiled clean, `authConfig.oauth` was `undefined` for
  // every cloud deployment, and sign-in answered "not configured" with the
  // whole suite green. Measured: that mutation produced zero tsc errors
  // before this line. `AuthConfigSchema['oauth']` makes the key itself
  // load-bearing, so the one property carrying every capability is bound too.
  oauth?: Partial<NonNullable<AuthConfigSchema['oauth']>> | null;
};

/**
 * One attempt against `/auth/config`. Returns null when the deployment could
 * not be CONFIRMED — thrown fetch, timeout, and non-ok response alike, and
 * ALSO a 2xx whose `auth_mode` is not a value this build knows. All of these
 * must fail closed: a 5xx/429 no more proves "standalone" than a network
 * error does, and a 200 from a captive portal or misrouted proxy (`{}`), or a
 * future auth_mode this build predates, proves nothing either — guessing
 * 'standalone' from any of them is exactly the "LOCAL MODE ACTIVE" deception
 * this module exists to prevent. That deliberately includes 404: an API old
 * enough to lack /auth/config is not a supported pairing, and treating 404 as
 * standalone would re-open the deception through any proxy that strips the
 * path.
 */
async function fetchAuthConfigOnce(): Promise<DetectedConfig | null> {
  try {
    const res = await fetch(`${config.apiUrl}/api/v1/auth/config`, {
      signal: AbortSignal.timeout(CONFIG_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const authConfig: AuthConfigWire = await res.json();
    if (authConfig.auth_mode !== 'local' && authConfig.auth_mode !== 'oauth') return null;
    const dep: Deployment = authConfig.auth_mode === 'oauth' ? 'cloud' : 'standalone';
    // The human Sign In target must be a HOSTED LOGIN URL, taken ONLY from
    // a field explicitly designated for it (`oauth.hosted_login_url`).
    // Deliberately NOT `oauth.authorize_url`: that is the copilot OAuth-PKCE
    // authorize endpoint (needs client_id/redirect_uri/PKCE params) — a
    // machine flow, not a human hosted login; conflating them sends users
    // to a broken redirect. The redirect remains deployment-config-driven —
    // no hardcoded IdP.
    const advertised = authConfig.oauth?.hosted_login_url;
    let resolvedLoginUrl: string | null = null;
    if (dep === 'cloud' && advertised) {
      resolvedLoginUrl = advertised.startsWith('http')
        ? advertised
        : `${config.apiUrl}${advertised.startsWith('/') ? '' : '/'}${advertised}`;
    }
    // Whether the hosted login honours `?screen_hint=` (core contract 6.2.0).
    // An API that predates it sends nothing, and absent MUST read as "no":
    // an older build accepts the parameter, drops it, and serves the sign-in
    // screen, so a client that offers a sign-up control anyway is offering
    // one that silently does nothing. That is not hypothetical — it is what
    // shipped when the Dashboard deployed ahead of the API that understood
    // the hint, and every test in three repositories stayed green.
    //
    // `=== true`, not a truthy check: only the advertised boolean counts.
    //
    // Both are scoped to `dep === 'cloud'` for the same reason
    // `resolvedLoginUrl` is: they describe a hosted login, and publishing a
    // capability of a URL that is null would contradict their own meaning.
    // A standalone response carrying an oauth block — a merging proxy, a
    // future build that fills it — must not turn a sign-up control on.
    const cloud = dep === 'cloud';
    const supportsScreenHint =
      cloud && authConfig.oauth?.supports_screen_hint === true;
    // Separate from the hint on purpose: forwarding it is mechanics, being
    // able to finish is policy. With self-service sign-up off an org-less
    // identity completes the sign-up screen and is refused at the callback,
    // so a control gated on the hint alone is a dead end one step further on.
    const selfServiceSignupEnabled =
      cloud && authConfig.oauth?.self_service_signup_enabled === true;
    return { dep, resolvedLoginUrl, supportsScreenHint, selfServiceSignupEnabled };
  } catch {
    return null;
  }
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);
AuthContext.displayName = 'AuthContext';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [authState, setAuthStateInternal] = useState<AuthState | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionRenewalFailed, setSessionRenewalFailed] = useState(false);
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [configStatus, setConfigStatus] = useState<ConfigStatus>('pending');
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  // Defaults false so a deployment whose config never resolves offers no
  // sign-up control, matching the fail-closed rule the rest of this module
  // follows.
  const [supportsScreenHint, setSupportsScreenHint] = useState(false);
  const [selfServiceSignupEnabled, setSelfServiceSignupEnabled] = useState(false);

  /**
   * Generation counter for detection runs. Every run captures the counter at
   * start and refuses to write state once superseded (a newer run started, or
   * the provider unmounted — StrictMode's dev double-mount included). Without
   * it, a stale ladder that finishes last clobbers a newer successful
   * detection back to 'unreachable'.
   */
  const detectionGenRef = useRef(0);

  /**
   * Detect the deployment and FAIL CLOSED: on an unconfirmed first attempt,
   * `deployment` stays null and `configStatus` becomes 'unreachable'
   * immediately — the honest, retriable answer — while `withLadder` runs keep
   * probing briefly in the background (CONFIG_RETRY_DELAYS_MS) and upgrade in
   * place on success. There is no flip back through 'pending': the login
   * page's error card (and its guidance) stays mounted while retries run.
   * The login page renders that card for 'unreachable' — never the standalone
   * dev-login, which previously masqueraded as "LOCAL MODE" in front of cloud
   * users whenever this fetch was blocked (see ConfigStatus).
   */
  const runConfigDetection = useCallback(async (withLadder: boolean): Promise<void> => {
    const gen = ++detectionGenRef.current;
    const apply = (result: DetectedConfig): void => {
      setDeployment(result.dep);
      setLoginUrl(result.resolvedLoginUrl);
      setSupportsScreenHint(result.supportsScreenHint);
      setSelfServiceSignupEnabled(result.selfServiceSignupEnabled);
      setConfigStatus('ok');
    };

    let result = await fetchAuthConfigOnce();
    if (gen !== detectionGenRef.current) return;
    if (result) {
      apply(result);
      return;
    }
    setConfigStatus('unreachable');
    if (!withLadder) return;

    for (const delay of CONFIG_RETRY_DELAYS_MS) {
      await sleep(delay);
      if (gen !== detectionGenRef.current) return;
      result = await fetchAuthConfigOnce();
      if (gen !== detectionGenRef.current) return;
      if (result) {
        apply(result);
        return;
      }
    }
  }, []);

  const invalidateDetection = useCallback(() => {
    detectionGenRef.current++;
  }, []);

  /** Single-attempt re-detection: the human clicking Retry IS the backoff. */
  const retryConfigDetection = useCallback(
    (): Promise<void> => runConfigDetection(false),
    [runConfigDetection]
  );

  /**
   * The same guard for session loads: a newer load, a sign-in, a sign-out and
   * unmount each supersede one in flight, so a retry held up to the refresh's
   * 15 s bound writes nothing over the session decided after it started.
   */
  const sessionGenRef = useRef(0);
  const invalidateSessionLoad = useCallback(() => {
    sessionGenRef.current++;
  }, []);

  const runSessionLoad = useCallback(async (): Promise<void> => {
    const gen = ++sessionGenRef.current;
    const session = await authManager.loadSession();
    if (gen !== sessionGenRef.current) return;
    setAuthStateInternal(session.kind === 'signedIn' ? session.state : null);
    setSessionRenewalFailed(session.kind === 'renewalFailed');
  }, []);

  useEffect(() => {
    let live = true;
    const load = async () => {
      setLoading(true);

      // Stored-auth load and deployment detection are independent — start
      // both, and gate `loading` (which blanks every routed page) on the
      // auth load alone. Detection outcomes land via configStatus/deployment,
      // which LoginPage and the role gates already wait on.
      const sessionLoad = runSessionLoad();
      void runConfigDetection(true);
      await sessionLoad;

      // Not after StrictMode's dev unmount: a superseded load would open the guards.
      if (live) setLoading(false);
    };
    load();
    // Invalidate any in-flight detection and session load so orphaned work cannot setState
    // after unmount (or across StrictMode's dev remount). The counters are
    // plain generation tokens, not DOM refs — the stable callbacks keep the
    // ref access out of the cleanup closure the lint rule inspects.
    return () => {
      live = false;
      invalidateDetection();
      invalidateSessionLoad();
    };
  }, [runConfigDetection, invalidateDetection, runSessionLoad, invalidateSessionLoad]);

  // While the session cannot be renewed: another tab's write of this user's session
  // arrives over its signal, not a timer. The interval is the network retry only.
  // A layout effect, so the listener is there when the card is: the signal comes
  // once, and one that landed before a passive effect ran would be lost.
  useLayoutEffect(() => {
    if (!sessionRenewalFailed) return;
    const id = setInterval(() => void runSessionLoad(), CONFIG_REPROBE_INTERVAL_MS);
    const unsubscribe = subscribeCrossTabAuthState(async (state) => {
      if (state && (await authManager.holdsSessionFor(state.user.user_id))) void runSessionLoad();
    });
    return () => {
      clearInterval(id);
      unsubscribe();
    };
  }, [sessionRenewalFailed, runSessionLoad]);

  // Self-heal: while unreachable, probe quietly at a low frequency (see
  // CONFIG_REPROBE_INTERVAL_MS). A success flips configStatus to 'ok', which
  // also tears this interval down. This is what recovers signed-in sessions,
  // which never see LoginPage's Retry button.
  useEffect(() => {
    if (configStatus !== 'unreachable') return;
    const id = setInterval(() => {
      void runConfigDetection(false);
    }, CONFIG_REPROBE_INTERVAL_MS);
    return () => clearInterval(id);
  }, [configStatus, runConfigDetection]);

  // React to AuthManager-initiated clears (a definitive refresh failure wipes
  // storage from deep inside the API layer). Without this, React state still
  // said "authenticated" and the user was stuck on error banners; now the
  // context drops its state so ProtectedRoute routes back to login.
  useEffect(() => {
    const unsubscribe = authManager.onAuthCleared(() => {
      sessionGenRef.current++;
      setAuthStateInternal(null);
      setSessionRenewalFailed(false);
    });
    return unsubscribe;
  }, []);

  /**
   * Start the one cross-tab watch, for the whole app.
   *
   * The decision — a clear, or a different account signing in elsewhere — lives
   * in AuthManager, which owns the credential and knows which identity this tab
   * holds. All this does is turn it on and hand back its unsubscribe; the
   * result arrives through `onAuthCleared` above, like every other way a
   * session ends, so the shell and the Copilot panel cannot disagree about what
   * happened or hear it a different number of times.
   */
  useEffect(() => authManager.watchCrossTabAuthChanges(), []);

  /**
   * Role is DERIVED, never synced: a pure function of the confirmed
   * deployment and the React-visible auth state, so it cannot diverge from
   * either (imperative setRole sites could bind a role to a different
   * principal than `authState` displayed, or resurrect one after an auth
   * wipe). Unconfirmed deployment ⇒ null role ⇒ every gate that reads `role`
   * (canManageUsers, canManageConsole, the routes behind them) fails closed.
   *
   * ‼ `canViewAllCases` is NOT one of them. It reads `isAdmin` and `deployment`
   * directly, never `role`, and it fails OPEN on a null deployment — see its own
   * docstring for why (failing closed would bounce a cloud operator off their
   * bookmark during the config round trip, for a client check whose authority is
   * the backend). Do not generalise this sentence to it.
   */
  const role = useMemo<DashboardRole | null>(
    () =>
      authState && deployment ? deriveRole(deployment, authState.user.roles ?? []) : null,
    [authState, deployment]
  );

  const setAuthState = useCallback(async (state: AuthState | null) => {
    sessionGenRef.current++;
    if (state) {
      await authManager.saveAuthState(state);
      setAuthStateInternal(state);
    } else {
      await authManager.clearAuthState();
      setAuthStateInternal(null);
    }
    setSessionRenewalFailed(false);
  }, []);

  const clearAuthState = useCallback(async () => {
    sessionGenRef.current++;
    await authManager.clearAuthState();
    setAuthStateInternal(null);
    setSessionRenewalFailed(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        authState,
        loading,
        isAuthenticated: !!authState,
        // Operator flag (ADR-012 D9) — the cross-tenant `platform_admin` role,
        // NOT the org-scoped `admin`. Backs `canViewAllCases`, which gates the
        // All Cases view served by `GET /api/v1/admin/cases`.
        isAdmin: !!authState?.user?.roles?.includes('platform_admin'),
        deployment,
        configStatus,
        retryConfigDetection,
        sessionRenewalFailed,
        retrySessionLoad: runSessionLoad,
        role,
        loginUrl,
        supportsScreenHint,
        selfServiceSignupEnabled,
        setAuthState,
        clearAuthState,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
