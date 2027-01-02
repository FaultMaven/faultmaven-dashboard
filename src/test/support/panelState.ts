import { PANEL_STORAGE_NAMESPACE } from '../../lib/copilot/panelStorage';

/**
 * What the chat panel keeps of an account in this page's `localStorage`, for the suites that
 * seed or read it. Each value names its account.
 *
 * The package's names and versions are spelled out: this app reaches the package by its
 * entry only. A seed in another shape is ignored, so a test that only looks for its absence
 * would pass. Two tests fail then, in which a panel takes its own account's seeds: "his own
 * is there" (signOutOfThePage) and "this account's own are taken" (realPanelMounts).
 */
interface PanelState {
  conversations: Record<string, unknown[]>;
  conversationTitles: Record<string, string>;
  pinnedCases: string[];
}

const put = (key: string, value: unknown) =>
  localStorage.setItem(`${PANEL_STORAGE_NAMESPACE}${key}`, JSON.stringify(value));

/** `owner`'s conversations, titles and pins; what `part` leaves out is empty. */
export const putPanelState = (owner: string, part: Partial<PanelState> = {}) =>
  put('faultmaven_panel_state', {
    owner,
    conversationCacheVersion: 5,
    conversations: {},
    conversationTitles: {},
    titleSources: {},
    pinnedCases: [],
    idMappings: { optimisticToReal: {}, realToOptimistic: {} },
    ...part,
  });

/** The case `owner` had open last. */
export const putOpenCase = (owner: string, caseId: string) => put('faultmaven_current_case', { owner, caseId });

/** The page of the case list `owner`'s panel read last, just now. */
export const putCaseList = (owner: string, cases: unknown[]) =>
  put('faultmaven_case_cache', { owner, cases, timestamp: Date.now(), version: 3 });

/** The record of whose the whole is, which decides who may write. */
export const putDataOwner = (owner: string) => put('faultmaven_data_owner_id', owner);

/** Whose state is stored, and its titles; `null` when there is none. */
export function savedTitles(): { owner: string; titles: Record<string, string> } | null {
  const raw = localStorage.getItem(`${PANEL_STORAGE_NAMESPACE}faultmaven_panel_state`);
  if (raw === null) return null;
  const { owner, conversationTitles } = JSON.parse(raw) as PanelState & { owner: string };
  return { owner, titles: conversationTitles };
}
