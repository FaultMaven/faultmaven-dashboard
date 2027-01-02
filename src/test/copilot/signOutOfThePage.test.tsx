import { Fragment, StrictMode } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { AuthState } from '../../lib/auth/types';
import { AUTH_STATE_STORAGE_KEY as ROW } from '../../lib/auth/crossTab';
import { OTHER_AUTH_STATE as B, TEST_AUTH_STATE as A, TEST_PROFILE } from '../support/authFixtures';
import { putCaseList, putDataOwner, putOpenCase, putPanelState, savedTitles } from '../support/panelState';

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
const CASE = { case_id: 'case-new', enterprise_id: 'ent-1', title: 'Case-270102-1', state: 'inquiry', created_at: '2027-01-02T00:00:00Z', updated_at: '2027-01-02T00:00:00Z' };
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
/** Everything else sent to core: method, path and the account of its bearer. */
let sent: string[];
/** Core's answer to the one request a test holds back or decides. */
let answers: Record<string, () => Response | Promise<Response>>;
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
  const openPanel = async (arrives = true, Mode: typeof StrictMode | typeof Fragment = Fragment, caseId?: string) => {
    const view = render(<Mode><MemoryRouter><Mount initialCase={caseId ? { kind: 'existing', caseId } : { kind: 'new' }} /></MemoryRouter></Mode>);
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
const ask = ({ container }: { container: HTMLElement }) =>
  userEvent.type(container.querySelector('textarea') as HTMLTextAreaElement, 'why is checkout slow{Enter}');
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
/** From here on `localStorage` takes no write that `refuses` names. Returns the real one, to put back. */
function refuse(refuses: (key: string, value: string) => boolean) {
  const real = localStorage;
  const setItem = (key: string, value: string) => {
    if (refuses(key, value)) throw new DOMException('full', 'QuotaExceededError');
    real.setItem(key, value);
  };
  vi.stubGlobal('localStorage', new Proxy(real, { get: (target, prop) => {
    const value = prop === 'setItem' ? setItem : (Reflect.get(target, prop) as unknown);
    return typeof value === 'function' ? (value.bind(target) as unknown) : value;
  } }));
  return real;
}
const hear = (row: AuthState | null) =>
  act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: ROW, newValue: row && JSON.stringify(row) })); });

beforeEach(() => {
  localStorage.clear();
  mints = [];
  sent = [];
  answers = { 'POST /api/v1/cases': () => json(CASE) };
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
    const headers = new Headers(init?.headers);
    const user = headers.get('Authorization') === `Bearer ${B.access_token}` ? 'u2' : 'u1';
    if (pathname !== '/api/v1/sessions') {
      const request = `${init?.method ?? 'GET'} ${pathname}`;
      sent.push(`${user} ${request}`);
      return answers[request]?.() ?? json({ cases: [], total_count: 0 });
    }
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
    expect(savedTitles()).toEqual({ owner: 'u2', titles: { 'case-a': BOBS } });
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
    expect(savedTitles()).toEqual({ owner: 'u1', titles: { 'case-a': 'Kept' } });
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

describe('another account signs in on the same page, with no sign-out before it', () => {
  it('the former account is told to have left, and nothing of it is stored or held', async () => {
    const seen = gatePackage();
    seen.arrive();
    const tab = await leftByAlice();
    await pastTheSave();
    expect(savedTitles()).toEqual({ owner: 'u1', titles: { 'case-a': ALICES } });
    await tab.keep(`${ALICES}, renamed`); // Waits for its save as Bob signs in.
    const keysAsHisRowCame: string[][] = [];
    const set = window.browser!.storage.local.set;
    vi.spyOn(window.browser!.storage.local, 'set').mockImplementation((items) => {
      keysAsHisRowCame.push(panelKeys());
      return set(items);
    });
    await tab.signIn(B);
    await tab.signIn(B); // As the login page does: once itself, once through AuthContext.
    expect(keysAsHisRowCame).toEqual([[], []]);
    await settle();
    expect(seen.told.mock.calls).toEqual([['u1']]);
    expect((await tab.memory()).getState()).toMatchObject({ currentUser: null, conversationTitles: {}, sessionId: null });
    await pastTheSave();
    expect(panelKeys()).toEqual([]);

    await tab.openPanel();
    await tab.keep(BOBS);
    await pastTheSave();
    expect(savedTitles()).toEqual({ owner: 'u2', titles: { 'case-a': BOBS } });
    expect(stored('faultmaven_data_owner_id')).toBe('u2');
    expect(everywhere()).not.toContain(ALICES);
  });

  it('the same account signing in again, and a renewal, tell nothing and lose nothing', async () => {
    const seen = gatePackage();
    seen.arrive();
    const tab = await leftByAlice();
    await pastTheSave();
    const before = panelKeys();
    await tab.signIn(A);
    vi.mocked(fetch).mockResolvedValueOnce(json({ access_token: 'tok-renewed', refresh_token: 'r-renewed', expires_in: 900 }));
    await expect(tab.authManager.refreshTokens(A.access_token)).resolves.toBe('tok-renewed');
    await settle();
    expect(seen.told).not.toHaveBeenCalled();
    expect((await tab.memory()).getState()).toMatchObject({ currentUser: { id: 'u1' }, conversationTitles: { 'case-a': ALICES } });
    await pastTheSave();
    expect(panelKeys()).toEqual(before);
    expect(savedTitles()).toEqual({ owner: 'u1', titles: { 'case-a': ALICES } });
  });

  it('whom another tab signed in meanwhile keeps the data stored here since', async () => {
    const first = await leftByAlice();
    const memory = await first.memory();
    const second = await openTab();
    await second.signIn(B);
    await second.openPanel();
    await second.keep(BOBS);
    await pastTheSave();
    await first.signIn(B); // Before the first tab heard of it.
    await settle();
    expect(memory.getState()).toMatchObject({ currentUser: null, conversationTitles: {} });
    expect(savedTitles()).toEqual({ owner: 'u2', titles: { 'case-a': BOBS } });
  });

  it('a tab that is signed out removes what the account of another tab stored, as it replaces it', async () => {
    const first = await openTab();
    await first.signIn(A);
    await first.authManager.clearAuthState();
    const second = await openTab();
    await second.signIn(B);
    (await second.openPanel()).unmount();
    await second.keep(BOBS);
    await pastTheSave();
    expect(savedTitles()).toEqual({ owner: 'u2', titles: { 'case-a': BOBS } });
    await first.signIn(A);
    expect(panelKeys()).toEqual([]);
  });
});

describe('a panel that is left', () => {
  it.each([['', Fragment], [' under StrictMode', StrictMode]])(
    'while the package loads, takes nothing from the next one, which sends its question%s', async (_mode, Mode) => {
      const seen = gatePackage();
      const tab = await openTab();
      await tab.signIn(A);
      (await tab.openPanel(false, Mode)).unmount();
      const view = await tab.openPanel(false, Mode);
      seen.arrive();
      await act(() => import(PACKAGE));
      await settle();
      await ask(view);
      await waitFor(() => expect(sent).toContain('u1 POST /api/v1/cases/case-new/turns'));
    });

  it('while the case of its question is being created, still sends the question', async () => {
    const tab = await openTab();
    await tab.signIn(A);
    let created = () => {};
    answers['POST /api/v1/cases'] = () => new Promise((resolve) => { created = () => resolve(json(CASE)); });
    const view = await tab.openPanel();
    await ask(view);
    await waitFor(() => expect(sent).toContain('u1 POST /api/v1/cases'));
    view.unmount();
    await settle();
    created();
    await waitFor(() => expect(sent).toContain('u1 POST /api/v1/cases/case-new/turns'));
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
    expect(savedTitles()).toEqual({ owner: 'u2', titles: { 'case-a': BOBS } });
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
    expect(savedTitles()).toEqual({ owner: 'u1', titles: { 'case-a': ALICES } });
    const alices = stored('faultmaven_client_id') as string;
    mints = [];

    localStorage.removeItem(ROW); // No account's row for the next sign-in to replace.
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
    localStorage.removeItem(ROW); // So his sign-in finds no row to remove her data for.
    const second = await openTab();
    await second.signIn(B);
    const real = refuse(refuses);
    const view = await second.openPanel();
    await second.keep(BOBS);
    await pastTheSave();
    expect((await second.memory()).getState().conversationTitles).toEqual({ 'case-a': BOBS });
    expect(document.body.textContent).not.toContain(ALICES);
    // Kept as his or not at all: never under her name, nor under nobody's.
    expect(everywhere().includes(BOBS)).toBe(stored('faultmaven_data_owner_id') === 'u2');
    view.unmount();

    vi.stubGlobal('localStorage', real);
    localStorage.removeItem(ROW);
    await first.signIn(A);
    await first.openPanel();
    expect(everywhere()).not.toContain(BOBS);
    expect(stored('faultmaven_data_owner_id')).toBe('u1');
  });

  it('every write, from the first one on: the panel opens all the same, and sends its question', async () => {
    const tab = await openTab();
    await tab.signIn(A);
    refuse((key) => key.startsWith('fm.copilot.'));
    const view = await tab.openPanel();
    expect(view.container.querySelector('textarea')).not.toBeNull();
    await ask(view);
    await waitFor(() => expect(sent).toContain('u1 POST /api/v1/cases/case-new/turns'));
    expect(panelKeys()).toEqual([]);
  });
});

describe("a late save of another browser process, under a store that says it is Bob's", () => {
  // The storage of one process reaches another out of order: a save of Alice's that passed
  // the owner check before Bob's claim lands behind it. Both can read the case `team`.
  const row = (id: string, question: string) =>
    ({ id, question, timestamp: '2027-01-02T00:00:00Z', turn_number: 1, position: 0, optimistic: false });
  const stateOf = (words: string, pin: string) => ({
    conversations: { team: [row('m1', words)], [pin]: [row('m2', words)] },
    conversationTitles: { [pin]: words },
    pinnedCases: [pin],
  });
  /** Bob's page, over her open case and case list, and a state that is `state`'s. */
  async function bobOpensTheTeamsCase(state: () => void) {
    const tab = await openTab();
    await tab.signIn(B);
    putDataOwner('u2');
    state();
    putOpenCase('u1', 'alices-case');
    putCaseList('u1', [{ ...CASE, case_id: 'alices-case', title: ALICES, user_id: 'u1', driver_id: 'u1' }]);
    answers['GET /api/v1/cases/team'] = () => json({ ...CASE, case_id: 'team', title: 'Checkout', user_id: 'u2', driver_id: 'u2' });
    answers['GET /api/v1/cases/team/messages'] = () => json({ messages: [], total_count: 0, has_more: false });
    const { container } = await tab.openPanel(true, Fragment, 'team');
    await waitFor(() => expect(sent).toContain('u2 GET /api/v1/cases/team/messages'));
    await settle();
    expect(container.textContent).not.toContain(ALICES);
    expect(sent.join()).not.toContain('alices-case');
    const { conversations, conversationTitles, pinnedCases, activeCaseId } = (await tab.memory()).getState();
    expect(JSON.stringify([conversations, conversationTitles, activeCaseId])).not.toMatch(/Alice|alices-case/);
    return { container, held: { pinned: [...pinnedCases], titles: conversationTitles } };
  }

  it('shows him nothing of hers', async () => {
    const { held } = await bobOpensTheTeamsCase(() => putPanelState('u1', stateOf(ALICES, 'alices-case')));
    expect(held).toEqual({ pinned: [], titles: {} });
  });

  it('his own is there, when the state is his', async () => {
    const { container, held } = await bobOpensTheTeamsCase(() => putPanelState('u2', stateOf(BOBS, 'bobs-case')));
    expect(held).toEqual({ pinned: ['bobs-case'], titles: { 'bobs-case': BOBS } });
    expect(container.textContent).toContain(BOBS);
  });
});
