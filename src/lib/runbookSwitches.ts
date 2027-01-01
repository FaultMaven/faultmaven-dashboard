/**
 * The two runbook switches, as the case page and the account menu share them.
 *
 * A case carries its own two values (`PUT /cases/{id}/runbook-use`), and an
 * account carries what its new cases start with (`PUT /auth/me/preferences`).
 * Both are set through `RunbookSwitchesForm`.
 */

export interface RunbookSwitches {
  use_runbooks: boolean;
  use_builtin_runbooks: boolean;
}

export function sameSwitches(a: Partial<RunbookSwitches>, b: Partial<RunbookSwitches>): boolean {
  return a.use_runbooks === b.use_runbooks && a.use_builtin_runbooks === b.use_builtin_runbooks;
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
