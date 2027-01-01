import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// A read that never settles by default: a resolved or closed case reads its UI
// view too (contract 11.3.0), and these status tests are not about it.
vi.mock('../../lib/api', () => ({ getCaseUI: vi.fn(() => new Promise(() => {})) }));

import { getCaseUI } from '../../lib/api';
import { IssueTab } from '../../components/IssueTab';
import vocabularies from '../../types/contract-vocabularies.json';
import type { CaseDetail, ClosureReason } from '../../types/cases';

function meaningOf(reason: ClosureReason): string {
  const entry = vocabularies.ClosureReason.find(({ value }) => value === reason);
  if (!entry) throw new Error(`the vendored contract publishes no meaning for ${reason}`);
  return entry.meaning;
}

function makeCaseDetail(overrides: Partial<CaseDetail> = {}): CaseDetail {
  return {
    case_id: 'case-1',
    deleting: false,
    title: 'DB Outage',
    description: 'Primary DB unresponsive',
    state: 'resolved',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    last_activity_at: '2024-01-02T00:00:00Z',
    resolved_at: '2024-01-01T02:00:00Z',
    closed_at: null,
    closure_reason: null,
    user_id: 'u1',
    enterprise_id: 'ent-1',
    current_turn: 5,
    source: 'copilot',
    is_terminal: true,
    turns_without_progress: 0,
    current_stage: null,
    milestones_completed: [],
    pending_milestones: [],
    evidence_count: 0,
    hypothesis_count: 0,
    solution_count: 0,
    escalated: false,
    use_runbooks: true,
    use_builtin_runbooks: true,
    ...overrides,
  };
}

describe('IssueTab status colour', () => {
  it('renders a resolved case status in success-green', () => {
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'resolved' })} />);
    expect(screen.getByText('resolved')).toHaveClass('text-fm-success');
  });

  it('does not paint a closed (not necessarily resolved) case green', () => {
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'closed', resolved_at: null })} />);
    const status = screen.getByText('closed');
    expect(status).not.toHaveClass('text-fm-success');
    expect(status).toHaveClass('text-fm-text-primary');
  });

  it('reads "Identified" from the backend milestone name, not from a local guess', () => {
    // `milestones_completed` is the CaseDetail field, which the backend fills
    // from `CaseProgress.completed_milestones` — a DERIVED map whose
    // `root_cause_identified` entry is `cause_state == IDENTIFIED`. #675/INV-35
    // retired the LLM-claimed milestone of the same name, and dashboard#128
    // read that as "the label is always Not identified"; it is not, because the
    // case-level snapshot was rewired to the derivation. This pins the reading
    // in both directions so the name cannot go quiet unnoticed — every fixture
    // in this file previously passed `milestones_completed: []`, so the label
    // had no coverage at all and a real regression here would have been silent.
    render(<IssueTab caseDetail={makeCaseDetail({ milestones_completed: ['root_cause_identified'] })} />);
    expect(screen.getByText('Identified')).toBeInTheDocument();
    expect(screen.queryByText('Not identified')).not.toBeInTheDocument();
  });

  it('reads "Not identified" when the engine has not identified a cause', () => {
    // CANDIDATES and UNKNOWN both land here: the backend map emits the name
    // only for IDENTIFIED, so the absence is the signal.
    render(<IssueTab caseDetail={makeCaseDetail({ milestones_completed: ['symptom_verified'] })} />);
    expect(screen.getByText('Not identified')).toBeInTheDocument();
  });

  it('survives a response with no milestones array at all', () => {
    // `milestones_completed` is required in the generated contract, but the
    // component carries a `|| []` fallback for it. Exercise that path rather
    // than leaving the only guard against a crash untested.
    const detail = makeCaseDetail();
    delete (detail as { milestones_completed?: unknown }).milestones_completed;
    render(<IssueTab caseDetail={detail} />);
    expect(screen.getByText('Not identified')).toBeInTheDocument();
    expect(screen.getByText('No milestones recorded.')).toBeInTheDocument();
  });

});

/** A closed case whose outcome record the server serves as `outcome`, with its `closure_reason` column set. */
function closedCase(outcome: unknown, overrides: Partial<CaseDetail> = {}): CaseDetail {
  return makeCaseDetail({
    state: 'closed',
    resolved_at: null,
    closed_at: '2024-01-01T02:00:00Z',
    closure_reason: 'mitigation_sufficient',
    outcome: outcome as CaseDetail['outcome'],
    ...overrides,
  });
}

/** The Closure Reason section's lines, or null when there is none. */
function closureSection(): string[] | null {
  const section = screen.queryByText('Closure Reason')?.closest('section');
  return section ? Array.from(section.querySelectorAll('p'), (p) => p.textContent ?? '') : null;
}

/** The Solution row's value, or null when there is none. */
function solutionRow(): HTMLElement | null {
  return (screen.queryByText('Solution:')?.nextElementSibling as HTMLElement | null) ?? null;
}

// #2615: every closure and solution label is a field of the outcome record,
// rendered verbatim. The strings are synthetic, so only those fields produce them.
describe('IssueTab renders the outcome record (#2615)', () => {
  it.each(vocabularies.ClosureReason.map(({ value }) => value))(
    'shows %s as its title, its statement, then its published meaning',
    (reason) => {
      render(
        <IssueTab
          caseDetail={closedCase({
            closure: { reason, label: `label ${reason}`, title: `Title ${reason}`, short_label: `Short ${reason}`, statement: `Statement ${reason}` },
            solution_label: 'Not verified',
          })}
        />,
      );
      expect(closureSection()).toEqual([`Title ${reason}`, `Statement ${reason}`, meaningOf(reason as ClosureReason)]);
    },
  );

  it('shows the title and the meaning alone when the record has no statement', () => {
    const closure = { reason: 'closed_rca_infeasible', label: 'l', title: 'Server title', short_label: 's', statement: null };
    render(<IssueTab caseDetail={closedCase({ closure, solution_label: 'Not verified' })} />);
    expect(closureSection()).toEqual(['Server title', meaningOf('closed_rca_infeasible')]);
  });

  it('shows the title and the statement for a reason this build does not know', () => {
    const closure = { reason: 'closed_by_a_newer_core', label: 'l', title: 'Newer title', short_label: 's', statement: 'Newer statement' };
    render(<IssueTab caseDetail={closedCase({ closure, solution_label: 'Not verified' })} />);
    expect(closureSection()).toEqual(['Newer title', 'Newer statement']);
  });

  it('shows the solution label verbatim', () => {
    render(<IssueTab caseDetail={makeCaseDetail({ outcome: { closure: null, solution_label: 'Server solution label' } })} />);
    expect(solutionRow()).toHaveTextContent(/^Server solution label$/);
  });

  it('greys the solution row exactly when the record shows no verified or confirmed fix', () => {
    // The ruling on #3213: the server's rule on the record's fields, never the
    // label (synthetic here) or the `closure_reason` column (set on every case).
    const declined = { reason: 'resolution_declined', label: 'l', title: 't', short_label: 's', statement: null };
    const other = { reason: 'mitigation_sufficient', label: 'l', title: 't', short_label: 's', statement: null };
    const cases = [
      [closedCase({ closure: null, solution_label: 'label A' }, { milestones_completed: ['solution_verified'], closure_reason: 'resolution_declined' }), 'text-fm-text-primary'],
      [closedCase({ closure: declined, solution_label: 'label B' }, { closure_reason: 'mitigation_sufficient' }), 'text-fm-text-primary'],
      [closedCase({ closure: other, solution_label: 'label C' }, { closure_reason: 'resolution_declined' }), 'text-fm-text-tertiary'],
    ] as const;
    for (const [caseDetail, colour] of cases) {
      const { unmount } = render(<IssueTab caseDetail={caseDetail} />);
      expect(solutionRow()).toHaveClass(colour);
      unmount();
    }
  });

  it.each([
    ['no outcome record', null, false],
    ['a core from 16.8.0 to 16.11.0 (a closure with no title, no solution label)', { closure: { reason: 'mitigation_sufficient', label: 'l' } }, false],
    ['a record folded open (no closure)', { closure: null, solution_label: 'Not verified' }, true],
  ])('shows no closure label for %s, though the column is set', (_shape, outcome, solutionShown) => {
    const { container } = render(<IssueTab caseDetail={closedCase(outcome)} />);
    expect(closureSection()).toBeNull();
    expect(solutionRow() !== null).toBe(solutionShown);
    expect(container.textContent).not.toMatch(/undefined|Mitigation applied/);
  });
});

// #296's Dashboard counterpart: `GET /cases/{id}` carries no verification, so a
// case past INQUIRY reads it from the case's UI view — a resolved or closed one
// too since contract 11.3.0 (faultmaven#1874).
describe('IssueTab problem statement against problem_status', () => {
  beforeEach(() => {
    // A block, not an expression: a function returned from beforeEach is run as
    // a teardown, and the reset returns the mock itself.
    vi.mocked(getCaseUI).mockReset();
  });

  it('strikes a statement the evidence showed was not present, with the finding', async () => {
    vi.mocked(getCaseUI).mockResolvedValue({
      problem_statement: 'Primary DB unresponsive',
      problem_verification: {
        problem_status: 'invalidated',
        invalidation_finding: 'Health checks passed throughout the window.',
      },
    } as never);
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'investigating', is_terminal: false })} />);

    expect(await screen.findByText('Not present: Health checks passed throughout the window.')).toBeInTheDocument();
    expect(screen.getByText('Primary DB unresponsive')).toHaveClass('line-through');
    expect(getCaseUI).toHaveBeenCalledWith('case-1');
  });

  it('keeps a closed false alarm struck through, with the finding', async () => {
    vi.mocked(getCaseUI).mockResolvedValue({
      problem_statement: 'Primary DB unresponsive',
      problem_verification: {
        problem_status: 'invalidated',
        invalidation_finding: 'Health checks passed throughout the window.',
      },
    } as never);
    render(
      <IssueTab
        caseDetail={makeCaseDetail({
          state: 'closed',
          resolved_at: null,
          closed_at: '2024-01-01T02:00:00Z',
          closure_reason: 'closed_false_alarm',
        })}
      />
    );

    expect(await screen.findByText('Not present: Health checks passed throughout the window.')).toBeInTheDocument();
    expect(screen.getByText('Primary DB unresponsive')).toHaveClass('line-through');
  });

  it("shows where a resolved case's revised statement started", async () => {
    vi.mocked(getCaseUI).mockResolvedValue({
      problem_statement: 'Orders API times out; DB latency is normal',
      problem_verification: {
        problem_status: 'verified',
        original_problem_statement: 'Primary DB unresponsive',
      },
    } as never);
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'resolved' })} />);

    expect(await screen.findByText(/Originally reported as.*Primary DB unresponsive/)).toBeInTheDocument();
    expect(screen.getByText('Orders API times out; DB latency is normal')).not.toHaveClass('line-through');
  });

  it('renders a terminal case from a server older than 11.3.0 as before', async () => {
    vi.mocked(getCaseUI).mockResolvedValue({ problem_statement: 'Primary DB unresponsive' } as never);
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'closed' })} />);

    await waitFor(() => expect(getCaseUI).toHaveBeenCalledWith('case-1'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByText('Primary DB unresponsive')).not.toHaveClass('line-through');
    expect(screen.queryByText(/Not present|Originally reported/)).toBeNull();
  });

  it('reads no verification for an inquiry case, which has no confirmed statement', () => {
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'inquiry', is_terminal: false, resolved_at: null })} />);
    expect(getCaseUI).not.toHaveBeenCalled();
  });

  it('re-reads the verification when the case revision moves, keeping the last one meanwhile', async () => {
    // #206: the docked panel commits turns while this tab is open, and the
    // verification moves with them. Real latency, so a statement cleared
    // during the re-read would be visible.
    const later = <T,>(body: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(body), 30));
    vi.mocked(getCaseUI)
      .mockImplementationOnce(() =>
        later({
          problem_statement: 'Orders API times out',
          problem_verification: { problem_status: 'unverified' },
        } as never),
      )
      .mockImplementationOnce(() =>
        later({
          problem_statement: 'Orders API times out',
          problem_verification: {
            problem_status: 'invalidated',
            invalidation_finding: 'Health checks passed throughout the window.',
          },
        } as never),
      );
    const investigating = makeCaseDetail({ state: 'investigating', is_terminal: false, resolved_at: null });
    const { rerender } = render(<IssueTab caseDetail={investigating} />);
    expect(await screen.findByText('Orders API times out')).toBeInTheDocument();

    // A new object at the same revision is not a change.
    rerender(<IssueTab caseDetail={{ ...investigating }} />);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(getCaseUI).toHaveBeenCalledTimes(1);

    rerender(<IssueTab caseDetail={{ ...investigating, updated_at: '2024-01-01T00:05:00Z' }} />);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByText('Orders API times out')).toBeInTheDocument();
    expect(await screen.findByText('Not present: Health checks passed throughout the window.')).toBeInTheDocument();
    expect(getCaseUI).toHaveBeenCalledTimes(2);
  });

  it('drops a judged statement the server has since cleared, falling back to the description', async () => {
    // A SUCCESSFUL read with no statement withdraws the last one and its
    // verification; only a FAILED read keeps what is on screen.
    const later = <T,>(body: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(body), 30));
    vi.mocked(getCaseUI)
      .mockImplementationOnce(() =>
        later({
          problem_statement: 'Orders API times out',
          problem_verification: {
            problem_status: 'invalidated',
            invalidation_finding: 'Health checks passed throughout the window.',
          },
        } as never),
      )
      .mockImplementationOnce(() => later({ problem_statement: '' } as never));
    const investigating = makeCaseDetail({ state: 'investigating', is_terminal: false, resolved_at: null });
    const { rerender } = render(<IssueTab caseDetail={investigating} />);
    expect(await screen.findByText('Not present: Health checks passed throughout the window.')).toBeInTheDocument();
    expect(screen.queryByText('Primary DB unresponsive')).toBeNull();

    rerender(<IssueTab caseDetail={{ ...investigating, updated_at: '2024-01-01T00:05:00Z' }} />);
    expect(await screen.findByText('Primary DB unresponsive')).toBeInTheDocument();
    expect(screen.queryByText('Orders API times out')).toBeNull();
    expect(screen.queryByText(/Not present/)).toBeNull();
    expect(getCaseUI).toHaveBeenCalledTimes(2);
  });

  it('keeps a judged statement whose refresh failed, and says it may be out of date', async () => {
    // A FAILED read replaces nothing, but what it kept is no longer the
    // server's latest word — the verification may have moved — so it says so,
    // as the other tabs do. A later successful read clears the note.
    const later = <T,>(body: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(body), 30));
    const judged = { problem_statement: 'Orders API times out', problem_verification: null };
    vi.mocked(getCaseUI)
      .mockImplementationOnce(() => later(judged as never))
      .mockImplementationOnce(
        () => new Promise((_, reject) => setTimeout(() => reject(new Error('offline')), 30)),
      )
      .mockImplementationOnce(() => later(judged as never));
    const investigating = makeCaseDetail({ state: 'investigating', is_terminal: false, resolved_at: null });
    const { rerender } = render(<IssueTab caseDetail={investigating} />);
    expect(await screen.findByText('Orders API times out')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();

    rerender(<IssueTab caseDetail={{ ...investigating, updated_at: '2024-01-01T00:05:00Z' }} />);
    expect(await screen.findByRole('status')).toHaveTextContent(/Couldn.t refresh/);
    expect(screen.getByText('Orders API times out')).toBeInTheDocument();

    rerender(<IssueTab caseDetail={{ ...investigating, updated_at: '2024-01-01T00:10:00Z' }} />);
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
    expect(screen.getByText('Orders API times out')).toBeInTheDocument();
    expect(getCaseUI).toHaveBeenCalledTimes(3);
  });

  it('keeps the description when the UI view cannot be read', async () => {
    vi.mocked(getCaseUI).mockRejectedValue(new Error('offline'));
    render(<IssueTab caseDetail={makeCaseDetail({ state: 'investigating', is_terminal: false })} />);
    await waitFor(() => expect(getCaseUI).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.getByText('Primary DB unresponsive')).not.toHaveClass('line-through');
    expect(screen.queryByText(/Not present/)).toBeNull();
  });
});
