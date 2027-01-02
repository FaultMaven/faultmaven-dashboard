import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthState } from '../../lib/auth/types';
import { AUTH_STATE_STORAGE_KEY as ROW } from '../../lib/auth/crossTab';
import { OTHER_AUTH_STATE as B, TEST_AUTH_STATE as A } from '../support/authFixtures';

/**
 * What the two per-account stores of a page hold once an account left it (faultmaven#3681):
 * the REAL hooks and AuthManager over `fetch`. Ada is in a team, and so is Grace, in another.
 */

vi.mock('../../config', () => ({ default: { apiUrl: 'https://api.example.com', inputLimits: {} } }));

const SCOPES = '/api/v1/auth/me/available-scopes';
const TEAMS = '/api/v1/teams';
const team = (name: string) => [{ team_id: name, name, enterprise_id: 'ent-1' }];
const adas: Record<string, unknown> = { [SCOPES]: { scopes: ['personal', 'team', 'global'] }, [TEAMS]: team("Ada's team") };
const graces: Record<string, unknown> = { [SCOPES]: { scopes: ['personal', 'team'] }, [TEAMS]: team("Grace's team") };
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

/** Answers a test holds back, by account and path; released with `answer`. */
let held: Record<string, Array<() => void>>;
let hold: string[];
/** Requests core fails, once they are released. */
let failing: string[];
let stopWatching: () => void;
const answer = (request: string) => act(async () => {
  for (const release of held[request].splice(0)) release();
  await new Promise((r) => setTimeout(r, 0));
});

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  held = {};
  hold = [];
  failing = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/auth/refresh')) return new Response(null, { status: 401 });
    const isGrace = new Headers(init?.headers).get('Authorization') === `Bearer ${B.access_token}`;
    const request = `${isGrace ? 'u2' : 'u1'} ${pathname}`;
    const body = (isGrace ? graces : adas)[pathname];
    if (hold.includes(request)) await new Promise<void>((resolve) => { (held[request] ??= []).push(resolve); });
    return failing.includes(request) ? new Response(null, { status: 500 }) : json(body);
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  stopWatching();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPage() {
  await import('../../lib/storage');
  const { authManager } = await import('../../lib/auth/AuthManager');
  const { useAvailableScopes } = await import('../../hooks/useAvailableScopes');
  const { useTeamSharing } = await import('../../hooks/useTeamSharing');
  stopWatching = authManager.watchCrossTabAuthChanges();
  await authManager.saveAuthState(A);
  const seen: string[] = [];
  const open = () => renderHook(() => {
    const scopes = useAvailableScopes();
    const sharing = useTeamSharing();
    seen.push(JSON.stringify([scopes.scopes, sharing.teams, [...sharing.teamsById]]));
    return { scopes, sharing };
  });
  return { authManager, open, seen };
}
type Page = Awaited<ReturnType<typeof openPage>>;
const teamsOf = ({ result }: ReturnType<Page['open']>) => [...result.current.sharing.teamsById.values()];

const LEAVINGS: [string, (page: Page) => Promise<unknown>][] = [
  ['a sign-out here', ({ authManager }) => authManager.clearAuthState()],
  ['a sign-out in another tab', async () => {
    localStorage.removeItem(ROW);
    window.dispatchEvent(new StorageEvent('storage', { key: ROW, newValue: null }));
  }],
  ['a refused renewal', ({ authManager }) => authManager.refreshTokens(A.access_token)],
  ["another account's sign-in", async () => {}],
];
/** The next account signs in, as both sign-in pages do it. */
const signIn = ({ authManager }: Page, as: AuthState) => act(async () => {
  await authManager.saveAuthState(as);
  (await import('../../hooks/useAvailableScopes')).invalidateAvailableScopes();
});

describe.each(LEAVINGS)('%s', (_name, leave) => {
  describe.each([['a view opened by the next account', true], ['a view that stays open', false]])('%s', (_view, left) => {
    it('shows nothing of what the page held, also until the next one’s teams are there', async () => {
      hold = [`u2 ${TEAMS}`];
      const page = await openPage();
      let view = page.open();
      await waitFor(() => expect(teamsOf(view)).toEqual(["Ada's team"]));
      if (left) view.unmount();
      await act(() => leave(page));
      page.seen.length = 0;
      await signIn(page, B);
      if (left) view = page.open();
      await waitFor(() => expect(held[`u2 ${TEAMS}`]?.length).toBeGreaterThan(0));
      await answer(`u2 ${TEAMS}`);
      await waitFor(() => expect(teamsOf(view)).toEqual(["Grace's team"]));
      expect(page.seen.join()).not.toMatch(/Ada|global/);
    });

    it.each([
      ['scopes', 'before the next one’s', SCOPES, ['u1', 'u2']],
      ['scopes', 'after the next one’s', SCOPES, ['u2', 'u1']],
      ['teams', 'before the next one’s', TEAMS, ['u1', 'u2']],
      ['teams', 'after the next one’s', TEAMS, ['u2', 'u1']],
    ])('takes no %s the former account asked for and that come %s', async (_what, _when, path, order) => {
      hold = [`u1 ${path}`, `u2 ${path}`];
      const page = await openPage();
      let view = page.open();
      await waitFor(() => expect(held[`u1 ${path}`]).toHaveLength(1));
      if (left) view.unmount();
      await act(() => leave(page));
      page.seen.length = 0;
      await signIn(page, B);
      if (left) view = page.open();
      await waitFor(() => expect(held[`u2 ${path}`]?.length).toBeGreaterThan(0));
      await answer(`${order[0]} ${path}`);
      expect(view.result.current.sharing.loading).toBe(order[0] === 'u1');
      await answer(`${order[1]} ${path}`);
      await waitFor(() => expect(teamsOf(view)).toEqual(["Grace's team"]));
      expect(view.result.current.sharing.loading).toBe(false);
      view.unmount();
      page.open(); // What was kept for the page.
      expect(page.seen.join()).not.toMatch(/Ada|global/);
      expect(page.seen.at(-1)).toContain("Grace's team");
    });

    it.each([['scopes', SCOPES], ['teams', TEAMS]])('takes no failure of the %s the former account asked for', async (_what, path) => {
      hold = [`u1 ${path}`, `u2 ${path}`];
      failing = [`u1 ${path}`];
      const page = await openPage();
      let view = page.open();
      await waitFor(() => expect(held[`u1 ${path}`]).toHaveLength(1));
      if (left) view.unmount();
      await act(() => leave(page));
      await signIn(page, B);
      if (left) view = page.open();
      await waitFor(() => expect(held[`u2 ${path}`]?.length).toBeGreaterThan(0));
      await answer(`u1 ${path}`);
      // Before the focus event: a load it starts clears the error.
      expect(view.result.current.sharing.error).toBeNull();
      const asked = held[`u2 ${SCOPES}`]?.length;
      act(() => { window.dispatchEvent(new Event('focus')); });
      await act(() => new Promise((r) => setTimeout(r, 0)));
      expect(held[`u2 ${SCOPES}`]?.length).toBe(asked); // One load of the scopes under way, and no second beside it.
      const { scopes, sharing } = view.result.current;
      expect([scopes.error, sharing.error, sharing.loading]).toEqual([null, null, true]);
    });
  });

  it('a view that stays open waits for no teams where the next account has none', async () => {
    hold = [`u1 ${TEAMS}`];
    vi.mocked(fetch).mockImplementation(((real) => async (input, init) =>
      new Headers(init?.headers).get('Authorization') === `Bearer ${B.access_token}` ? json({ scopes: ['personal'] }) : real(input, init)
    )(vi.mocked(fetch).getMockImplementation()!));
    const page = await openPage();
    const view = page.open();
    await waitFor(() => expect(held[`u1 ${TEAMS}`]).toHaveLength(1));
    await act(() => leave(page));
    await signIn(page, B);
    await waitFor(() => expect(view.result.current.scopes.loading).toBe(false));
    expect(view.result.current.sharing).toMatchObject({ enabled: false, teams: [], loading: false });
  });
});
