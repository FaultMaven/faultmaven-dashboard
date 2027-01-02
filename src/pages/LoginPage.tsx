import React, { useEffect, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { devLogin, authManager, SIGNOUT_NOTICE_KEY } from '../lib/api';
import { resolvePostSignInLanding } from '../lib/auth/landing';
import { useAuth } from '../context/AuthContext';
import { invalidateAvailableScopes } from '../hooks/useAvailableScopes';
import { localNetworkAccessLikelyBlocked } from '../lib/auth/lnaDiagnosis';
import { buildHostedLoginUrl } from '../lib/auth/hostedLoginUrl';
import { COMMUNITY_SLACK_URL, MARKETING_SITE_URL, SELF_HOST_URL, TRANSCRIPT_URL } from '../lib/community';

const inputClass = 'w-full px-4 py-2 bg-fm-surface-alt border border-fm-border rounded-fm-input text-fm-text-primary placeholder:text-fm-text-tertiary focus:ring-2 focus:ring-fm-accent focus:border-transparent transition-colors';
const warningBannerClass = 'mb-4 text-sm text-fm-warning bg-fm-warning-bg border border-fm-warning-border p-3 rounded-fm-btn';
const primaryButtonClass = 'w-full px-4 py-3 bg-fm-accent text-white font-medium rounded-fm-btn hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed transition-colors';
const secondaryButtonClass = 'w-full px-4 py-3 bg-fm-surface-alt text-fm-text-primary font-medium border border-fm-border rounded-fm-btn hover:bg-fm-surface disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

/** The FaultMaven logo, linking to the marketing site. */
function LogoLink() {
  return (
    <a
      href={MARKETING_SITE_URL}
      className="inline-block mb-6 rounded-fm-btn focus:outline-none focus-visible:ring-2 focus-visible:ring-fm-accent hover:opacity-80 transition-opacity"
    >
      <img src="/icon/design-transparent.svg" alt="FaultMaven — Always on call" className="h-12 mx-auto" />
    </a>
  );
}

/**
 * Rendered when deployment detection settled 'unreachable'. Owns the Chrome
 * Local Network Access diagnosis: mounting only inside this state means the
 * component's lifecycle scopes the answer to the current unreachable episode —
 * no staleness to reason about. The card stays mounted across Retry clicks
 * (retry is a single attempt that never flips configStatus back to pending),
 * so the guidance and the sign-out notice don't flicker away mid-retry.
 */
function UnreachableCard({
  signOutNotice,
  onRetry,
}: {
  signOutNotice: React.ReactNode;
  onRetry: () => Promise<void>;
}) {
  const [lnaBlocked, setLnaBlocked] = useState(false);
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void localNetworkAccessLikelyBlocked().then((blocked) => {
      if (!cancelled) setLnaBlocked(blocked);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRetry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-fm-canvas">
      <div className="bg-fm-surface border border-fm-border rounded-fm-card shadow-fm-card p-8 w-full max-w-md">
        <div className="text-center mb-6 mt-2">
          <LogoLink />
          <h2 className="text-xl font-semibold text-fm-text-primary mb-2">
            Can&apos;t reach the FaultMaven API
          </h2>
          <p className="text-sm text-fm-text-secondary">
            The dashboard could not contact its API server to determine how to
            sign you in. Check that the API is running and reachable from this
            browser, then try again.
          </p>
        </div>

        {signOutNotice}

        {lnaBlocked && (
          <div role="status" className={warningBannerClass}>
            Your browser may be blocking this site&apos;s access to the local
            network, which blocks the API when it resolves to a private
            address. In Chrome, open this site&apos;s settings, set
            &ldquo;Local network access&rdquo; to Allow, and retry.
          </div>
        )}

        <button type="button" onClick={handleRetry} disabled={retrying} className={primaryButtonClass}>
          {retrying ? 'Checking…' : 'Retry'}
        </button>
      </div>
    </div>
  );
}

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const {
    deployment,
    configStatus,
    retryConfigDetection,
    loginUrl,
    supportsScreenHint,
    selfServiceSignupEnabled,
    setAuthState,
  } = useAuth();

  // Both, not either. The hint is mechanics (does the URL forward it) and
  // self-service sign-up is policy (can a new person finish). With the hint
  // alone the button reaches the sign-up screen and the callback then refuses
  // the account — a dead end further down than the one the gate was added to
  // close.
  const canOfferSignUp = supportsScreenHint && selfServiceSignupEnabled;

  // The sign-out that sent the user here could not confirm that the account's
  // other sessions ended (logoutAuth). The menu that asked is long gone by now,
  // so this screen is where the user finds out. Read at mount and consumed
  // immediately after, so it reports that sign-out and not a later, clean one.
  const [signOutUnconfirmed] = useState(() => {
    try {
      return sessionStorage.getItem(SIGNOUT_NOTICE_KEY) !== null;
    } catch {
      // Storage denied (private mode): nothing was recorded, nothing to show.
      return false;
    }
  });

  const isExtensionLogin = new URLSearchParams(location.search).get('source') === 'extension';

  // Consumed in an effect, not in the initializer above: the initializer runs
  // during render (twice under StrictMode) and must stay free of side effects.
  useEffect(() => {
    try {
      sessionStorage.removeItem(SIGNOUT_NOTICE_KEY);
    } catch {
      /* Nothing was recorded, so there is nothing to consume. */
    }
  }, []);

  const signOutNotice = signOutUnconfirmed ? (
    <div
      role="status"
      className={warningBannerClass}
    >
      Signed out on this device. We could not confirm that your other sessions
      ended — if you are signed in to the FaultMaven Copilot or another browser,
      sign out there too.
    </div>
  ) : null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!username || username.trim().length < 3) {
      setError('Username must be at least 3 characters');
      return;
    }

    setLoading(true);
    try {
      // Read before the sign-in, and dropped once it stands: a page of the former account
      // that is mounted as it lands saves its own address meanwhile, which is nobody's
      // destination. A sign-in that fails keeps it for the next try.
      const destination = sessionStorage.getItem('oauth_redirect_after_login');
      const authState = await devLogin(username.trim());

      window.postMessage({
        type: 'FM_AUTH_SUCCESS',
        payload: authState
      }, window.location.origin);

      // Only the copilot extension bridge needs the `fm_auth_state` localStorage
      // mirror; creating it here arms AuthManager's rotation-sync. A plain
      // dashboard login must NOT create it (keeps full tokens, incl. the refresh
      // token, out of plain localStorage for ordinary sessions).
      if (isExtensionLogin) {
        authManager.writeBridgeAuthState(authState);
      }

      // Evict any previous identity's cached KB scopes before the new session
      // renders (cross-user residue guard).
      invalidateAvailableScopes();
      await setAuthState(authState);

      sessionStorage.removeItem('oauth_redirect_after_login');
      if (destination) {
        navigate(destination);
        return;
      }

      if (isExtensionLogin) {
        setLoading(false);
        // Back to the address it was submitted from, which shows the success card: after
        // Forward before the answer, another page is open.
        navigate(location, { replace: true });
        return;
      }

      navigate(await resolvePostSignInLanding());
    } catch (err: unknown) {
      let errorMessage = 'Login failed. Please check your connection to the backend.';

      if (err instanceof Error) {
        errorMessage = err.message;
      }

      if (err instanceof TypeError && err.message.includes('fetch')) {
        errorMessage = 'Could not reach API. Is the backend running on port 8090?';
      }

      setError(errorMessage);
      setLoading(false);
    }
  };

  /**
   * Hand off to the hosted login, optionally naming the screen to open on.
   *
   * Sign-in passes no hint, so a returning user's request stays byte-identical
   * to what it was before `screen_hint` existed. Sign-up asks for the sign-up
   * screen explicitly (core contract 6.1.0) — the hosted login opens on
   * sign-in otherwise, which is why this page used to have only one button and
   * a sentence claiming it did both.
   */
  const handleCloudSignIn = (screenHint?: 'sign-up') => {
    setError(null);
    if (!loginUrl) {
      // The IdP authorize URL comes from the deployment's auth config; if the
      // backend hasn't advertised one yet, fail honestly rather than silently.
      setError('Single sign-on is not configured for this deployment yet.');
      return;
    }
    // Deployment-config-driven redirect (OIDC IdP): hands off to the advertised
    // hosted-login URL; the backend redirects back to /auth/sso/callback
    // (SSOCallbackPage) with a completion code. Forward the ProtectedRoute-saved
    // destination as return_to so the backend echoes it through the IdP round
    // trip (belt to sessionStorage's braces — survives a cleared tab state).
    const saved = sessionStorage.getItem('oauth_redirect_after_login');
    const returnTo = saved && saved.startsWith('/') && !saved.startsWith('//') ? saved : null;
    window.location.assign(buildHostedLoginUrl(loginUrl, { returnTo, screenHint }));
  };

  // Deployment could not be confirmed: fail CLOSED with a retriable error.
  // Rendering either login variant here would be a guess — and the standalone
  // guess is how cloud users ended up on a "LOCAL MODE ACTIVE" dev-login they
  // could never sign in through (Chrome's Local Network Access blocking the
  // config fetch on networks where the API resolves to a private address).
  if (configStatus === 'unreachable') {
    return <UnreachableCard signOutNotice={signOutNotice} onRetry={retryConfigDetection} />;
  }

  // Wait for deployment detection before rendering a login variant, so a cloud
  // user never briefly sees the standalone username form (and vice versa).
  if (deployment === null) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-fm-canvas">
        <div className="text-fm-text-secondary">Loading...</div>
      </div>
    );
  }

  // Cloud (OIDC) deployment: no password, no dev-login — redirect to the IdP.
  if (deployment === 'cloud') {
    return (
      <div className="flex items-center justify-center min-h-screen bg-fm-canvas">
        <div className="bg-fm-surface border border-fm-border rounded-fm-card shadow-fm-card p-8 w-full max-w-md">
          <div className="text-center mb-8 mt-6">
            <LogoLink />
            <p className="text-fm-text-secondary">
              Review your cases, search the Knowledge Base, and start a new investigation.
            </p>
          </div>

          {signOutNotice}

          {error && (
            <div className="mb-4 text-sm text-fm-critical bg-fm-critical-bg border border-fm-critical-border p-3 rounded-fm-btn">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={() => handleCloudSignIn()}
            className={primaryButtonClass}
          >
            Sign In
          </button>

          {/* A real control, not a sentence — but only where it WORKS.
              This page used to say "the same button creates your account",
              because the hosted login opens on its sign-in screen and there
              was no way to ask for the other one. `screen_hint` removed that
              excuse, and then the button shipped against an API that did not
              yet understand it: an unknown query parameter is accepted,
              dropped, and the sign-in screen served, so both buttons produced
              the same URL and did the same thing. Gate on the ADVERTISED
              capability (core 6.2.0, `oauth.supports_screen_hint`), never on
              a version — a silently ignored parameter is indistinguishable
              from one that worked. ADR-019: the Dashboard degrades, never
              requires. */}
          {canOfferSignUp && (
            <button
              type="button"
              onClick={() => handleCloudSignIn('sign-up')}
              className={`${secondaryButtonClass} mt-3`}
            >
              Create an account
            </button>
          )}

          <p className="mt-3 text-center text-sm text-fm-text-secondary">
            {canOfferSignUp
              ? null
              : // NOT "signing in creates your account": it does not. AuthKit's
                // sign-in screen is a credentials form with a sign-up link on
                // it, and claiming otherwise is the same false sentence #161
                // removed — a dead button traded for an untrue claim. Say what
                // the next screen actually requires.
                'New here? Choose “Sign up” on the next screen. '}
            {/* What a new account is. This screen owns that, because the
                hosted sign-up screen after it is configured in the IdP, not
                here. No trial, no paywall date, and the limit named rather
                than discovered mid-case. */}
            FaultMaven Cloud is FaultMaven run for you, on the same engine as the
            self-hosted version. It is free while it is in beta, with a daily
            limit on investigation turns.
          </p>

          {/* The engine is fair source and self-hostable. Plan terms are
              compared on the marketing site's pricing page, not here. */}
          <p className="mt-3 text-center text-sm text-fm-text-secondary">
            The engine is fair source, and you can also{' '}
            <a
              href={SELF_HOST_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-fm-accent hover:underline"
            >
              run it yourself
            </a>.
          </p>

          <div className="mt-8 pt-6 border-t border-fm-border">
            <p className="text-sm font-medium text-fm-text-primary mb-3">
              Not ready to sign up?
            </p>
            <ul className="space-y-2 text-sm text-fm-text-secondary">
              <li>
                <a
                  href={COMMUNITY_SLACK_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-fm-accent hover:underline"
                >
                  Try FaultMaven in our Community Slack
                </a>{' '}
                — no account needed.
              </li>
              <li>
                <a
                  href={TRANSCRIPT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-fm-accent hover:underline"
                >
                  Read a real investigation
                </a>{' '}
                — start to finish, unedited.
              </li>
            </ul>
          </div>
        </div>
      </div>
    );
  }

  // Standalone (self-hosted): passwordless, single-user dev-login.
  if (isExtensionLogin && authManager.hasBridgeAuthState() && !loading && !error) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-fm-canvas">
        <div className="bg-fm-surface border border-fm-border rounded-fm-card shadow-fm-card p-8 w-full max-w-md text-center">
          <div className="w-16 h-16 bg-fm-success-bg text-fm-success rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h2 className="text-2xl font-bold text-fm-text-primary mb-2">Sign in Successful!</h2>
          <p className="text-fm-text-secondary mb-6">
            You have successfully authenticated with FaultMaven. You can now close this tab and return to the browser extension.
          </p>
          <button
            onClick={() => window.close()}
            className="px-6 py-2 bg-fm-elevated text-fm-text-secondary font-medium rounded-fm-btn hover:bg-fm-surface-alt transition-colors"
          >
            Close Tab
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center min-h-screen bg-fm-canvas">
      <div className="bg-fm-surface border border-fm-border rounded-fm-card shadow-fm-card p-8 w-full max-w-md relative">
        {/* Local Mode Badge — only for a confirmed standalone backend, never cloud */}
        <div className="absolute top-4 right-4">
          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-fm-warning-bg text-fm-warning text-xs font-semibold rounded-full border border-fm-warning-border">
            <span className="w-2 h-2 bg-fm-warning rounded-full animate-pulse-dot"></span>
            LOCAL MODE ACTIVE
          </div>
          <div className="text-fm-xs text-fm-text-tertiary text-right mt-1 font-medium">
            Authentication Bypassed
          </div>
        </div>

        {/* Logo and Header */}
        <div className="text-center mb-8 mt-6">
          <LogoLink />
          <p className="text-fm-text-secondary">
            Authenticate to search the Knowledge Base, review your cases, and start a new one with the Copilot.
          </p>
        </div>

        {signOutNotice}

        {/* Login Form */}
        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label htmlFor="username" className="block text-sm font-medium text-fm-text-secondary mb-2">
              Username
            </label>
            <input
              type="text"
              id="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={inputClass}
              placeholder="Enter your username"
              disabled={loading}
              autoFocus
            />
          </div>

          {error && (
            <div className="text-sm text-fm-critical bg-fm-critical-bg border border-fm-critical-border p-3 rounded-fm-btn">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className={primaryButtonClass}
          >
            {loading ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
