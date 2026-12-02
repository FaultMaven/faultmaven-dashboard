/**
 * A closure reason's published meaning.
 *
 * Every closure label the Dashboard shows is the server's: a field of
 * `CaseDetail.outcome` (FaultMaven/faultmaven#2615), rendered verbatim. No
 * Dashboard source maps a `ClosureReason` to text; `reason` is read only to
 * branch on, or as this lookup's key. The contract publishes each value's meaning, and
 * `pnpm generate:api-types` vendors it in `src/types/contract-vocabularies.json`
 * (FaultMaven/faultmaven#2411).
 */

import contractVocabularies from '../../types/contract-vocabularies.json';

// A Map, so a prototype key such as `constructor` has no meaning.
const CLOSURE_MEANINGS = new Map<string, string>(
  contractVocabularies.ClosureReason.map(({ value, meaning }) => [value, meaning]),
);

/**
 * A closure reason's published meaning, or undefined for a reason the pinned
 * contract does not publish (one newer than the pin, or a retired one).
 */
export function closureMeaningFor(reason: string | null | undefined): string | undefined {
  return reason == null ? undefined : CLOSURE_MEANINGS.get(reason);
}
