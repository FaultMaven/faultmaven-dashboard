import { useEffect, useState } from 'react';
import { getUserPreferences, saveUserPreferences, type UserPreferences } from '../lib/api';
import { saveOrConfirm, type RunbookSwitches } from '../lib/runbookSwitches';
import { RunbookSwitchesForm } from './RunbookSwitchesForm';

/**
 * What the signed-in account's new cases start with, in the account menu.
 *
 * A preference the account never saved is `null` and follows the deployment's
 * default, which is what the box then shows. Save sends `null` back for a box
 * the user left alone, so that one keeps following the deployment.
 *
 * Read when the menu opens. An account whose preferences cannot be read (an
 * older core, or a failed request) gets no section rather than boxes that
 * may be wrong.
 */
export function RunbookDefaults() {
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);

  useEffect(() => {
    let cancelled = false;
    getUserPreferences()
      .then((p) => {
        if (!cancelled) setPreferences(p);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!preferences) return null;

  const { defaults } = preferences;
  const inForce: RunbookSwitches = {
    use_runbooks: preferences.use_runbooks ?? defaults.use_runbooks,
    use_builtin_runbooks: preferences.use_builtin_runbooks ?? defaults.use_builtin_runbooks,
  };

  const save = async (next: RunbookSwitches) => {
    const keep = (key: keyof RunbookSwitches) =>
      next[key] === inForce[key] ? preferences[key] : next[key];
    const body = {
      use_runbooks: keep('use_runbooks'),
      use_builtin_runbooks: keep('use_builtin_runbooks'),
    };
    setPreferences(
      await saveOrConfirm(
        () => saveUserPreferences(body),
        getUserPreferences,
        (now) =>
          now.use_runbooks === body.use_runbooks &&
          now.use_builtin_runbooks === body.use_builtin_runbooks,
      ),
    );
  };

  return (
    <section aria-label="New cases" className="border-t border-fm-border px-4 py-3">
      <h3 className="mb-2 text-fm-xs uppercase tracking-wide text-fm-text-tertiary">New cases</h3>
      <RunbookSwitchesForm
        stored={inForce}
        useLabel="Use runbooks in investigations"
        note="Cases you already have keep their own setting."
        save={save}
      />
    </section>
  );
}
