import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PageHeader } from '../components/PageHeader';
import { CaseStateBadge } from '../components/CaseStateBadge';
import { CaseStageCell } from '../components/CaseStageCell';
import { caseTurnCount } from '../lib/cases/turnLabel';
import { CASE_DELETING_NOTICE, nextDeletingReread } from '../lib/cases/deleting';
import {
  archivingNotice, caseArchivedNotice, CaseArchivedContext, isArchivedRefusal, OPEN_RECORD_LABEL, KEPT_TEXT, recordNotice,
} from '../lib/cases/archive';
import { ArchivedCase } from '../components/ArchivedCase';
import { CaseTabs } from '../components/CaseTabs';
import { ConversationDock } from '../components/ConversationDock';
import { TeamShareBadge } from '../components/TeamShareBadge';
import { ShareCaseModal } from '../components/ShareCaseModal';
import { CaseDriverField } from '../components/CaseDriverField';
import { CaseRunbookField } from '../components/CaseRunbookField';
import { CasePersonName } from '../components/CasePersonName';
import { useAuth } from '../context/AuthContext';
import { useTeamSharing } from '../hooks/useTeamSharing';
import { useDockFits } from '../hooks/useDockFits';
import { readDockCollapsed, writeDockCollapsed } from '../lib/cases/dockPreference';
import { panelPlaceFor, resolveCaseConversationLayout, resolveCasePage, type PanelPlace } from '../lib/cases/conversationSurface';
import { forgetDeletedCase } from '../copilot/forgetCase';
import { partyLabels, isCaseCreator, isCaseDriver } from '../lib/cases/driver';
import { usePrefersExtensionForChat } from '../hooks/useChatSurface';
import { getCaseDetail, fetchCaseMarkdown, logoutAuth } from '../lib/api';
import { APIError } from '../lib/knowledge/errors';
import type { RunbookSwitches } from '../lib/runbookSwitches';
import { saveText } from '../lib/ui/saveText';
import type { CaseDetail, CaseSummary, ServedOutcome } from '../types/cases';

/**
 * Did the server answer that this viewer cannot read the case? `GET
 * /cases/{id}` gates on creator ∪ shared-to-my-teams and answers 404 outside
 * it; a 403 is read the same way — either way the viewer may not read it.
 */
function isCaseUnreadable(err: unknown): boolean {
  return err instanceof APIError && (err.statusCode === 404 || err.statusCode === 403);
}

/**
 * The error view's message, which takes focus and is announced when it mounts.
 * The view replaces the whole page, so whatever the user was standing on is
 * gone with it: after a refused hand-off whose re-read answers 404/403 (#208),
 * `CaseDriverField` had just put focus on the driver's name, and without this
 * it would drop to `<body>` with nothing said.
 */
function CaseErrorMessage({ message }: { message: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <p ref={ref} tabIndex={-1} role="alert" className="text-fm-critical text-sm">
      {message}
    </p>
  );
}

export default function CaseDetailPage() {
  const { caseId } = useParams<{ caseId: string }>();
  const navigate = useNavigate();
  const { clearAuthState, authState } = useAuth();
  const { enabled: teamSharingEnabled, teams, teamsById } = useTeamSharing();

  const [caseDetail, setCaseDetail] = useState<CaseDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showShareModal, setShowShareModal] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Where this page's panel stands, by its own word: null while it loads or failed.
  const [panelAt, setPanelAt] = useState<PanelPlace | null>(null);
  // The `archived_at` of this case whose record the user opened.
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  // Why the panel stays: see THE RULE in `loadCase`. 'failed' never replaces the other two.
  const [note, setNote] = useState<keyof typeof KEPT_TEXT | null>(null);

  const dockFits = useDockFits();
  const prefersExtension = usePrefersExtensionForChat();
  // Seeded from the stored preference rather than read on every render: the
  // toggle below is the only writer, so React state is the live value and
  // storage is where it survives a reload.
  const [dockOpen, setDockOpen] = useState(() => !readDockCollapsed());

  // The write is OUTSIDE the updater. React may double-invoke an updater in
  // StrictMode and may replay or discard one when a higher-priority render
  // interleaves, so a `localStorage` write in there can fire for a transition
  // that is then thrown away — leaving the stored preference disagreeing with
  // the dock on the next load. Updaters must be pure; this one reads `dockOpen`
  // directly because the toggle is a user gesture and cannot race itself.
  const toggleDock = () => {
    const next = !dockOpen;
    writeDockCollapsed(!next);
    setDockOpen(next);
  };

  const handleLogout = async () => {
    await logoutAuth();
    await clearAuthState();
  };

  // Monotonic request id: guards against a stale in-flight load (from a
  // previous caseId) resolving after a newer one and clobbering the page.
  const reqIdRef = useRef(0);

  // The case the ROUTE names right now. A callback created for an earlier
  // case (a hand-off answer that lands after the user navigated on) compares
  // against this, never against the id its own closure captured.
  const routeCaseIdRef = useRef(caseId);
  routeCaseIdRef.current = caseId;
  // No case at all once the page is left: a delete's answer must not navigate then.
  useEffect(() => {
    routeCaseIdRef.current = caseId;
    return () => { routeCaseIdRef.current = undefined; };
  }, [caseId]);

  // When the read whose answer the page shows was SENT: the deleting re-reads'
  // cap counts from the request that first saw `deleting`, request time included.
  const shownReadSentAtRef = useRef(0);

  const viewerId = authState?.user?.user_id;
  // `goesWith`: whether this answer (null: 404 or 403) would move or remove a rendered panel.
  const panelRef = useRef<{ archived: boolean; goesWith: (detail: CaseDetail | null) => boolean } | null>(null);
  panelRef.current = {
    archived: !!caseDetail?.archive,
    goesWith: (detail) =>
      panelAt !== null && !detail?.archive &&
      (!detail || panelPlaceFor({ isDriver: isCaseDriver(detail, viewerId), prefersExtension, dockFits }) !== panelAt),
  };

  // The user asked for the record. Whichever read of the case answers last settles it.
  const recordAskedRef = useRef(false);
  // The panel told of a change of this case. The next read that settles clears it, a failed one too.
  const panelToldRef = useRef(false);

  // Whether the newest read of the case is still on its way.
  const readingRef = useRef(false);

  const loadCase = useCallback(
    // `onReturn`: nobody asked; the user came back to the page.
    async (opts: { withSpinner?: boolean; onReturn?: boolean } = {}) => {
      // An answer that lands after the user moved on must not load its case here.
      if (!caseId || caseId !== routeCaseIdRef.current) return;
      const reqId = ++reqIdRef.current;
      readingRef.current = true;
      if (opts.withSpinner) {
        setLoading(true);
        // Reset the page-level error at the start of a fresh load; otherwise a
        // failure on one case poisoned every later navigation with a stale
        // error view even after a successful fetch.
        setError(null);
        setOpenedAt(null);
        recordAskedRef.current = false;
      }
      const sentAt = Date.now();
      let failure: unknown;
      const detail = await getCaseDetail(caseId).catch((err: unknown) => void (failure = err));
      if (reqId !== reqIdRef.current) return; // superseded by a newer load
      readingRef.current = false;
      if (opts.withSpinner) setLoading(false);
      const asked = recordAskedRef.current;
      recordAskedRef.current = false;
      const unreadable = !detail && isCaseUnreadable(failure);
      // THE RULE for a rendered panel, whose text and turn are nowhere else. Beside an
      // archived case no answer that would move or remove it (404/403, or a live case laid
      // out otherwise) is taken, whoever started the read; beside a live one, none to the
      // read on return or to "Open the record". The page then says so, but for a return to
      // a live case. The exception, beside an archived case: a 404 to the read that the
      // panel's word of a change started, or to the one that superseded it, is taken, as
      // the panel by itself closes a case that is gone.
      const { archived, goesWith } = panelRef.current!;
      const told = archived && panelToldRef.current && failure instanceof APIError && failure.statusCode === 404;
      panelToldRef.current = false;
      const guarded = !opts.withSpinner && !told && (archived || opts.onReturn || asked);
      if (guarded && (detail || unreadable) && goesWith(detail ?? null)) {
        if (archived || asked) setNote(detail ? 'live' : 'gone');
        return;
      }
      if (detail) {
        shownReadSentAtRef.current = sentAt;
        setCaseDetail(detail);
        setNote(null);
        if (asked && detail.archive) setOpenedAt(detail.archive.archived_at);
      } else if (opts.withSpinner || unreadable) {
        // The initial load owns the page-level error (which swaps the whole
        // page for an error view) for ANY failure. A quiet re-read — after a
        // turn, a hand-off, a refused hand-off, a team-share change — must not
        // blow away a working page on a TRANSIENT failure (network, 5xx); the
        // triggering action surfaces its own error.
        //
        // A 404 or 403 is not transient: it is the server saying this viewer
        // can no longer read the case (unshared from their team, or deleted),
        // which is what the initial load's error view says. Keeping the stale
        // case on screen would offer a record, and a composer, for a case the
        // server now refuses (#208). Every quiet caller means the same thing by
        // the re-read, so the rule lives here rather than in each of them; only
        // THE RULE above leaves a live panel.
        setError(failure instanceof Error ? failure.message : 'Failed to load case');
        setCaseDetail(null);
      } else if (asked) {
        setNote((known) => known ?? 'failed');
      }
    },
    [caseId]
  );

  useEffect(() => {
    void loadCase({ withSpinner: true });
  }, [loadCase]);

  // The docked panel changed a case (a committed turn, or a state transition it
  // saw). It has its own store and nobody here reads it, so the header re-reads
  // the case from the server. QUIET (no spinner): `loading` unmounts the page
  // body, and with it the dock — a refresh must not drop the conversation the
  // user is in. An id that is not this page's case (the panel can switch cases)
  // is not ours to refresh. "Ours" is the case the panel was mounted with
  // (`caseDetail.case_id`, what both mounts receive), not the route param.
  const shownCaseId = caseDetail?.case_id;
  const deleting = caseDetail?.deleting === true;
  const archive = caseDetail?.archive;
  // Closed, not just hidden: it must not reopen by itself when `deleting` clears.
  if ((deleting || archive) && showShareModal) setShowShareModal(false);

  // What `deleting` or an archive withholds (Share, its modal, the panel) can
  // unmount under the user's focus; it then moves to the notice, not to <body>. A
  // ref cleanup runs before the node is removed, and reads the render being
  // committed. So too with the tabs, and with the record as an undo removes it.
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const withholding = deleting || !!archive;
  const withholdingRef = useRef(withholding);
  withholdingRef.current = withholding;
  const refocusOnWithhold = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const putThereWithholding = withholdingRef.current;
    return () => {
      if ((putThereWithholding || withholdingRef.current) && el.contains(document.activeElement)) noticeRef.current?.focus();
    };
  }, []);

  // A delete of the shown case is running (contract 14.15.0, faultmaven#2341):
  // re-read it QUIETLY on copilot's schedule until it is gone (404/403, the
  // error view or `gone`), `deleting` clears, or the schedule ends (the page stays
  // read-only until the next read). Keyed on the SHOWN case and armed only once
  // it is the route's and no spinner load runs: `loadCase` keeps the previous
  // case on screen while the next one loads, and a quiet read superseding that
  // load would leave the page on the spinner. A superseded re-read still
  // schedules the next; a newer read that clears `deleting` disarms this.
  const deletingCaseId = deleting && !loading && note !== 'gone' && shownCaseId === caseId ? shownCaseId : null;
  useEffect(() => {
    if (!deletingCaseId) return;
    const firstSeenSentAt = shownReadSentAtRef.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = (previousDelay: number | null) => {
      const delay = nextDeletingReread(previousDelay, Date.now() - firstSeenSentAt);
      if (delay === null) return;
      timer = setTimeout(() => {
        void loadCase().then(() => {
          if (!stopped) schedule(delay);
        });
      }, delay);
    };
    schedule(null);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [deletingCaseId, loadCase]);

  const handleCaseChanged = useCallback(
    (changedId: string) => {
      if (changedId !== shownCaseId) return;
      panelToldRef.current = true;
      void loadCase();
    },
    [shownCaseId, loadCase]
  );

  // The panel can have another case open: that one's page has its record.
  const openRecord = useCallback(
    (id: string) => {
      if (id !== shownCaseId) return void navigate(`/cases/${id}`);
      recordAskedRef.current = true;
      void loadCase();
    },
    [shownCaseId, loadCase, navigate]
  );

  const rereadCase = useCallback(() => loadCase(), [loadCase]);

  // Coming back to the page reads the case again: it can have been archived, or
  // that undone, meanwhile. One quiet GET, never beside another read of the case,
  // and not under the Share dialog, whose words and choices a read would reset.
  // The tabs and the panel follow `updated_at`, so an unchanged case costs no more.
  const rereadOnReturn = shownCaseId !== undefined && shownCaseId === caseId && !showShareModal;
  useEffect(() => {
    if (!rereadOnReturn) return;
    const onReturn = () => {
      if (document.visibilityState !== 'hidden' && !readingRef.current) void loadCase({ onReturn: true });
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [rereadOnReturn, loadCase]);

  const handleDeleted = (deletedId: string) => {
    // For the account that deleted it, whoever is signed in by the time of the answer.
    if (viewerId) void forgetDeletedCase(viewerId, deletedId);
    if (deletedId === routeCaseIdRef.current) navigate('/cases', { replace: true });
  };

  // The driver changed (ADR-020 D4). Applied AT ONCE from the server's answer,
  // so the dock and the read-only state follow the new driver in this render
  // rather than after a round trip — a viewer who handed the case away must
  // not keep a composer the server will now refuse. Then the whole case is
  // re-read QUIETLY (the hand-off bumped its version). Only the driver fields
  // are taken from the answer: it is a `CaseSummary`, and the page holds a
  // `CaseDetail`. An answer for a case the route no longer names is ignored:
  // its closure's `loadCase` would load THAT case under this URL — a live
  // composer for the wrong case, or a spinner nothing clears. (The field also
  // drops an answer that lands after it unmounted; this is the second guard.)
  const handleDriverReassigned = useCallback(
    (updated: CaseSummary) => {
      if (updated.case_id !== routeCaseIdRef.current) return;
      setCaseDetail((prev) =>
        prev && prev.case_id === updated.case_id
          ? {
              ...prev,
              driver_id: updated.driver_id,
              driver_display_name: updated.driver_display_name,
            }
          : prev
      );
      void loadCase();
    },
    [loadCase]
  );
  // The runbook switches were saved: the same two steps, for the same reasons.
  const handleRunbookUseSaved = useCallback(
    (savedId: string, values: RunbookSwitches) => {
      if (savedId !== routeCaseIdRef.current) return;
      setCaseDetail((prev) => (prev && prev.case_id === savedId ? { ...prev, ...values } : prev));
      void loadCase();
    },
    [loadCase]
  );
  const handleCaseStale = useCallback(
    (staleId: string) => {
      if (staleId === routeCaseIdRef.current) void loadCase();
    },
    [loadCase]
  );

  // "Export to Markdown" (D2): a client-side download built from what the page can
  // read. It changes nothing, and it is not the record of an archived case, which
  // the server keeps (`ArchivedCase`).
  const handleExport = async () => {
    if (!caseDetail) return;
    setExporting(true);
    setExportError(null);
    try {
      const markdown = await fetchCaseMarkdown(caseDetail.case_id, caseDetail);
      saveText(`case_${caseDetail.case_id}.md`, markdown, 'text/markdown');
    } catch (err) {
      if (isArchivedRefusal(err)) void loadCase();
      setExportError(err instanceof Error ? err.message : 'Failed to export case');
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-fm-canvas">
        <PageHeader onLogout={handleLogout} />
        <div className="max-w-7xl mx-auto px-6 py-8 text-fm-text-tertiary">Loading case...</div>
      </div>
    );
  }

  if (error || !caseDetail) {
    return (
      <div className="min-h-screen bg-fm-canvas">
        <PageHeader onLogout={handleLogout} />
        <div className="max-w-7xl mx-auto px-6 py-8">
          <CaseErrorMessage message={error ?? 'Case not found.'} />
          <Link to="/cases" className="text-fm-accent text-sm hover:underline mt-2 inline-block">
            ← Back to Cases
          </Link>
        </div>
      </div>
    );
  }

  // The creator's two gates. Share-to-team is the CREATOR's (ADR-020 D2 —
  // governance: share, unshare, delete; the backend enforces the same) and
  // only shown where team sharing is live. Not the driver's: driving a case is
  // not a right to widen who reads it. The badge itself needs neither gate — a
  // case carries team ids only where sharing is wired. And this case's runbook
  // draft is always in the CREATOR's Knowledge Base (ADR-020 D6; core runs the
  // conversion as the case's `user_id`), so the Report tab links only the
  // creator to it (#262).
  const viewerIsCreator = isCaseCreator(caseDetail, viewerId);
  const canShare = teamSharingEnabled && viewerIsCreator && !withholding;

  /**
   * Whether the person looking at this case DRIVES it (ADR-020).
   *
   * Every reader views a case; its one driver writes it. A reader who does not
   * drive it — a teammate it is shared with, or its creator after handing it
   * on — must not be handed a composer: the server refuses their turns, and
   * the panel would offer an upload and a composer that can only fail.
   *
   * Derived from the case's own `driver_id` (the EFFECTIVE driver on the
   * wire), never from `user_id` and never from whether this page offers a
   * Share button, and it FAILS CLOSED: an unknown viewer, or a driver sent as
   * `null`, is not a match. An ABSENT `driver_id` key is a pre-13.2.0 core,
   * where the creator drives (`effectiveDriverId`).
   */
  const isDriver = isCaseDriver(caseDetail, viewerId);

  // The one question, asked once for the whole page (ADR-018 D2). Every input
  // is real: who drives from the case, width from the viewport, the dock's own
  // state, and the person's preference about where chat lives.
  const { shows, layout } = resolveCasePage({
    live: resolveCaseConversationLayout({ isDriver, prefersExtension, dockFits, dockOpen }),
    dockOpen,
    archivedAt: archive?.archived_at ?? null,
    openedAt,
    panelAt,
  });
  // The case is archived, and its panel stays until the user opens the record.
  const panelKept = shows === 'kept';
  const panelProps = {
    archived: !!archive,
    onCaseChanged: handleCaseChanged,
    onOpenRecord: openRecord,
    onPanelAt: setPanelAt,
  };

  const archivedNotice =
    archive && (panelKept ? caseArchivedNotice(archive.archived_at) : recordNotice(archive.archived_at));
  const notice = deleting ? CASE_DELETING_NOTICE : archivedNotice;
  const comingNotice = withholding ? null : archivingNotice(caseDetail.archives_at, isDriver);
  const outcome: ServedOutcome | null | undefined = caseDetail.outcome;
  const closure = archive && outcome?.closure?.title ? outcome.closure : null;

  // Once, beside the other header derivations: the count and its plural have to
  // come from the same answer, or a later change that makes this non-pure
  // renders "1 turns".
  const turns = caseTurnCount(caseDetail);

  return (
    /*
     * VIEWPORT-BOUNDED, not content-driven — a fixed height, not `min-h-screen`.
     *
     * The Transcript tab hosts the Copilot panel, and a panel is only usable if
     * its composer is on screen. While this page grew with its content the
     * panel had to name its own height, `h-[70vh] min-h-[28rem]`, which starts
     * wherever the case card happens to end: measured in a browser at
     * y≈384, putting the composer at y≈943 on a 900px viewport and y≈851 on
     * 768 — below the fold at both, so the first thing a user had to do to
     * type was scroll.
     *
     * Bounding the page instead lets the panel take exactly the room that is
     * left, which is what `/investigate` already does and why it fits. The case
     * header stays put because it is a non-shrinking sibling rather than
     * something the page scrolls away.
     *
     * `h-dvh`, not `h-screen`: `vh` ignores mobile browser toolbars, so the
     * bottom of the page — the composer — sits under them. And `min-h-[40rem]`
     * below the viewport height, so a genuinely short window (a laptop with
     * devtools open, a split screen) SCROLLS the page instead of crushing the
     * panel to nothing. Bounding the page must not mean the content has no
     * floor; that trades one unusable layout for another.
     */
    <div
      data-testid="case-detail-root"
      className={`flex flex-col bg-fm-canvas ${
        layout.viewportBounded ? 'h-dvh min-h-[40rem]' : 'min-h-screen'
      }`}
    >
      <PageHeader onLogout={handleLogout} />

      {/* `min-h-0` is load-bearing on every flex child down to the panel: a
          flex item's default `min-height:auto` refuses to shrink below its
          content, so one missing instance pushes the overflow back onto the
          page and the composer back below the fold. */}
      <main className="flex-1 min-h-0 w-full max-w-7xl mx-auto px-6 py-8 flex flex-col">
        <Link to="/cases" className="flex-shrink-0 text-sm text-fm-text-secondary hover:text-fm-accent transition-colors mb-4 inline-block">
          ← Cases
        </Link>

        {/* Case header. `flex-shrink-0`: it stays visible while the panel
            below it takes the remaining height. */}
        <div className="flex-shrink-0 bg-fm-surface rounded-fm-card border border-fm-border p-5 mb-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <h2 className="text-fm-heading font-bold text-fm-text-primary mb-1">
                {caseDetail.title || 'Untitled Case'}
              </h2>
              {/* An archived case's is a fixed text of the server's. */}
              {caseDetail.description && !archive && (
                <p className="text-sm text-fm-text-secondary mb-2 line-clamp-2">
                  {caseDetail.description}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <CaseStateBadge state={caseDetail.state} />
                {/* Only when a stage exists. In the tables a column header gives
                    the muted em dash its meaning; here there is no header, so a
                    bare dash floating between two badges reads as a glitch. This
                    condition is the exact complement of the cell's own muted
                    branch, so the header shows a stage precisely when the cell
                    would have something to say. The cell still owns every
                    label — this decides only whether to render it at all. */}
                {caseDetail.state === 'investigating' && caseDetail.current_stage && (
                  <CaseStageCell
                    state={caseDetail.state}
                    stage={caseDetail.current_stage}
                    turnsWithoutProgress={caseDetail.turns_without_progress}
                  />
                )}
                <TeamShareBadge teamIds={caseDetail.shared_team_ids} teamsById={teamsById} />
              </div>
              {closure && (
                <div className="mt-2 text-sm text-fm-text-secondary">
                  <p>{closure.title}</p>
                  {closure.statement && <p>{closure.statement}</p>}
                </div>
              )}
              {/* The live region is always rendered, its sentence only while
                  deleting or archived: one inserted with text already in it is
                  the case assistive technology announces least reliably. */}
              <p
                ref={noticeRef}
                role="status"
                tabIndex={-1}
                data-testid="case-deleting-notice"
                className={notice ? 'mt-2 text-sm text-fm-text-secondary outline-none' : 'outline-none'}
              >
                {notice ?? ''}
              </p>
              {comingNotice && <p className="mt-2 text-sm text-fm-text-secondary">{comingNotice}</p>}
            </div>
            <div className="flex-shrink-0 flex items-center gap-2">
              {canShare && (
                <button
                  ref={refocusOnWithhold}
                  onClick={() => setShowShareModal(true)}
                  className="px-3 py-1.5 text-xs text-fm-text-secondary border border-fm-border rounded-fm-btn hover:text-fm-accent hover:border-fm-accent/40 hover:bg-fm-accent/10 transition-colors"
                >
                  Share
                </button>
              )}
              {panelKept && (
                <button
                  ref={refocusOnWithhold}
                  onClick={() => openRecord(caseDetail.case_id)}
                  className="px-3 py-1.5 text-xs text-fm-text-secondary border border-fm-border rounded-fm-btn hover:text-fm-accent hover:border-fm-accent/40 hover:bg-fm-accent/10 transition-colors"
                >
                  {OPEN_RECORD_LABEL}
                </button>
              )}
              {caseDetail.is_terminal && !archive && (
                <button
                  ref={refocusOnWithhold}
                  onClick={handleExport}
                  disabled={exporting}
                  title="Download a self-contained Markdown record of this case"
                  className="px-3 py-1.5 text-xs text-fm-text-secondary border border-fm-border rounded-fm-btn hover:text-fm-accent hover:border-fm-accent/40 hover:bg-fm-accent/10 transition-colors disabled:opacity-50"
                >
                  {exporting ? 'Exporting…' : 'Export to Markdown'}
                </button>
              )}
            </div>
          </div>

          {exportError && !archive && (
            <p className="mt-2 text-xs text-fm-critical">{exportError}</p>
          )}

          {note && <p role="alert" className="mt-2 text-xs text-fm-critical">{KEPT_TEXT[note]}</p>}

          {/* Meta row */}
          <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-fm-text-tertiary">
            <span className="font-mono text-fm-text-tertiary select-all">{caseDetail.case_id}</span>
            <span>&middot;</span>
            <span>Created {new Date(caseDetail.created_at).toLocaleDateString()}</span>
            <span>&middot;</span>
            {/* Creator and driver (ADR-020 D5): who governs the case and who
                writes it. The driver field also carries the hand-off, for the
                two people allowed it — keyed by case, so a candidate list read
                for one case is never offered on the next. */}
            <span data-testid="case-creator">
              Creator{' '}
              <span className="text-fm-text-secondary">
                <CasePersonName label={partyLabels(caseDetail).creator} />
              </span>
            </span>
            <span>&middot;</span>
            <CaseDriverField
              key={caseDetail.case_id}
              caseId={caseDetail.case_id}
              parties={caseDetail}
              sharedTeamIds={caseDetail.shared_team_ids}
              viewerId={viewerId}
              onReassigned={handleDriverReassigned}
              onCaseStale={handleCaseStale}
              handOffWithheld={withholding}
            />
            {caseDetail.use_runbooks !== undefined && <span>&middot;</span>}
            <CaseRunbookField
              key={`runbooks-${caseDetail.case_id}`}
              caseId={caseDetail.case_id}
              values={caseDetail}
              mayChange={isDriver && !caseDetail.is_terminal && !deleting}
              onSaved={handleRunbookUseSaved}
              onCaseStale={handleCaseStale}
            />
            {!archive && (
              <>
                <span>&middot;</span>
                <span>{turns} turn{turns !== 1 ? 's' : ''}</span>
              </>
            )}
          </div>
        </div>

        {/* THE RECORD ON THE LEFT, THE CONVERSATION ON THE RIGHT — the whole
            point of the dock (ADR-018 D2), and the workflow #124 removed by
            making them mutually exclusive tabs. The case header above spans
            both: it identifies the case, and neither column owns that.

            `min-w-0` on the record column so a wide table or a long unbroken
            token inside a tab cannot push the dock off the side — a flex item
            refuses to shrink below its content without it, the same trap as
            `min-h-0` one axis over. */}
        {shows === 'record' ? (
          <div key="record" ref={refocusOnWithhold}>
            <ArchivedCase
              key={`${caseDetail.case_id} ${archive?.archived_at}`}
              caseId={caseDetail.case_id}
              sharedTeamIds={caseDetail.shared_team_ids ?? []}
              teamsById={teamsById}
              viewerIsCreator={viewerIsCreator}
              deleting={deleting}
              onStale={rereadCase}
              onDeleted={handleDeleted}
              controlsRef={refocusOnWithhold}
            />
          </div>
        ) : (
          // Keyed apart: as one element, its ref would not see its content go.
          <div key="live" ref={refocusOnWithhold} className="flex-1 min-h-0 flex gap-5 mb-5">
            <div
              className={`flex-1 min-w-0 min-h-0 flex-col bg-fm-surface rounded-fm-card border border-fm-border p-5 ${
                panelKept && layout.surface !== 'tab-live' ? 'hidden' : 'flex'
              }`}
            >
              <CaseArchivedContext.Provider value={rereadCase}>
                <CaseTabs
                  caseId={caseDetail.case_id}
                  caseDetail={caseDetail}
                  layout={layout}
                  readOnly={!isDriver}
                  viewerIsCreator={viewerIsCreator}
                  withheldRef={refocusOnWithhold}
                  {...panelProps}
                />
              </CaseArchivedContext.Provider>
            </div>

            {layout.dockPresent && (
              <ConversationDock
                caseId={caseDetail.case_id}
                readOnly={!isDriver}
                open={dockOpen}
                onToggle={toggleDock}
                {...panelProps}
              />
            )}
          </div>
        )}
      </main>

      <ShareCaseModal
        isOpen={showShareModal && !withholding}
        caseId={caseDetail.case_id}
        sharedTeamIds={caseDetail.shared_team_ids ?? []}
        teams={teams}
        onClose={() => setShowShareModal(false)}
        onChanged={() => void loadCase()}
        dialogRef={refocusOnWithhold}
      />
    </div>
  );
}
