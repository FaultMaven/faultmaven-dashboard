import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import LLMConfigPage from '../../pages/LLMConfigPage';
import type { LLMConfig, EnvConfigStatus, LLMRoleRouting } from '../../types/llm';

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
vi.mock('../../components/ProviderCard', () => ({ ProviderCard: () => <div data-testid="provider-card" /> }));
vi.mock('../../components/FeatureStatusPanel', () => ({ FeatureStatusPanel: () => <div /> }));
vi.mock('../../components/EnvConfigStatusPanel', () => ({ EnvConfigStatusPanel: () => <div /> }));

import { getLLMConfig, getEnvConfigStatus, updateLLMConfig } from '../../lib/api';

const mockGetConfig = getLLMConfig as ReturnType<typeof vi.fn>;
const mockGetEnv = getEnvConfigStatus as ReturnType<typeof vi.fn>;
const mockUpdate = updateLLMConfig as ReturnType<typeof vi.fn>;

function route(overrides: Partial<LLMRoleRouting> & Pick<LLMRoleRouting, 'role'>): LLMRoleRouting {
  return {
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    provider_source: 'env-default',
    model_source: 'spec-default',
    provider_key: 'CHAT_PROVIDER',
    model_key: '',
    provider_initialized: true,
    model_listed: true,
    ...overrides,
  };
}

/** A cloud deployment: chat on gemini, classifier following it, synthesis
 * stored on azure, da running a model gemini's list lacks. */
function cloudConfig(overrides: Partial<LLMConfig> = {}): LLMConfig {
  return {
    deployment: 'cloud',
    config_readonly: false,
    primary_provider: 'gemini',
    strict_mode: true,
    fallback_chain: ['gemini'],
    timestamp: '2026-12-16T00:00:00Z',
    providers: {
      gemini: {
        name: 'gemini',
        display_name: 'Google Gemini',
        available_models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
        open_catalogue: false,
        default_model: 'gemini-3.8-flash',
        role_defaults: { classifier: 'gemini-3.5-flash-lite' },
      },
      azure: {
        name: 'azure',
        display_name: 'Azure',
        available_models: ['gpt-6-luna-1'],
        open_catalogue: true,
        default_model: 'gpt-6-luna-1',
      },
    },
    role_routing: [
      route({ role: 'chat' }),
      route({
        role: 'classifier',
        provider_source: 'inherited',
        model: 'gemini-3.5-flash-lite',
      }),
      route({
        role: 'synthesis',
        provider: 'azure',
        model: 'gpt-6-luna-1',
        provider_source: 'admin-override',
        model_source: 'admin-override',
        model_listed: null,
      }),
      route({ role: 'da', provider_source: 'inherited', model: 'gemini-0-unlisted', model_listed: false }),
    ],
    config_sources: {
      synthesis_provider: 'admin-override',
      synthesis_model: 'admin-override',
      strict_provider_mode: 'env-default',
    },
    retired_stored_keys: ['primary_provider'],
    ...overrides,
  } as unknown as LLMConfig;
}

const standaloneConfig = () =>
  cloudConfig({ deployment: 'standalone', config_readonly: true, retired_stored_keys: [] } as Partial<LLMConfig>);

const envStatus = { features: {} } as unknown as EnvConfigStatus;

const row = (label: string) => screen.getByRole('cell', { name: label }).closest('tr') as HTMLElement;

async function renderPage(config: LLMConfig) {
  mockGetEnv.mockResolvedValue(envStatus);
  mockGetConfig.mockResolvedValue(config);
  render(<LLMConfigPage />);
  await waitFor(() => expect(screen.getByRole('cell', { name: 'Chat' })).toBeInTheDocument());
}

describe('LLMConfigPage error surfacing', () => {
  beforeEach(() => vi.clearAllMocks());

  it('surfaces a config load failure with a Retry that recovers', async () => {
    mockGetEnv.mockResolvedValue(envStatus);
    mockGetConfig.mockRejectedValueOnce(new Error('Backend unreachable'));

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getByText('Backend unreachable')).toBeInTheDocument());
    expect(screen.queryByTestId('provider-card')).not.toBeInTheDocument();

    mockGetConfig.mockResolvedValueOnce(cloudConfig());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    expect(screen.queryByText('Backend unreachable')).not.toBeInTheDocument();
  });

  it('degrades gracefully when only the env-status probe fails', async () => {
    mockGetConfig.mockResolvedValue(cloudConfig());
    mockGetEnv.mockRejectedValueOnce(new Error('env down'));

    render(<LLMConfigPage />);

    await waitFor(() => expect(screen.getAllByTestId('provider-card')).toHaveLength(2));
    expect(screen.queryByText('env down')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('LLMConfigPage roles in standalone', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows every role read-only, naming the .env variables to edit', async () => {
    await renderPage(standaloneConfig());

    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
    expect(within(row('Classifier')).getByText('CLASSIFIER_PROVIDER / CLASSIFIER_MODEL')).toBeInTheDocument();
    expect(screen.getByText(/Set a role in the \.env file and restart the server/)).toBeInTheDocument();
    expect(screen.getByText(/Set STRICT_PROVIDER_MODE in the \.env file/)).toBeInTheDocument();
  });
});

describe('LLMConfigPage roles in cloud', () => {
  beforeEach(() => vi.clearAllMocks());

  it('says which roles follow chat, which are stored, and which model is unlisted', async () => {
    await renderPage(cloudConfig());

    expect(within(row('Classifier')).getByText('follows chat')).toBeInTheDocument();
    expect(within(row('Chat')).queryByText('follows chat')).not.toBeInTheDocument();
    expect(within(row('Synthesis')).getByText('admin override')).toBeInTheDocument();
    expect(within(row('Chat')).getByText('from .env')).toBeInTheDocument();
    expect(within(row('Deep analysis')).getByText('not in the model list')).toBeInTheDocument();
    expect(within(row('Synthesis')).getByRole('button', { name: 'Reset' })).toBeInTheDocument();
    expect(within(row('Chat')).queryByRole('button', { name: 'Reset' })).not.toBeInTheDocument();
  });

  it('saves a new provider with its model; a free-text model on an open catalogue', async () => {
    mockUpdate.mockResolvedValue({ applied: true, message: 'ok', updated_keys: [], timestamp: '' });
    await renderPage(cloudConfig());

    fireEvent.click(within(row('Classifier')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Classifier provider'), { target: { value: 'azure' } });
    fireEvent.change(screen.getByLabelText('Classifier model'), { target: { value: 'my-deployment' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({
        roles: { classifier: { provider: 'azure', model: 'my-deployment' } },
      }),
    );
    await waitFor(() => expect(mockGetConfig).toHaveBeenCalledTimes(2));
  });

  it('saves a model alone from a closed catalogue list', async () => {
    mockUpdate.mockResolvedValue({ applied: true, message: 'ok', updated_keys: [], timestamp: '' });
    await renderPage(cloudConfig());

    fireEvent.click(within(row('Chat')).getByRole('button', { name: 'Edit' }));
    const model = screen.getByLabelText('Chat model');
    expect(within(model).getByRole('option', { name: 'gemini-3.5-flash-lite' })).toBeInTheDocument();
    // Chat cannot follow itself.
    expect(within(screen.getByLabelText('Chat provider')).queryByText(/Follow chat/)).not.toBeInTheDocument();
    fireEvent.change(model, { target: { value: 'gemini-3.5-flash-lite' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({ roles: { chat: { model: 'gemini-3.5-flash-lite' } } }),
    );
  });

  it('resets a stored role to the .env value', async () => {
    mockUpdate.mockResolvedValue({ applied: true, message: 'ok', updated_keys: [], timestamp: '' });
    await renderPage(cloudConfig());

    fireEvent.click(within(row('Synthesis')).getByRole('button', { name: 'Reset' }));

    await waitFor(() =>
      expect(mockUpdate).toHaveBeenCalledWith({ reset: ['synthesis_provider', 'synthesis_model'] }),
    );
  });

  it("shows the server's refusal beside the row and keeps the editor open", async () => {
    mockUpdate.mockRejectedValue(
      new Error("Not in the provider's list in the model spec file: gemini-0 on gemini (chat)."),
    );
    await renderPage(cloudConfig());

    fireEvent.click(within(row('Chat')).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Chat provider'), { target: { value: 'azure' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(screen.getByText(/Not in the provider's list/)).toBeInTheDocument());
    expect(screen.getByLabelText('Chat provider')).toBeInTheDocument();
    expect(mockGetConfig).toHaveBeenCalledTimes(1);
  });

  it('says when a stored write was not applied by this server', async () => {
    mockUpdate.mockResolvedValue({
      applied: false,
      message: 'Configuration stored; this replica did not apply it: The stored x is invalid',
      updated_keys: ['strict_provider_mode'],
      timestamp: '',
    });
    await renderPage(cloudConfig());

    fireEvent.click(screen.getByRole('button', { name: 'Allow fallback' }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ strict_mode: false }));
    await waitFor(() =>
      expect(screen.getByText(/did not apply it and still runs the previous configuration/)).toBeInTheDocument(),
    );
  });

  it('removes a retired stored key', async () => {
    mockUpdate.mockResolvedValue({ applied: true, message: 'ok', updated_keys: [], timestamp: '' });
    await renderPage(cloudConfig());

    const item = screen.getByText('primary_provider').closest('li') as HTMLElement;
    fireEvent.click(within(item).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith({ reset: ['primary_provider'] }));
  });
});

describe('LLMConfigPage roles that inherit', () => {
  beforeEach(() => vi.clearAllMocks());

  /** Structured output stored on azure; deep analysis, with nothing set,
   * takes structured output's route whole. */
  const chained = () =>
    cloudConfig({
      role_routing: [
        route({ role: 'chat', model: 'gemini-3.5-flash-lite', model_source: 'env-default', model_key: 'CHAT_MODEL' }),
        route({ role: 'knowledge', provider_source: 'inherited', model: 'gemini-3.5-flash-lite' }),
        route({
          role: 'structured_output',
          provider: 'azure',
          model: 'my-deployment',
          provider_source: 'admin-override',
          provider_key: 'STRUCTURED_OUTPUT_PROVIDER',
          model_listed: null,
        }),
        route({
          role: 'da',
          provider: 'azure',
          model: 'my-deployment',
          provider_source: 'inherited',
          provider_key: 'STRUCTURED_OUTPUT_PROVIDER',
          model_listed: null,
        }),
      ],
    } as Partial<LLMConfig>);

  it('names the role a chained row follows, and shows the route it runs', async () => {
    await renderPage(chained());

    expect(within(row('Deep analysis')).getByText('follows structured output')).toBeInTheDocument();
    fireEvent.click(within(row('Deep analysis')).getByRole('button', { name: 'Edit' }));

    expect((screen.getByLabelText('Deep analysis provider') as HTMLSelectElement).value).toBe('');
    // Nothing set: structured output's route whole.
    expect(screen.getByText('Runs: Azure / my-deployment')).toBeInTheDocument();
  });

  it('keeps the model control while a model is chosen, and says it moves to chat\'s provider', async () => {
    await renderPage(chained());

    fireEvent.click(within(row('Deep analysis')).getByRole('button', { name: 'Edit' }));
    const control = screen.getByLabelText('Deep analysis model');
    fireEvent.change(control, { target: { value: 'gemini-3.8-flash' } });

    // The same element: the control the user stands on is not swapped.
    expect(screen.getByLabelText('Deep analysis model')).toBe(control);
    // A model without a provider runs on chat's provider (core resolve_role).
    expect(screen.getByText('Runs: Google Gemini / gemini-3.8-flash')).toBeInTheDocument();
  });

  it("shows what a blank model runs: chat's model on chat's provider", async () => {
    await renderPage(chained());

    fireEvent.click(within(row('Knowledge')).getByRole('button', { name: 'Edit' }));

    // Not gemini's spec default (gemini-3.8-flash): chat runs gemini-3.5-flash-lite.
    expect(screen.getByText('Runs: Google Gemini / gemini-3.5-flash-lite')).toBeInTheDocument();
  });

  it("shows chat's blank model as its provider's default, not chat's own model", async () => {
    await renderPage(chained());

    fireEvent.click(within(row('Chat')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByText('Runs: Google Gemini / gemini-3.5-flash-lite')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Chat model'), { target: { value: '' } });

    expect(screen.getByText('Runs: Google Gemini / gemini-3.8-flash')).toBeInTheDocument();
  });

  it('closes an open editor when a reload replaces its row', async () => {
    mockUpdate.mockResolvedValue({ applied: true, message: 'ok', updated_keys: [], timestamp: '' });
    await renderPage(cloudConfig());

    fireEvent.click(within(row('Classifier')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Classifier provider')).toBeInTheDocument();
    mockGetConfig.mockResolvedValue(cloudConfig()); // a reload parses a fresh body
    fireEvent.click(within(row('Synthesis')).getByRole('button', { name: 'Reset' }));

    await waitFor(() => expect(mockGetConfig).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByLabelText('Classifier provider')).not.toBeInTheDocument());
  });
});
