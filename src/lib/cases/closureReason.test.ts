/**
 * A closure reason's meaning is the contract's, vendored by
 * `pnpm generate:api-types` (FaultMaven/faultmaven#2411). Its label is the
 * server's `CaseDetail.outcome.closure.title` (#2615), so nothing here maps a
 * reason to text.
 */

import { describe, it, expect } from 'vitest';
import vocabularies from '../../types/contract-vocabularies.json';
import { closureMeaningFor } from './closureReason';

describe('closureMeaningFor', () => {
  it('reads every published reason its published meaning, verbatim', () => {
    for (const { value, meaning } of vocabularies.ClosureReason) {
      expect(closureMeaningFor(value)).toBe(meaning);
    }
  });

  it('has no meaning for a reason the pinned contract does not publish', () => {
    // A case can still carry a retired value, and the backend can add a reason
    // before this build ships: the server's title still shows.
    expect(closureMeaningFor('closed_after_investigation')).toBeUndefined();
  });

  it('has none for null, undefined, the empty string or a prototype key', () => {
    for (const reason of [null, undefined, '', 'constructor']) {
      expect(closureMeaningFor(reason)).toBeUndefined();
    }
  });
});
