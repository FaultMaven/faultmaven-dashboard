import { render, screen, act, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { CopilotPanelProps } from '@faultmaven/copilot-ui';

/**
 * AN ARCHIVED CASE, and one that will be (faultmaven#3576).
 *
 * Only the wire, the signed-in user and the shared panel are stand-ins: the page,
 * its tabs, the dock and the API client are real, so each test reads what is on
 * the screen and which requests were sent. The panel keeps the text typed into it,
 * as the real one does, for as long as it stays mounted.
 */

const panel = vi.hoisted(() => ({
  onCaseChanged: undefined as undefined | ((id: string) => void),
  onOpenRecord: undefined as undefined | ((id: string) => void),
  archived: undefined as undefined | boolean,
}));

vi.mock('@faultmaven/copilot-ui', async () => {
  const React = await import('react');
  function Stub(props: Pick<CopilotPanelProps, 'onCaseChanged' | 'onOpenRecord' | 'archived'>) {
    React.useEffect(() => {
      panel.onCaseChanged = props.onCaseChanged;
      panel.onOpenRecord = props.onOpenRecord;
      panel.archived = props.archived;
    });
    return <textarea aria-label="Composer" />;
  }
  return {
    setHostStore: vi.fn(),
    setHostEndpoints: vi.fn(),
    setApiTransport: vi.fn(),
    clearApiTransport: vi.fn(),
    clearPersistedSession: vi.fn().mockResolvedValue(undefined),
    SessionSwitchedError: class SessionSwitchedError extends Error {},
    CredentialUnavailableError: class CredentialUnavailableError extends Error {},
    CopilotPanel: Stub,
  };
});

vi.mock('../../lib/auth/AuthManager', () => ({
  authManager: {
    getAccessToken: vi.fn().mockResolvedValue('tok-live'),
    peekAccessToken: vi.fn().mockResolvedValue('tok-live'),
    refreshTokens: vi.fn(),
    onAuthCleared: vi.fn().mockReturnValue(() => {}),
  },
}));
vi.mock('../../lib/auth/functions', () => ({
  getAccountProfile: vi.fn().mockResolvedValue({
    user_id: 'u-ada',
    username: 'ada',
    display_name: 'Ada L',
    email: 'ada@example.com',
    roles: ['user'],
    is_dev_user: false,
    created_at: '2026-01-01T00:00:00Z',
    organization: null,
  }),
}));

const viewer = vi.hoisted(() => ({ id: 'u-ada' }));
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    authState: { user: { user_id: viewer.id, username: viewer.id } },
    deployment: 'cloud',
    role: 'individual',
    isAdmin: false,
    clearAuthState: vi.fn(),
    isAuthenticated: true,
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
const TEAMS = vi.hoisted(() => [
  { team_id: 'team-sre', name: 'SRE', enterprise_id: 'ent-1' },
  { team_id: 'team-db', name: 'Databases', enterprise_id: 'ent-1' },
]);
vi.mock('../../hooks/useTeamSharing', () => ({
  useTeamSharing: () => ({
    enabled: true,
    teams: TEAMS,
    teamsById: new Map(TEAMS.map((t) => [t.team_id, t.name])),
  }),
}));
vi.mock('../../hooks/useNavigationItems', () => ({ useNavigationItems: () => [] }));
vi.mock('../../hooks/useCapabilities', () => ({
  useCapabilities: () => ({ managementConsole: false, loading: false }),
}));

import CaseDetailPage from '../../pages/CaseDetailPage';
import { resizeViewport, setViewport } from '../support/viewport';
import { resetChatSurfaceForTests, setPrefersExtensionForChat } from '../../lib/copilot/chatSurfacePreference';

const ARCHIVED_AT = '2026-12-20T12:00:00Z';
const RECORD_NOTICE =
  'This case was archived on December 20, 2026. You can read and download its record, but nothing can be added to it.';
const PANEL_NOTICE = 'This case was archived on December 20, 2026 and is read-only.';
const LIVE_AGAIN = 'This case is no longer archived. Copy what you have not sent, then reload the page.';
const GONE = 'This case can no longer be opened. Copy any unsent text still shown here, then reload the page.';
const FAILED = 'The record could not be opened. Try again.';
const DELETING_NOTICE = 'This case is being deleted, so nothing more can be added to it.';
const FIXED_DESCRIPTION = 'This case is archived. Its content is not shown here.';

/** Ada created and drives it; it is finished, and shared with one team. A core that archives nothing. */
const LIVE = {
  case_id: 'case-1',
  title: 'Replica stopped accepting writes',
  description: 'Writes fail, reads succeed',
  state: 'closed',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_activity_at: '2026-01-02T00:00:00Z',
  resolved_at: null,
  closed_at: '2026-01-02T00:00:00Z',
  closure_reason: 'inquiry_only',
  outcome: {
    closure: { reason: 'inquiry_only', label: 'x', title: 'Inquiry only', short_label: 'x', statement: 'Closed during the inquiry.' },
  },
  user_id: 'u-ada',
  creator_display_name: 'Ada Lovelace',
  driver_id: 'u-ada',
  driver_display_name: 'Ada Lovelace',
  enterprise_id: 'ent-1',
  current_turn: 7,
  is_terminal: true,
  turns_without_progress: 0,
  current_stage: null,
  milestones_completed: [],
  pending_milestones: [],
  evidence_count: 2,
  hypothesis_count: 0,
  solution_count: 0,
  escalated: false,
  shared_team_ids: ['team-sre'],
  deleting: false,
};
const ARCHIVED = {
  ...LIVE,
  description: FIXED_DESCRIPTION,
  evidence_count: 0,
  use_runbooks: true,
  use_builtin_runbooks: true,
  archive: { archived_at: ARCHIVED_AT },
  archives_at: null,
};

type Answer = { status?: number; body?: unknown; code?: string } | Promise<never>;
/** What the server answers, by "METHOD path"; the newest wins. `sent` is every request. */
let answers: Record<string, () => Answer> = {};
let sent: string[] = [];
const count = (request: string) => sent.filter((r) => r === request).length;

const CASE = 'GET /cases/case-1';
const RECORD = 'GET /cases/case-1/record';
const refusal = (status: number, code: string, detail = `server text ${code}`): Answer => ({ status, code, body: { detail } });
const on = (request: string, answer: Answer | (() => Answer)) => {
  answers[request] = typeof answer === 'function' ? answer : () => answer;
};

function Where() {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{useLocation().pathname}</output>
      <button onClick={() => navigate('/cases/case-2')}>Go to case 2</button>
    </>
  );
}

/** Settles every promise and timer that is due. */
const settle = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});

async function open(path = '/cases/case-1') {
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Where />
      <Routes>
        <Route path="/cases" element={<h1>The case list</h1>} />
        <Route path="/cases/:caseId" element={<CaseDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await settle();
  await settle();
  return view;
}

/** The user comes back to the window. */
const comeBack = async () => {
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
  await settle();
};
const click = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  fireEvent.click(within(within_).getByRole('button', { name }));
  await settle();
};
const composer = () => screen.queryByRole('textbox', { name: 'Composer', hidden: true });

let saved: { name: string; blob: Blob }[] = [];

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z') });
  localStorage.clear();
  resetChatSurfaceForTests();
  setViewport('wide');
  viewer.id = 'u-ada';
  panel.onCaseChanged = undefined;
  sent = [];
  saved = [];
  answers = {};
  on(CASE, { body: LIVE });
  on(RECORD, { body: { archived_at: ARCHIVED_AT, text: 'The whole record' } });
  on('GET /cases/case-1/messages', { body: { messages: [], total_count: 0 } });
  on('GET /cases/case-1/evidence', { body: { evidence: [] } });
  on('GET /cases/case-1/ui', { body: {} });
  on('GET /cases/case-1/reports', { body: [] });
  on('GET /cases/case-1/driver-candidates', {
    body: { candidates: [{ user_id: 'u-ada', display_name: 'Ada Lovelace' }, { user_id: 'u-grace', display_name: 'Grace Hopper' }] },
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, 'http://api').pathname.replace('/api/v1', '');
    const request = `${init.method ?? 'GET'} ${path}`;
    sent.push(request);
    const answer = await (answers[request] ?? (() => refusal(404, 'CASE_NOT_FOUND', 'Case not found')))();
    const { status = 200, body, code } = answer;
    return new Response(status === 204 ? null : JSON.stringify(body ?? null), {
      status,
      headers: code ? { 'x-error-code': code } : {},
    });
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    saved.push({ name: '', blob: blob as Blob });
    return 'blob:1';
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved[saved.length - 1].name = this.download;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an archived case is opened', () => {
  beforeEach(() => on(CASE, { body: ARCHIVED }));

  it.each(['wide', 'narrow'] as const)('%s: shows its record, and asks for nothing of the live page', async (width) => {
    setViewport(width);
    await open('/cases/case-1?tab=evidence');

    expect(screen.getByRole('heading', { name: LIVE.title })).toBeInTheDocument();
    expect(screen.getByText('Closed')).toBeInTheDocument();
    expect(screen.getByText('Inquiry only')).toBeInTheDocument();
    expect(screen.getByText('Closed during the inquiry.')).toBeInTheDocument();
    expect(screen.getByText(RECORD_NOTICE)).toBeInTheDocument();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');

    expect(sent).toEqual([CASE, RECORD]);
    expect(composer()).toBeNull();
    expect(screen.queryByText(FIXED_DESCRIPTION)).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ turns?$/)).not.toBeInTheDocument();
    for (const gone of ['Transcript', 'Issue', 'Report', 'Evidence', 'Share', 'Export to Markdown', 'Change driver', 'Change runbook use', 'Open the record']) {
      expect(screen.queryByRole('button', { name: gone }), gone).not.toBeInTheDocument();
    }
  });

  it('puts HTML and Markdown of the record on the page as the text they are', async () => {
    const text = '# Title\n<img src=x onerror="alert(1)">\n[a](javascript:alert(1)) **bold**';
    on(RECORD, { body: { archived_at: ARCHIVED_AT, text } });
    await open();
    const record = screen.getByTestId('case-record');
    expect(record.textContent).toBe(text);
    expect(record.children).toHaveLength(0);
  });

  it('shows the start of a long record, and downloads all of it without asking again', async () => {
    const text = `${'a'.repeat(200_000)}THE END`;
    on(RECORD, { body: { archived_at: ARCHIVED_AT, text } });
    await open();
    expect(screen.getByTestId('case-record').textContent).toBe('a'.repeat(200_000));
    expect(screen.getByText('This is the start of the record. Download it to read the rest.')).toBeInTheDocument();

    await click('Download record');
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe('case_case-1.txt');
    expect(await saved[0].blob.text()).toBe(text);
    expect(count(RECORD)).toBe(1);
  });

  it('a record of exactly the limit is shown whole, and says nothing of a rest', async () => {
    on(RECORD, { body: { archived_at: ARCHIVED_AT, text: 'a'.repeat(200_000) } });
    await open();
    expect(screen.queryByText(/This is the start of the record/)).not.toBeInTheDocument();
  });

  it('503: says so, offers no download, and reads it again when asked', async () => {
    on(RECORD, refusal(503, 'CASE_RECORD_UNAVAILABLE'));
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent('The record could not be loaded.');
    expect(screen.queryByTestId('case-record')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download record' })).not.toBeInTheDocument();

    on(RECORD, { body: { archived_at: ARCHIVED_AT, text: 'Here it is' } });
    await click('Try again');
    await settle();
    expect(screen.getByTestId('case-record')).toHaveTextContent('Here it is');
    expect(screen.queryByText('The record could not be loaded.')).not.toBeInTheDocument();
    expect(count(CASE)).toBe(1);
  });

  it('undone between the two requests: the live case is shown, and no error', async () => {
    on(RECORD, () => {
      on(CASE, { body: LIVE });
      return refusal(404, 'CASE_RECORD_NOT_FOUND');
    });
    await open();
    expect(screen.queryByText('The record could not be loaded.')).not.toBeInTheDocument();
    expect(screen.queryByText(RECORD_NOTICE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
    expect(composer()).toBeInTheDocument();
  });

  it('gone between the two requests: the not-found page', async () => {
    on(RECORD, () => {
      on(CASE, refusal(404, 'CASE_NOT_FOUND', 'Case not found'));
      return refusal(404, 'CASE_NOT_FOUND');
    });
    await open();
    expect(screen.getByRole('alert')).toHaveTextContent('Case not found');
    expect(screen.getByRole('link', { name: '← Back to Cases' })).toBeInTheDocument();
  });

  it('a record that is not there while the case still reads archived: the error, and no endless reading', async () => {
    on(RECORD, refusal(404, 'CASE_RECORD_NOT_FOUND'));
    await open();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole('alert')).toHaveTextContent('The record could not be loaded.');
    expect(count(RECORD)).toBe(1);
    expect(count(CASE)).toBe(2);
  });
});

describe('what its creator may still do', () => {
  beforeEach(() => on(CASE, { body: { ...ARCHIVED, shared_team_ids: ['team-sre', 'team-db'] } }));

  it('a reader is offered neither', async () => {
    viewer.id = 'u-grace';
    await open();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByText('Shared with')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Delete case/ })).not.toBeInTheDocument();
  });

  it('removes a share, and can add none', async () => {
    await open();
    on('DELETE /cases/case-1/team-shares/team-sre', { status: 204 });
    on(CASE, refusal(500, 'X')); // The page need not learn it from the next read.
    await click('Remove SRE');
    expect(count('DELETE /cases/case-1/team-shares/team-sre')).toBe(1);
    expect(screen.queryByRole('button', { name: 'Remove SRE' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Databases' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Share/ })).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(count(RECORD)).toBe(1);
  });

  it('a share that could not be removed stays, with the reason', async () => {
    await open();
    on('DELETE /cases/case-1/team-shares/team-sre', refusal(500, 'X', 'Could not unshare'));
    await click('Remove SRE');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not unshare');
    expect(screen.getByRole('button', { name: 'Remove SRE' })).toBeEnabled();
  });

  it('asks before it deletes, and Cancel sends nothing', async () => {
    await open();
    await click('Delete case');
    const dialog = screen.getByRole('dialog', { name: 'Delete this case?' });
    expect(dialog).toHaveTextContent(
      'Its record and its files are removed for everyone who can read it. This cannot be undone.',
    );
    await click('Cancel', dialog);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete case' }));
    expect(sent.filter((r) => r.startsWith('DELETE'))).toEqual([]);
  });

  const confirm = async () => {
    await click('Delete case');
    await click('Delete case', screen.getByRole('dialog'));
    await settle();
  };

  it.each([204, 202])('deletes it (%i) and shows the case list', async (status) => {
    await open();
    on('DELETE /cases/case-1', { status });
    await confirm();
    expect(screen.getByRole('heading', { name: 'The case list' })).toBeInTheDocument();
  });

  it.each([
    [409, 'CASE_WORK_IN_PROGRESS', 'This case is in use right now. Try again in a minute.'],
    [503, 'CASE_DELETE_UNAVAILABLE', 'The case could not be deleted. Nothing was removed. Try again.'],
    [500, 'CASE_DELETE_OUTCOME_UNKNOWN', 'server text CASE_DELETE_OUTCOME_UNKNOWN'],
  ])('a delete answered %i %s says so, and the record stays', async (status, code, words) => {
    await open();
    on('DELETE /cases/case-1', refusal(status, code));
    await confirm();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
  });

  it('a delete answered after the user went on to another case takes them nowhere', async () => {
    let answer!: () => void;
    await open();
    on('GET /cases/case-2', { body: { ...LIVE, case_id: 'case-2', title: 'Second case' } });
    on('DELETE /cases/case-1', () => new Promise((resolve) => (answer = () => resolve({ status: 204 } as never))));
    await confirm();
    await click('Go to case 2');
    await settle();
    await act(async () => answer());
    await settle();
    expect(screen.getByTestId('where')).toHaveTextContent('/cases/case-2');
    expect(screen.getByRole('heading', { name: 'Second case' })).toBeInTheDocument();
  });

  it('while it is being deleted too: that notice, and neither control', async () => {
    await open();
    await click('Delete case');
    on(CASE, { body: { ...ARCHIVED, deleting: true } });
    await comeBack();
    expect(screen.getByTestId('case-deleting-notice')).toHaveTextContent(DELETING_NOTICE);
    expect(document.activeElement).toBe(screen.getByTestId('case-deleting-notice'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove|Delete case/ })).not.toBeInTheDocument();
  });
});

describe('the date, 14 days ahead', () => {
  const AHEAD = 'This case will be archived on January 9, 2027. After that you can read it, but you cannot ask more questions about it.';
  const DRIVER = ' A question asked before then keeps it open for another 90 days.';

  it.each([
    ['its driver', 'u-ada', '2027-01-09T12:00:00Z', AHEAD + DRIVER],
    ['another reader', 'u-grace', '2027-01-09T12:00:00Z', AHEAD],
    ['a date that is past', 'u-ada', '2026-12-28T11:59:00Z', 'This case will be archived soon. After that you can read it, but you cannot ask more questions about it.'],
  ])('%s', async (_who, id, archives_at, words) => {
    viewer.id = id;
    on(CASE, { body: { ...LIVE, archive: null, archives_at } });
    await open();
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
  });

  it('a turn in the dock moves it', async () => {
    on(CASE, { body: { ...LIVE, archives_at: '2027-01-09T12:00:00Z' } });
    await open();
    on(CASE, { body: { ...LIVE, archives_at: null } });
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    expect(screen.queryByText(/will be archived/)).not.toBeInTheDocument();
  });

  it('a server that sends neither field: the page as it was', async () => {
    await open();
    expect(screen.queryByText(/archived/)).not.toBeInTheDocument();
    for (const there of ['Share', 'Export to Markdown', 'Change driver', 'Issue']) {
      expect(screen.getByRole('button', { name: there })).toBeInTheDocument();
    }
    expect(screen.getByText('7 turns')).toBeInTheDocument();
  });
});

describe('coming back to an open page', () => {
  it('a live case: one read, and the composer, the tab and its rows stay', async () => {
    await open();
    await click('Evidence');
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    const before = { composer: composer(), tab: screen.getByText('No evidence collected yet.') };
    const requests = [...sent];

    await comeBack();
    expect(sent).toEqual([...requests, CASE]);
    expect(composer()).toBe(before.composer);
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByText('No evidence collected yet.')).toBe(before.tab);
  });

  it('reads nothing while hidden, or beside another read', async () => {
    await open();
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await comeBack();
    expect(count(CASE)).toBe(1);
    hidden.mockRestore();

    on(CASE, () => new Promise<never>(() => {}));
    await comeBack();
    await comeBack();
    expect(count(CASE)).toBe(2);
  });

  it('a page still loading keeps its one read', async () => {
    let answer!: (a: Answer) => void;
    on(CASE, () => new Promise((resolve) => (answer = resolve as never)));
    await open();
    await comeBack();
    await act(async () => answer({ body: LIVE }));
    await settle();
    expect(count(CASE)).toBe(1);
    expect(screen.getByRole('heading', { name: LIVE.title })).toBeInTheDocument();
  });

  it('a read that fails leaves the page', async () => {
    await open();
    on(CASE, refusal(500, 'X'));
    await comeBack();
    expect(screen.getByRole('heading', { name: LIVE.title })).toBeInTheDocument();
    expect(composer()).toBeInTheDocument();
    on(CASE, { body: ARCHIVED });
    await comeBack();
    expect(screen.getByText(PANEL_NOTICE)).toBeInTheDocument();
  });

  it.each([
    ['somebody else drives it now', { body: { ...LIVE, driver_id: 'u-grace' } }],
    ['it is gone', refusal(404, 'CASE_NOT_FOUND', 'Case not found')],
  ])('%s: a panel with text in it stays until the user does something', async (_what, answer) => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, answer);
    await comeBack();
    expect(composer()).toHaveValue('half a question');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    act(() => panel.onCaseChanged!('case-1')); // the refused question's own read
    await settle();
    expect(composer()).toBeNull();
  });

  it('gone, with no panel on the page: the not-found page', async () => {
    viewer.id = 'u-grace';
    await open();
    on(CASE, refusal(404, 'CASE_NOT_FOUND', 'Case not found'));
    await comeBack();
    expect(screen.getByRole('alert')).toHaveTextContent('Case not found');
  });

  it('archived meanwhile, no panel on the page: its record', async () => {
    viewer.id = 'u-grace';
    await open();
    on(CASE, { body: ARCHIVED });
    await comeBack();
    expect(screen.getByText(RECORD_NOTICE)).toBeInTheDocument();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Issue' })).not.toBeInTheDocument();
  });

  it('undone meanwhile: the live case', async () => {
    on(CASE, { body: ARCHIVED });
    await open();
    on(CASE, { body: LIVE });
    await comeBack();
    expect(screen.queryByTestId('case-record')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
  });
});

describe('archived while its panel is on the page', () => {
  /** The panel holds unsent text, and the page's own read finds the case archived. */
  async function archivedUnderText(width: 'wide' | 'narrow', row: unknown = ARCHIVED) {
    setViewport(width);
    await open();
    await click('Issue');
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, { body: row });
    await comeBack();
  }

  it.each(['wide', 'narrow'] as const)('%s: the panel keeps its text until the user opens the record', async (width) => {
    await archivedUnderText(width);
    expect(composer()).toHaveValue('half a question');
    // Reachable: the strip that could have led back to it is gone.
    expect(composer()!.closest('.hidden')).toBeNull();
    expect(screen.getByText(PANEL_NOTICE)).toBeInTheDocument();
    expect(count(RECORD)).toBe(0);
    for (const gone of ['Transcript', 'Issue', 'Report', 'Evidence', 'Share', 'Export to Markdown', 'Change driver', 'Delete case']) {
      expect(screen.queryByRole('button', { name: gone }), gone).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/turns?$/)).not.toBeInTheDocument();

    await comeBack();
    expect(composer()).toHaveValue('half a question');

    const button = screen.getByRole('button', { name: 'Open the record' });
    act(() => button.focus());
    await click('Open the record');
    await settle();
    expect(composer()).toBeNull();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');
    expect(document.activeElement).toBe(screen.getByText(RECORD_NOTICE));
  });

  it('a panel hidden in a collapsed dock is kept too', async () => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    await click('Collapse the conversation');
    on(CASE, { body: ARCHIVED });
    await comeBack();
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByRole('button', { name: 'Open the record' })).toBeInTheDocument();
  });

  it('undone again: the tabs return beside the same panel', async () => {
    await archivedUnderText('wide');
    on(CASE, { body: LIVE });
    await comeBack();
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
    expect(screen.queryByText(PANEL_NOTICE)).not.toBeInTheDocument();
  });

  it('"Open the record" in the panel opens it, from a page that did not know', async () => {
    await open();
    on(CASE, { body: ARCHIVED });
    act(() => composer()!.focus());
    act(() => panel.onOpenRecord!('case-1'));
    await settle();
    await settle();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');
    expect(composer()).toBeNull();
    expect(document.activeElement).toBe(screen.getByText(RECORD_NOTICE));
  });

  it('"Open the record" for another case the user opened in the panel goes to that one\'s page', async () => {
    await archivedUnderText('wide');
    on('GET /cases/case-2', { body: { ...ARCHIVED, case_id: 'case-2', title: 'Second case' } });
    on('GET /cases/case-2/record', { body: { archived_at: ARCHIVED_AT, text: 'The second record' } });
    act(() => panel.onOpenRecord!('case-2'));
    await settle();
    await settle();
    expect(screen.getByTestId('where')).toHaveTextContent('/cases/case-2');
    expect(screen.getByTestId('case-record')).toHaveTextContent('The second record');
    expect(count(RECORD)).toBe(0);
  });

  it('another case, by the router: nothing of the first one is kept, or opened', async () => {
    await archivedUnderText('wide');
    await click('Open the record');
    on('GET /cases/case-2', { body: { ...LIVE, case_id: 'case-2', title: 'Second case' } });
    await click('Go to case 2');
    await settle();
    expect(composer()).toHaveValue('');
    fireEvent.change(composer()!, { target: { value: 'of the second' } });
    // Archived by the same run as the first, whose record was opened.
    on('GET /cases/case-2', { body: { ...ARCHIVED, case_id: 'case-2', title: 'Second case' } });
    await comeBack();
    expect(composer()).toHaveValue('of the second');
  });

  it.each([
    ['the read fails', refusal(500, 'X')],
    ['the connection does', () => Promise.reject(new TypeError('offline'))],
  ])('"Open the record", and %s: says so, and the panel stays', async (_what, answer) => {
    await archivedUnderText('wide');
    on(CASE, answer as Answer);
    await click('Open the record');
    expect(screen.getByRole('alert')).toHaveTextContent(FAILED);
    expect(composer()).toHaveValue('half a question');
    expect(count(RECORD)).toBe(0);

    on(CASE, { body: ARCHIVED });
    await click('Open the record');
    await settle();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('case-record')).toHaveTextContent('The whole record');
  });

  it('"Open the record" of a case that is live again: the live page, with the text', async () => {
    await archivedUnderText('wide');
    on(CASE, { body: LIVE });
    await click('Open the record');
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByRole('button', { name: 'Evidence' })).toBeInTheDocument();
    expect(count(RECORD)).toBe(0);
  });

  it('"Open the record" counts though a later read answers first', async () => {
    await archivedUnderText('wide');
    let slow!: () => void;
    on(CASE, () => new Promise((resolve) => (slow = () => resolve({ body: LIVE } as never))));
    await click('Open the record');
    on(CASE, { body: ARCHIVED });
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    await settle();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    await act(async () => slow());
    await settle();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
  });

  it('opened, undone, and archived again on another day: the new panel is kept until it is asked for', async () => {
    await archivedUnderText('wide');
    await click('Open the record');
    on(CASE, { body: LIVE });
    await comeBack();
    expect(screen.queryByTestId('case-record')).not.toBeInTheDocument();
    fireEvent.change(composer()!, { target: { value: 'another one' } });
    on(CASE, { body: { ...ARCHIVED, archive: { archived_at: '2026-12-27T12:00:00Z' } } });
    await comeBack();
    expect(composer()).toHaveValue('another one');
    await click('Open the record');
    expect(composer()).toBeNull();
  });

  it.each([
    ['archived again', () => on(CASE, { body: ARCHIVED }), PANEL_NOTICE],
    ['the window as it was', () => act(() => resizeViewport('wide')), ''],
  ])('undone once the window was resized, then %s: the sentence goes, and the asking before it opens nothing', async (_what, then, notice) => {
    await archivedUnderText('wide');
    act(() => resizeViewport('narrow'));
    on(CASE, { body: LIVE });
    await click('Open the record');
    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_AGAIN);
    // Still what this page shows, until it is loaded again.
    expect(screen.getByText(PANEL_NOTICE)).toBeInTheDocument();

    then();
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    await settle();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByTestId('case-deleting-notice')).toHaveTextContent(notice);
    expect(count(RECORD)).toBe(0);
  });

  it('"Open the record" in the panel, undone and handed on, from a page that did not know: the text stays', async () => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, { body: { ...LIVE, driver_id: 'u-grace' } });
    act(() => panel.onOpenRecord!('case-1'));
    await settle();
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_AGAIN);
  });

  const changed = async () => {
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    await settle();
  };
  const textStays = (sentence: string) => {
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByRole('alert')).toHaveTextContent(sentence);
  };
  const DELETING = { ...ARCHIVED, deleting: true };
  /** The read of a change, sent while the case was there, and the timer's 404 after it; `order` is who answers when. */
  const overtaken = async (order: (old: () => void, timers: () => void) => (() => void)[]) => {
    const answers: (() => void)[] = [];
    const held = (answer: Answer) => on(CASE, () => new Promise((resolve) => answers.push(() => resolve(answer as never))));
    held({ body: DELETING });
    await changed();
    held(refusal(404, 'CASE_NOT_FOUND'));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(answers).toHaveLength(2);
    for (const answer of order(answers[0], answers[1])) {
      await act(async () => answer());
      await settle();
    }
  };

  it('resized and undone, then a change the panel tells of: the text and the sentence stay', async () => {
    await archivedUnderText('wide');
    act(() => resizeViewport('narrow'));
    on(CASE, { body: LIVE });
    await comeBack();
    await changed();
    textStays(LIVE_AGAIN);
  });

  it('resized, and a delete that ends with the archiving undone, found by the timer: the text stays', async () => {
    await archivedUnderText('wide', DELETING);
    act(() => resizeViewport('narrow'));
    on(CASE, { body: LIVE });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    textStays(LIVE_AGAIN);
  });

  it.each([[404, 'CASE_NOT_FOUND'], [403, 'FORBIDDEN']])('deleted, found by the timer (%i): the text stays, and the timer ends', async (status, code) => {
    await archivedUnderText('wide', DELETING);
    on(CASE, refusal(status, code));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    textStays(GONE);
    const reads = count(CASE);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(count(CASE)).toBe(reads);
    textStays(GONE);
  });

  it('the panel tells of a change, and the case answers 403: the text stays', async () => {
    await archivedUnderText('wide');
    on(CASE, refusal(403, 'FORBIDDEN'));
    await changed();
    textStays(GONE);
  });

  it.each([
    ['answers 404', () => {
      on(CASE, refusal(404, 'CASE_NOT_FOUND'));
      return changed();
    }],
    ['is read again by the timer, and the overtaken read answers first', () => overtaken((old, timers) => [old, timers])],
    ['is read again by the timer, and the overtaken read answers last', () => overtaken((old, timers) => [timers, old])],
  ])('the panel tells of a change, and the case %s: the not-found page', async (_what, then) => {
    await archivedUnderText('wide', DELETING);
    await then();
    expect(screen.getByRole('link', { name: '← Back to Cases' })).toBeInTheDocument();
    expect(composer()).toBeNull();
  });

  it.each([
    ['the case', { body: DELETING }],
    ['a 5xx', refusal(500, 'X')],
    ['a 403', refusal(403, 'FORBIDDEN')],
  ])('the panel tells of a change, and its read is answered with %s: a 404 later leaves the text', async (what, answer) => {
    await archivedUnderText('wide', DELETING);
    on(CASE, answer);
    await changed();
    on(CASE, refusal(404, 'CASE_NOT_FOUND'));
    // After a 403 the timer has ended already.
    await (what === 'a 403' ? comeBack() : act(() => vi.advanceTimersByTimeAsync(2_000)));
    textStays(GONE);
    await comeBack();
    textStays(GONE);
    const reads = count(CASE);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(count(CASE)).toBe(reads);
  });

  it('a live case: the panel tells of a change, its read fails, and the case is gone as the user comes back: the text stays', async () => {
    await open();
    on(CASE, refusal(500, 'X'));
    await changed();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, refusal(404, 'CASE_NOT_FOUND'));
    await comeBack();
    expect(composer()).toHaveValue('half a question');
    expect(screen.queryByRole('link', { name: '← Back to Cases' })).not.toBeInTheDocument();
  });

  it('the panel tells of a change of another case open in it: nothing is read, and a 404 later leaves the text', async () => {
    await archivedUnderText('wide', DELETING);
    const reads = count(CASE);
    act(() => panel.onCaseChanged!('case-2'));
    await settle();
    expect(count(CASE)).toBe(reads);
    on(CASE, refusal(404, 'CASE_NOT_FOUND'));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    textStays(GONE);
  });

  it('a live case: "Open the record" supersedes the read of a change, and is answered 404: the text stays', async () => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, () => new Promise(() => {}));
    await changed();
    on(CASE, refusal(404, 'CASE_NOT_FOUND'));
    act(() => panel.onOpenRecord!('case-1'));
    await settle();
    textStays(GONE);
  });

  it.each([[404, 'CASE_NOT_FOUND'], [403, 'FORBIDDEN']])('"Open the record", answered %i: says that it is gone, whatever is read next', async (status, code) => {
    await archivedUnderText('wide');
    on(CASE, refusal(status, code));
    await click('Open the record');
    textStays(GONE);
    on(CASE, refusal(500, 'X'));
    await click('Open the record');
    textStays(GONE);
  });

  it('"Open the record" in the panel, answered 404, from a page that did not know: the text stays', async () => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, refusal(404, 'CASE_NOT_FOUND'));
    act(() => panel.onOpenRecord!('case-1'));
    await settle();
    textStays(GONE);
  });

  it('live again, and then a read that fails: still says that it is live', async () => {
    await archivedUnderText('wide');
    act(() => resizeViewport('narrow'));
    on(CASE, { body: LIVE });
    await comeBack();
    on(CASE, refusal(500, 'X'));
    await click('Open the record');
    textStays(LIVE_AGAIN);
  });

  it('a read nobody asked for that fails says nothing, and takes no sentence away', async () => {
    await archivedUnderText('wide');
    on(CASE, refusal(500, 'X'));
    await changed();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await click('Open the record');
    await changed();
    textStays(FAILED);
  });

  it('"Open the record" that failed is over: a later read that says archived does not open it', async () => {
    await archivedUnderText('wide');
    on(CASE, refusal(500, 'X'));
    await click('Open the record');
    on(CASE, { body: ARCHIVED });
    await changed();
    expect(composer()).toHaveValue('half a question');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(count(RECORD)).toBe(0);
  });

  it('with chat moved to the extension, the panel that is kept does not hold that one back', async () => {
    const posted = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    const last = () => (posted.mock.calls.at(-1)![0] as { type: string }).type;
    await archivedUnderText('wide');
    expect(last()).toBe('FM_DASHBOARD_PANEL_AVAILABLE');
    act(() => setPrefersExtensionForChat(true));
    expect(composer()).toHaveValue('half a question');
    expect(last()).toBe('FM_DASHBOARD_PANEL_WITHDRAWN');
  });

  it('a panel that went before, with its driver: the record', async () => {
    await open();
    on(CASE, { body: { ...LIVE, driver_id: 'u-grace' } });
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    expect(composer()).toBeNull();
    on(CASE, { body: ARCHIVED });
    await comeBack();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
  });

  it('the panel is told that the case is archived, and that it no longer is', async () => {
    await open();
    expect(panel.archived).toBe(false);
    on(CASE, { body: ARCHIVED });
    await comeBack();
    expect(panel.archived).toBe(true);
    on(CASE, { body: LIVE });
    await comeBack();
    expect(panel.archived).toBe(false);
  });

  it('a question refused because the case is being deleted as well keeps the panel', async () => {
    await open();
    fireEvent.change(composer()!, { target: { value: 'half a question' } });
    on(CASE, { body: { ...ARCHIVED, deleting: true } });
    act(() => panel.onCaseChanged!('case-1'));
    await settle();
    expect(composer()).toHaveValue('half a question');
    expect(screen.getByTestId('case-deleting-notice')).toHaveTextContent(DELETING_NOTICE);
  });
});

describe('what the live page finds refused as archived', () => {
  const archivedNow = () => {
    on(CASE, { body: ARCHIVED });
    return refusal(409, 'CASE_ARCHIVED');
  };

  it.each([
    ['Evidence', 'GET /cases/case-1/evidence'],
    ['Issue', 'GET /cases/case-1/ui'],
    ['Report', 'GET /cases/case-1/reports'],
  ])('a read of the %s tab: the record, and no error', async (tab, request) => {
    viewer.id = 'u-grace';
    await open();
    on(request, archivedNow);
    await click(tab);
    await settle();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByText(/server text/)).not.toBeInTheDocument();
  });

  it('the export: the record, and no error', async () => {
    viewer.id = 'u-grace';
    await open();
    on('GET /cases/case-1/messages', archivedNow);
    await click('Export to Markdown');
    await settle();
    expect(screen.getByTestId('case-record')).toBeInTheDocument();
    expect(screen.queryByText(/server text/)).not.toBeInTheDocument();
  });

  it('a hand-off: says why, and offers it no more', async () => {
    await open();
    on('PUT /cases/case-1/driver', archivedNow);
    await click('Change driver');
    await click(/Grace Hopper/);
    await settle();
    expect(screen.getByText('This case is archived, so its driver cannot be changed.')).toBeInTheDocument();
    expect(screen.queryByText(/Someone else changed this case/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change driver' })).not.toBeInTheDocument();
  });

  it('a share: says why until Done, then the page follows', async () => {
    await open();
    on('POST /cases/case-1/team-shares', archivedNow);
    await click('Share');
    const dialog = screen.getByRole('dialog');
    await click('Share', dialog);
    await settle();
    const words = 'This case is archived, so it cannot be shared with another team.';
    expect(within(dialog).getByText(words)).toBeInTheDocument();
    await comeBack();
    expect(within(dialog).getByText(words)).toBeInTheDocument();
    expect(count(CASE)).toBe(1);

    await click('Done', dialog);
    await settle();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText(PANEL_NOTICE)).toBeInTheDocument();
  });
});
