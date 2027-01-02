import { Fragment, StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { components } from '../../types/api.generated';
import { TEST_PROFILE } from '../support/authFixtures';
import { putCaseList, putDataOwner, putOpenCase, putPanelState } from '../support/panelState';
import { resizeViewport, setViewport } from '../support/viewport';

/**
 * The case page and the panel in it agree on an archived case (faultmaven#3576): the REAL
 * page, package and storage, over `fetch`. NO `vi.mock('@faultmaven/copilot-ui')`. Each test
 * loads its own copy of both: the package's store is module state.
 */

const auth = vi.hoisted(() => ({
  getAccessToken: async () => 'tok-live',
  getAccessTokenFor: async () => ({ kind: 'token', token: 'tok-live' }),
  peekAccessToken: async () => 'tok-live',
  refreshTokens: async () => 'tok-live',
  isSigningOut: () => false,
  holdsSessionFor: async () => true,
  onAuthCleared: vi.fn<(listener: (leaving: string | null) => void) => () => void>(),
}));
vi.mock('../../lib/auth/AuthManager', () => ({ authManager: auth }));
const profile = vi.hoisted(() => vi.fn());
vi.mock('../../lib/auth/functions', () => ({ getAccountProfile: profile }));
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ authState: { user: { user_id: 'u1', username: 'ada' } }, deployment: 'cloud', clearAuthState: vi.fn() }),
}));
vi.mock('../../hooks/useTeamSharing', () => ({ useTeamSharing: () => ({ enabled: true, teams: [], teamsById: new Map() }) }));
vi.mock('../../hooks/useNavigationItems', () => ({ useNavigationItems: () => [] }));
vi.mock('../../hooks/useCapabilities', () => ({ useCapabilities: () => ({ managementConsole: false, loading: false }) }));

vi.setConfig({ testTimeout: 30_000 });

const AT = '2026-12-01T08:00:00Z';
const ARCHIVED_AT = '2026-12-20T12:00:00Z';
const PANEL_NOTICE = 'This case was archived on December 20, 2026 and is read-only.';
const LIVE: components['schemas']['CaseDetail'] = {
  case_id: 'case-1', deleting: false, title: 'Checkout latency', description: 'p99 tripled', state: 'investigating',
  created_at: AT, updated_at: AT, last_activity_at: AT, resolved_at: null, closed_at: null, closure_reason: null,
  user_id: 'u1', driver_id: 'u1', enterprise_id: 'ent-1', organization_id: null, current_turn: 1, source: 'dashboard',
  is_terminal: false, turns_without_progress: 0, current_stage: 'diagnosis', milestones_completed: [], pending_milestones: [],
  evidence_count: 0, hypothesis_count: 0, solution_count: 0, escalated: false, use_runbooks: true, use_builtin_runbooks: true,
  archive: null, archives_at: null,
};
const ARCHIVED = { ...LIVE, archive: { archived_at: ARCHIVED_AT } };

const json = (body: unknown, status = 200, code?: string) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: code ? { 'x-error-code': code } : {} });
/** What the server answers, by "METHOD path"; each call to it is a request. */
let answers: Record<string, () => Response | Promise<Response>>;
let sent: string[];
const count = (request: string) => sent.filter((r) => r === request).length;
const CASE = 'GET /cases/case-1';
const RECORD = 'GET /cases/case-1/record';
const TURN = 'POST /cases/case-1/turns';
const serve = (row: unknown) => { answers[CASE] = () => json(row); };

const settle = () => act(async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); });
const composer = () => screen.queryByRole('textbox', { name: 'Type your message', hidden: true });
const type = (value: string) => fireEvent.change(composer()!, { target: { value } });
const comeBack = async () => {
  act(() => { window.dispatchEvent(new Event('focus')); });
  await settle();
};
const click = async (button: HTMLElement) => {
  fireEvent.click(button);
  await settle();
};
/** The page's own "Open the record"; the panel has one too. */
const openRecord = () => click(within(screen.getByTestId('case-detail-root')).getAllByRole('button', { name: 'Open the record' })[0]);
/** On the screen in the rendered panel, and in nothing hidden. */
const unsent = () => {
  const list = within(screen.getByTestId('copilot-panel')).getByRole('region', { name: 'Not sent' });
  expect(list.closest('.hidden')).toBeNull();
  return list;
};

async function open(Mode: typeof StrictMode | typeof Fragment = Fragment) {
  vi.resetModules();
  const { default: CaseDetailPage } = await import('../../pages/CaseDetailPage');
  const preference = await import('../../lib/copilot/chatSurfacePreference');
  const view = render(
    <Mode>
      <MemoryRouter initialEntries={['/cases/case-1']}>
        <Routes>
          <Route path="/cases" element={<h1>The case list</h1>} />
          <Route path="/cases/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>
    </Mode>,
  );
  await settle();
  return { ...view, moveChat: () => act(() => preference.setPrefersExtensionForChat(true)) };
}
/** A live case open with its panel, and text typed into it. */
async function openWithText(width: 'wide' | 'narrow' = 'wide', Mode?: typeof StrictMode) {
  setViewport(width);
  const page = await open(Mode);
  await waitFor(() => expect(composer()).not.toBeNull(), { timeout: 15_000 });
  type('half a question');
  return page;
}

beforeEach(() => {
  localStorage.clear();
  setViewport('wide');
  auth.onAuthCleared.mockReset().mockReturnValue(() => {});
  profile.mockReset().mockResolvedValue(TEST_PROFILE);
  sent = [];
  answers = {
    [RECORD]: () => json({ archived_at: ARCHIVED_AT, text: 'The whole record' }),
    'GET /cases/case-1/messages': () => json({ messages: [], total_count: 0, retrieved_count: 0, has_more: false, next_offset: null }),
    'GET /cases/case-1/driver-candidates': () => json({ candidates: [] }),
    'GET /cases/case-1/evidence': () => json({
      evidence: [{ evidence_id: 'e-1', category: 'symptom', summary: 'p99 graph', source_type: 'user_text', collected_at_turn: 1 }],
    }),
    'GET /cases/case-1/ui': () => json({
      case_id: 'case-1', title: LIVE.title, state: 'investigating', agent_status: 'idle', created_at: AT, updated_at: AT, current_turn: 1,
      uploaded_files_count: 0, progress: { active_hypotheses: 0, current_stage: 'diagnosis', total_evidence: 0, turns_without_progress: 0 },
    }),
    'POST /sessions': () => json({ session_id: 's-1', user_id: 'u1' }),
  };
  serve(LIVE);
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const request = `${init.method ?? 'GET'} ${new URL(input, 'http://api').pathname.replace('/api/v1', '')}`;
    sent.push(request);
    return (answers[request] ?? (() => json({ cases: [], total_count: 0, features: {} })))();
  });
  Element.prototype.scrollIntoView ??= () => {};
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the page finds the case archived under its panel', () => {
  it.each([
    ['wide', undefined], ['narrow', undefined], ['wide', StrictMode],
  ] as const)('%s: nothing can be sent at once, and the text is listed until the record is opened', async (width, Mode) => {
    await openWithText(width, Mode);
    serve(ARCHIVED);
    await comeBack();
    expect(composer()).toBeNull();
    expect(unsent()).toHaveTextContent('half a question');

    await openRecord();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');
    expect(screen.queryByText('half a question')).not.toBeInTheDocument();
  });

  it.each([
    ['says live', () => json(LIVE)],
    ['fails', () => json({}, 500)],
  ])('and a read of the panel\'s own %s: still nothing can be sent', async (_what, panels) => {
    await openWithText();
    let reads = 0;
    answers[CASE] = () => (reads++ === 0 ? json(ARCHIVED) : panels()); // The page's read is first.
    await comeBack();
    expect(reads).toBeGreaterThan(1);
    expect(composer()).toBeNull();
    expect(unsent()).toHaveTextContent('half a question');
    expect(count(TURN)).toBe(0);
  });

  it('by a question refused because a delete ran, which then ended without deleting: the question stays', async () => {
    await openWithText();
    answers[TURN] = () => {
      serve(ARCHIVED);
      return json({ detail: 'A delete of this case is in progress.' }, 409, 'CASE_DELETE_IN_PROGRESS');
    };
    fireEvent.keyDown(composer()!, { key: 'Enter' });
    await settle();
    expect(count(TURN)).toBe(1);
    await waitFor(() => expect(screen.getAllByText(PANEL_NOTICE)).toHaveLength(2)); // the page's, and the panel's
    expect(screen.getByTestId('copilot-panel')).toHaveTextContent('half a question');
    expect(count(RECORD)).toBe(0);
  });

  it.each(['wide', 'narrow'] as const)('%s, and then resized, chat moved away and the case handed on: the same panel stays', async (width) => {
    const { moveChat } = await openWithText(width);
    serve({ ...ARCHIVED, driver_id: 'u-grace' });
    await comeBack();
    const panel = screen.getByTestId('copilot-panel');
    expect(unsent()).toHaveTextContent('half a question');

    act(() => resizeViewport(width === 'wide' ? 'narrow' : 'wide'));
    await settle();
    expect(unsent()).toHaveTextContent('half a question');
    moveChat();
    await settle();
    await comeBack();
    expect(screen.getByTestId('copilot-panel')).toBe(panel);
    expect(unsent()).toHaveTextContent('half a question');

    await click(within(panel).getByRole('button', { name: 'Open the record' }));
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByTestId('copilot-panel')).not.toBeInTheDocument();
  });

  it('undone while the panel is kept: what was typed can be sent again', async () => {
    await openWithText();
    serve(ARCHIVED);
    await comeBack();
    serve(LIVE);
    await comeBack();
    await waitFor(() => expect(composer()).toHaveValue('half a question'), { timeout: 5_000 });
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
  });
});

describe('undone while the panel is kept, where the live page would move it or show none', () => {
  const LIVE_AGAIN = 'This case is no longer archived. Copy what you have not sent, then reload the page.';

  it.each([
    ['resized', () => act(() => resizeViewport('narrow')), LIVE],
    ['chat moved to the extension', (page: Awaited<ReturnType<typeof open>>) => page.moveChat(), LIVE],
    ['somebody else drives it', () => {}, { ...LIVE, driver_id: 'u-grace' }],
  ])('%s: the text stays, and the page says what to do', async (_what, change, row) => {
    const page = await openWithText();
    serve(ARCHIVED);
    await comeBack();
    change(page);
    serve(row);
    await comeBack();
    expect(unsent()).toHaveTextContent('half a question');
    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_AGAIN);

    await openRecord();
    expect(unsent()).toHaveTextContent('half a question');
    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_AGAIN);
    expect(count(RECORD)).toBe(0);
  });

  it.each([
    ['undone', () => json(LIVE), LIVE_AGAIN],
    ['taken from this reader', () => json({}, 403, 'FORBIDDEN'), 'This case can no longer be opened. Copy any unsent text still shown here, then reload the page.'],
  ])('resized and %s, found by the timer of a running delete: the text stays', async (_what, answer, sentence) => {
    await openWithText();
    serve({ ...ARCHIVED, deleting: true });
    await comeBack();
    act(() => resizeViewport('narrow'));
    answers[CASE] = answer;
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(sentence), { timeout: 5_000 });
    await settle();
    expect(unsent()).toHaveTextContent('half a question');
  });
});

describe('the panel finds the case of a kept page gone, and closes it', () => {
  const notFound = () => json({ detail: 'Case not found' }, 404, 'CASE_NOT_FOUND');
  const isNotFoundPage = async () => {
    await waitFor(() => expect(screen.queryByTestId('copilot-panel')).not.toBeInTheDocument(), { timeout: 8_000 });
    expect(screen.getByRole('link', { name: '← Back to Cases' })).toBeInTheDocument();
    expect(screen.queryByTestId('case-deleting-notice')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  };

  it('by its re-read while a delete runs: the not-found page', async () => {
    await openWithText();
    serve({ ...ARCHIVED, deleting: true });
    await comeBack();
    expect(unsent()).toHaveTextContent('half a question');
    answers[CASE] = notFound;
    await isNotFoundPage();
  });

  it.each([
    ['404', notFound],
    ['409 as the delete ran', () => json({ detail: 'A delete of this case is in progress.' }, 409, 'CASE_DELETE_IN_PROGRESS')],
  ])('by a turn on its way, answered %s: the not-found page', async (_what, refused) => {
    await openWithText();
    let answer!: () => void;
    answers[TURN] = () => new Promise((resolve) => { answer = () => resolve(refused()); });
    fireEvent.keyDown(composer()!, { key: 'Enter' });
    await settle();
    expect(count(TURN)).toBe(1);
    serve(ARCHIVED);
    await comeBack();
    expect(screen.getByTestId('copilot-panel')).toHaveTextContent('half a question');
    answers[CASE] = notFound;
    answer();
    await isNotFoundPage();
  });
});

describe('the page finds it archived with no rendered panel', () => {
  it.each([
    ['still loading', () => new Promise(() => {})],
    ['failed', () => Promise.reject(new Error('no profile'))],
  ])('one that is %s: the record, and no panel comes in its place', async (_what, answer) => {
    profile.mockImplementation(answer);
    await open();
    expect(screen.getByTestId('case-panel-holder')).toBeInTheDocument();
    serve(ARCHIVED);
    await comeBack();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');
    act(() => resizeViewport('narrow'));
    await comeBack();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByTestId('case-panel-holder')).not.toBeInTheDocument();
  });
});

describe('focus in what goes', () => {
  const notice = () => screen.getByTestId('case-deleting-notice');

  it.each([
    ['wide', 'Evidence'], ['narrow', 'Evidence'], ['wide', /p99 graph/], ['narrow', /p99 graph/],
  ] as const)('%s: on %s, as the case is found archived', async (width, name) => {
    setViewport(width);
    await open();
    await click(screen.getByRole('button', { name: 'Evidence' }));
    act(() => screen.getByRole('button', { name }).focus());
    serve(ARCHIVED);
    await comeBack();
    expect(screen.getByTestId('copilot-panel')).toBeInTheDocument();
    expect(document.activeElement).toBe(notice());
  });

  it.each(['wide', 'narrow'] as const)('%s: in the message box, as the case is found archived: the panel\'s notice, and nothing scrolls', async (width) => {
    await openWithText(width);
    act(() => composer()!.focus());
    expect(document.activeElement).toBe(composer());
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    serve(ARCHIVED);
    await comeBack();
    const panels = within(screen.getByTestId('copilot-panel')).getByRole('note');
    expect(panels).toHaveTextContent(PANEL_NOTICE);
    expect(document.activeElement).toBe(panels);
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    expect(unsent()).toHaveTextContent('half a question');
  });

  it('in the record, and on "Open the record", as the archiving is undone', async () => {
    await openWithText();
    serve(ARCHIVED);
    await comeBack();
    act(() => screen.getAllByRole('button', { name: 'Open the record' })[0].focus());
    serve(LIVE);
    await comeBack();
    expect(document.activeElement).toBe(notice());

    serve(ARCHIVED);
    await comeBack();
    await openRecord();
    act(() => screen.getByTestId('case-record').focus());
    serve(LIVE);
    await comeBack();
    expect(screen.queryByTestId('case-record')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(notice());
  });
});

describe('"Delete case"', () => {
  const stored = () => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.startsWith('fm.copilot.')));
  const MINE = 'Of the deleted case';
  const OTHER = 'Of another case';
  const message = (content: string) => [{ id: `m-${content}`, question: content, response: content, timestamp: AT }];
  /** An earlier visit of `owner` left two cases in this browser. */
  function seed(owner = 'u1') {
    putDataOwner(owner);
    putPanelState(owner, {
      conversations: { 'case-1': message(MINE), 'case-2': message(OTHER) },
      conversationTitles: { 'case-1': MINE, 'case-2': OTHER },
      pinnedCases: ['case-1', 'case-2'],
    });
    putOpenCase(owner, 'case-1');
    putCaseList(owner, [{ ...LIVE, title: MINE }, { ...LIVE, case_id: 'case-2', title: OTHER }]);
  }
  const DELETE = 'DELETE /cases/case-1';
  const confirmDelete = async () => {
    await click(screen.getByRole('button', { name: 'Delete case' }));
    await click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete case' }));
  };
  const others = (left: string) => {
    expect(left).toContain(OTHER);
    expect(left.match(/case-2/g)!.length).toBeGreaterThan(3); // conversation, title, pin, list
  };

  it.each([['204', 204], ['202', 202]])('on a page that never had a panel, answered %s: that case is out of the storage, and no other', async (_s, status) => {
    seed();
    serve(ARCHIVED);
    await open();
    others(stored());
    answers[DELETE] = () => json(null, status);
    await confirmDelete();
    expect(screen.getByRole('heading', { name: 'The case list' })).toBeInTheDocument();
    await waitFor(() => expect(stored()).not.toContain('case-1'));
    expect(stored()).not.toContain(MINE);
    others(stored());

    // The next panel on the page takes what is stored for its own, and saves it.
    const { default: Mount } = await import('../../copilot/CopilotPanelMount');
    render(<MemoryRouter><Mount initialCase={{ kind: 'new' }} /></MemoryRouter>);
    await waitFor(() => expect(composer()).not.toBeNull(), { timeout: 15_000 });
    await act(() => new Promise((r) => setTimeout(r, 1200))); // Past the panel's delayed save.
    expect(stored()).not.toContain('case-1');
    others(stored());
  });

  it('on a page whose panel had the case open: nor does its own save put it back', async () => {
    seed();
    await openWithText();
    serve(ARCHIVED);
    await comeBack();
    await openRecord();
    answers[DELETE] = () => json(null, 204);
    await confirmDelete();
    await act(() => new Promise((r) => setTimeout(r, 1200)));
    expect(stored()).not.toContain('case-1');
    expect(stored()).toContain(OTHER);
  });

  it.each([
    ['refused', () => json({}, 409, 'CASE_WORK_IN_PROGRESS')],
    ['of unknown outcome', () => json({}, 500, 'CASE_DELETE_OUTCOME_UNKNOWN')],
    ['not answered yet', () => new Promise<Response>(() => {})],
  ])('%s: nothing is removed', async (_what, answer) => {
    seed();
    serve(ARCHIVED);
    await open();
    const before = stored();
    answers[DELETE] = answer;
    await confirmDelete();
    expect(count(DELETE)).toBe(1);
    expect(stored()).toBe(before);
  });

  it('the stored data is another account\'s by then: all of it stays', async () => {
    serve(ARCHIVED);
    await open();
    answers[DELETE] = () => {
      seed('u2');
      return json(null, 204);
    };
    await confirmDelete();
    expect(screen.getByRole('heading', { name: 'The case list' })).toBeInTheDocument();
    others(stored());
    expect(stored()).toContain(MINE);
  });

  it('the browser refuses to change what is stored: the case is deleted all the same, and nothing says otherwise', async () => {
    seed();
    serve(ARCHIVED);
    await open();
    answers[DELETE] = () => json(null, 204);
    const refused = vi.fn(() => { throw new DOMException('full', 'QuotaExceededError'); });
    const real = localStorage;
    vi.stubGlobal('localStorage', new Proxy(real, { get: (target, prop) => {
      if (prop === 'setItem' || prop === 'removeItem') return refused;
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    } }));
    await confirmDelete();
    expect(refused).toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'The case list' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('the package does not load: the case is deleted all the same, and nothing says otherwise', async () => {
    seed();
    serve(ARCHIVED);
    await open();
    answers[DELETE] = () => json(null, 204);
    vi.doMock('@faultmaven/copilot-ui', () => { throw new Error('chunk not found'); });
    await confirmDelete();
    vi.doUnmock('@faultmaven/copilot-ui');
    expect(screen.getByRole('heading', { name: 'The case list' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(console.warn).toHaveBeenCalledWith('A deleted case may still be stored in this browser', expect.anything());
  });

  it('a page that loads the package only for this is told of sign-outs; one that deletes nothing does not load it', async () => {
    serve(ARCHIVED);
    await open();
    expect(auth.onAuthCleared).not.toHaveBeenCalled();
    answers[DELETE] = () => json(null, 204);
    await confirmDelete();
    expect(auth.onAuthCleared).toHaveBeenCalledTimes(1);
  });
});
