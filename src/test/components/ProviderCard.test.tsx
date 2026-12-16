import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProviderCard } from '../../components/ProviderCard';
import type { LLMProvider } from '../../types/llm';

vi.mock('../../lib/api', () => ({
  testProviderConnection: vi.fn(),
}));

const provider: LLMProvider = {
  name: 'anthropic',
  display_name: 'Anthropic',
  enabled: true,
  connected: true,
  has_api_key: true,
  state: 'active',
  models: ['claude-3-5-sonnet'],
  selected_model: 'claude-3-5-sonnet',
  available_models: [],
  error_message: null,
  health: 'healthy',
  avg_latency_ms: 100,
  open_catalogue: false,
  default_model: 'claude-sonnet-4-6',
};

describe('ProviderCard API key', () => {
  it('sets a key for its provider through the page write', async () => {
    const onChange = vi.fn().mockResolvedValue(undefined);
    render(<ProviderCard provider={provider} readonly={false} keySource="env-default" onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Update Key' }));
    fireEvent.change(screen.getByPlaceholderText('Enter API key'), { target: { value: 'sk-new' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ provider_name: 'anthropic', api_key: 'sk-new' }));
    expect(screen.queryByRole('button', { name: 'Reset Key' })).not.toBeInTheDocument();
  });

  it('resets a key stored in the dashboard', async () => {
    const onChange = vi.fn().mockResolvedValue(undefined);
    render(<ProviderCard provider={provider} readonly={false} keySource="admin-override" onChange={onChange} />);

    expect(screen.getByText('set in the dashboard')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reset Key' }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ reset: ['anthropic_api_key'] }));
  });

  it("shows the server's refusal of a key reset", async () => {
    const onChange = vi.fn().mockRejectedValue(new Error('The stored chat provider needs ANTHROPIC_API_KEY.'));
    render(<ProviderCard provider={provider} readonly={false} keySource="admin-override" onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Reset Key' }));

    await waitFor(() => expect(screen.getByText(/needs ANTHROPIC_API_KEY/)).toBeInTheDocument());
  });

  it('offers no key for a provider that takes none', () => {
    const local = { ...provider, name: 'local', display_name: 'Local' } as LLMProvider;
    render(<ProviderCard provider={local} readonly={false} onChange={vi.fn()} />);

    expect(screen.getByText('No API key needed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update Key' })).not.toBeInTheDocument();
  });

  it('offers no key controls read-only', () => {
    render(<ProviderCard provider={provider} readonly keySource="admin-override" onChange={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Update Key' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset Key' })).not.toBeInTheDocument();
  });
});
