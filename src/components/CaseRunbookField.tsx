import { useCallback, useId, useRef, useState, type KeyboardEvent } from 'react';
import { setCaseRunbookUse } from '../lib/api';
import { APIError } from '../lib/knowledge/errors';
import { runbookUseLabel, sameSwitches, type RunbookSwitches } from '../lib/runbookSwitches';
import { RunbookSwitchesForm } from './RunbookSwitchesForm';

interface CaseRunbookFieldProps {
  caseId: string;
  /** The case's two values. Absent on a core older than contract 19.14.0. */
  values: Partial<RunbookSwitches>;
  /** The viewer drives the case, and it is open and not being deleted. */
  mayChange: boolean;
  /** Saved. The page applies the values at once, then re-reads the case. */
  onSaved: (caseId: string, values: RunbookSwitches) => void;
  /** What the page holds about the case is out of date: re-read it. */
  onCaseStale: (caseId: string) => void;
}

/**
 * The refusals that say the page is out of date, and the words for each.
 * `null`: the re-read itself shows what happened (no case, or one being deleted).
 */
function staleRefusal(err: unknown): string | null | undefined {
  if (!(err instanceof APIError)) return undefined;
  if (err.statusCode === 403) return 'You no longer drive this case.';
  if (err.statusCode === 404) return null;
  if (err.statusCode !== 409) return undefined;
  switch (err.errorCode) {
    case 'CASE_TERMINAL':
    case 'CASE_ARCHIVED':
      return 'This case is finished; its settings can no longer change.';
    case 'CASE_VERSION_CONFLICT':
      return 'The case changed. Try again.';
    case 'CASE_DELETE_IN_PROGRESS':
      return null;
    default:
      return undefined;
  }
}

const EDGE_GAP = 8;

/** Move the panel left as far as it would otherwise run past the window's edge. */
function keepInView(el: HTMLDivElement | null) {
  if (!el) return;
  const limit = document.documentElement.clientWidth - EDGE_GAP;
  const over = el.getBoundingClientRect().right - limit;
  if (over > 0) el.style.left = `${-over}px`;
}

/**
 * Whether the case's investigation uses runbooks, and the driver's control of it.
 *
 * Everyone who reads the case reads the line. Only its driver, and only while
 * the case is open, gets "Change". The page keys this field by case.
 */
export function CaseRunbookField({
  caseId,
  values,
  mayChange,
  onSaved,
  onCaseStale,
}: CaseRunbookFieldProps) {
  const [open, setOpen] = useState(false);
  // The values a save put in force: "Saved." holds only while they are shown.
  const [savedValues, setSavedValues] = useState<RunbookSwitches | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const panelId = useId();
  const lineRef = useRef<HTMLSpanElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  // While a save runs the panel stays open, so its outcome has a place to show.
  const savingRef = useRef(false);

  const [couldChange, setCouldChange] = useState(mayChange);
  if (couldChange !== mayChange) {
    setCouldChange(mayChange);
    if (mayChange) setRefusal(null); // handed back: "You no longer drive this case." is untrue now
    else setOpen(false);
  }

  // The control can go while focus is inside it (the case finished, or was
  // handed on). Focus then moves to the line, not to <body>. A ref cleanup runs
  // before the node is removed.
  const attachControl = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    return () => {
      if (el.contains(document.activeElement)) lineRef.current?.focus();
    };
  }, []);

  const { use_runbooks, use_builtin_runbooks } = values;
  if (use_runbooks === undefined || use_builtin_runbooks === undefined) return null;
  const stored: RunbookSwitches = { use_runbooks, use_builtin_runbooks };

  const close = () => {
    setOpen(false);
    toggleRef.current?.focus();
  };

  const save = async (next: RunbookSwitches) => {
    savingRef.current = true;
    let saved: RunbookSwitches;
    try {
      saved = await setCaseRunbookUse(caseId, next);
    } finally {
      savingRef.current = false;
    }
    onSaved(caseId, saved);
    setSavedValues(saved);
    close();
  };

  const onRefused = (err: unknown) => {
    const words = staleRefusal(err);
    if (words === undefined) return false;
    setRefusal(words);
    close();
    onCaseStale(caseId);
    return true;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && open && !savingRef.current) {
      e.stopPropagation();
      close();
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="case-runbook-field">
      <span title="The investigation searches the runbooks its driver can read.">
        Runbooks:{' '}
        <span
          ref={lineRef}
          tabIndex={-1}
          className="text-fm-text-secondary outline-none"
          data-testid="case-runbook-use"
        >
          {runbookUseLabel(stored)}
        </span>
      </span>

      {mayChange && (
        <div ref={attachControl} className="relative" onKeyDown={onKeyDown}>
          <button
            ref={toggleRef}
            type="button"
            aria-label="Change runbook use"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            onClick={() => {
              if (savingRef.current) return;
              setSavedValues(null);
              setRefusal(null);
              setOpen((o) => !o);
            }}
            className="px-2 py-0.5 text-xs text-fm-text-secondary border border-fm-border rounded-fm-btn hover:text-fm-accent hover:border-fm-accent/40 hover:bg-fm-accent/10 transition-colors"
          >
            Change
          </button>
          {open && (
            <div
              ref={keepInView}
              id={panelId}
              role="group"
              aria-label="Runbooks in this investigation"
              className="absolute left-0 z-10 mt-1 w-72 rounded-fm-card border border-fm-border bg-fm-surface p-3 shadow-lg"
            >
              <RunbookSwitchesForm
                stored={stored}
                useLabel="Use runbooks in this investigation"
                note="Applies from the next message."
                save={save}
                onRefused={onRefused}
                onCancel={close}
              />
            </div>
          )}
        </div>
      )}

      <span
        role="status"
        data-testid="case-runbook-status"
        className={refusal ? 'text-fm-critical' : 'text-fm-text-secondary'}
      >
        {refusal ?? (savedValues && sameSwitches(savedValues, stored) ? 'Saved.' : '')}
      </span>
    </span>
  );
}
