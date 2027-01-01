import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';

/**
 * The runbook switches on the case page: who gets "Change", and what the page
 * does with an answer. The field's own behaviour is in `CaseRunbookField.test.tsx`.
 */

vi.mock('@faultmaven/copilot-ui', () => ({
  setHostStore: vi.fn(),
  setHostEndpoints: vi.fn(),
  setApiTransport: vi.fn(),
  clearApiTransport: vi.fn(),
  clearPersistedSession: vi.fn().mockResolvedValue(undefined),
  SessionSwitchedError: class SessionSwitchedError extends Error {},
  CredentialUnavailableError: class CredentialUnavailableError extends Error {},
  CopilotPanel: () => <div data-testid="shared-copilot-ui" />,
}));

vi.mock('../../lib/api', () => ({
  getCaseDetail: vi.fn(),
  fetchCaseMarkdown: vi.fn(),
  logoutAuth: vi.fn(),
  getCaseMessages: vi.fn().mockResolvedValue({ messages: [], total_count: 0 }),
  getUploadedFiles: vi.fn().mockResolvedValue({ files: [] }),
  getUploadedFileDetails: vi.fn().mockResolvedValue(null),
  getCaseEvidenceList: vi.fn().mockResolvedValue({ evidence: [] }),
  getCaseUI: vi.fn().mockResolvedValue({ active_hypotheses: [] }),
  getCaseReports: vi.fn().mockResolvedValue([]),
  getCaseReportDownloadUrl: vi.fn(),
  getDriverCandidates: vi.fn(),
  reassignCaseDriver: vi.fn(),
  setCaseRunbookUse: vi.fn(),
}));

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

const viewer: { id: string | null } = { id: 'u-ada' };
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    authState: viewer.id ? { user: { user_id: viewer.id, username: 'x', display_name: 'X' } } : null,
    deployment: 'cloud',
    role: 'individual',
    isAdmin: false,
    clearAuthState: vi.fn(),
    isAuthenticated: true,
  }),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../hooks/useTeamSharing', () => ({
  useTeamSharing: () => ({ enabled: true, teams: [], teamsById: new Map() }),
}));
vi.mock('../../hooks/useNavigationItems', () => ({
  useNavigationItems: () => [{ label: 'Cases', path: '/cases', active: false }],
}));
vi.mock('../../hooks/useCapabilities', () => ({
  useCapabilities: () => ({ managementConsole: false, loading: false }),
}));

import CaseDetailPage from '../../pages/CaseDetailPage';
import { setViewport } from '../support/viewport';
import { resetChatSurfaceForTests } from '../../lib/copilot/chatSurfacePreference';
import {
  getCaseDetail,
  getDriverCandidates,
  reassignCaseDriver,
  setCaseRunbookUse,
} from '../../lib/api';
import { APIError } from '../../lib/knowledge/errors';

const CASE = {
  case_id: 'case-1',
  title: 'Replica stopped accepting writes',
  description: 'Writes fail, reads succeed',
  state: 'investigating' as const,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  last_activity_at: '2026-01-02T00:00:00Z',
  resolved_at: null,
  closed_at: null,
  closure_reason: null,
  user_id: 'u-ada',
  creator_display_name: 'Ada Lovelace',
  driver_id: 'u-ada',
  driver_display_name: 'Ada Lovelace',
  enterprise_id: 'ent-1',
  current_turn: 1,
  source: 'copilot' as const,
  is_terminal: false,
  turns_without_progress: 0,
  current_stage: null,
  milestones_completed: [],
  pending_milestones: [],
  evidence_count: 0,
  hypothesis_count: 0,
  solution_count: 0,
  escalated: false,
  shared_team_ids: ['team-sre'],
  deleting: false,
  use_runbooks: true,
  use_builtin_runbooks: true,
};

const read = vi.mocked(getCaseDetail);

async function renderPage(changes: Record<string, unknown> = {}) {
  read.mockResolvedValue({ ...CASE, ...changes } as never);
  render(
    <MemoryRouter initialEntries={['/cases/case-1']}>
      <Link to="/cases/case-2">next case</Link>
      <Routes>
        <Route path="/cases/:caseId" element={<CaseDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: CASE.title });
}

const change = () => screen.queryByRole('button', { name: 'Change runbook use' });
const line = () => screen.getByTestId('case-runbook-use').textContent;

async function saveWithoutBuiltin() {
  fireEvent.click(change()!);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Include the built-in runbooks' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  resetChatSurfaceForTests();
  viewer.id = 'u-ada';
  setViewport('wide');
  vi.mocked(getDriverCandidates).mockResolvedValue([]);
});

describe('who may change them', () => {
  it('the driver of an open case', async () => {
    await renderPage();
    expect(line()).toBe('on');
    expect(change()).toBeInTheDocument();
  });

  it.each([
    ['a reader', 'u-linus', {}],
    ['the creator who handed it on', 'u-ada', { driver_id: 'u-grace' }],
    ['the driver of a finished case', 'u-ada', { state: 'resolved', is_terminal: true }],
    ['the driver of a case being deleted', 'u-ada', { deleting: true }],
  ])('not %s, who still reads the line', async (_who, id, changes) => {
    viewer.id = id;
    await renderPage(changes);
    expect(line()).toBe('on');
    expect(change()).not.toBeInTheDocument();
  });

  it('no line on a core that does not send the values', async () => {
    await renderPage({ use_runbooks: undefined, use_builtin_runbooks: undefined });
    expect(screen.queryByTestId('case-runbook-field')).not.toBeInTheDocument();
  });

  it('a driver who hands the case on loses "Change" at once', async () => {
    const GRACE = { user_id: 'u-grace', display_name: 'Grace Hopper' };
    vi.mocked(getDriverCandidates).mockResolvedValue([GRACE]);
    await renderPage();
    const handed = { ...CASE, driver_id: 'u-grace', driver_display_name: 'Grace Hopper' };
    vi.mocked(reassignCaseDriver).mockResolvedValue(handed as never);
    read.mockReturnValue(new Promise(() => {})); // the re-read has not answered
    fireEvent.click(await screen.findByRole('button', { name: 'Change driver' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Grace Hopper/ }));
    });
    expect(change()).not.toBeInTheDocument();
    expect(line()).toBe('on');
  });
});

describe('what the page does with the answer', () => {
  it('shows the saved values at once, and re-reads the case once', async () => {
    await renderPage();
    const before = read.mock.calls.length;
    vi.mocked(setCaseRunbookUse).mockResolvedValue({
      use_runbooks: true,
      use_builtin_runbooks: false,
    });
    read.mockReturnValue(new Promise(() => {}));
    await saveWithoutBuiltin();
    expect(line()).toBe('on, without the built-in ones');
    expect(read.mock.calls.length).toBe(before + 1);
  });

  it('an answer that lands on another case leaves that case alone', async () => {
    await renderPage();
    let answer: (v: { use_runbooks: boolean; use_builtin_runbooks: boolean }) => void = () => {};
    vi.mocked(setCaseRunbookUse).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await saveWithoutBuiltin();

    read.mockResolvedValue({ ...CASE, case_id: 'case-2', title: 'The next case' } as never);
    fireEvent.click(screen.getByRole('link', { name: 'next case' }));
    await screen.findByRole('heading', { name: 'The next case' });
    const before = read.mock.calls.length;
    await act(async () => answer({ use_runbooks: true, use_builtin_runbooks: false }));

    expect(line()).toBe('on');
    expect(screen.getByTestId('case-runbook-status').textContent).toBe('');
    expect(read.mock.calls.length).toBe(before);
  });

  it('a case that finished meanwhile is read again and loses "Change"', async () => {
    await renderPage();
    vi.mocked(setCaseRunbookUse).mockRejectedValue(new APIError('x', 409, 'CASE_TERMINAL'));
    read.mockResolvedValue({ ...CASE, state: 'resolved', is_terminal: true } as never);
    await saveWithoutBuiltin();
    await waitFor(() => expect(change()).not.toBeInTheDocument());
    expect(screen.getByTestId('case-runbook-status')).toHaveTextContent('This case is finished');
    expect(screen.getByTestId('case-runbook-use')).toHaveFocus();
  });

  it('a case the viewer can no longer read becomes the error view', async () => {
    await renderPage();
    vi.mocked(setCaseRunbookUse).mockRejectedValue(new APIError('x', 404));
    read.mockRejectedValue(new APIError('Case not found', 404));
    await saveWithoutBuiltin();
    expect(await screen.findByRole('alert')).toHaveTextContent('Case not found');
  });
});
