import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { AuthState } from '../../lib/auth/types';
import { AUTH_STATE_STORAGE_KEY as ROW } from '../../lib/auth/crossTab';
import { OTHER_AUTH_STATE as B, TEST_AUTH_STATE as A, TEST_PROFILE } from '../support/authFixtures';

/**
 * A page that loaded the panel is told of every sign-out, and the stored data is one
 * account's (faultmaven#3681): the REAL package, AuthManager and storage adapter, over
 * `fetch`. A tab is a module graph of its own on the one `localStorage`, with the Web
 * Locks of one browser; `storage` events are dispatched where a test lets one arrive.
 */

vi.mock('../../config', () => ({ default: { apiUrl: 'https://api.faultmaven.ai', inputLimits: {} } }));
const { profile } = vi.hoisted(() => ({ profile: vi.fn() }));
vi.mock('../../lib/auth/functions', () => ({ getAccountProfile: profile }));

// Each tab loads the whole package, and the saves are waited for: seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const PACKAGE = '@faultmaven/copilot-ui';
const ALICES = 'Disk pressure, of Alice';
const BOBS = 'Certificate expired, of Bob';
/** Past the panel's delayed save, which waits a second. */
const pastTheSave = () => act(() => new Promise((r) => setTimeout(r, 1200)));
const settle = () => act(async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); });
const panelKeys = () => Object.keys(localStorage).filter((k) => k.startsWith('fm.copilot.'));
const stored = (key: string) => JSON.parse(localStorage.getItem(`fm.copilot.${key}`) ?? 'null') as unknown;
const everywhere = () => JSON.stringify({ ...localStorage }) + document.body.textContent;
const profileOf = ({ user }: AuthState) => ({ ...TEST_PROFILE, user_id: user.user_id, username: user.username });

let mints: string[];
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

async function openTab() {
  vi.resetModules();
  await import('../../lib/storage');
  const { authManager } = await import('../../lib/auth/AuthManager');
  const { default: Mount } = await import('../../copilot/CopilotPanelMount');
  const signIn = async (as: AuthState) => {
    await authManager.saveAuthState(as);
    profile.mockResolvedValue(profileOf(as));
  };
  const openPanel = async (arrives = true) => {
    const view = render(<MemoryRouter><Mount initialCase={{ kind: 'new' }} /></MemoryRouter>);
    if (arrives) await act(() => import(PACKAGE));
    await settle();
    return view;
  };
  /** What the page holds in memory. Asked for late: it is the package's own module. */
  const memory = async () => (await import('@faultmaven/copilot-ui/lib/state/store')).useAppStore;
  const keep = async (title: string) => (await memory()).setState({ conversationTitles: { 'case-a': title } });
  return { authManager, signIn, openPanel, memory, keep };
}
/** Alice's panel was open and closed again, with a change that waits for its save. */
async function leftByAlice() {
  const tab = await openTab();
  await tab.signIn(A);
  (await tab.openPanel()).unmount();
  await tab.keep(ALICES);
  expect(stored('faultmaven_data_owner_id')).toBe('u1');
  return tab;
}
/** The package itself, but for when it arrives and who asks it. */
function gatePackage() {
  const seen = { loads: 0, arrive: () => {}, told: vi.fn<(userId: string) => void>() };
  const gate = new Promise<void>((resolve) => { seen.arrive = resolve; });
  vi.doMock(PACKAGE, async (importOriginal) => {
    seen.loads++;
    await gate;
    const real = await importOriginal<typeof import('@faultmaven/copilot-ui')>();
    return { ...real, accountSignedOut: seen.told.mockImplementation(real.accountSignedOut) };
  });
  return seen;
}
const hear = (row: AuthState | null) =>
  act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: ROW, newValue: row && JSON.stringify(row) })); });

beforeEach(() => {
  localStorage.clear();
  mints = [];
  const turns = new Map<string, Promise<unknown>>();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: {
    request: (name: string, options: unknown, work = options as () => Promise<unknown>) => {
      const turn = (turns.get(name) ?? Promise.resolve()).then(work);
      turns.set(name, turn.catch(() => {}));
      return turn;
    },
  } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith('/capabilities')) return json({ features: {} });
    if (pathname !== '/api/v1/sessions') return json({ cases: [], total_count: 0 });
    const headers = new Headers(init?.headers);
    const user = headers.get('Authorization') === `Bearer ${B.access_token}` ? 'u2' : 'u1';
    mints.push(JSON.stringify([[...headers], init?.body]));
    return json({ session_id: `s-${user}`, user_id: user, client_id: (JSON.parse(init?.body as string) as { client_id: string }).client_id });
  }));
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  Element.prototype.scrollIntoView ??= () => {};
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  vi.doUnmock(PACKAGE);
  Reflect.deleteProperty(navigator, 'locks');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a sign-out on a page whose panel was left', () => {
  it.each([['after', false], ['before', true]])(
    'the page is told %s the keys are removed: nothing is stored or held, then or later', async (_order, first) => {
      const tab = await leftByAlice();
      if (first) (await import(PACKAGE)).accountSignedOut('u1');
      await tab.authManager.clearAuthState();
      await settle();
      expect(panelKeys()).toEqual([]);
      expect((await tab.memory()).getState()).toMatchObject({ currentUser: null, conversationTitles: {}, sessionId: null });
      await pastTheSave();
      expect(panelKeys()).toEqual([]);
    });

  it('the next account on the page keeps its data, and its first session request carries no id of the former', async () => {
    const tab = await leftByAlice();
    const alices = stored('faultmaven_client_id') as string;
    expect(mints.join()).toContain(alices);
    mints = [];
    await tab.authManager.clearAuthState();
    await tab.signIn(B);
    await tab.openPanel();
    await tab.keep(BOBS);
    await pastTheSave();

    expect(mints).toHaveLength(1);
    expect(mints[0]).not.toContain('s-u1');
    expect(mints[0]).not.toContain(alices);
    expect(stored('conversationTitles')).toEqual({ 'case-a': BOBS });
    expect(stored('sessionId')).toBe('s-u2');
    expect(everywhere()).not.toContain(ALICES);
  });
});

describe('a sign-out with the panel mounted', () => {
  it('is heard twice and does no harm: the same account opens its panel again', async () => {
    const seen = gatePackage();
    seen.arrive();
    const tab = await openTab();
    await tab.signIn(A);
    const view = await tab.openPanel();
    await tab.keep(ALICES);
    await act(() => tab.authManager.clearAuthState());
    view.unmount();
    await settle();
    expect(seen.told.mock.calls).toEqual([['u1']]);
    expect(panelKeys()).toEqual([]);

    await tab.signIn(A);
    const { container } = await tab.openPanel();
    expect(container.querySelector('textarea')).not.toBeNull();
    await tab.keep('Kept');
    await pastTheSave();
    expect(stored('conversationTitles')).toEqual({ 'case-a': 'Kept' });
  });
});

describe('a sign-out while the package loads', () => {
  it('is told as soon as it arrives, and nothing of the former account is set up', async () => {
    const seen = gatePackage();
    const tab = await openTab();
    await tab.signIn(A);
    const view = await tab.openPanel(false);
    await tab.authManager.clearAuthState();
    view.unmount();
    expect(seen.told).not.toHaveBeenCalled();
    seen.arrive();
    await import(PACKAGE);
    await settle();
    expect(seen.told.mock.calls).toEqual([['u1']]);
    await pastTheSave();
    expect(panelKeys()).toEqual([]);
    expect(mints).toEqual([]);
  });

  it("the former account's profile, answered late, does not take the next one's requests", async () => {
    const tab = await openTab();
    await tab.signIn(A);
    let answer = (_: unknown) => {};
    profile.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const view = await tab.openPanel();
    await tab.authManager.clearAuthState();
    view.unmount();
    await tab.signIn(B);
    await tab.openPanel();
    answer(profileOf(A));
    await settle();
    await expect((await import(PACKAGE)).getApiTransport().accessToken()).resolves.toBe(B.access_token);
  });
});

it('a page that never opened a panel does not load the package at the sign-out', async () => {
  const seen = gatePackage();
  seen.arrive();
  const tab = await openTab();
  await tab.signIn(A);
  await tab.authManager.clearAuthState();
  await settle();
  expect(seen.loads).toBe(0);

  await tab.signIn(A);
  await tab.openPanel();
  expect(seen.loads).toBeGreaterThan(0);
});

it('a page tells once for each sign-out, the package as it was last loaded: a load before can have failed', async () => {
  const tab = await openTab();
  const { tellOfSignOuts } = await import('../../copilot/pageSingletons');
  const failed = Promise.reject(new Error('chunk not found'));
  failed.catch(() => {});
  const accountSignedOut = vi.fn();
  tellOfSignOuts(failed);
  tellOfSignOuts(Promise.resolve({ accountSignedOut }));
  await tab.signIn(A);
  await tab.authManager.clearAuthState();
  await settle();
  expect(accountSignedOut.mock.calls).toEqual([['u1']]);
});

describe('two tabs', () => {
  it('another account worked in the second, then the first signs in again: it opens over none of it', async () => {
    const first = await leftByAlice();
    first.authManager.watchCrossTabAuthChanges();
    const second = await openTab();
    await second.signIn(B);
    await hear(B);
    await settle();
    await second.openPanel();
    await second.keep(BOBS);
    await pastTheSave();
    expect(stored('conversationTitles')).toEqual({ 'case-a': BOBS });
    const bobs = stored('faultmaven_client_id') as string;
    expect(everywhere()).not.toContain(ALICES);

    await second.keep(`${BOBS}, renamed`); // Waits for its save as Alice comes back.
    mints = [];
    await first.signIn(A);
    await first.openPanel();
    await pastTheSave();
    expect(everywhere()).not.toContain(BOBS);
    expect(stored('faultmaven_data_owner_id')).toBe('u1');
    expect(mints).toHaveLength(1);
    expect(mints[0]).not.toContain('s-u2');
    expect(mints[0]).not.toContain(bobs);
  });

  it('a session that ended without a sign-out: the next account opens over none of its data', async () => {
    const first = await leftByAlice();
    await pastTheSave();
    expect(stored('conversationTitles')).toEqual({ 'case-a': ALICES });
    const alices = stored('faultmaven_client_id') as string;
    mints = [];

    const second = await openTab();
    await second.signIn(B);
    await second.openPanel();
    expect(everywhere()).not.toContain(ALICES);
    expect((await second.memory()).getState().conversationTitles).toEqual({});
    expect(mints).toHaveLength(1);
    expect(mints[0]).not.toContain('s-u1');
    expect(mints[0]).not.toContain(alices);

    // The first tab hears it only now, and leaves the store to its new owner.
    first.authManager.watchCrossTabAuthChanges();
    await hear(B);
    await settle();
    expect(stored('sessionId')).toBe('s-u2');
  });

  it('a sign-out in the other tab is told here too', async () => {
    const first = await leftByAlice();
    const memory = await first.memory();
    first.authManager.watchCrossTabAuthChanges();
    const second = await openTab();
    await second.signIn(A);
    await second.authManager.clearAuthState();
    await hear(null);
    await pastTheSave();
    expect(memory.getState()).toMatchObject({ currentUser: null, conversationTitles: {} });
    expect(panelKeys()).toEqual([]);
  });
});

describe('a full localStorage that refuses a write, of which the package is not told', () => {
  const OWNER = 'fm.copilot.faultmaven_data_owner_id';
  it.each<[string, (key: string, value: string) => boolean]>([
    ['every write of the owner', (key) => key === OWNER],
    ['the new owner alone', (key, value) => key === OWNER && value === '"u2"'],
    ['the index of the keys', (key) => key === 'fm.copilot.faultmaven_owned_keys'],
    ['one key of several', (key) => key === 'fm.copilot.sessionUserId'],
  ])("%s: neither account gets the other's data", async (_what, refuses) => {
    const first = await leftByAlice(); // Her change is saved while Bob's panel is open.
    const second = await openTab();
    await second.signIn(B);
    const real = localStorage;
    const setItem = (key: string, value: string) => {
      if (refuses(key, value)) throw new DOMException('full', 'QuotaExceededError');
      real.setItem(key, value);
    };
    vi.stubGlobal('localStorage', new Proxy(real, { get: (target, prop) => {
      const value = prop === 'setItem' ? setItem : (Reflect.get(target, prop) as unknown);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    } }));
    const view = await second.openPanel();
    await second.keep(BOBS);
    await pastTheSave();
    expect((await second.memory()).getState().conversationTitles).toEqual({ 'case-a': BOBS });
    expect(document.body.textContent).not.toContain(ALICES);
    // Kept as his or not at all: never under her name, nor under nobody's.
    expect(everywhere().includes(BOBS)).toBe(stored('faultmaven_data_owner_id') === 'u2');
    view.unmount();

    vi.stubGlobal('localStorage', real);
    await first.signIn(A);
    await first.openPanel();
    expect(everywhere()).not.toContain(BOBS);
    expect(stored('faultmaven_data_owner_id')).toBe('u1');
  });
});
