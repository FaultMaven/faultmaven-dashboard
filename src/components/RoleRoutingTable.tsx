import { useEffect, useRef, useState } from 'react';
import type { LLMConfigUpdate, LLMProvider, LLMRole, LLMRoleRouting } from '../types/llm';

const ROLE_LABELS: Record<LLMRole, string> = {
  chat: 'Chat',
  classifier: 'Classifier',
  synthesis: 'Synthesis',
  knowledge: 'Knowledge',
  da: 'Deep analysis',
  structured_output: 'Structured output',
};

/**
 * Roles that, with neither their provider nor their model set, take another
 * role's route whole (core `resolve_role`): structured output takes chat's,
 * deep analysis takes structured output's.
 */
const CHAIN_PARENT: Partial<Record<LLMRole, LLMRole>> = {
  structured_output: 'chat',
  da: 'structured_output',
};

/** The role an inherited row follows, from the variable that decided it. */
function followedRole(route: LLMRoleRouting): LLMRole {
  return route.provider_key === 'STRUCTURED_OUTPUT_PROVIDER' ? 'structured_output' : 'chat';
}

/**
 * The (provider, model) a role runs with this pair stored, in core's order
 * (`resolve_role`): chat runs its model, else its provider's default; a chain
 * role with neither set takes its parent's route whole; another role runs its
 * own model, else its provider's role default (not for chain roles), else
 * chat's model on chat's provider, else that provider's default. A blank
 * provider is chat's. Reads the other roles as the server last reported them.
 */
function resolvePair(
  role: LLMRole,
  provider: string,
  model: string,
  routes: LLMRoleRouting[],
  providers: Record<string, LLMProvider>,
): { provider: string; model: string } {
  if (role === 'chat') return { provider, model: model || providers[provider]?.default_model || '' };
  const chat = routes.find((r) => r.role === 'chat');
  const parent = CHAIN_PARENT[role];
  if (parent && provider === '' && model === '') {
    const whole = routes.find((r) => r.role === parent);
    if (whole) return { provider: whole.provider, model: whole.model };
  }
  const used = provider || chat?.provider || '';
  if (model) return { provider: used, model };
  const roleDefault = parent ? undefined : providers[used]?.role_defaults?.[role];
  if (roleDefault) return { provider: used, model: roleDefault };
  if (used === chat?.provider) return { provider: used, model: chat.model };
  return { provider: used, model: providers[used]?.default_model ?? '' };
}

/** The `.env` variables a role's pair is set by: `<ROLE>_PROVIDER`, `<ROLE>_MODEL`. */
function roleVariables(role: LLMRole): [string, string] {
  const upper = role.toUpperCase();
  return [`${upper}_PROVIDER`, `${upper}_MODEL`];
}

interface RoleRoutingTableProps {
  routes: LLMRoleRouting[];
  providers: Record<string, LLMProvider>;
  /** `config_sources`: which stored keys hold a row ('admin-override'). */
  sources: Record<string, string>;
  readonly: boolean;
  /** Sends one write; throws the server's reason when it is refused. */
  onChange: (update: LLMConfigUpdate) => Promise<void>;
}

export function RoleRoutingTable({ routes, providers, sources, readonly, onChange }: RoleRoutingTableProps) {
  return (
    <div className="bg-fm-surface border border-fm-border rounded-fm-card p-6 mb-6">
      <h3 className="text-base font-semibold text-fm-text-primary mb-1">Roles</h3>
      <p className="text-xs text-fm-text-tertiary mb-4">
        {readonly
          ? 'Each role runs one provider and model. Set a role in the .env file and restart the server to change it.'
          : 'Each role runs one provider and model. A role with no provider of its own follows chat.'}
      </p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-fm-text-tertiary">
            <th className="font-medium pb-2">Role</th>
            <th className="font-medium pb-2">Provider</th>
            <th className="font-medium pb-2">Model</th>
            <th className="font-medium pb-2">Source</th>
            <th className="pb-2" />
          </tr>
        </thead>
        <tbody>
          {routes.map((route) => (
            <RoleRow
              key={route.role}
              route={route}
              providers={providers}
              routes={routes}
              sources={sources}
              readonly={readonly}
              onChange={onChange}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface RoleRowProps {
  route: LLMRoleRouting;
  providers: Record<string, LLMProvider>;
  routes: LLMRoleRouting[];
  sources: Record<string, string>;
  readonly: boolean;
  onChange: (update: LLMConfigUpdate) => Promise<void>;
}

function RoleRow({ route, providers, routes, sources, readonly, onChange }: RoleRowProps) {
  const { role } = route;
  const providerKey = `${role}_provider`;
  const modelKey = `${role}_model`;
  const stored = [providerKey, modelKey].filter((k) => sources[k] === 'admin-override');
  // Never true for chat: the server reports the anchor's source, not 'inherited'.
  const follows = route.provider_source === 'inherited';
  // The provider select's value: '' is "inherit" (never offered for chat).
  const initialProvider = follows ? '' : route.provider;
  // The model select's value: the role's own model, '' when none decides it
  // (an inherited or default model is not this role's setting).
  const initialModel = route.model_key === `${role.toUpperCase()}_MODEL` ? route.model : '';
  const chat = routes.find((r) => r.role === 'chat');

  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState(initialProvider);
  const [model, setModel] = useState(initialModel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A reload (this row's save or another's) replaces the route: an editor
  // left open would compare stale values with it, so it closes. Only on a
  // change: on mount the effect can land after a first click on Edit.
  const shown = useRef(route);
  useEffect(() => {
    if (shown.current !== route) {
      shown.current = route;
      setEditing(false);
    }
  }, [route]);

  // The model control and its list follow the provider select only, never
  // the model being typed (that would swap the control under the cursor): a
  // model set without a provider runs on chat's provider.
  const listProvider = provider || chat?.provider || '';
  const detail = providers[listProvider];
  const choices = detail?.available_models ?? [];
  const runs = resolvePair(role, provider, model, routes, providers);

  const startEdit = () => {
    setProvider(initialProvider);
    setModel(initialModel);
    setError(null);
    setEditing(true);
  };

  const run = async (update: LLMConfigUpdate) => {
    setBusy(true);
    setError(null);
    try {
      await onChange(update);
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setBusy(false);
    }
  };

  const save = () => {
    // A provider change always carries the model (blank: the provider's
    // default); the server would blank a stored model a provider is sent
    // without, so sending it explicitly says the same thing out loud.
    if (provider !== initialProvider) {
      void run({ roles: { [role]: { provider, model } } });
    } else if (model !== initialModel) {
      void run({ roles: { [role]: { model } } });
    } else {
      setEditing(false);
    }
  };

  const onProviderChange = (next: string) => {
    setProvider(next);
    setModel(''); // a new provider starts at its default
  };

  const [providerVar, modelVar] = roleVariables(role);
  const sourceLabel = stored.length > 0 ? 'admin override' : 'from .env';
  const display = providers[route.provider]?.display_name ?? route.provider;

  if (editing && !readonly) {
    const selectClass =
      'px-2 py-1 bg-fm-surface-alt border border-fm-border rounded-fm-input text-fm-text-primary text-xs';
    return (
      <tr className="border-t border-fm-border align-top">
        <td className="py-2 pr-3 text-fm-text-primary">{ROLE_LABELS[role]}</td>
        <td className="py-2 pr-3">
          <select
            aria-label={`${ROLE_LABELS[role]} provider`}
            value={provider}
            onChange={(e) => onProviderChange(e.target.value)}
            className={selectClass}
          >
            {role !== 'chat' && <option value="">Not set (inherit)</option>}
            {Object.values(providers).map((p) => (
              <option key={p.name} value={p.name}>
                {p.display_name}
              </option>
            ))}
          </select>
        </td>
        <td className="py-2 pr-3">
          {detail?.open_catalogue ? (
            <>
              <input
                aria-label={`${ROLE_LABELS[role]} model`}
                list={`models-${role}`}
                value={model}
                onChange={(e) => setModel(e.target.value.trim())}
                placeholder="Default"
                className={selectClass}
              />
              <datalist id={`models-${role}`}>
                {choices.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </>
          ) : (
            <select
              aria-label={`${ROLE_LABELS[role]} model`}
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className={selectClass}
            >
              <option value="">Default</option>
              {model !== '' && !choices.includes(model) && (
                <option value={model}>{model} (not in the model list)</option>
              )}
              {choices.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          <p className="mt-1 text-xs text-fm-text-tertiary">
            Runs: {providers[runs.provider]?.display_name ?? runs.provider} / {runs.model || 'no model'}
          </p>
          {error && <p className="mt-1 text-xs text-fm-critical">{error}</p>}
        </td>
        <td className="py-2 pr-3" />
        <td className="py-2 text-right whitespace-nowrap">
          <button
            onClick={save}
            disabled={busy}
            className="px-2 py-1 text-xs font-medium text-white bg-fm-accent rounded-fm-btn hover:brightness-110 disabled:opacity-50"
          >
            {busy ? 'Saving...' : 'Save'}
          </button>
          <button
            onClick={() => setEditing(false)}
            disabled={busy}
            className="ml-2 px-2 py-1 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated"
          >
            Cancel
          </button>
        </td>
      </tr>
    );
  }

  return (
    <tr className="border-t border-fm-border align-top">
      <td className="py-2 pr-3 text-fm-text-primary">{ROLE_LABELS[role]}</td>
      <td className="py-2 pr-3 text-fm-text-secondary">
        {display}
        {follows && (
          <span className="ml-2 text-xs text-fm-text-tertiary">
            follows {ROLE_LABELS[followedRole(route)].toLowerCase()}
          </span>
        )}
        {!route.provider_initialized && (
          <span className="ml-2 text-xs text-fm-critical">not configured</span>
        )}
      </td>
      <td className="py-2 pr-3 text-fm-text-secondary">
        {route.model || 'Default'}
        {route.model_source === 'spec-default' && route.model && (
          <span className="ml-2 text-xs text-fm-text-tertiary">default</span>
        )}
        {route.model_listed === false && (
          <span className="ml-2 text-xs text-fm-warning" title="The model spec file does not list this model for its provider">
            not in the model list
          </span>
        )}
      </td>
      <td className="py-2 pr-3 text-xs text-fm-text-tertiary">{sourceLabel}</td>
      <td className="py-2 text-right whitespace-nowrap">
        {readonly ? (
          <span className="text-xs text-fm-text-tertiary" title="Edit the .env file, then restart the server">
            {providerVar} / {modelVar}
          </span>
        ) : (
          <>
            <button
              onClick={startEdit}
              className="px-2 py-1 text-xs font-medium text-fm-accent border border-fm-accent/30 rounded-fm-btn hover:bg-fm-accent/10"
            >
              Edit
            </button>
            {stored.length > 0 && (
              <button
                onClick={() => void run({ reset: stored })}
                disabled={busy}
                title="Remove the stored setting: the .env value applies again"
                className="ml-2 px-2 py-1 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated disabled:opacity-50"
              >
                Reset
              </button>
            )}
            {error && <p className="mt-1 text-xs text-fm-critical whitespace-normal">{error}</p>}
          </>
        )}
      </td>
    </tr>
  );
}
