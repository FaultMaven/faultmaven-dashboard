import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LLMConfigPage from '../../pages/LLMConfigPage';
import type { LLMConfig, EnvConfigStatus } from '../../types/llm';

vi.mock('../../lib/api', () => ({
  getLLMConfig: vi.fn(),
  getEnvConfigStatus: vi.fn(),
  updateLLMConfig: vi.fn(),
  logoutAuth: vi.fn(),
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ clearAuthState: vi.fn() }),
}));

vi.mock('../../components/PageHeader', () => ({ PageHeader: () => <div /> }));
vi.mock('../../components/ProviderCard', () => ({
  ProviderCard: (props: { provider: { name: string }; modelSource?: string; modelEditable: boolean }) => (
    <div
      data-testid="provider-card"
      data-name={props.provider.name}
      data-source={props.modelSource ?? ''}
      data-editable={String(props.modelEditable)}
    />
  ),
}));
vi.mock('../../components/FeatureStatusPanel', () => ({ FeatureStatusPanel: () => <div /> }));
vi.mock('../../components/EnvConfigStatusPanel', () => ({ EnvConfigStatusPanel: () => <div /> }));

import { getLLMConfig, getEnvConfigStatus, updateLLMConfig } from '../../lib/api';

const mockGetConfig = getLLMConfig as ReturnType<typeof vi.fn>;
const mockGetEnv = getEnvConfigStatus as ReturnType<typeof vi.fn>;
const mockUpdate = updateLLMConfig as ReturnType<typeof vi.fn>;

const config: LLMConfig = {
  primary_provider: 'anthropic',
  providers: { anthropic: { name: 'anthropic', display_name: 'Anthropic' } },
  fallback_chain: [],
  strict_mode: true,
  config_readonly: true,
} as unknown as LLMConfig;

const envStatus = { features: {} } as unknown as EnvConfigStatus;

describe('LLMConfigPage error surfacing', () => {
  beforeEach(() => vi.clearAllMocks());

  it('surfaces a config load failure with a Retry that recovers', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockRejectedValueOnce(new Error('Backend unreachable'));

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getByText('Backend unreachable')).toBeInTheDocument());
    // The page did not silently render empty — the provider cards are absent.
    expect(screen.queryByTestId('provider-card')).not.toBeInTheDocument();

    // Retry succeeds → error clears, provider card renders.
    mockGetConfig.mockResolvedValueOnce(config);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByTestId('provider-card')).toBeInTheDocument());
    expect(screen.queryByText('Backend unreachable')).not.toBeInTheDocument();
  });

  it('degrades gracefully when only the env-status probe fails', async () => {
    mockGetConfig.mockResolvedValue(config);
    mockGetEnv.mockRejectedValueOnce(new Error('env down'));

    render(<LLMConfigPage />);

    // Config drives the page, so it still renders; no page-level error banner.
    await waitFor(() => expect(screen.getByTestId('provider-card')).toBeInTheDocument());
    expect(screen.queryByText('env down')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('LLMConfigPage model cards', () => {
  beforeEach(() => vi.clearAllMocks());

  const twoProviders = (config_sources: Record<string, string>) =>
    ({
      ...config,
      providers: {
        anthropic: { name: 'anthropic', display_name: 'Anthropic' },
        openai: { name: 'openai', display_name: 'OpenAI' },
      },
      config_sources,
    }) as unknown as LLMConfig;

  const card = (name: string) =>
    screen.getAllByTestId('provider-card').find((el) => el.dataset.name === name)!;

  it('reads the chat model\'s source for the chat provider\'s card, and edits only that one', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockResolvedValue(twoProviders({ chat_model: 'admin-override' }));

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    expect(card('anthropic').dataset.source).toBe('admin-override');
    expect(card('anthropic').dataset.editable).toBe('true');
    expect(card('openai').dataset.source).toBe('');
    expect(card('openai').dataset.editable).toBe('false');
  });

  it('reads a per-provider source from a core older than 17.0.0', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockResolvedValue(
      twoProviders({ anthropic_model: 'env-default', openai_model: 'admin-override' }),
    );

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    expect(card('anthropic').dataset.source).toBe('env-default');
    expect(card('openai').dataset.source).toBe('admin-override');
  });

  it('takes the chat provider from role_routing, not the fallback chain\'s head', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockResolvedValue({
      ...twoProviders({ chat_model: 'env-default' }),
      role_routing: [{ role: 'chat', provider: 'openai' }],
    });

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    expect(card('openai').dataset.editable).toBe('true');
    expect(card('openai').dataset.source).toBe('env-default');
    expect(card('anthropic').dataset.editable).toBe('false');
  });

  it('moves model editing with a saved switch, not an unsaved selection', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockResolvedValue({ ...twoProviders({}), config_readonly: false });
    mockUpdate.mockResolvedValue({});

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'openai' } });
    expect(card('anthropic').dataset.editable).toBe('true');
    expect(card('openai').dataset.editable).toBe('false');

    mockGetConfig.mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(card('openai').dataset.editable).toBe('true'));
    expect(card('anthropic').dataset.editable).toBe('false');
  });
});
