import { render, screen, act, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import UserManagementPage from '../../pages/UserManagementPage';
import type { UserProfile, UserListResponse } from '../../types/users';

vi.mock('../../lib/api', async () => ({
  // The real reading of the error, so these tests hold the codes themselves.
  unfinishedSignOut: (await vi.importActual<typeof import('../../lib/users/api')>('../../lib/users/api')).unfinishedSignOut,
  revokeUserTokens: vi.fn().mockResolvedValue(undefined),
  logoutAuth: vi.fn().mockResolvedValue(undefined),
  listUsers: vi.fn(),
  updateUserRole: vi.fn().mockResolvedValue(undefined),
  deactivateUser: vi.fn().mockResolvedValue(undefined),
  config: { apiUrl: 'http://localhost:8090' },
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: vi.fn(),
  AuthProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../hooks/useNavigationItems', () => ({
  useNavigationItems: vi.fn().mockReturnValue([
    { label: 'Users', path: '/admin/users', active: true },
  ]),
}));

import { listUsers, updateUserRole, deactivateUser, revokeUserTokens } from '../../lib/api';
import { APIError } from '../../lib/knowledge/errors';
import { useAuth } from '../../context/AuthContext';

const mockListUsers = listUsers as ReturnType<typeof vi.fn>;
const mockUpdateUserRole = updateUserRole as ReturnType<typeof vi.fn>;
const mockDeactivateUser = deactivateUser as ReturnType<typeof vi.fn>;
const mockRevokeUserTokens = revokeUserTokens as ReturnType<typeof vi.fn>;
const mockUseAuth = useAuth as unknown as ReturnType<typeof vi.fn>;

/**
 * The signed-in operator. Deliberately NOT one of the fixture rows, so the
 * self-row lock does not silently remove a select the other cases index into;
 * the one test that exercises the lock re-points this at a listed user.
 */
function authAs(userId: string) {
  return {
    deployment: 'standalone' as const,
    role: 'individual' as const,
    isAdmin: true,
    clearAuthState: vi.fn(),
    isAuthenticated: true,
    authState: { user: { user_id: userId, roles: ['user', 'platform_admin'] } },
  };
}

// Backend-real AdminUserListItem shape: `full_name`, `roles`, `last_login_at`,
// `is_active`, `is_verified` — and crucially NO `username`, `display_name`,
// `is_admin`, or `last_active_at`. The old hand-written type invented those.
const adminUser: UserProfile = {
  user_id: 'u-admin',
  enterprise_id: 'ent-1',
  account_kind: 'individual',
  service_channel: null,
  manageable: true,
  email: 'ada@faultmaven.local',
  full_name: 'Ada Admin',
  roles: ['user', 'admin'],
  is_active: true,
  is_verified: true,
  last_login_at: '2026-07-01T00:00:00Z',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z',
};

const standardUser: UserProfile = {
  user_id: 'u-standard',
  enterprise_id: 'ent-1',
  account_kind: 'individual',
  service_channel: null,
  manageable: true,
  email: 'stan@faultmaven.local',
  full_name: 'Stan Standard',
  roles: ['user'],
  is_active: true,
  is_verified: true,
  last_login_at: null,
  created_at: '2026-02-01T00:00:00Z',
  updated_at: '2026-06-01T00:00:00Z',
};

const listResponse: UserListResponse = {
  users: [adminUser, standardUser],
  total: 2,
  limit: 50,
  offset: 0,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <UserManagementPage />
    </MemoryRouter>,
  );
}

describe('UserManagementPage — backend-real admin user shape', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue(authAs('u-signed-in'));
    // mockReset, not mockClear: a test that queues mockResolvedValueOnce and
    // then fails leaves the unconsumed value behind, and the NEXT test renders
    // the wrong fixture. That turns one real failure into a cascade that hides
    // which assertion actually broke.
    mockListUsers.mockReset();
    mockListUsers.mockResolvedValue(listResponse);
  });

  it("keeps the table's card `overflow-hidden` around a sideways scroller", async () => {
    // The row is wide, so `UserTable` scrolls inside this card (#228). The card
    // keeps `overflow-hidden` so the header band stays inside its rounded
    // corners. happy-dom does no layout, so this pins the classes; the width it
    // takes was measured in Chromium.
    await act(async () => {
      renderPage();
    });

    await waitFor(() => screen.getByText('Ada Admin'));
    const scroller = screen.getByRole('table').parentElement;
    expect(scroller).toHaveClass('overflow-x-auto');
    expect(scroller?.parentElement).toHaveClass('overflow-hidden', 'rounded-fm-card');
  });

  it('shows the real user count from `total`', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('2 users')).toBeInTheDocument());
  });

  it('renders full_name and email for each user', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());
    expect(screen.getByText('Stan Standard')).toBeInTheDocument();
    expect(screen.getByText('ada@faultmaven.local')).toBeInTheDocument();
  });

  it('derives the role select from `roles`, not a phantom `is_admin`', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    // Row order matches fixture: admin first, standard second.
    expect(selects[0].value).toBe('admin');
    expect(selects[1].value).toBe('user');
  });

  it('renders last_login_at (and an em-dash when never logged in)', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());
    // standardUser.last_login_at is null → em-dash placeholder.
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('sends the search to the server, from the first page, and shows what it answers', async () => {
    // Filtering only the loaded page would miss accounts on every other page —
    // and once the list spans every enterprise they are scattered across them.
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());

    mockListUsers.mockResolvedValueOnce({ ...listResponse, users: [standardUser], total: 1 });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Search users'), { target: { value: ' stan ' } });
    });

    await waitFor(() => expect(mockListUsers).toHaveBeenLastCalledWith(0, 50, 'stan'));
    await waitFor(() => expect(screen.queryByText('Ada Admin')).not.toBeInTheDocument());
    expect(screen.getByText('Stan Standard')).toBeInTheDocument();
  });

  it('requests the admin users endpoint by page (offset derives in the api layer)', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(mockListUsers).toHaveBeenCalled());
    expect(mockListUsers).toHaveBeenCalledWith(0, 50, undefined);
  });

  it("names the integration a service account's deactivation stops", async () => {
    mockListUsers.mockResolvedValue({
      ...listResponse,
      users: [{ ...standardUser, user_id: 'u-svc', full_name: 'slack-T0B9', account_kind: 'service', service_channel: 'slack' }],
      total: 1,
    });
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('slack-T0B9')).toBeInTheDocument());

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    });

    expect(screen.getByText('Deactivate Service Account')).toBeInTheDocument();
    expect(screen.getByText(/The slack integration it serves stops working immediately/)).toBeInTheDocument();
  });

  // D3: user provisioning moves to the IdP/SCIM — the Dashboard has no invite.
  it('renders no Invite control', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /invite/i })).not.toBeInTheDocument();
  });

  it('changing a role calls updateUserRole with the selected role', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Stan Standard')).toBeInTheDocument());

    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    // Promote the standard user (second row) to admin.
    await act(async () => {
      fireEvent.change(selects[1], { target: { value: 'admin' } });
    });

    expect(mockUpdateUserRole).toHaveBeenCalledWith('u-standard', { role: 'admin' });
  });

  // -- #78: the roles the table shows after a write are the SERVER's ---------
  //
  // The backend replaces the ORG-SCOPED axis only and preserves `platform_admin`
  // (faultmaven#706), so the row must end up showing what the server holds. A
  // list rebuilt here from the select value would show `['admin']` and drop the
  // operator badge -- inventing a privilege change the backend did not make.
  it("shows the server's roles after an assignment, not the select value", async () => {
    const operator: UserProfile = {
      ...adminUser,
      user_id: 'u-op',
      email: 'olive@faultmaven.local',
      full_name: 'Olive Operator',
      roles: ['user', 'member', 'platform_admin'],
    };
    // Before: the org axis is `member`, so the two-value select reads 'user'.
    mockListUsers.mockResolvedValueOnce({ users: [operator], total: 1, limit: 50, offset: 0 });
    // After: the server replaced the org axis and KEPT `platform_admin`.
    mockListUsers.mockResolvedValueOnce({
      users: [{ ...operator, roles: ['user', 'platform_admin', 'admin'] }],
      total: 1,
      limit: 50,
      offset: 0,
    });

    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Olive Operator')).toBeInTheDocument());

    const select = screen.getByLabelText('Role for olive@faultmaven.local') as HTMLSelectElement;
    expect(select.value).toBe('user');

    await act(async () => {
      fireEvent.change(select, { target: { value: 'admin' } });
    });

    await waitFor(() =>
      expect(
        (screen.getByLabelText('Role for olive@faultmaven.local') as HTMLSelectElement).value,
      ).toBe('admin'),
    );
    // The role the server still holds is still on screen.
    expect(screen.getByText(/Platform Admin/)).toBeInTheDocument();
    // Two reads: the initial load and the post-write refetch.
    expect(mockListUsers).toHaveBeenCalledTimes(2);
  });

  it("locks the role control on the signed-in operator's own row", async () => {
    mockUseAuth.mockReturnValue(authAs(adminUser.user_id));

    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());

    // The backend answers 403 on a self role write; do not offer it.
    expect(screen.queryByLabelText(`Role for ${adminUser.email}`)).not.toBeInTheDocument();
    expect(screen.getByText('(you)')).toBeInTheDocument();
    // Everyone else stays editable.
    expect(screen.getByLabelText(`Role for ${standardUser.email}`)).toBeInTheDocument();
  });

  it('the Deactivate action confirms then calls deactivateUser', async () => {
    await act(async () => {
      renderPage();
    });
    await waitFor(() => expect(screen.getByText('Ada Admin')).toBeInTheDocument());

    // Deactivate the standard user (second row).
    const deactivateButtons = screen.getAllByRole('button', { name: /deactivate/i });
    await act(async () => {
      fireEvent.click(deactivateButtons[1]);
    });

    const dialog = await screen.findByRole('dialog');
    const confirmBtn = dialog.querySelector('button:last-child') as HTMLElement;
    await act(async () => {
      fireEvent.click(confirmBtn);
    });

    await waitFor(() => expect(mockDeactivateUser).toHaveBeenCalledWith('u-standard'));
  });
});

describe('UserManagementPage: a write that failed after, or without, being saved', () => {
  const refused = (status: number, code?: string, message = 'server words') => new APIError(message, status, code);
  const list = (...users: UserProfile[]): UserListResponse => ({ users, total: users.length, limit: 50, offset: 0 });
  const roleOf = (user: UserProfile) => screen.getByLabelText(`Role for ${user.email}`) as HTMLSelectElement;
  const demoted: UserProfile = { ...adminUser, roles: ['user', 'viewer'] };

  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue(authAs('u-signed-in'));
    for (const mock of [mockListUsers, mockUpdateUserRole, mockDeactivateUser, mockRevokeUserTokens]) mock.mockReset();
    mockUpdateUserRole.mockResolvedValue(undefined);
    mockDeactivateUser.mockResolvedValue(undefined);
    mockRevokeUserTokens.mockResolvedValue(undefined);
  });

  /** Demote Ada; the server holds the demotion whatever it answers. */
  async function demote(error: APIError) {
    mockListUsers.mockResolvedValueOnce(list(adminUser, standardUser)).mockResolvedValue(list(demoted, standardUser));
    mockUpdateUserRole.mockRejectedValueOnce(error);
    renderPage();
    await screen.findByText('Ada Admin');
    fireEvent.change(roleOf(adminUser), { target: { value: 'user' } });
  }

  it.each([
    ['REVOCATION_UNCONFIRMED', /started around the time of the change may still be active/],
    ['REVOCATION_NOT_IN_FORCE', /existing sessions may keep working until they expire/],
  ])('%s: shows the saved role and finishes the sign-out, never repeating the write', async (code, left) => {
    await demote(refused(500, code));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('The role change was saved, but signing out Ada Admin did not finish.');
    expect(notice).toHaveTextContent(left);
    // The server's sentence tells an API caller which request to send.
    expect(screen.queryByText('server words')).not.toBeInTheDocument();
    await waitFor(() => expect(roleOf(adminUser).value).toBe('user'));

    fireEvent.click(screen.getByRole('button', { name: 'Finish signing out' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(mockRevokeUserTokens).toHaveBeenCalledWith('u-admin');
    expect(mockUpdateUserRole).toHaveBeenCalledTimes(1);
  });

  it('keeps the notice, with the newer outcome, when finishing fails too', async () => {
    await demote(refused(500, 'REVOCATION_NOT_IN_FORCE'));
    mockRevokeUserTokens
      .mockRejectedValueOnce(refused(500, 'REVOCATION_UNCONFIRMED'))
      .mockRejectedValueOnce(refused(503, undefined, 'Authentication service unavailable.'));

    fireEvent.click(await screen.findByRole('button', { name: 'Finish signing out' }));
    await screen.findByText('That did not finish either. Try again.');
    expect(screen.getByRole('alert')).toHaveTextContent(/started around the time/);

    fireEvent.click(screen.getByRole('button', { name: 'Finish signing out' }));
    await screen.findByText('Authentication service unavailable.');
    expect(screen.getByRole('button', { name: 'Finish signing out' })).toBeEnabled();
  });

  it('a deactivation: closes the dialog, shows the account inactive, and offers the same', async () => {
    mockListUsers
      .mockResolvedValueOnce(list(standardUser))
      .mockResolvedValue(list({ ...standardUser, is_active: false }));
    mockDeactivateUser.mockRejectedValueOnce(refused(500, 'REVOCATION_NOT_IN_FORCE'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Deactivate' }));
    fireEvent.click((await screen.findByRole('dialog')).querySelector('button:last-child') as HTMLElement);

    expect(await screen.findByText('Inactive')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The account was deactivated, but signing out Stan Standard');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('holds one notice per user, and drops it when a later write signs the user out', async () => {
    await demote(refused(500, 'REVOCATION_NOT_IN_FORCE'));
    await screen.findByRole('alert');
    await waitFor(() => expect(roleOf(standardUser)).toBeInTheDocument());
    mockUpdateUserRole.mockRejectedValueOnce(refused(500, 'REVOCATION_UNCONFIRMED'));
    fireEvent.change(roleOf(standardUser), { target: { value: 'admin' } });
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));

    await waitFor(() => expect(roleOf(adminUser)).toBeInTheDocument());
    fireEvent.change(roleOf(adminUser), { target: { value: 'admin' } });
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
    expect(screen.getByRole('alert')).toHaveTextContent('Stan Standard');
  });

  it.each([
    ['an account that changed meanwhile', refused(409, 'ACCOUNT_CHANGED', 'Nothing was saved.')],
    ['a 500 with no code', refused(500, 'Internal Server Error', 'Something broke.')],
  ])('%s: shows the error over a reloaded list, with no sign-out to finish', async (_label, error) => {
    await demote(error);

    expect(await screen.findByText(error.message)).toBeInTheDocument();
    await waitFor(() => expect(roleOf(adminUser).value).toBe('user'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
