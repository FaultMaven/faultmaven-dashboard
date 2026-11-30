import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAvailableScopes } from '../hooks/useAvailableScopes';
import { useCapabilities } from '../hooks/useCapabilities';
import { logoutAuth, uploadDocument } from '../lib/api';
import { canWriteDocument } from '../lib/knowledge/writePolicy';
import {
  convertDocument,
  updateDraft,
  verifyDraft,
  verifyBatch,
  deleteDraft,
  createRunbookManually,
  type RunbookCreateInput,
  listAllDrafts,
  getConversion,
  scanForRunbooks,
  ConversionAPIError,
  BATCH_VERIFY_STATUSES,
} from '../lib/knowledge/conversion';
import type {
  ScanResult,
  ConversionResponse,
  ConversionDraft,
  ConversionErrorInfo,
  DraftSummary,
  BatchDraftRef,
  BatchVerifyResponse,
  BatchVerifyItemResult,
  BatchVerifyStatus,
} from '../lib/knowledge/conversion';
import { UploadZone } from '../components/UploadZone';
import { UploadModal } from '../components/UploadModal';
import { DocumentList } from '../components/DocumentList';
import { PageHeader } from '../components/PageHeader';
import { PaginationControls } from '../components/PaginationControls';
import { ConvertUpload } from '../components/ConvertUpload';
import { ConversionResults } from '../components/ConversionResults';
import { DraftEditor } from '../components/DraftEditor';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CreateRunbookForm } from '../components/CreateRunbookForm';
import type { PublishableScope } from '../lib/auth';
import { RUNBOOK_SEVERITIES } from '../lib/knowledge/runbookVocabulary';
import { useKBList, type KnowledgeScope } from '../hooks/useKBList';
import { debounce } from '../utils/debounce';
import { useAuth } from '../context/AuthContext';
import { APIError, NetworkError } from '../lib/knowledge/errors';
import { describeUploadError } from '../lib/knowledge/kb';
import { IDEMPOTENCY_KEY_REUSE, IDEMPOTENCY_REPLAY_UNAVAILABLE, kbSubmissionKeys } from '../lib/knowledge/submissionKey';

const inputClass =
  'w-full px-3 py-2 bg-fm-surface-alt border border-fm-border rounded-fm-input text-fm-text-primary placeholder:text-fm-text-tertiary focus:ring-2 focus:ring-fm-accent focus:border-transparent transition-colors';

// =============================================================================
// Main tab type
// =============================================================================

type KBTab = 'documents' | 'drafts';

// =============================================================================
// "+ New" Dropdown
// =============================================================================

interface NewDropdownProps {
  // No `isAdmin`: every item here is available to every authenticated user.
  // The operator role gates the GLOBAL scope inside each flow, not the menu.
  onUpload: () => void;
  onConvert: () => void;
  onManual: () => void;
}

function NewDropdown({ onUpload, onConvert, onManual }: NewDropdownProps) {
  const [open, setOpen] = useState(false);

  // All three are input methods for the same act — authoring a runbook — and
  // each gates only the GLOBAL scope on the operator role, because global is the
  // platform tier every tenant reads. "Add Runbook" used to be the exception:
  // its route was operator-only AND always published globally, so uploading a
  // finished file was a privilege rather than a way of writing one, and a user
  // holding a `.md` had nowhere to put it (FaultMaven/faultmaven#1377).
  const items = [
    { label: 'Add Runbook', description: 'Upload a finished runbook file', onClick: onUpload },
    { label: 'Convert to Runbook', description: 'AI extracts runbooks from a document', onClick: onConvert },
    { label: 'Write Runbook', description: 'Create from the standard template', onClick: onManual },
  ];

  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-fm-accent rounded-fm-btn hover:brightness-110 transition-colors"
      >
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
        </svg>
        New
        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 mt-2 w-64 bg-fm-surface border border-fm-border rounded-fm-card shadow-fm-card z-50">
            {items.map((item) => (
              <button
                key={item.label}
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
                className="w-full text-left px-4 py-3 hover:bg-fm-surface-alt transition-colors first:rounded-t-fm-card last:rounded-b-fm-card"
              >
                <p className="text-sm font-medium text-fm-text-primary">{item.label}</p>
                <p className="text-xs text-fm-text-tertiary">{item.description}</p>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

// =============================================================================
// Scope Badge
// =============================================================================

function ScopeBadge({ scope }: { scope: string }) {
  const colors: Record<string, string> = {
    personal: 'bg-fm-surface-alt text-fm-text-secondary',
    team: 'bg-fm-accent/10 text-fm-accent',
    global: 'bg-fm-success-bg text-fm-success',
  };
  return (
    <span className={`text-xs px-2 py-0.5 rounded-fm-chip ${colors[scope] || colors.personal}`}>
      {scope}
    </span>
  );
}

// =============================================================================
// Documents Tab Content
// =============================================================================

function DocumentsTab({ isAdmin, userId, refreshKey, onCountChange }: { isAdmin: boolean; userId: string | null; refreshKey: number; onCountChange: (count: number) => void }) {
  const { filteredDocuments, totalCount, loading, error, page, pageSize, search, setSearch, scopeFilter, setScopeFilter, scopeCounts, loadPage, deleteById } =
    useKBList('user');
  // Whether the server refuses the operator's write arm (true until the
  // backend says otherwise): the write gate below mirrors it.
  const { multiTenant } = useCapabilities();

  // Re-fetch documents when refreshKey changes (e.g., after draft verification)
  useEffect(() => {
    if (refreshKey > 0) loadPage(0);
  }, [refreshKey, loadPage]);

  // Report count to parent for Runbooks tab badge
  useEffect(() => {
    onCountChange(totalCount);
  }, [totalCount, onCountChange]);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [confirmBatch, setConfirmBatch] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  // Domain/Service/Severity filters
  const [domainFilter, setDomainFilter] = useState<string | null>(null);
  const [serviceFilter, setServiceFilter] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<string | null>(null);

  const handleSearchChange = useMemo(
    () => debounce((value: string) => setSearch(value), 200),
    [setSearch],
  );
  // Drop any pending debounced search when the tab unmounts.
  useEffect(() => () => handleSearchChange.cancel(), [handleSearchChange]);

  // ONE predicate, memoised, for the Edit button AND the checkbox AND the
  // removable filter below. The server applies one policy to PUT and DELETE,
  // so handing `DocumentList` two separate callbacks would be two things that
  // can drift — the very class of bug this page is fixing. Memoised because it
  // was being evaluated three times per row per render, next to neighbours
  // that are all `useMemo`d; and the selection reset below keys on it.
  const canWrite = useCallback(
    (d: { scope?: string | null; owner_id?: string | null }) =>
      canWriteDocument(d, isAdmin, userId, multiTenant),
    [isAdmin, userId, multiTenant],
  );

  // A selection must never outlive the rows it was made against: a filter,
  // scope, or page change swaps the visible set, so a stale id could act on a
  // row the user can no longer see. Nor the write gate it was made under: a
  // `canWrite` change (a `multiTenant` flip on a capabilities refetch) can
  // leave ids selected that the viewer may no longer write.
  //
  // ‼ The ROWS are a dependency, not just the controls that usually change
  // them. The Runbooks tab is hidden rather than unmounted, so this state
  // survives a tab switch — and verifying a draft bumps `refreshKey`, which
  // calls `loadPage(0)` while `page` is already 0. Keyed on the controls alone
  // the rows were replaced, nothing fired, and the toolbar went on offering to
  // remove ids that now pointed at documents the user could not see.
  const rowIdentity = filteredDocuments.map((d) => d.document_id).join(',');
  useEffect(() => {
    setSelectedIds(new Set());
  }, [scopeFilter, search, domainFilter, serviceFilter, severityFilter, page, rowIdentity, canWrite]);

  // Derive filter options from loaded documents
  const domains = useMemo(() =>
    [...new Set(filteredDocuments.map((d) => d.metadata?.domain as string).filter(Boolean))].sort(),
    [filteredDocuments],
  );
  const services = useMemo(() =>
    [...new Set(
      filteredDocuments
        .filter((d) => !domainFilter || d.metadata?.domain === domainFilter)
        .map((d) => d.metadata?.service as string)
        .filter(Boolean),
    )].sort(),
    [filteredDocuments, domainFilter],
  );

  // Apply metadata filters on top of text search + scope filter
  const displayDocuments = useMemo(() => {
    let docs = filteredDocuments;
    if (domainFilter) {
      docs = docs.filter((d) => d.metadata?.domain === domainFilter);
    }
    if (serviceFilter) {
      docs = docs.filter((d) => d.metadata?.service === serviceFilter);
    }
    if (severityFilter) {
      docs = docs.filter((d) => d.metadata?.severity === severityFilter);
    }
    return docs;
  }, [filteredDocuments, domainFilter, serviceFilter, severityFilter]);

  // Clear service filter when domain changes
  const handleDomainChange = (value: string | null) => {
    setDomainFilter(value);
    setServiceFilter(null);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const removableDocuments = useMemo(
    () => displayDocuments.filter(canWrite),
    [displayDocuments, canWrite],
  );
  const canRemoveAny = removableDocuments.length > 0;
  const allSelected = canRemoveAny && removableDocuments.every((d) => selectedIds.has(d.document_id));
  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      // The removable set, not the page — otherwise "Select all" stages rows
      // the server will refuse and the batch reports partial failure.
      setSelectedIds(new Set(removableDocuments.map((d) => d.document_id)));
    }
  };

  const runBatchDelete = async () => {
    setConfirmBatch(false);
    setBatchDeleting(true);
    setBatchError(null);
    let failed = 0;
    // Intersect with the rows in hand. The effect above clears the selection
    // when they change, but that is a render-time correction and this is the
    // irreversible step: it deletes only what the user can currently see and
    // is currently allowed to remove, whatever the selection happens to hold.
    const removableIds = new Set(removableDocuments.map((d) => d.document_id));
    const targets = [...selectedIds].filter((id) => removableIds.has(id));
    try {
      for (const id of targets) {
        try {
          await deleteById(id);
        } catch {
          // Keep going so one bad row doesn't strand the rest, but count it
          // — a partial failure must not be reported as full success.
          failed += 1;
        }
      }
      setSelectedIds(new Set());
      if (failed > 0) {
        setBatchError(`${failed} runbook${failed !== 1 ? 's' : ''} could not be removed. Please try again.`);
      }
    } finally {
      setBatchDeleting(false);
    }
  };

  return (
    <>
      {/* Filters row */}
      <div className="flex items-center gap-3 mb-4">
        <input
          type="search"
          defaultValue={search}
          onChange={(e) => handleSearchChange(e.target.value)}
          placeholder="Search by title..."
          className={`flex-1 min-w-[160px] ${inputClass}`}
          aria-label="Search runbooks"
        />
        <select
          value={scopeFilter}
          onChange={(e) => setScopeFilter(e.target.value as KnowledgeScope)}
          className={`w-40 ${inputClass}`}
          aria-label="Filter by scope"
        >
          {/* Filter options key on what the user can SEE, not what they can
              publish to. Reading global KB is open to every user, so gating
              this on the publish-capability signal hid the option while those
              same rows kept appearing under "All scopes". */}
          <option value="all">All scopes</option>
          {scopeCounts.global > 0 && (
            <option value="global">Global ({scopeCounts.global})</option>
          )}
          {scopeCounts.team > 0 && (
            <option value="team">Team ({scopeCounts.team})</option>
          )}
          {scopeCounts.personal > 0 && (
            <option value="personal">Personal ({scopeCounts.personal})</option>
          )}
        </select>
        <select
          value={domainFilter ?? ''}
          onChange={(e) => handleDomainChange(e.target.value || null)}
          className={`w-36 ${inputClass}`}
          aria-label="Filter by domain"
        >
          <option value="">All domains</option>
          {domains.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select
          value={serviceFilter ?? ''}
          onChange={(e) => setServiceFilter(e.target.value || null)}
          className={`w-36 ${inputClass}`}
          aria-label="Filter by service"
        >
          <option value="">All services</option>
          {services.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select
          value={severityFilter ?? ''}
          onChange={(e) => setSeverityFilter(e.target.value || null)}
          className={`w-32 ${inputClass}`}
          aria-label="Filter by severity"
        >
          <option value="">All severities</option>
          {RUNBOOK_SEVERITIES.map((s) => (
            <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
          ))}
        </select>
        <div className="text-xs text-fm-text-tertiary whitespace-nowrap">
          {displayDocuments.length} runbook{displayDocuments.length !== 1 ? 's' : ''}
          {/* Domain/service/severity filters run client-side over the loaded
              page only, so the count reflects this page — not the server total
              the pager shows. Label it so the two numbers don't read as a bug. */}
          {(domainFilter || serviceFilter || severityFilter) && ' on this page'}
        </div>
      </div>

      {/* Select all + batch Remove, shown when there is something HERE this
          account may delete — not when it happens to be an operator.
          `DELETE /knowledge/documents/{id}` was unconditionally operator-only
          once, which is what this comment used to say; FaultMaven/faultmaven#834
          made it ownership-aware and #866 extended that to the bulk routes. The
          stale gate left a standard user unable to delete a runbook they wrote
          by ANY route, since the per-card Remove is suppressed below. */}
      {canRemoveAny && (
        <div className="flex items-center gap-3 mb-3">
          <label className="flex items-center gap-2 text-xs text-fm-text-tertiary">
            <input
              type="checkbox"
              checked={allSelected}
              onChange={toggleAll}
              className="w-4 h-4 rounded border-fm-border text-fm-accent focus:ring-fm-accent"
            />
            Select all
          </label>
          {selectedIds.size > 0 ? (
            <div className="flex items-center gap-2">
              <span className="text-xs text-fm-text-secondary">{selectedIds.size} selected</span>
              <button
                onClick={() => setConfirmBatch(true)}
                disabled={batchDeleting}
                className="px-2.5 py-1 text-xs font-medium text-fm-critical border border-fm-critical/30 rounded-fm-btn hover:bg-fm-critical/10 transition-colors disabled:opacity-50"
              >
                {batchDeleting ? 'Removing...' : 'Remove'}
              </button>
              <button
                onClick={() => setSelectedIds(new Set())}
                className="text-xs text-fm-text-tertiary hover:text-fm-text-primary"
              >
                Clear
              </button>
            </div>
          ) : (
            <span className="text-xs text-fm-text-tertiary">Select to remove</span>
          )}
        </div>
      )}

      {(error || batchError) && (
        <div className="mb-3 text-sm text-fm-critical bg-fm-critical-bg border border-fm-critical-border rounded-fm-btn p-3">
          {error ?? batchError}
        </div>
      )}

      <DocumentList
        documents={displayDocuments}
        loading={loading}
        totalCount={displayDocuments.length}
        onDelete={() => {}}
        onUpdated={() => loadPage(page)}
        emptyMessage="No runbooks in your knowledge base yet."
        canWriteFn={canWrite}
        canRemove={false}
        selectedIds={canRemoveAny ? selectedIds : undefined}
        onToggleSelect={canRemoveAny ? toggleSelect : undefined}
      />
      <PaginationControls page={page} pageSize={pageSize} total={totalCount} onPageChange={(p) => loadPage(p)} />

      <ConfirmDialog
        isOpen={confirmBatch}
        title={`Remove ${selectedIds.size} runbook${selectedIds.size !== 1 ? 's' : ''}`}
        message={`Remove ${selectedIds.size} selected runbook${selectedIds.size !== 1 ? 's' : ''} from the knowledge base? They will no longer be available during investigations.`}
        confirmLabel="Remove"
        onConfirm={runBatchDelete}
        onCancel={() => setConfirmBatch(false)}
      />
    </>
  );
}

// =============================================================================
// Drafts Tab Content
// =============================================================================

/** What the scan banner shows: the server's answer, styled by what it was. */
interface ScanOutcome {
  tone: 'success' | 'warning' | 'error';
  text: string;
}

const SCAN_TONE_CLASSES: Record<ScanOutcome['tone'], string> = {
  success: 'text-fm-success bg-fm-success-bg border-fm-success-border',
  warning: 'text-fm-warning bg-fm-warning-bg border-fm-warning-border',
  error: 'text-fm-critical bg-fm-critical-bg border-fm-critical-border',
};

/**
 * What a failed request can tell the user: the server's own sentence (the 422
 * refusal, a 500's generic text) or the network's ("Could not reach the
 * FaultMaven API at …"), never a guess at the cause. Any other Error is the
 * page's own — a body that is not JSON ("Unexpected token '<' …") or a bug —
 * and says nothing a user can act on, so it gives ''.
 */
function sentenceFrom(err: unknown): string {
  return err instanceof APIError || err instanceof NetworkError ? err.message : '';
}

/** The banner for a scan that answered: what was imported, left alone, or refused. */
function describeScan(result: ScanResult): ScanOutcome {
  const plural = (n: number, noun: string) => `${n} ${noun}${n !== 1 ? 's' : ''}`;
  // The body is read off the wire, not validated: a 2xx that leaves out a field
  // (a proxy's own answer, a core that changes the shape) must not throw here.
  const discovered = result.discovered ?? 0;
  const skipped = result.skipped ?? 0;
  const errors = Array.isArray(result.errors) ? result.errors : [];
  // Absent on a core older than faultmaven#1997: no notes. Read off the wire like
  // the rest, so an element that is not a non-blank string is dropped, not rendered.
  const notes = Array.isArray(result.notes)
    ? result.notes.filter((n): n is string => typeof n === 'string' && n.trim() !== '')
    : [];
  const parts: string[] = [];
  if (discovered > 0) {
    parts.push(`Imported ${plural(discovered, 'runbook file')} as ${discovered === 1 ? 'a draft' : 'drafts'}`);
  }
  if (skipped > 0) {
    parts.push(`${skipped} skipped (already tracked or not permitted)`);
  }
  if (errors.length > 0) {
    // Each entry is the server's own sentence about one file ("name: too short …").
    const [first, ...rest] = errors;
    parts.push(
      `${plural(errors.length, 'file')} could not be imported (${first}${rest.length > 0 ? `; and ${rest.length} more` : ''})`,
    );
  }
  if (notes.length > 0) {
    // Informational: each entry is the server's own sentence about a file that WAS
    // imported ("team_x/foo.md imported as personal: …"). It never changes the tone.
    const [first, ...rest] = notes;
    parts.push(`${first}${rest.length > 0 ? ` (and ${rest.length} more like it)` : ''}`);
  }
  if (parts.length === 0) return { tone: 'success', text: 'No new runbook files found.' };
  return { tone: errors.length > 0 ? 'warning' : 'success', text: parts.join('. ') + '.' };
}

/** A dismissible notice in the scan banner's look: a scan's answer, or a batch activation's. */
function OutcomeNotice({ tone, onDismiss, children }: { tone: ScanOutcome['tone']; onDismiss: () => void; children: React.ReactNode }) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`mb-4 text-sm rounded-fm-btn p-3 flex items-center justify-between border ${SCAN_TONE_CLASSES[tone]}`}
    >
      {/* min-w-0 + break-words: a deep path in a note or an error has no break opportunity,
          and would otherwise push the dismiss button off-screen and scroll the page sideways. */}
      <div className="min-w-0 break-words">{children}</div>
      <button onClick={() => onDismiss()} className="hover:brightness-75 ml-3" aria-label="Dismiss">
        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}

/** What a batch activation came to, summed over its requests. */
interface BatchTally {
  counts: Record<BatchVerifyStatus, number>;
  /** Drafts a reported `total` holds beyond the known counters: a status this page does not know. */
  other: number;
  results: BatchVerifyItemResult[];
}

function emptyTally(): BatchTally {
  return { counts: { verified: 0, failed: 0, skipped: 0, forbidden: 0, unknown: 0, deferred: 0 }, other: 0, results: [] };
}

const isKnownStatus = (status: string): boolean => (BATCH_VERIFY_STATUSES as readonly string[]).includes(status);
const sameDraft = (a: BatchDraftRef, b: BatchDraftRef) => a.conversion_id === b.conversion_id && a.draft_id === b.draft_id;

/** Add one request's answer, read off the wire as `describeScan` reads a scan's: a missing counter is 0. */
function addToTally(tally: BatchTally, answer: BatchVerifyResponse): void {
  let known = 0;
  for (const status of BATCH_VERIFY_STATUSES) {
    const n = answer[status] ?? 0;
    tally.counts[status] += n;
    known += n;
  }
  const results = Array.isArray(answer.results) ? answer.results : [];
  tally.results.push(...results);
  // A status this page does not know is counted off the results; only without any, off what `total` leaves.
  tally.other += results.length > 0
    ? results.filter((r) => !isKnownStatus(r.status)).length
    : Math.max(0, (answer.total ?? 0) - known);
}

/** The counts line's words for each status after `verified`, in the order it lists them. */
const BATCH_COUNT_WORDS: Array<[BatchVerifyStatus, string]> = [
  ['failed', 'failed'],
  ['skipped', 'skipped'],
  ['forbidden', 'not allowed'],
  ['unknown', 'may have been published'],
  ['deferred', 'deferred'],
];

/** The known statuses that leave a draft unactivated; each gets a line with the server's own sentence. */
const BATCH_NOT_ACTIVATED: BatchVerifyStatus[] = ['failed', 'forbidden', 'unknown', 'deferred'];

/**
 * The batch summary: the counts, then, per status that left drafts
 * unactivated, the first such draft's title with the server's sentence about
 * it, and how many more share that status.
 */
function describeBatch(tally: BatchTally, titleOf: (ref: BatchDraftRef) => string): { tone: 'success' | 'warning'; lines: string[] } {
  const { counts, other } = tally;
  const parts = BATCH_COUNT_WORDS.filter(([status]) => counts[status] > 0).map(([status, words]) => `${counts[status]} ${words}`);
  if (other > 0) parts.push(`${other} with another outcome`);
  const head = counts.verified > 0
    ? [`Done. ${counts.verified} activated`, ...parts].join(', ')
    : `Nothing activated${parts.length > 0 ? `: ${parts.join(', ')}` : ''}`;
  const lines = [`${head}.`];
  // A status this page does not know gets its line too, after the known ones.
  const unknown = Array.from(new Set(tally.results.map((r) => r.status).filter((status) => !isKnownStatus(status))));
  for (const status of [...BATCH_NOT_ACTIVATED, ...unknown]) {
    const said = tally.results.filter(
      (r): r is BatchVerifyItemResult & { error: string } => r.status === status && typeof r.error === 'string' && r.error.trim() !== '',
    );
    if (said.length === 0) continue;
    const [first, ...rest] = said;
    lines.push(`“${titleOf(first)}”: ${first.error}${rest.length > 0 ? ` (and ${rest.length} more)` : ''}`);
  }
  const unactivated = other + BATCH_NOT_ACTIVATED.reduce((sum, status) => sum + counts[status], 0);
  return { tone: unactivated > 0 ? 'warning' : 'success', lines };
}

interface DraftsTabProps {
  drafts: DraftSummary[];
  /** Active case-id filter (e.g. from deep-link), or null. */
  caseFilter: string | null;
  /** Clear the case filter (drops the URL ``case`` param). */
  onClearCaseFilter: () => void;
  loading: boolean;
  /**
   * Why the last load failed, or null. While set, no empty state renders: an
   * unloaded list is not an empty one. Rows a failed refresh left on screen
   * stay, under the error.
   */
  loadError: string | null;
  onOpen: (conversionId: string) => void;
  onRefresh: () => void;
  /** Whether this deployment can import a runbook directory (standalone only). */
  scanAvailable: boolean;
  onScan: () => Promise<void>;
  onDismissScan: () => void;
  scanning: boolean;
  scanResult: ScanOutcome | null;
  selectedDrafts: Array<{ conversion_id: string; draft_id: string }>;
  onSelectionChange: (selected: Array<{ conversion_id: string; draft_id: string }>) => void;
  onBatchVerify: () => void;
  onBatchDelete: () => void;
  batchActionInProgress: boolean;
}

function DraftsTab({ drafts, caseFilter, onClearCaseFilter, loading, loadError, onOpen, onRefresh, scanAvailable, onScan, onDismissScan, scanning, scanResult, selectedDrafts, onSelectionChange, onBatchVerify, onBatchDelete, batchActionInProgress }: DraftsTabProps) {
  const pendingDrafts = drafts.filter((d) => d.status === 'draft');

  // Try again stays mounted and focusable while its retry runs (aria-disabled,
  // not disabled, which drops focus), and the alert's text changes meanwhile,
  // so a retry that fails again is announced again. A retry that succeeds
  // removes the alert, button and all: focus then moves to the drafts it
  // loaded instead of falling to <body>.
  const retryPressed = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (loading || !retryPressed.current) return;
    retryPressed.current = false;
    if (!loadError && (document.activeElement === null || document.activeElement === document.body)) {
      listRef.current?.focus();
    }
  }, [loading, loadError]);

  const gradeColor: Record<string, string> = {
    A: 'text-fm-success', B: 'text-fm-success', C: 'text-fm-warning', D: 'text-fm-warning', F: 'text-fm-critical',
  };

  const isSelected = (d: DraftSummary) =>
    selectedDrafts.some((s) => s.draft_id === d.draft_id);

  const toggleSelection = (d: DraftSummary) => {
    if (isSelected(d)) {
      onSelectionChange(selectedDrafts.filter((s) => s.draft_id !== d.draft_id));
    } else {
      onSelectionChange([...selectedDrafts, { conversion_id: d.conversion_id, draft_id: d.draft_id }]);
    }
  };

  const allSelected = pendingDrafts.length > 0 && pendingDrafts.every((d) => isSelected(d));
  const toggleAll = () => {
    if (allSelected) {
      onSelectionChange([]);
    } else {
      onSelectionChange(pendingDrafts.map((d) => ({ conversion_id: d.conversion_id, draft_id: d.draft_id })));
    }
  };

  const renderDraftRow = (d: DraftSummary) => {
    const grade = d.quality_details?.grade || '?';
    const score = d.quality_score != null ? d.quality_score.toFixed(0) : '?';
    const checked = isSelected(d);

    return (
      <div
        key={d.draft_id}
        className="flex items-center gap-3 px-3 py-2 border border-fm-border rounded-fm-input hover:border-fm-accent hover:bg-fm-surface-alt transition-colors"
      >
        <label className="flex-shrink-0" onClick={(e) => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={checked}
            onChange={() => toggleSelection(d)}
            className="w-4 h-4 rounded border-fm-border text-fm-accent focus:ring-fm-accent"
          />
        </label>
        <button
          onClick={() => onOpen(d.conversion_id)}
          className="flex-1 flex items-center gap-2 text-left min-w-0"
        >
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-fm-text-primary truncate">{d.title}</p>
              <ScopeBadge scope={d.scope} />
              {d.source_type === 'case' && (
                <span className="text-xs px-1.5 py-px rounded-fm-chip bg-fm-accent/10 text-fm-accent border border-fm-accent/20">
                  from case
                </span>
              )}
              <span className={`text-xs font-mono font-medium ${gradeColor[grade] || 'text-fm-text-tertiary'}`}>
                {score}/{grade}
              </span>
              {!d.validation_passed && (
                <svg className="w-3.5 h-3.5 text-fm-critical flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-label="Validation errors">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                </svg>
              )}
            </div>
          </div>
          <svg className="w-3.5 h-3.5 text-fm-text-tertiary flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
    );
  };

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-3">
          {pendingDrafts.length > 0 && (
            <>
              <label className="flex items-center gap-2 text-xs text-fm-text-tertiary">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                  className="w-4 h-4 rounded border-fm-border text-fm-accent focus:ring-fm-accent"
                />
                Select all
              </label>
              {selectedDrafts.length > 0 ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-fm-text-secondary">{selectedDrafts.length} selected</span>
                  <button
                    onClick={onBatchVerify}
                    disabled={batchActionInProgress || loadError !== null}
                    className="px-2.5 py-1 text-xs font-medium text-white bg-fm-accent rounded-fm-btn hover:brightness-110 transition-colors disabled:opacity-50"
                  >
                    Activate
                  </button>
                  <button
                    onClick={onBatchDelete}
                    disabled={batchActionInProgress}
                    className="px-2.5 py-1 text-xs font-medium text-fm-critical border border-fm-critical/30 rounded-fm-btn hover:bg-fm-critical/10 transition-colors disabled:opacity-50"
                  >
                    Delete
                  </button>
                  <button
                    onClick={() => onSelectionChange([])}
                    className="text-xs text-fm-text-tertiary hover:text-fm-text-primary"
                  >
                    Clear
                  </button>
                </div>
              ) : (
                <span className="text-xs text-fm-text-tertiary">Select to activate or delete</span>
              )}
            </>
          )}
        </div>
        {scanAvailable && (
          <button
            onClick={onScan}
            disabled={scanning}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors disabled:opacity-50"
            title="Import runbook files placed in data/knowledge/ as drafts. A draft that already exists is never changed."
          >
            <svg className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            {scanning ? 'Scanning...' : 'Scan for runbooks'}
          </button>
        )}
      </div>

      {scanResult && (
        <OutcomeNotice tone={scanResult.tone} onDismiss={onDismissScan}>{scanResult.text}</OutcomeNotice>
      )}

      {loadError && (
        <div
          role="alert"
          className={`mb-4 text-sm rounded-fm-btn p-3 flex items-center justify-between border ${SCAN_TONE_CLASSES.error}`}
        >
          <span className="min-w-0 break-words">{loading ? 'Loading your drafts…' : loadError}</span>
          <button
            type="button"
            onClick={() => {
              if (loading) return;
              retryPressed.current = true;
              onRefresh();
            }}
            aria-disabled={loading}
            className={`ml-3 font-medium whitespace-nowrap hover:brightness-75 ${loading ? 'opacity-50 cursor-default' : ''}`}
          >
            Try again
          </button>
        </div>
      )}

      {/* Active case filter chip — set when the user landed here via a
          deep-link from a case's Report tab (``?case=<id>``). Clicking
          the × clears the filter and shows the full drafts list. */}
      {caseFilter && (
        <div className="mb-3 flex items-center gap-2 text-xs text-fm-text-secondary">
          <span>Filtered by case</span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-fm-accent/10 text-fm-accent border border-fm-accent/20 font-mono">
            {caseFilter}
            <button
              onClick={onClearCaseFilter}
              className="hover:brightness-110"
              aria-label="Clear case filter"
              title="Show all drafts"
            >
              ×
            </button>
          </span>
        </div>
      )}

      <div ref={listRef} tabIndex={-1} role="region" aria-label="Drafts" className="outline-none">
      {loading ? (
        <p className="text-xs text-fm-text-tertiary py-6 text-center">Loading drafts...</p>
      ) : loadError && pendingDrafts.length === 0 ? (
        // No row to show: the error above is all that is known. Not
        // `drafts.length`, because rows a failed refresh left that are all
        // verified would say "All drafts have been verified." under it.
        null
      ) : drafts.length === 0 && caseFilter ? (
        // Filter is active but yielded no rows — be specific about why
        // and offer a way back to the full list rather than nudging the
        // user toward "+ New" or "Scan", which aren't what they came for.
        // The only two causes: the list holds the viewer's own drafts and
        // global ones, and a case's draft is the case creator's and never
        // global (ADR-020 D6, faultmaven#1897); or it was deleted. Never
        // "verified": a verified draft is still listed (#262).
        <div className="py-10 text-center">
          <p className="text-fm-text-secondary mb-1">None of your drafts came from this case.</p>
          <p className="text-sm text-fm-text-tertiary">
            A runbook draft generated from a case is in the case creator&apos;s Knowledge Base, and a
            deleted draft is not listed.{' '}
            <button
              onClick={onClearCaseFilter}
              className="text-fm-accent hover:underline"
            >
              Show all drafts
            </button>
            .
          </p>
        </div>
      ) : drafts.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-fm-text-secondary mb-1">No draft runbooks yet.</p>
          <p className="text-sm text-fm-text-tertiary">
            Use <strong>+ New</strong> to create runbooks
            {scanAvailable && (
              <>
                , or <strong>Scan for runbooks</strong> to import files you placed in data/knowledge/ as drafts
              </>
            )}
            .
          </p>
        </div>
      ) : pendingDrafts.length === 0 ? (
        <div className="py-10 text-center">
          <p className="text-fm-text-secondary mb-1">All drafts have been verified.</p>
          <p className="text-sm text-fm-text-tertiary">
            Verified runbooks appear in the <strong>Runbooks</strong> tab.
          </p>
        </div>
      ) : (
        <div className="space-y-1">
          {pendingDrafts.map(renderDraftRow)}
        </div>
      )}
      </div>
    </div>
  );
}

// =============================================================================
// Conversion/Creation Overlay (modal-like inline panel)
// =============================================================================

type OverlayMode = null | 'upload' | 'convert' | 'manual' | 'results' | 'editor';

interface OverlayPanelProps {
  mode: OverlayMode;
  // Upload
  onUploadFile: (params: { file: File; title: string; document_type: string; tags: string; description: string; scope: string }) => Promise<void>;
  // Convert
  conversion: ConversionResponse | null;
  convertError: ConversionErrorInfo | null;
  converting: boolean;
  onConvert: (file: File, scope: string) => Promise<void>;
  onWriteRunbook: () => void;
  // Manual
  manualLoading: boolean;
  manualError: string | null;
  onManualCreate: (data: RunbookCreateInput) => Promise<void>;
  // Results/Editor
  editingDraft: ConversionDraft | null;
  /** Bumped whenever the page replaces the open draft with the server's copy. */
  editorSync: number;
  saving: boolean;
  onEdit: (draft: ConversionDraft) => void;
  onSave: (content: string) => Promise<ConversionDraft | null>;
  onVerify: (draft: ConversionDraft) => void;
  onDelete: (draft: ConversionDraft) => void;
  onBack: () => void;
  onClose: () => void;
}

const UPLOAD_SCOPE_LABELS: Record<PublishableScope, string> = {
  personal: 'Personal',
  team: 'Team',
  global: 'Global (platform)',
};

function OverlayPanel(props: OverlayPanelProps) {
  const { mode } = props;

  // Upload file modal state. Hooks must be declared unconditionally and before
  // any early return so the hook count is stable across renders (rules of hooks).
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadForm, setUploadForm] = useState({ title: '', document_type: 'runbook', tags: '', description: '', scope: 'personal' });
  // Read here rather than threaded from KBPage: the picker lives in this
  // component, and hoisting it made every render of the page fetch scopes it
  // had no use for (and broke tests that render the page without the overlay).
  // Same hook ConvertUpload reads for the same purpose.
  const { scopes: availableScopes } = useAvailableScopes();
  // Team is offered only where a team can actually be named. This form collects
  // no team_id and the route answers 400 without one — which is exactly the "a
  // form they could fill in and never submit" this change set out to remove, so
  // offering it would re-create that defect in a new place.
  const uploadScopes = availableScopes.filter((s) => s !== 'team');
  // Derived, never the raw selection: `useAvailableScopes` refetches on window
  // focus, so a user who picked Global and then lost the role would hold a value
  // matching no option — the <select> would show the first entry while the state
  // still posted the stale one. Same guard ConvertUpload applies for the same
  // reason.
  const effectiveUploadScope = (uploadScopes as string[]).includes(uploadForm.scope) ? uploadForm.scope : 'personal';
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  if (!mode) return null;

  const handleFileSelect = (file: File) => {
    setSelectedFile(file);
    setUploadForm({ ...uploadForm, title: file.name.replace(/\.[^/.]+$/, '') });
    setShowUploadModal(true);
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) return;
    setUploading(true);
    setUploadError(null);
    try {
      // On success the page closes the overlay, if it is still this one.
      await props.onUploadFile({ file: selectedFile, ...uploadForm, scope: effectiveUploadScope });
    } catch (error: unknown) {
      setUploadError(describeUploadError(error));
    } finally {
      setUploading(false);
    }
  };

  if (mode === 'upload') {
    return (
      <div className="bg-fm-surface rounded-fm-card border border-fm-border p-6 mb-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold text-fm-text-primary">Add Runbook</h3>
          <button onClick={props.onClose} className="text-fm-text-tertiary hover:text-fm-text-primary text-sm">Cancel</button>
        </div>
        <UploadZone onFileSelected={handleFileSelect} />
        <UploadModal
          isOpen={showUploadModal}
          title="Add Runbook"
          fileName={selectedFile?.name}
          errorMessage={uploadError}
          loading={uploading}
          onCancel={() => { setShowUploadModal(false); setSelectedFile(null); }}
          onSubmit={handleUploadSubmit}
        >
          <div>
            <label className="block text-sm font-medium text-fm-text-secondary mb-1">Title <span className="text-fm-critical">*</span></label>
            <input type="text" required value={uploadForm.title} onChange={(e) => setUploadForm({ ...uploadForm, title: e.target.value })} className={inputClass} placeholder="Enter document title" />
          </div>
          <div>
            <label className="block text-sm font-medium text-fm-text-secondary mb-1">Document Type <span className="text-fm-critical">*</span></label>
            <input
              type="text"
              list="document-types"
              required
              value={uploadForm.document_type}
              onChange={(e) => setUploadForm({ ...uploadForm, document_type: e.target.value })}
              className={inputClass}
              placeholder="e.g. runbook, playbook, reference"
            />
            <datalist id="document-types">
              <option value="runbook" />
              <option value="playbook" />
              <option value="troubleshooting_guide" />
              <option value="reference" />
              <option value="how_to" />
            </datalist>
          </div>
          <div>
            <label className="block text-sm font-medium text-fm-text-secondary mb-1">Scope</label>
            <select
              value={effectiveUploadScope}
              onChange={(e) => setUploadForm({ ...uploadForm, scope: e.target.value })}
              className={inputClass}
            >
              {uploadScopes.map((s) => (
                <option key={s} value={s}>{UPLOAD_SCOPE_LABELS[s]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-fm-text-secondary mb-1">Tags (comma-separated)</label>
            <input type="text" value={uploadForm.tags} onChange={(e) => setUploadForm({ ...uploadForm, tags: e.target.value })} className={inputClass} placeholder="e.g. kubernetes, docker" />
          </div>
          <div>
            <label className="block text-sm font-medium text-fm-text-secondary mb-1">Description</label>
            <textarea value={uploadForm.description} onChange={(e) => setUploadForm({ ...uploadForm, description: e.target.value })} className={inputClass} rows={3} placeholder="Brief description" />
          </div>
        </UploadModal>
      </div>
    );
  }

  if (mode === 'convert') {
    return (
      <div className="bg-fm-surface rounded-fm-card border border-fm-border p-6 mb-6">
        <ConvertUpload onConvert={props.onConvert} onCancel={props.onClose} loading={props.converting} error={props.convertError} onWriteRunbook={props.onWriteRunbook} />
      </div>
    );
  }

  if (mode === 'manual') {
    return (
      <div className="bg-fm-surface rounded-fm-card border border-fm-border p-6 mb-6">
        <CreateRunbookForm onSubmit={props.onManualCreate} onCancel={props.onClose} loading={props.manualLoading} error={props.manualError} />
      </div>
    );
  }

  if (mode === 'results' && props.conversion) {
    return (
      <div className="bg-fm-surface rounded-fm-card border border-fm-border p-6 mb-6">
        <ConversionResults
          conversion={props.conversion}
          onEdit={props.onEdit}
          onVerify={props.onVerify}
          onDelete={props.onDelete}
          onBack={props.onBack}
        />
      </div>
    );
  }

  if (mode === 'editor' && props.editingDraft) {
    return (
      <div className="bg-fm-surface rounded-fm-card border border-fm-border p-6 mb-6">
        <DraftEditor
          // The editor seeds its text from `draft` once. A new key remounts it
          // on a new server state: another draft, a new status (activated), or
          // `editorSync` (the page took the server's copy after a verify or a
          // 409). A save the editor made itself changes none of these, so its
          // caret and scroll survive it.
          key={`${props.editingDraft.draft_id}:${props.editingDraft.status}:${props.editorSync}`}
          draft={props.editingDraft}
          onSave={props.onSave}
          onVerify={() => props.onVerify(props.editingDraft!)}
          onCancel={props.onBack}
          saving={props.saving}
        />
      </div>
    );
  }

  return null;
}

// =============================================================================
// KBPage
// =============================================================================

/**
 * A refusal that means the server's draft is not the one on screen.
 *
 * The wire shapes, read from core's conversion service:
 * - SAVE: 409 `already_verified` when the draft was verified; **404 "Draft not
 *   found"** when it was discarded before or during the save (or its job is
 *   gone). A save never answers 409 `discarded` or `unexpected_state`.
 * - VERIFY: 409 `already_verified`, `changed_during_verification` or
 *   `discarded` (`unexpected_state` exists but no draft status reaches it), and
 *   404 for a draft or job that is not there.
 * Every one of them is answered the same way: reload, and show the server's.
 */
function isDraftRefusal(err: unknown): err is APIError {
  return err instanceof APIError && (err.statusCode === 409 || err.statusCode === 404);
}

/** The slug core puts in a 409 body's `conflict_reason`, when it is a string. */
function conflictReason(err: APIError): string | null {
  const reason = err.details?.conflict_reason;
  return typeof reason === 'string' ? reason : null;
}

export default function KBPage() {
  // `isAdmin` comes from the context (the `platform_admin` role) rather than
  // from `role === 'platform_admin'`: `deriveRole` collapses every standalone
  // account to `individual`, so the latter is unreachable in standalone and a
  // standalone operator would be denied global-KB edits the backend allows.
  //
  // Authoring itself is NOT on the operator axis — every authenticated user can
  // create personal-scope runbooks. Global scope is gated by `canModifyDocument`
  // below and, authoritatively, by the backend.
  const { isAdmin, authState, clearAuthState, deployment } = useAuth();

  // The scan imports runbook files placed by hand in the API's `data/knowledge/`
  // directory, which only a standalone deployment has: on a multi-tenant one
  // the replicas share no disk and core answers 422. The scan gate is narrower
  // than the core route's: core refuses the disk scan under the multi-tenant
  // provider (replicas share no disk), and this client offers it only on a
  // standalone deployment (`deployment === 'standalone'`).
  // `features.multiTenant` advertises the tenancy the route refuses on, but
  // scan stays on the narrower gate. It is "does this deployment have a
  // hand-placed runbook directory worth scanning?", and standalone is exactly
  // that (core guarantees standalone => single-tenant). `null` (not yet
  // confirmed) offers nothing; the control appears once the deployment is known.
  const scanAvailable = deployment === 'standalone';

  // Tab + draft-case-filter are URL-driven so other pages can deep-link
  // here. The ReportTab in case-detail links the case's creator to
  // ``/kb?tab=drafts&case=<id>`` when a runbook draft was generated for that
  // case — landing them on the Drafts tab filtered to that case's runbook(s).
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab: KBTab =
    searchParams.get('tab') === 'drafts' ? 'drafts' : 'documents';
  const caseFilter = searchParams.get('case');

  // The tab and the case filter are in the URL, so changing either is a
  // NAVIGATION, and one that lands after the user left /kb must do nothing.
  // React Router's navigate still fires from an unmounted page, resolving the
  // URL against /kb, so the end of a slow Activate All took the user back here
  // and replaced the history entry of the page they had gone to (#264). Every
  // change goes through replaceSearch, so none can.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The deferred drafts a batch that ends off the Drafts tab hands it, with the case filter
  // they were kept for. A change to another tab retires it, and a rendered view change consumes it.
  const selectionOnViewChange = useRef<{ refs: BatchDraftRef[]; caseFilter: string | null } | null>(null);
  // The URL's params as of the last commit: a batch navigates long after the render that started it,
  // whose own params would bring back a tab or case filter the user has left.
  const liveSearch = useRef(searchParams);
  useEffect(() => {
    liveSearch.current = searchParams;
  });

  const replaceSearch = useCallback(
    (update: (next: URLSearchParams) => void) => {
      if (!mountedRef.current) return;
      setSearchParams(
        () => {
          const next = new URLSearchParams(liveSearch.current);
          update(next);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  // The tab last requested, or the URL's when it changed since: a request can land before the
  // URL change an earlier one made has rendered.
  const tabNow = useRef(activeTab);
  const setActiveTab = useCallback(
    (tab: KBTab) => {
      // A request for the tab already open changes nothing: not the hand-off, and not the URL,
      // whose `case` a change would drop and so consume the hand-off (faultmaven#2466).
      if (tab === tabNow.current) return;
      // A change of tab retires the hand-off.
      if (tab !== 'drafts') selectionOnViewChange.current = null;
      tabNow.current = tab;
      replaceSearch((next) => {
        if (tab === 'drafts') {
          next.set('tab', 'drafts');
        } else {
          next.delete('tab');
          // Case filter is meaningful only for the Drafts tab; clear
          // it when leaving so it doesn't surprise the user on return.
          next.delete('case');
        }
      });
    },
    [replaceSearch],
  );

  const clearCaseFilter = useCallback(
    () => replaceSearch((next) => next.delete('case')),
    [replaceSearch],
  );

  const [docsRefreshKey, setDocsRefreshKey] = useState(0);

  // Overlay state (creation/editing flows)
  const [overlayMode, setOverlayMode] = useState<OverlayMode>(null);
  // Bumped by these opens only: the New menu's entries, Write a runbook and Open draft; and by
  // every close. An overlay action that awaits captures it, and changes the
  // overlay, its loading state included, only if it is unchanged when the await lands: one
  // opened or closed since is not the action's (faultmaven#2456). Moves within one conversion
  // (Edit, Back to Results) do not bump it; what they open is guarded by `editorIsOnIt` instead.
  const overlayEpoch = useRef(0);
  const [conversion, setConversion] = useState<ConversionResponse | null>(null);
  const [editingDraft, setEditingDraft] = useState<ConversionDraft | null>(null);
  const [editorSync, setEditorSync] = useState(0);
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState<ConversionErrorInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [manualLoading, setManualLoading] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);
  const [confirmVerify, setConfirmVerify] = useState<ConversionDraft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ConversionDraft | null>(null);
  // One Idempotency-Key per submission identity (the file plus its fields,
  // #2433), per signed-in user, until a page reload: the holders are
  // module-level, so they outlive the overlay and this page. Only an
  // IDEMPOTENCY_KEY_REUSE refusal of a key releases it, so an unchanged retry,
  // and an identical re-submission after a 201, replay instead of publishing
  // again. Deleting a runbook deletes its receipt, so an identical upload then
  // runs again; a conversion's receipt lives as long as its job, which the
  // Dashboard never deletes (a draft delete is a soft delete).
  const submissionUser = authState?.user?.user_id ?? 'anon';

  // Drafts. The cached count badge is per-user: an unscoped key leaked one
  // user's draft count to the next user on a shared browser (cross-user
  // residue). Key it by user id so each identity reads its own value.
  const draftCountKey = `faultmaven_draftCount_${authState?.user?.user_id ?? 'anon'}`;
  const [cachedCount, setCachedCount] = useState(() => {
    const stored = localStorage.getItem(draftCountKey);
    return stored !== null ? parseInt(stored, 10) : 0;
  });
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  // The list the last applied load gave, for a batch's end: its closure holds the render it started in (faultmaven#2466).
  const draftsRef = useRef<DraftSummary[]>([]);
  const [draftsLoading, setDraftsLoading] = useState(false);
  // Why the last drafts load failed, or null once one succeeds.
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanOutcome | null>(null);
  const [initialLoadDone, setInitialLoadDone] = useState(false);

  // Multi-select state
  const [selectedDrafts, setSelectedDrafts] = useState<Array<{ conversion_id: string; draft_id: string }>>([]);
  const [batchActionInProgress, setBatchActionInProgress] = useState(false);

  // Drop draft selections when the visible set changes (switching tab or the
  // deep-link case filter), so a batch action can't hit a now-hidden draft;
  // except a batch's hand-off, applied only when the change is to the Drafts
  // tab. `viewNow` is the view as of that change, for a batch's end.
  const viewNow = useRef({ activeTab, caseFilter });
  useEffect(() => {
    viewNow.current = { activeTab, caseFilter };
    tabNow.current = activeTab;
    const handed = selectionOnViewChange.current;
    selectionOnViewChange.current = null;
    // Applied on the Drafts tab only, under a case filter that hides none of it.
    setSelectedDrafts(handed && activeTab === 'drafts' && (!caseFilter || caseFilter === handed.caseFilter) ? handed.refs : []);
  }, [caseFilter, activeTab]);

  // Runbook count (lifted from DocumentsTab)
  const [runbookCount, setRunbookCount] = useState(0);

  // First-time ingestion banner
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // Set while a batch activation runs, and only then.
  const [batchProgress, setBatchProgress] = useState<{ total: number; completed: number } | null>(null);
  // What the last batch activation came to: on the page until dismissed or the next batch starts.
  const [batchSummary, setBatchSummary] = useState<BatchTally | null>(null);

  const handleScan = async () => {
    setScanning(true);
    setScanResult(null);
    try {
      const result = await scanForRunbooks();
      setScanResult(describeScan(result));
    } catch (err: unknown) {
      setScanResult({ tone: 'error', text: sentenceFrom(err) || 'Scan failed.' });
    } finally {
      // Either way: a scan can import some files and then fail (faultmaven#2393).
      loadDrafts();
      setScanning(false);
    }
  };

  // Only the newest load applies its answer. A Scan, a verify or a delete
  // reloads while an earlier load can still be out, and the older answer
  // landing last would put a stale list, or a stale error, over a fresh one.
  const draftsReqRef = useRef(0);
  // Answers the list it applied, or null when it failed or a newer load superseded it.
  const fetchDrafts = useCallback(async (): Promise<DraftSummary[] | null> => {
    const reqId = ++draftsReqRef.current;
    setDraftsLoading(true);
    try {
      const result = await listAllDrafts();
      if (reqId !== draftsReqRef.current) return null;
      draftsRef.current = result;
      setDrafts(result);
      setDraftsError(null);
      const count = result.filter((d) => d.status === 'draft').length;
      setCachedCount(count);
      try {
        localStorage.setItem(draftCountKey, String(count));
      } catch {
        // The badge's cache. Full or blocked storage is not a failed load.
      }
      return result;
    } catch (err: unknown) {
      if (reqId !== draftsReqRef.current) return null;
      // Shown, never swallowed: an unloaded list rendered as an empty one told
      // the user they had no drafts, or, under ?case=, that the case's draft
      // "may have been deleted" (#263).
      setDraftsError(sentenceFrom(err) || 'Your drafts could not be loaded.');
      return null;
    } finally {
      if (reqId === draftsReqRef.current) setDraftsLoading(false);
    }
  }, [draftCountKey]);
  // The newest load, so a batch can wait for the one that lands last.
  const draftsLoad = useRef<Promise<DraftSummary[] | null>>(Promise.resolve(null));
  const loadDrafts = useCallback(() => (draftsLoad.current = fetchDrafts()), [fetchDrafts]);

  // Load drafts on mount. Auto-scan was removed — KB ingestion is now
  // owned by the server-side startup bootstrap (faultmaven/bootstrap/kb_init.py).
  // The page-mount scan used to mutate data (downgrade verified→draft on every
  // visit), which corrupted live KB state. Users who want to re-scan
  // manually can use the explicit "Scan for runbooks" button (standalone only).
  useEffect(() => {
    setInitialLoadDone(true);
    loadDrafts();
  }, [loadDrafts]);

  // Handlers
  const handleLogout = async () => {
    await logoutAuth();
    await clearAuthState();
  };

  // A new overlay shows no request of an earlier one as running.
  const resetOverlayLoading = () => {
    setConverting(false);
    setManualLoading(false);
  };

  const openOverlay = (mode: OverlayMode) => {
    overlayEpoch.current += 1;
    resetOverlayLoading();
    setOverlayMode(mode);
  };

  const closeOverlay = () => {
    overlayEpoch.current += 1;
    resetOverlayLoading();
    setOverlayMode(null);
    setConvertError(null);
    setManualError(null);
  };

  const handleUploadFile = async (params: { file: File; title: string; document_type: string; tags: string; description: string; scope: string }) => {
    const { file, title, document_type, tags, description, scope } = params;
    const fields = { title, document_type, tags, description, scope };
    const send = kbSubmissionKeys('upload', submissionUser).begin(file, fields);
    const epoch = overlayEpoch.current;
    try {
      await uploadDocument({ file, ...fields }, send.key);
      if (epoch === overlayEpoch.current) closeOverlay();
    } catch (err: unknown) {
      if (err instanceof APIError && err.errorCode === IDEMPOTENCY_KEY_REUSE) send.refusedAsReused();
      throw err;
    }
  };

  const handleConvert = async (file: File, scope: string) => {
    setConverting(true);
    setConvertError(null);
    const send = kbSubmissionKeys('convert', submissionUser).begin(file, { scope });
    const epoch = overlayEpoch.current;
    const overlayIsOurs = () => epoch === overlayEpoch.current;
    try {
      const { conversion: answered, replayed } = await convertDocument(file, scope, send.key);
      // A replay is the first job's stored body. Show the job as it is now, as
      // the Drafts tab does, or the stored body when that read fails.
      let shown = answered;
      if (replayed) {
        try {
          shown = await getConversion(answered.conversion_id);
        } catch {
          // The stored body still names the job's drafts.
        }
      }
      if (overlayIsOurs()) {
        setConversion(shown);
        setOverlayMode('results');
      }
      loadDrafts();
    } catch (err: unknown) {
      if (err instanceof ConversionAPIError) {
        if (err.errorCode === IDEMPOTENCY_KEY_REUSE) send.refusedAsReused();
        // The conversion committed but its stored answer cannot be replayed:
        // its drafts exist. Keep the key, so a resubmit cannot convert twice.
        if (err.errorCode === IDEMPOTENCY_REPLAY_UNAVAILABLE) loadDrafts();
        if (overlayIsOurs()) setConvertError(err.errorInfo);
      } else if (overlayIsOurs()) {
        setConvertError({ title: 'Conversion failed', message: err instanceof Error ? err.message : 'Unknown error', action: 'Try again.' });
      }
    } finally {
      if (overlayIsOurs()) setConverting(false);
    }
  };

  const handleManualCreate = async (data: RunbookCreateInput) => {
    setManualLoading(true);
    setManualError(null);
    const epoch = overlayEpoch.current;
    const overlayIsOurs = () => epoch === overlayEpoch.current;
    try {
      const result = await createRunbookManually(data);
      // The draft is saved either way; only the overlay it was written in shows it.
      if (!overlayIsOurs()) {
        loadDrafts();
        return;
      }

      /**
       * A DRAFT THAT FAILED VALIDATION GOES STRAIGHT TO ITS EDITOR.
       *
       * The backend saves the draft either way and reports validation
       * separately, so a 201 does not mean the runbook is good.
       *
       * KEEPING THE AUTHOR IN THE FORM IS A TRAP, which is what an earlier
       * version of this did. The draft id is derived deterministically from
       * (service, title) and `refuse_if_draft_slot_taken` runs BEFORE the
       * write, so resubmitting the corrected form with the same title and
       * service is a 409 — the invalid draft already holds the slot. The
       * author could not get out without renaming the runbook or leaving to
       * delete the draft.
       *
       * The editor is the one surface that can actually repair this: it edits
       * the whole markdown including the frontmatter, so `symptom_class` and a
       * missing `### Cause` are both fixable there, and saving re-runs
       * validation on the draft that already owns the slot.
       *
       * The real fix for the common cases is upstream of here — the form no
       * longer lets an off-vocabulary symptom or a Causes body with no
       * subsection be submitted at all.
       */
      const validation = result.draft?.validation;
      if (validation && !validation.passed) {
        setConversion({
          conversion_id: result.conversion_id,
          status: 'completed',
          source_file: { filename: data.title, size_bytes: 0, content_type: 'text/markdown' },
          analysis: { is_actionable: true, failure_modes: [], source_assessment: { content_type: 'manual', actionability_rating: 'high', missing_information: [] } },
          drafts: [result.draft],
          warnings: [],
          created_at: new Date().toISOString(),
        });
        setEditingDraft(result.draft);
        setOverlayMode('editor');
        loadDrafts();
        return;
      }

      setConversion({
        conversion_id: result.conversion_id,
        status: 'completed',
        source_file: { filename: data.title, size_bytes: 0, content_type: 'text/markdown' },
        analysis: { is_actionable: true, failure_modes: [], source_assessment: { content_type: 'manual', actionability_rating: 'high', missing_information: [] } },
        drafts: [result.draft],
        warnings: [],
        created_at: new Date().toISOString(),
      });
      setOverlayMode('results');
      loadDrafts();
    } catch (err: unknown) {
      if (overlayIsOurs()) setManualError(err instanceof Error ? err.message : 'Failed to create runbook');
    } finally {
      if (overlayIsOurs()) setManualLoading(false);
    }
  };

  const handleOpenDraft = async (conversionId: string) => {
    setActionError(null);
    // Opening a draft is an overlay the user opens, from the moment of the click.
    const epoch = ++overlayEpoch.current;
    try {
      const result = await getConversion(conversionId);
      if (epoch !== overlayEpoch.current) return;
      if (result) {
        setConversion(result);
        setOverlayMode('results');
      }
    } catch (err: unknown) {
      if (epoch === overlayEpoch.current) setActionError(err instanceof Error ? err.message : 'Failed to open draft');
    }
  };

  const handleEdit = (draft: ConversionDraft) => {
    setEditingDraft(draft);
    setOverlayMode('editor');
  };

  const [actionError, setActionError] = useState<string | null>(null);

  // The draft the editor is open on, as of the last commit. The batch handlers
  // run for seconds across awaits, so a closure over `editingDraft` would be the
  // one from the render that started them; the editor can be opened meanwhile.
  const openDraftRef = useRef<{ conversionId: string; draftId: string } | null>(null);
  useEffect(() => {
    openDraftRef.current =
      overlayMode === 'editor' && conversion && editingDraft
        ? { conversionId: conversion.conversion_id, draftId: editingDraft.draft_id }
        : null;
  });

  // One sequence over the conversion reads `adoptServerConversion` starts and
  // the page's own draft writes (a save, a draft marked activated), and per
  // draft the newest of them that set the page's copy: a write by its own
  // number, an applied read by the number it started with. A read that started
  // before that number cannot know of it (faultmaven#3018).
  const draftVersions = useRef({ seq: 0, last: new Map<string, number>() });
  const draftKey = (conversionId: string, draftId: string) => `${conversionId}/${draftId}`;
  const recordDraftWrite = (conversionId: string, draftId: string) => {
    const versions = draftVersions.current;
    versions.last.set(draftKey(conversionId, draftId), ++versions.seq);
  };

  /**
   * Replace what the page holds of a conversion with the server's copy, and the
   * open editor's draft with it.
   *
   * A verify rewrites the draft's text server-side (frontmatter `status:
   * verified`, `verified_by`), and a refusal means the draft is not what this
   * page last saw, so after either the copy in hand is stale in more than its
   * status. Patching a field locally would leave the rest of it wrong.
   *
   * `gone`: the server no longer serves the draft (a discarded draft is not
   * listed) or the conversion (404), so there is nothing to edit; the editor is
   * closed. `unavailable`: the refetch itself failed, and the page still holds
   * the old copy. `superseded`: an overlay was opened or closed while the
   * refetch was out, so the overlay is not this call's to change (faultmaven#2456).
   *
   * Status only moves forward: a draft the read returns verified or discarded
   * is taken from it, text included. A draft it returns as a draft keeps the
   * page's copy when the page holds it as verified, or when the page wrote it,
   * or applied a read that started later, after this read started; when that is
   * the adopted draft, the editor keeps its copy too. A draft the read does not
   * list is gone.
   */
  const adoptServerConversion = async (
    conversionId: string,
    draftId: string,
  ): Promise<'adopted' | 'gone' | 'unavailable' | 'superseded'> => {
    const editorIsOnIt = () => openDraftRef.current?.draftId === draftId;
    const epoch = overlayEpoch.current;
    const readStart = ++draftVersions.current.seq;
    let fresh: ConversionResponse;
    try {
      fresh = await getConversion(conversionId);
    } catch (err: unknown) {
      if (epoch !== overlayEpoch.current) return 'superseded';
      if (err instanceof APIError && err.statusCode === 404) {
        if (editorIsOnIt()) {
          setEditingDraft(null);
          closeOverlay();
        }
        return 'gone';
      }
      return 'unavailable';
    }
    if (epoch !== overlayEpoch.current) return 'superseded';
    const kept = new Set<string>();
    for (const d of fresh.drafts) {
      const key = draftKey(conversionId, d.draft_id);
      const newest = draftVersions.current.last.get(key) ?? 0;
      if (d.status === 'draft' && newest > readStart) kept.add(d.draft_id);
      else draftVersions.current.last.set(key, Math.max(newest, readStart));
    }
    // A read never puts a draft the page holds as verified back to draft.
    const keeps = (mine: ConversionDraft, d: ConversionDraft) =>
      d.status === 'draft' && (mine.status === 'verified' || kept.has(d.draft_id));
    setConversion((prev) => {
      if (!prev || prev.conversion_id !== conversionId) return fresh;
      const local = new Map(prev.drafts.map((d) => [d.draft_id, d]));
      return {
        ...fresh,
        drafts: fresh.drafts.map((d) => {
          const mine = local.get(d.draft_id);
          return mine && keeps(mine, d) ? mine : d;
        }),
      };
    });
    const serverDraft = fresh.drafts.find((d) => d.draft_id === draftId);
    if (serverDraft && kept.has(draftId)) return 'adopted';
    if (serverDraft) {
      setEditingDraft((open) => (open && open.draft_id === draftId && !keeps(open, serverDraft) ? serverDraft : open));
      // Remount only an editor on this draft: one opened on another since holds unsaved text.
      if (editorIsOnIt()) setEditorSync((n) => n + 1);
      return 'adopted';
    }
    if (editorIsOnIt()) {
      setEditingDraft(null);
      if (fresh.drafts.length > 0) setOverlayMode('results');
      else closeOverlay();
    }
    return 'gone';
  };

  /**
   * The server verified this draft and the page could not reload it: mark it
   * activated by hand so nothing offers to save or activate it again. Its text
   * stays the last one the page saw, which the notice beside it says, until a
   * read brings the server's verified copy.
   */
  const markDraftVerified = (conversionId: string, draftId: string) => {
    recordDraftWrite(conversionId, draftId);
    const mark = (d: ConversionDraft): ConversionDraft =>
      d.draft_id === draftId ? { ...d, status: 'verified' } : d;
    setConversion((prev) => prev ? { ...prev, drafts: prev.drafts.map(mark) } : prev);
    setEditingDraft((open) => (open ? mark(open) : open));
  };

  /**
   * A 409 or 404 from a draft save or verify (see `isDraftRefusal`) means the
   * server's draft is not the one on screen. Show the server's draft, and keep
   * the server's sentence on screen with it.
   */
  const handleDraftRefusal = async (err: APIError, conversionId: string, draftId: string) => {
    const outcome = await adoptServerConversion(conversionId, draftId);
    if (outcome === 'unavailable' && conflictReason(err) === 'already_verified') {
      markDraftVerified(conversionId, draftId);
    }
    loadDrafts();
    setActionError(
      outcome === 'unavailable'
        ? `${err.message} (The latest version could not be loaded; reopen the draft to see it.)`
        : err.message,
    );
  };

  /**
   * A batch just verified or discarded drafts the page may have open. The
   * editor learns about it the way it learns about a refusal: by reloading.
   */
  const resyncOpenDraft = async (refs: Array<{ conversion_id: string; draft_id: string }>) => {
    const open = openDraftRef.current;
    if (!open) return;
    if (!refs.some((r) => r.conversion_id === open.conversionId && r.draft_id === open.draftId)) return;
    await adoptServerConversion(open.conversionId, open.draftId);
  };

  const handleSaveDraft = async (content: string): Promise<ConversionDraft | null> => {
    if (!conversion || !editingDraft) return null;
    const conversionId = conversion.conversion_id;
    const draftId = editingDraft.draft_id;
    setActionError(null);
    setSaving(true);
    try {
      const updated = await updateDraft(conversionId, draftId, content);
      recordDraftWrite(conversionId, updated.draft_id);
      setConversion((prev) => prev ? { ...prev, drafts: prev.drafts.map((d) => d.draft_id === updated.draft_id ? updated : d) } : prev);
      setEditingDraft(updated);
      return updated;
    } catch (err: unknown) {
      if (isDraftRefusal(err)) {
        await handleDraftRefusal(err, conversionId, draftId);
        return null;
      }
      // Anything else (a 422 on length, a network failure) is the editor's own
      // inline save error; the draft on screen is still the server's.
      throw err;
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyConfirmed = async () => {
    if (!conversion || !confirmVerify) return;
    const conversionId = conversion.conversion_id;
    const draftId = confirmVerify.draft_id;
    setActionError(null);
    try {
      await verifyDraft(conversionId, draftId);
      const outcome = await adoptServerConversion(conversionId, draftId);
      if (outcome === 'unavailable') {
        // The verify itself succeeded.
        markDraftVerified(conversionId, draftId);
        setActionError('Activated, but the latest version of the runbook could not be loaded; reopen it to see its final text.');
      }
      loadDrafts();
      setDocsRefreshKey((k) => k + 1);
    } catch (err: unknown) {
      if (isDraftRefusal(err)) {
        await handleDraftRefusal(err, conversionId, draftId);
      } else {
        setActionError(err instanceof Error ? err.message : 'Verification failed');
      }
    } finally {
      setConfirmVerify(null);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!conversion || !confirmDelete) return;
    setActionError(null);
    try {
      await deleteDraft(conversion.conversion_id, confirmDelete.draft_id);
      setConversion((prev) => prev ? { ...prev, drafts: prev.drafts.filter((d) => d.draft_id !== confirmDelete.draft_id) } : prev);
      loadDrafts();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Failed to delete draft');
    } finally {
      setConfirmDelete(null);
    }
  };

  // Batch verify with chunked progress — small batches to avoid timeouts. Each
  // chunk is its own request and so its own indexing window: a later chunk can
  // activate after an earlier one came back deferred (faultmaven#2055).
  const BATCH_SIZE = 5;

  /**
   * Activate `refs` chunk by chunk, and put what every status came to in the
   * batch summary. The batch ends, and Activate All enables, only once the
   * drafts list has reloaded: before that it would offer the drafts just activated.
   */
  const runBatch = async (refs: BatchDraftRef[], entry: 'selection' | 'all') => {
    setBatchActionInProgress(true);
    setBatchSummary(null);
    setBatchProgress({ total: refs.length, completed: 0 });
    const tally = emptyTally();

    for (let i = 0; i < refs.length; i += BATCH_SIZE) {
      const chunk = refs.slice(i, i + BATCH_SIZE);
      try {
        addToTally(tally, await verifyBatch(chunk));
      } catch (err: unknown) {
        // Count chunk items as failed, with the request's own sentence, but continue with next chunk
        const error = sentenceFrom(err) || 'Request failed';
        tally.counts.failed += chunk.length;
        for (const ref of chunk) {
          tally.results.push({ ...ref, status: 'failed', error, knowledge_item_id: null });
        }
      }
      setBatchProgress((prev) => prev ? { ...prev, completed: Math.min(i + chunk.length, refs.length) } : prev);
    }

    setBatchProgress(null);
    setBatchSummary(tally);
    setDocsRefreshKey((k) => k + 1);
    // The newest load: one another action (Scan, Try again, an editor action) starts meanwhile supersedes this one.
    let load = loadDrafts();
    let listed = await load;
    while (load !== draftsLoad.current) listed = await (load = draftsLoad.current);

    // The deferred drafts stay selected, so Activate runs them again in one click: only those the
    // reloaded list holds as drafts and the current case filter shows. When the reload failed, the
    // page's latest list says which; only deferred drafts are kept either way.
    const now = viewNow.current;
    const kept = refs.filter((ref) => {
      const d = (listed ?? draftsRef.current).find((x) => sameDraft(x, ref));
      return tally.results.some((r) => r.status === 'deferred' && sameDraft(r, ref))
        && d?.status === 'draft' && (!now.caseFilter || d.case_id === now.caseFilter);
    });
    if (entry === 'all' && tally.counts.deferred === 0) {
      setSelectedDrafts([]);
      setActiveTab('documents');
    } else if (now.activeTab !== 'drafts') {
      // Off the Drafts tab, the selection waits for it; Activate All opens it.
      if (entry === 'all') setActiveTab('drafts');
      selectionOnViewChange.current = { refs: kept, caseFilter: now.caseFilter };
    } else {
      setSelectedDrafts(kept);
    }
    // The draft open in the editor may have been one of them (the banner stays
    // up under an open editor, and an editor can be opened mid-batch).
    await resyncOpenDraft(refs);
    setBatchActionInProgress(false);
  };

  const handleBatchVerify = async () => {
    if (selectedDrafts.length > 0) await runBatch(selectedDrafts, 'selection');
  };

  const handleBatchDelete = async () => {
    setBatchActionInProgress(true);
    try {
      for (const ref of selectedDrafts) {
        try {
          await deleteDraft(ref.conversion_id, ref.draft_id);
        } catch { /* continue */ }
      }
      setSelectedDrafts([]);
      loadDrafts();
      await resyncOpenDraft(selectedDrafts);
    } finally {
      setBatchActionInProgress(false);
    }
  };

  // First-time ingestion: ingest all pending drafts
  const handleIngestAll = async () => {
    const pending = drafts.filter((d) => d.status === 'draft');
    const refs = pending.map((d) => ({ conversion_id: d.conversion_id, draft_id: d.draft_id }));
    setSelectedDrafts(refs);
    await runBatch(refs, 'all');
  };

  const handleOverlayBack = () => {
    if (overlayMode === 'editor') {
      setEditingDraft(null);
      setOverlayMode('results');
    } else {
      closeOverlay();
    }
  };

  const liveDraftCount = drafts.filter((d) => d.status === 'draft').length;
  const draftCount = drafts.length > 0 ? liveDraftCount : cachedCount;
  const pendingCount = drafts.filter((d) => d.status === 'draft').length;
  const showFirstTimeBanner = initialLoadDone && pendingCount > 0 && runbookCount === 0 && !bannerDismissed;
  // Titles from the loaded drafts, which list activated ones too (#262); a draft not loaded is named by its id.
  const batchOutcome = batchSummary
    ? describeBatch(batchSummary, (ref) =>
        drafts.find((d) => sameDraft(d, ref))?.title || ref.draft_id)
    : null;

  return (
    <div className="min-h-screen bg-fm-canvas">
      <PageHeader onLogout={handleLogout} />

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h2 className="text-fm-heading font-bold text-fm-text-primary mb-1">Knowledge Base</h2>
            <p className="text-fm-text-secondary">Build and maintain your troubleshooting runbooks — the knowledge FaultMaven draws on during investigations.</p>
          </div>
          {!overlayMode && (
            <NewDropdown
              onUpload={() => openOverlay('upload')}
              onConvert={() => openOverlay('convert')}
              onManual={() => openOverlay('manual')}
            />
          )}
        </div>

        {/* First-time ingestion banner */}
        {showFirstTimeBanner && (
          <div className="mb-6 p-4 bg-fm-accent/5 border border-fm-accent/20 rounded-fm-card">
            {/* Whenever no batch runs, so the drafts a batch left as drafts can be activated again from here. */}
            {!batchProgress && (
              <>
                <p className="text-sm text-fm-text-primary font-medium mb-2">
                  {pendingCount} runbook{pendingCount !== 1 ? 's' : ''} ready to ingest
                </p>
                <p className="text-xs text-fm-text-secondary mb-3">
                  Built-in runbooks have been discovered. Ingest them to make them searchable during investigations.
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={handleIngestAll}
                    // Also while the drafts list is stale (its latest load failed), until a load succeeds.
                    disabled={batchActionInProgress || draftsError !== null}
                    className="px-4 py-2 text-sm font-medium text-white bg-fm-accent rounded-fm-btn hover:brightness-110 transition-colors disabled:opacity-50"
                  >
                    Activate All
                  </button>
                  <button
                    onClick={() => { setBannerDismissed(true); setActiveTab('drafts'); }}
                    className="px-4 py-2 text-sm font-medium text-fm-text-secondary border border-fm-border rounded-fm-btn hover:bg-fm-elevated transition-colors"
                  >
                    Review First
                  </button>
                </div>
              </>
            )}

            {batchProgress && (
              <div>
                <p className="text-sm text-fm-text-primary font-medium mb-2">
                  Ingesting runbooks...
                </p>
                <div className="w-full bg-fm-surface-alt rounded-full h-2 mb-2">
                  <div
                    className="bg-fm-accent h-2 rounded-full transition-all"
                    style={{ width: `${(batchProgress.completed / batchProgress.total) * 100}%` }}
                  />
                </div>
                <p className="text-xs text-fm-text-tertiary">
                  {batchProgress.completed} of {batchProgress.total} complete
                </p>
              </div>
            )}

          </div>
        )}

        {/* The batch summary: page level and outside the overlay guard, so it is seen from the
            Drafts tab's Activate, after Activate All's tab switch, and with the editor open. */}
        {batchOutcome && (
          <OutcomeNotice tone={batchOutcome.tone} onDismiss={() => setBatchSummary(null)}>
            {batchOutcome.lines.map((line, i) => <p key={i}>{line}</p>)}
          </OutcomeNotice>
        )}

        {/* Overlay panel (creation/editing) — mounted only when active so the
            panel's hooks mount/unmount as a whole rather than toggling hook
            count on the same fiber (rules of hooks). */}
        {overlayMode && (
        <OverlayPanel
          mode={overlayMode}
          onUploadFile={handleUploadFile}
          conversion={conversion}
          convertError={convertError}
          converting={converting}
          onWriteRunbook={() => {
            setConvertError(null);
            openOverlay('manual');
          }}
          onConvert={handleConvert}
          manualLoading={manualLoading}
          manualError={manualError}
          onManualCreate={handleManualCreate}
          editingDraft={editingDraft}
          editorSync={editorSync}
          saving={saving}
          onEdit={handleEdit}
          onSave={handleSaveDraft}
          onVerify={(draft) => setConfirmVerify(draft)}
          onDelete={(draft) => setConfirmDelete(draft)}
          onBack={handleOverlayBack}
          onClose={closeOverlay}
        />
        )}

        {/* Tab bar */}
        {!overlayMode && (
          <>
            <div className="flex gap-1 mb-4 border-b border-fm-border">
              <button
                onClick={() => setActiveTab('documents')}
                className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px flex items-center gap-2 ${
                  activeTab === 'documents'
                    ? 'text-fm-accent border-fm-accent'
                    : 'text-fm-text-tertiary border-transparent hover:text-fm-text-primary'
                }`}
              >
                Runbooks
                {runbookCount > 0 && (
                  <span className="bg-fm-success/10 text-fm-success text-xs px-1.5 py-0.5 rounded-full font-mono">
                    {runbookCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => setActiveTab('drafts')}
                className={`px-4 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px flex items-center gap-2 ${
                  activeTab === 'drafts'
                    ? 'text-fm-accent border-fm-accent'
                    : 'text-fm-text-tertiary border-transparent hover:text-fm-text-primary'
                }`}
              >
                Drafts
                {draftCount > 0 && (
                  <span className="bg-fm-warning-bg text-fm-warning text-xs px-1.5 py-0.5 rounded-full font-mono">
                    {draftCount}
                  </span>
                )}
              </button>
            </div>

            <div className="bg-fm-surface rounded-fm-card border border-fm-border p-5">
              <div className={activeTab === 'documents' ? '' : 'hidden'}>
                <DocumentsTab isAdmin={isAdmin} userId={authState?.user?.user_id ?? null} refreshKey={docsRefreshKey} onCountChange={setRunbookCount} />
              </div>
              {activeTab === 'drafts' && (
                <DraftsTab
                  drafts={
                    caseFilter
                      ? drafts.filter((d) => d.case_id === caseFilter)
                      : drafts
                  }
                  caseFilter={caseFilter}
                  onClearCaseFilter={clearCaseFilter}
                  loading={draftsLoading}
                  loadError={draftsError}
                  onOpen={handleOpenDraft}
                  onRefresh={loadDrafts}
                  scanAvailable={scanAvailable}
                  onScan={handleScan}
                  onDismissScan={() => setScanResult(null)}
                  scanning={scanning}
                  scanResult={scanResult}
                  selectedDrafts={selectedDrafts}
                  onSelectionChange={setSelectedDrafts}
                  onBatchVerify={handleBatchVerify}
                  onBatchDelete={handleBatchDelete}
                  batchActionInProgress={batchActionInProgress}
                />
              )}
            </div>
          </>
        )}

        {/* Action error banner */}
        {actionError && (
          <div className="fixed bottom-6 right-6 z-50 max-w-sm bg-fm-critical-bg border border-fm-critical-border rounded-fm-card p-4 shadow-fm-card flex items-start gap-3">
            <p className="text-sm text-fm-critical flex-1">{actionError}</p>
            <button onClick={() => setActionError(null)} className="text-fm-critical hover:brightness-75" aria-label="Dismiss">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        )}

        {/* Confirm dialogs */}
        <ConfirmDialog
          isOpen={!!confirmVerify}
          title="Activate Runbook"
          message="This will activate the runbook, making it searchable by the AI during investigations."
          confirmLabel="Confirm"
          onConfirm={handleVerifyConfirmed}
          onCancel={() => setConfirmVerify(null)}
        />
        <ConfirmDialog
          isOpen={!!confirmDelete}
          title="Delete Draft"
          message="Delete this draft? The runbook file will be removed. This cannot be undone."
          confirmLabel="Delete"
          onConfirm={handleDeleteConfirmed}
          onCancel={() => setConfirmDelete(null)}
        />
      </main>
    </div>
  );
}
