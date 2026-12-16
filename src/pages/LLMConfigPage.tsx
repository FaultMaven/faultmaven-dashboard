import { useEffect, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { ProviderCard } from '../components/ProviderCard';
import { RoleRoutingTable } from '../components/RoleRoutingTable';
import { FeatureStatusPanel } from '../components/FeatureStatusPanel';
import { EnvConfigStatusPanel } from '../components/EnvConfigStatusPanel';
import { useAuth } from '../context/AuthContext';
import { getLLMConfig, getEnvConfigStatus, updateLLMConfig } from '../lib/api';
import { logoutAuth } from '../lib/api';
import type { LLMConfig, LLMConfigUpdate, EnvConfigStatus } from '../types/llm';

export default function LLMConfigPage() {
  const { clearAuthState } = useAuth();
  const [config, setConfig] = useState<LLMConfig | null>(null);
  const [envStatus, setEnvStatus] = useState<EnvConfigStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // Set when a write was stored but this replica's reload refused it.
  const [notApplied, setNotApplied] = useState<string | null>(null);

  const handleLogout = async () => {
    await logoutAuth();
    await clearAuthState();
  };

  const loadConfig = async () => {
    setLoading(true);
    setError(null);
    // The config drives the whole page; the env-status panels are secondary and
    // simply hide when absent. So a config failure surfaces an error (with
    // Retry), while a failing env-status probe alone degrades gracefully.
    const [cfgResult, envResult] = await Promise.allSettled([
      getLLMConfig(),
      getEnvConfigStatus(),
    ]);
    setConfig(cfgResult.status === 'fulfilled' ? cfgResult.value : null);
    setEnvStatus(envResult.status === 'fulfilled' ? envResult.value : null);
    if (cfgResult.status === 'rejected') {
      const reason = cfgResult.reason;
      setError(reason instanceof Error ? reason.message : 'Failed to load configuration');
    }
    setLoading(false);
  };

  useEffect(() => {
    loadConfig();
  }, []);

  /**
   * One write. A refusal (422, nothing changed) is thrown to the control that
   * sent it, which shows the server's reason beside itself.
   */
  const change = async (update: LLMConfigUpdate) => {
    const result = await updateLLMConfig(update);
    setNotApplied(result.applied ? null : result.message);
    await loadConfig();
  };

  /** A write from a page-level control, whose error shows by the controls. */
  const changeHere = async (update: LLMConfigUpdate) => {
    setSaving(true);
    setSaveError(null);
    try {
      await change(update);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save configuration');
    } finally {
      setSaving(false);
    }
  };

  const readonly = config?.config_readonly ?? true;

  const sources = config?.config_sources ?? {};
  const strictStored = sources.strict_provider_mode === 'admin-override';
  const retired = config?.retired_stored_keys ?? [];
  const buttonClass =
    'px-3 py-1 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors disabled:opacity-50';

  return (
    <div className="min-h-screen bg-fm-canvas">
      <PageHeader onLogout={handleLogout} />

      <main className="max-w-4xl mx-auto px-6 py-8">
        <div className="mb-6">
          <h2 className="text-fm-heading font-bold text-fm-text-primary mb-2">LLM Settings</h2>
          <p className="text-fm-text-secondary text-sm">
            {readonly
              ? 'Read-only view of your LLM configuration. Edit the .env file and restart the server to make changes.'
              : 'Configure AI providers and API keys for the investigation engine.'}
          </p>
        </div>

        {loading && (
          <div className="text-fm-text-tertiary text-sm">Loading configuration...</div>
        )}

        {error && (
          <div className="text-sm text-fm-critical bg-fm-critical-bg border border-fm-critical-border rounded-fm-btn p-3 mb-4 flex items-center justify-between gap-3">
            <span>{error}</span>
            <button
              onClick={loadConfig}
              disabled={loading}
              className="px-3 py-1 text-xs font-medium text-fm-critical border border-fm-critical-border rounded-fm-btn hover:bg-fm-critical/10 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              Retry
            </button>
          </div>
        )}

        {config && (
          <>
            {notApplied && (
              <div className="text-sm text-fm-warning bg-fm-surface border border-fm-border rounded-fm-btn p-3 mb-4">
                Saved, but this server did not apply it and still runs the previous configuration: {notApplied}
              </div>
            )}

            <RoleRoutingTable
              routes={config.role_routing ?? []}
              providers={config.providers}
              sources={sources}
              readonly={readonly}
              onChange={change}
            />

            {/* Routing mode */}
            <div className="bg-fm-surface border border-fm-border rounded-fm-card p-6 mb-6">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-fm-text-primary mb-1">Routing Mode</h3>
                  <p className="text-xs text-fm-text-tertiary">
                    {config.strict_mode
                      ? "Strict mode — each call goes to its role's provider, with no fallback."
                      : 'Multi-provider — a failed call falls back to other providers.'}
                    {readonly && ' Set STRICT_PROVIDER_MODE in the .env file and restart the server to change it.'}
                  </p>
                </div>
                {!readonly && (
                  <div className="flex gap-2 flex-shrink-0">
                    <button
                      onClick={() => void changeHere({ strict_mode: !config.strict_mode })}
                      disabled={saving}
                      className={buttonClass}
                    >
                      {config.strict_mode ? 'Allow fallback' : 'Use strict mode'}
                    </button>
                    {strictStored && (
                      <button
                        onClick={() => void changeHere({ reset: ['strict_provider_mode'] })}
                        disabled={saving}
                        title="Remove the stored setting: the .env value applies again"
                        className={buttonClass}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                )}
              </div>
              {!config.strict_mode && config.fallback_chain.length > 0 && (
                <ol className="space-y-2 mt-4">
                  {config.fallback_chain.map((name, idx) => (
                    <li key={name} className="flex items-center gap-3 text-sm text-fm-text-secondary">
                      <span className="w-5 h-5 flex items-center justify-center rounded-full bg-fm-elevated text-xs font-medium text-fm-text-tertiary">
                        {idx + 1}
                      </span>
                      {config.providers[name]?.display_name ?? name}
                    </li>
                  ))}
                </ol>
              )}
              {saveError && <p className="mt-3 text-sm text-fm-critical">{saveError}</p>}
            </div>

            {/* Stored keys nothing applies (retired names) */}
            {retired.length > 0 && (
              <div className="bg-fm-surface border border-fm-border rounded-fm-card p-6 mb-6">
                <h3 className="text-base font-semibold text-fm-text-primary mb-1">Retired Settings</h3>
                <p className="text-xs text-fm-text-tertiary mb-3">
                  Stored under names this version no longer reads: they apply to nothing.
                </p>
                <ul className="space-y-2">
                  {retired.map((key) => (
                    <li key={key} className="flex items-center justify-between gap-3 text-sm">
                      <code className="text-fm-text-secondary">{key}</code>
                      {!readonly && (
                        <button
                          onClick={() => void changeHere({ reset: [key] })}
                          disabled={saving}
                          className={buttonClass}
                        >
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Provider cards */}
            <div className="mb-8">
              <h3 className="text-base font-semibold text-fm-text-primary mb-4">Providers</h3>
              <div className="space-y-3">
                {Object.values(config.providers).map((provider) => (
                  <ProviderCard
                    key={provider.name}
                    provider={provider}
                    readonly={readonly}
                    keySource={sources[`${provider.name}_api_key`]}
                    onChange={change}
                  />
                ))}
              </div>
            </div>
          </>
        )}

        {/* Feature status */}
        {envStatus?.features && (
          <FeatureStatusPanel features={envStatus.features} readonly={readonly} />
        )}

        {/* Env status */}
        {envStatus && <EnvConfigStatusPanel status={envStatus} />}
      </main>
    </div>
  );
}
