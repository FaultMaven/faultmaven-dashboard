import { useEffect, useRef, useState, type Ref } from 'react';
import { ConfirmDialog } from './ConfirmDialog';
import { deleteCase, getCaseRecord, unshareCaseFromTeam } from '../lib/api';
import { APIError } from '../lib/knowledge/errors';
import { saveText } from '../lib/ui/saveText';

/** A record can be 32 MiB, and one text node of that size freezes the tab. */
const SHOWN_CHARACTERS = 200_000;

const BUTTON =
  'px-3 py-1.5 text-xs text-fm-text-secondary border border-fm-border rounded-fm-btn hover:text-fm-accent hover:border-fm-accent/40 hover:bg-fm-accent/10 transition-colors disabled:opacity-50';
const HEADING = 'text-xs font-semibold uppercase tracking-wide text-fm-text-tertiary';

function deleteFailure(err: unknown): string {
  const answer = err instanceof APIError ? err : null;
  if (answer?.errorCode === 'CASE_WORK_IN_PROGRESS') return 'This case is in use right now. Try again in a minute.';
  if (answer?.statusCode === 503) return 'The case could not be deleted. Nothing was removed. Try again.';
  return err instanceof Error ? err.message : 'The case could not be deleted.';
}

interface ArchivedCaseProps {
  caseId: string;
  sharedTeamIds: string[];
  /** team_id → name; a team the viewer has left has none. */
  teamsById: Map<string, string>;
  /** Removing a share and deleting are the creator's (ADR-020 D2). */
  viewerIsCreator: boolean;
  deleting: boolean;
  /** Reads the case again; settles when that read has. */
  onStale: () => Promise<void>;
  onDeleted: (caseId: string) => void;
  /** The creator's controls: the page moves focus out of them when `deleting` withholds them. */
  controlsRef: Ref<HTMLDivElement>;
}

/**
 * An archived case's record, and the two writes its creator keeps. The page
 * mounts it, keyed by case, in place of the tabs and the dock. The record is a
 * text node and nothing else: never Markdown, never HTML.
 */
export function ArchivedCase({
  caseId, sharedTeamIds, teamsById, viewerIsCreator, deleting, onStale, onDeleted, controlsRef,
}: ArchivedCaseProps) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  /** Why the last removal or delete did not happen. */
  const [refusal, setRefusal] = useState<string | null>(null);
  // Takes the focus of a control that goes away under it, so that it is not lost to <body>.
  const rootRef = useRef<HTMLElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  // Closed, not just hidden: it must not reopen by itself when `deleting` clears.
  if (deleting && confirming) setConfirming(false);

  useEffect(() => {
    let stopped = false;
    getCaseRecord(caseId)
      .then((record) => {
        if (!stopped) setText(record.text);
      })
      .catch(async (err: unknown) => {
        // 404: the archiving was undone, or the case is gone. The case itself
        // says which, and the page then replaces this view.
        if (!stopped && err instanceof APIError && err.statusCode === 404) await onStale();
        if (!stopped) setFailed(true);
      });
    return () => {
      stopped = true;
    };
  }, [caseId, attempt, onStale]);

  const readAgain = () => {
    setFailed(false);
    setAttempt((n) => n + 1);
    rootRef.current?.focus();
  };

  const removeShare = async (teamId: string) => {
    setBusy(true);
    setRefusal(null);
    try {
      await unshareCaseFromTeam(caseId, teamId);
      setRemoved((ids) => [...ids, teamId]);
      rootRef.current?.focus();
    } catch (err) {
      setRefusal(err instanceof Error ? err.message : 'Failed to unshare case from team');
    }
    setBusy(false);
    void onStale();
  };

  const closeConfirm = () => {
    setConfirming(false);
    deleteRef.current?.focus();
  };
  const confirmDelete = async () => {
    setRefusal(null);
    try {
      await deleteCase(caseId);
      onDeleted(caseId);
    } catch (err) {
      setRefusal(deleteFailure(err));
      closeConfirm();
      void onStale();
    }
  };

  const teamIds = sharedTeamIds.filter((id) => !removed.includes(id));
  const nameOf = (id: string) => teamsById.get(id) ?? 'Team';

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      aria-label="Archived case"
      className="bg-fm-surface rounded-fm-card border border-fm-border p-5 mb-5 space-y-5 outline-none"
    >
      {viewerIsCreator && !deleting && (
        <div ref={controlsRef}>
          {teamIds.length > 0 && <h3 className={HEADING}>Shared with</h3>}
          <ul className="my-2 space-y-2">
            {teamIds.map((id) => (
              <li key={id} className="flex items-center gap-3 text-sm text-fm-text-primary">
                {nameOf(id)}
                <button
                  type="button"
                  aria-label={`Remove ${nameOf(id)}`}
                  disabled={busy}
                  onClick={() => void removeShare(id)}
                  className={BUTTON}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <button ref={deleteRef} type="button" onClick={() => setConfirming(true)} className={BUTTON}>
            Delete case
          </button>
          {refusal && <p role="alert" className="mt-2 text-xs text-fm-critical">{refusal}</p>}
          <ConfirmDialog
            isOpen={confirming}
            title="Delete this case?"
            message="Its record and its files are removed for everyone who can read it. This cannot be undone."
            confirmLabel="Delete case"
            onConfirm={confirmDelete}
            onCancel={closeConfirm}
          />
        </div>
      )}

      <h3 className={HEADING}>Record</h3>
      {text === null && !failed && <p className="text-sm text-fm-text-tertiary">Loading record...</p>}
      {failed && (
        <div role="alert" className="flex items-center gap-3 text-sm text-fm-critical">
          The record could not be loaded.
          <button type="button" onClick={readAgain} className={BUTTON}>Try again</button>
        </div>
      )}
      {text !== null && (
        <>
          <button
            type="button"
            onClick={() => saveText(`case_${caseId}.txt`, text, 'text/plain;charset=utf-8')}
            className={BUTTON}
          >
            Download record
          </button>
          <pre
            data-testid="case-record"
            tabIndex={0}
            className="max-h-[70vh] overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs text-fm-text-primary"
          >
            {text.slice(0, SHOWN_CHARACTERS)}
          </pre>
          {text.length > SHOWN_CHARACTERS && (
            <p className="text-sm text-fm-text-secondary">
              This is the start of the record. Download it to read the rest.
            </p>
          )}
        </>
      )}
    </section>
  );
}
