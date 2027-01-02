import { ReactNode, useEffect } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { authManager } from '../lib/auth/AuthManager';
import { SessionRenewalFailed } from './EligibilityUndetermined';

interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * ProtectedRoute Component
 *
 * Protects routes that require authentication. If the user is not authenticated,
 * saves the current URL (including query params) to sessionStorage and redirects
 * to the login page.
 *
 * This is critical for the OAuth flow:
 * 1. Extension opens /auth/authorize?client_id=...&code_challenge=...
 * 2. User not authenticated → ProtectedRoute saves full URL
 * 3. User redirected to /login
 * 4. LoginPage reads sessionStorage.oauth_redirect_after_login as the login is submitted
 * 5. User logs in successfully, and the saved URL is dropped
 * 6. User redirected back to /auth/authorize with all original params
 * 7. User sees OAuth consent page
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { isAuthenticated, loading, sessionRenewalFailed } = useAuth();
  const location = useLocation();

  // Save the intended destination (with query params) for post-login redirect.
  // Done in an effect rather than during render so it does not double-write
  // under StrictMode's double-invoked render.
  useEffect(() => {
    // Nor while a kept session awaits renewal: nothing is leaving.
    if (loading || isAuthenticated || sessionRenewalFailed) return;
    // NOT on a sign-out another tab initiated. This URL belongs to the account
    // that just went away, so recording it would deep-link whoever signs in
    // next straight into the previous person's case.
    if (authManager.isSigningOut()) return;
    const currentUrl = `${location.pathname}${location.search}`;
    try {
      sessionStorage.setItem('oauth_redirect_after_login', currentUrl);
    } catch {
      // Storage denied (private mode, blocked site data, quota). Losing the
      // return destination costs the user a click; letting the throw escape an
      // effect unwinds to the ErrorBoundary and shows an error screen to
      // someone whose session merely expired — the exact outcome #133 is about.
      // Every sibling write in this flow is guarded the same way.
    }
  }, [loading, isAuthenticated, sessionRenewalFailed, location.pathname, location.search]);

  // Auth state hydrates asynchronously (AuthContext). Render nothing until it
  // resolves so a valid session is not bounced to /login on a hard refresh —
  // matches AdminProtectedRoute / LLMConfigRoute / AllCasesRoute.
  if (loading) return null;

  if (sessionRenewalFailed) return <SessionRenewalFailed />;

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}
