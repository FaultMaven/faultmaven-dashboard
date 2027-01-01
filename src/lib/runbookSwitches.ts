/**
 * The two runbook switches, as the case page and the account menu share them.
 *
 * A case carries its own two values (`PUT /cases/{id}/runbook-use`), and an
 * account carries what its new cases start with (`PUT /auth/me/preferences`).
 * Both are set through `RunbookSwitchesForm`, and both writes go through
 * `saveOrConfirm`.
 */

import { APIError } from './knowledge/errors';

export interface RunbookSwitches {
  use_runbooks: boolean;
  use_builtin_runbooks: boolean;
}

export function sameSwitches(a: Partial<RunbookSwitches>, b: Partial<RunbookSwitches>): boolean {
  return a.use_runbooks === b.use_runbooks && a.use_builtin_runbooks === b.use_builtin_runbooks;
}

/** The server's refusal of a body it accepted moments ago. */
const DUPLICATE_REQUEST = 'DUPLICATE_REQUEST';

function isDuplicate(err: unknown): err is APIError {
  return err instanceof APIError && err.statusCode === 409 && err.errorCode === DUPLICATE_REQUEST;
}

/**
 * Send a write, and settle a `DUPLICATE_REQUEST` by reading what is stored.
 *
 * The server refuses a body it took within the last seconds, so off, on, off is
 * refused at the third save, which changed nothing. A repeat of the save that
 * is already in force is refused too, and there is nothing wrong then: when what is
 * stored is what was sent, the stored value is the answer. Otherwise the refusal
 * stands. Nothing is sent again by itself.
 */
export async function saveOrConfirm<T>(
  write: () => Promise<T>,
  read: () => Promise<T>,
  isWhatWasSent: (stored: T) => boolean,
): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (!isDuplicate(err)) throw err;
    let stored: T;
    try {
      stored = await read();
    } catch {
      throw err;
    }
    if (isWhatWasSent(stored)) return stored;
    throw err;
  }
}

/** What a save that did not happen says; the caller's own refusals come first. */
export function saveFailureMessage(err: unknown): string {
  if (isDuplicate(err)) {
    const n = err.retryAfter;
    return n === undefined
      ? 'Not saved yet. Try again in a moment.'
      : `Not saved yet. Try again in ${n} second${n === 1 ? '' : 's'}.`;
  }
  return err instanceof Error ? err.message : 'Could not save.';
}

/**
 * Which runbooks a case's investigation searches, in words that hold for every
 * reader. Never "your": the search covers what the case's DRIVER can read, and
 * most readers of a shared case are not its driver.
 */
export function runbookUseLabel({ use_runbooks, use_builtin_runbooks }: RunbookSwitches): string {
  if (!use_runbooks) return 'off';
  return use_builtin_runbooks ? 'on' : 'on, without the built-in ones';
}
