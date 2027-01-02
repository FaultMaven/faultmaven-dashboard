import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { RunbookSwitches } from '../lib/runbookSwitches';

interface RunbookSwitchesFormProps {
  /** The values in force. A box the user has not touched follows them. */
  stored: RunbookSwitches;
  /** The first box's words; the second box is the same everywhere. */
  useLabel: string;
  note: string;
  /** Write `next`. A rejection is shown here, unless `onRefused` takes it. */
  save: (next: RunbookSwitches) => Promise<void>;
  /** True when the caller has dealt with the refusal and this form says nothing. */
  onRefused?: (err: unknown) => boolean;
  /** Cancel was pressed; the boxes are already back at the stored values. */
  onCancel?: () => void;
}

/**
 * The two runbook switches with an explicit Save.
 *
 * Save, not a write per click: the two values are one choice, and a case's
 * investigation reads them at its next message.
 *
 * The second box has no effect while the first is off, so it is disabled then.
 * It keeps its value, and the value is sent.
 */
export function RunbookSwitchesForm({
  stored,
  useLabel,
  note,
  save,
  onRefused,
  onCancel,
}: RunbookSwitchesFormProps) {
  const [touched, setTouched] = useState<Partial<RunbookSwitches>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const noteId = useId();
  const builtinNoteId = useId();
  const liveRef = useRef(true);
  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
    };
  }, []);

  const shown: RunbookSwitches = { ...stored, ...touched };
  const changed =
    shown.use_runbooks !== stored.use_runbooks ||
    shown.use_builtin_runbooks !== stored.use_builtin_runbooks;

  const set = (key: keyof RunbookSwitches, value: boolean) => {
    if (busy) return; // what is being saved is what the boxes show
    setStatus(null);
    setTouched((prev) => ({ ...prev, [key]: value }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      await save(shown);
      if (!liveRef.current) return;
      setTouched({});
      setStatus({ text: 'Saved.', tone: 'info' });
    } catch (err) {
      if (onRefused?.(err) || !liveRef.current) return;
      setStatus({ text: err instanceof Error ? err.message : 'Could not save.', tone: 'error' });
    } finally {
      if (liveRef.current) setBusy(false);
    }
  };

  const canCancel = !busy && (changed || onCancel !== undefined);
  const cancel = () => {
    if (!canCancel) return;
    setTouched({});
    setStatus(null);
    onCancel?.();
  };

  const box = (key: keyof RunbookSwitches, label: string, disabled: boolean, describedBy: string) => (
    <label
      className={`flex items-start gap-3 text-sm ${
        disabled ? 'text-fm-text-tertiary' : 'cursor-pointer text-fm-text-primary'
      }`}
    >
      <input
        type="checkbox"
        checked={shown[key]}
        disabled={disabled}
        onChange={(e) => set(key, e.target.checked)}
        aria-describedby={describedBy}
        className="mt-0.5 accent-fm-accent"
      />
      <span className="min-w-0">{label}</span>
    </label>
  );

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-2">
      {box('use_runbooks', useLabel, false, noteId)}
      {box(
        'use_builtin_runbooks',
        'Include the built-in runbooks',
        !shown.use_runbooks,
        `${builtinNoteId} ${noteId}`,
      )}
      <p id={builtinNoteId} className="pl-7 text-fm-xs text-fm-text-tertiary">
        Checked against vendor documentation, but their commands were not run.
      </p>
      <p id={noteId} className="text-fm-xs text-fm-text-tertiary">
        {note}
      </p>
      <div className="flex items-center gap-2">
        {/* `aria-disabled`, not `disabled`, and never unmounted: the handlers do
            the refusing, and a button that is disabled or removed drops the
            focus of the person who just pressed it. */}
        <button
          type="submit"
          aria-disabled={!changed || busy}
          className="rounded-fm-btn bg-fm-accent px-2.5 py-1 text-xs font-medium text-white hover:brightness-110 aria-disabled:cursor-default aria-disabled:opacity-50"
        >
          {busy ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          aria-disabled={!canCancel}
          onClick={cancel}
          className="rounded-fm-btn border border-fm-border px-2.5 py-1 text-xs text-fm-text-secondary hover:bg-fm-elevated aria-disabled:cursor-default aria-disabled:opacity-50"
        >
          Cancel
        </button>
      </div>
      <p
        role="status"
        className={`text-fm-xs ${status?.tone === 'error' ? 'text-fm-critical' : 'text-fm-text-secondary'}`}
      >
        {status?.text ?? ''}
      </p>
    </form>
  );
}
