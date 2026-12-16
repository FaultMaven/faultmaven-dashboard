import { useState } from 'react';
import { testProviderConnection } from '../lib/api';
import type { LLMConfigUpdate, LLMProvider, ProviderConnectionTestResult } from '../types/llm';

interface ProviderCardProps {
  provider: LLMProvider;
  readonly: boolean;
  /**
   * Provenance of this provider's API key ('admin-override' | 'env-default'),
   * from `config_sources`. Absent: the provider takes no key (`local`).
   */
  keySource?: string;
  /** Sends one write; throws the server's reason when it is refused. */
  onChange: (update: LLMConfigUpdate) => Promise<void>;
}

const STATE_BADGE: Record<string, { label: string; className: string }> = {
  active: { label: 'Active', className: 'bg-fm-success/15 text-fm-success border-fm-success/30' },
  configured: { label: 'Configured', className: 'bg-fm-accent/10 text-fm-accent border-fm-accent/30' },
  not_configured: { label: 'Not configured', className: 'bg-fm-surface-alt text-fm-text-tertiary border-fm-border' },
};

export function ProviderCard({ provider, readonly, keySource, onChange }: ProviderCardProps) {
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /**
   * Either the API's own result, or a locally-built failure.
   *
   * The API arm is the BOUND type, not a restatement of its fields. Spelling
   * the four members out here was a hand-written twin of the very shape #165
   * bound — and once every member was optional or boolean it accepted any
   * object at all, so a renamed `model_used` upstream would leave this reading
   * `undefined` forever with `tsc` and `api-types-drift` both green.
   */
  const [testResult, setTestResult] = useState<
    ProviderConnectionTestResult | { connected: false; error_message: string } | null
  >(null);
  const [testing, setTesting] = useState(false);

  const handleSaveKey = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onChange({ provider_name: provider.name, api_key: apiKey });
      setShowKeyForm(false);
      setApiKey('');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save API key');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveKey = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await onChange({ reset: [`${provider.name}_api_key`] });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to remove the stored API key');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testProviderConnection(provider.name);
      setTestResult(result);
    } catch (err) {
      setTestResult({ connected: false, error_message: err instanceof Error ? err.message : 'Test failed' });
    } finally {
      setTesting(false);
    }
  };

  const healthColor = {
    healthy: 'bg-fm-success',
    degraded: 'bg-fm-warning',
    unhealthy: 'bg-fm-critical',
    not_initialized: 'bg-fm-text-tertiary',
    // Lower-cased: the backend forwards `hs.get("health", "unknown")`
    // verbatim, and tests it as `in ("healthy", "HEALTHY")` — so both casings
    // reach us. A miss here painted a connected provider with the same grey
    // dot as an uninitialised one, while its own tooltip read HEALTHY.
  }[provider.health?.toLowerCase() ?? ''] ?? 'bg-fm-text-tertiary';

  const inputClass =
    'w-full px-3 py-2 bg-fm-surface-alt border border-fm-border rounded-fm-input text-fm-text-primary placeholder:text-fm-text-tertiary focus:ring-2 focus:ring-fm-accent focus:border-transparent transition-colors text-sm';

  const canTest = provider.has_api_key;
  const takesKey = keySource !== undefined;
  const badge = STATE_BADGE[provider.state] ?? STATE_BADGE.not_configured;

  return (
    <div className="bg-fm-surface border border-fm-border rounded-fm-card p-4">
      {/* Header row */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <span
            className={`w-2 h-2 rounded-full flex-shrink-0 ${healthColor}`}
            title={provider.health}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="font-medium text-fm-text-primary text-sm">{provider.display_name}</p>
              <span className={`px-1.5 py-0.5 text-[10px] font-medium rounded border ${badge.className}`}>
                {badge.label}
              </span>
            </div>
            <p className="text-xs text-fm-text-tertiary mt-0.5">
              {!takesKey ? 'No API key needed' : provider.has_api_key ? '••••••••••••' : 'No API key set'}
              {keySource === 'admin-override' && <span className="ml-2">set in the dashboard</span>}
              {provider.avg_latency_ms > 0 && (
                <span className="ml-2">{Math.round(provider.avg_latency_ms)}ms avg</span>
              )}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {canTest && (
            <button
              onClick={handleTest}
              disabled={testing}
              className="px-3 py-1 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors disabled:opacity-50"
            >
              {testing ? 'Testing...' : 'Test'}
            </button>
          )}
          {!readonly && takesKey && keySource === 'admin-override' && (
            <button
              onClick={handleRemoveKey}
              disabled={saving}
              title="Remove the stored key: the .env value applies again"
              className="px-3 py-1 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors disabled:opacity-50"
            >
              Reset Key
            </button>
          )}
          {!readonly && takesKey && (
            <button
              onClick={() => setShowKeyForm(!showKeyForm)}
              className="px-3 py-1 text-xs font-medium text-fm-accent border border-fm-accent/30 rounded-fm-btn hover:bg-fm-accent/10 transition-colors"
            >
              Update Key
            </button>
          )}
        </div>
      </div>

      {provider.default_model && (
        <p className="mt-3 text-xs text-fm-text-tertiary">
          Default model: <span className="text-fm-text-secondary">{provider.default_model}</span>
          {provider.open_catalogue && <span className="ml-2">(any model name accepted)</span>}
        </p>
      )}

      {/* Test result */}
      {testResult && (
        <div
          className={`mt-3 text-xs px-3 py-1.5 rounded-fm-btn ${
            testResult.connected
              ? 'bg-fm-success/10 text-fm-success border border-fm-success/20'
              : 'bg-fm-critical/10 text-fm-critical border border-fm-critical/20'
          }`}
        >
          {testResult.connected
            // Presence checks, not truthiness: `response_time_ms` is required
            // with `@default 0` on the contract, so a sub-millisecond probe
            // reports 0 and a truthiness test silently drops the timing —
            // rendering identically to a field the server never sent.
            ? `Connected${testResult.response_time_ms != null ? ` (${testResult.response_time_ms}ms)` : ''}${testResult.model_used != null && testResult.model_used !== '' ? ` — ${testResult.model_used}` : ''}${provider.state === 'active' ? ' — this is your active provider' : ' — not currently active'}`
            : (testResult.error_message ?? 'Connection failed')}
        </div>
      )}

      {provider.error_message && !testResult && (
        <p className="mt-2 text-xs text-fm-critical">{provider.error_message}</p>
      )}

      {saveError && !showKeyForm && <p className="mt-2 text-xs text-fm-critical">{saveError}</p>}

      {/* API key form — cloud mode only */}
      {showKeyForm && !readonly && (
        <div className="mt-4 space-y-2">
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="Enter API key"
            className={inputClass}
            autoFocus
          />
          {saveError && <p className="text-xs text-fm-critical">{saveError}</p>}
          <div className="flex gap-2">
            <button
              onClick={handleSaveKey}
              disabled={saving || !apiKey.trim()}
              className="px-3 py-1.5 text-xs font-medium text-white bg-fm-accent rounded-fm-btn hover:brightness-110 transition-colors disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
            <button
              onClick={() => { setShowKeyForm(false); setApiKey(''); setSaveError(null); }}
              className="px-3 py-1.5 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
