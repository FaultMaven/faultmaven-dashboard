import type { components } from './api.generated';
import type { GuardNarrowing } from './contractGuards';

// ============================================================================
// LLM configuration types, bound to the pinned contract (#165)
// ============================================================================
//
// These were restated by hand, so `api-types-drift` could not see them: it
// regenerates from the pinned ref, finds no diff, and stays green while this
// app reads fields the adopted contract does not contain.
//
// ‼ THE NARROWED UNIONS ARE KEPT ON PURPOSE. The contract types
// `primary_provider`, `state`, `deployment` and friends as bare `string`,
// because that is what FastAPI publishes for them. The UI switches on the
// members — a provider picker, a state badge — so binding them straight to
// `string` would be a DOWNGRADE that removes exhaustiveness checking from
// every consumer. Bind the names, keep the guarantees the app relies on.
//
// The idiom for that is `Omit<Wire, K> & { K: Narrowed }`, as `types/cases.ts`
// already does. It leaves a hole — `Omit` does not catch the rename it looks
// like it catches — which `GuardNarrowing` at the bottom closes.

/** Providers the router can route to. Narrower than the contract's `string`. */
export type ProviderName =
  | 'anthropic'
  | 'openai'
  | 'azure'
  | 'gemini'
  | 'fireworks'
  | 'groq'
  | 'huggingface'
  | 'cohere'
  | 'openrouter'
  | 'local';

export type ProviderState = 'not_configured' | 'configured' | 'active';

/**
 * What `primary_provider` can actually be.
 *
 * ‼ `"none"` is a real value, not a placeholder: the backend computes
 * `primary = fallback_chain[0] if fallback_chain else "none"`. A cloud account
 * with no initialised provider gets it — and that is exactly the account whose
 * `config_readonly` is false, so it is the one rendering the editable select.
 * Leaving it out of the union hid a real state from every consumer.
 */
export type PrimaryProvider = ProviderName | 'none';

/** One provider's live state, from `GET /admin/llm/config`. */
export type LLMProvider = Omit<components['schemas']['LLMProviderDetail'], 'name' | 'state'> & {
  name: ProviderName;
  state: ProviderState;
};

/** `GET /api/v1/admin/llm/config`. */
export type LLMConfig = Omit<
  components['schemas']['LLMConfigResponse'],
  'deployment' | 'primary_provider' | 'fallback_chain' | 'providers' | 'role_routing'
> & {
  deployment: 'standalone' | 'cloud';
  primary_provider: PrimaryProvider;
  fallback_chain: ProviderName[];
  providers: Record<string, LLMProvider>;
  role_routing?: LLMRoleRouting[];
};

/** The roles a provider and model pair is set for (`role_routing[].role`). */
export type LLMRole =
  | 'chat'
  | 'classifier'
  | 'synthesis'
  | 'knowledge'
  | 'da'
  | 'structured_output';

/** One role's resolved provider and model, with where each came from. */
export type LLMRoleRouting = Omit<components['schemas']['LLMRoleRouting'], 'role'> & {
  role: LLMRole;
};

/**
 * `PUT /api/v1/admin/llm/config` — the request body: role pairs, strict mode,
 * stored keys to reset, and one provider's API key. The server refuses any
 * field it does not declare.
 */
export type LLMConfigUpdate = Omit<
  components['schemas']['LLMConfigUpdateRequest'],
  'provider_name' | 'roles'
> & {
  provider_name?: ProviderName | null;
  roles?: Partial<Record<LLMRole, components['schemas']['LLMRolePairUpdate']>>;
};

/**
 * `PUT /api/v1/admin/llm/config` — the answer. `applied: false` means the
 * write was stored but this replica's reload refused it; `message` says why.
 */
export type LLMConfigUpdateResult = components['schemas']['LLMConfigUpdateResponse'];

/** `POST /api/v1/admin/llm/config/test`. */
export type ProviderConnectionTestResult = components['schemas']['LLMConnectionTestResponse'];

/** One feature's configuration state, inside `EnvConfigStatus`. */
export type FeatureStatus = components['schemas']['FeatureStatus'];

/**
 * `GET /api/v1/admin/config/status`.
 *
 * ‼ ONLY `auth_mode` and `deployment` are narrowed, and that is a correction.
 * The hand-written type this replaces also narrowed `db_backend`,
 * `session_storage` and `vector_storage` — and all three unions were FALSE
 * against the running backend, which sends descriptive strings:
 *
 *   session_storage  "fakeredis (inmemory)"                          not 'inmemory'
 *   vector_storage   "chromadb (persistent, split: kb + evidence)"   not 'chromadb'
 *
 * What each field may say is the server's to document — the field descriptions
 * in the API reference (`docs/reference/api/openapi.json` in the API repo) —
 * not this file's; restating how the server derives a value here goes stale the
 * first time the server changes it.
 *
 * Nothing switches on them (`EnvConfigStatusPanel` renders the raw string), so
 * the lie was invisible — and would have stayed invisible until the first
 * exhaustive `switch`, which would then have missed every real value. The
 * contract's `string` is the honest type. A narrowing is a claim about what
 * the server sends, so it has to be checked against the server, not inherited
 * from whoever wrote it first.
 */
export type EnvConfigStatus = Omit<
  components['schemas']['EnvConfigStatusResponse'],
  'auth_mode' | 'deployment'
> & {
  auth_mode: 'local' | 'oauth';
  deployment: 'standalone' | 'cloud';
};

// ============================================================================
// Compile-time guards
// ============================================================================
//
// One `GuardNarrowing` per narrowing, applying BOTH halves of the check — the
// overridden key still existing on the wire, and its type still being a
// supertype of the narrowed one. The helper and the reasoning live in
// `types/contractGuards.ts`; the short version is that `Omit` is blind to the
// rename it looks like it catches, so the keys half is not optional.
//
// These live in an app file, not a test, so the app's own typecheck enforces
// them (see `types/contractGuards.ts`). They erase completely.
export type LlmTypeGuards = {
  provider: GuardNarrowing<components['schemas']['LLMProviderDetail'], LLMProvider>;
  config: GuardNarrowing<components['schemas']['LLMConfigResponse'], LLMConfig>;
  update: GuardNarrowing<components['schemas']['LLMConfigUpdateRequest'], LLMConfigUpdate>;
  route: GuardNarrowing<components['schemas']['LLMRoleRouting'], LLMRoleRouting>;
  env: GuardNarrowing<components['schemas']['EnvConfigStatusResponse'], EnvConfigStatus>;
};
