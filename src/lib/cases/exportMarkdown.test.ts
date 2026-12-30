// Case Markdown export (D2) — the builder is pure, so it is asserted directly.

import { describe, it, expect } from 'vitest';
import { buildCaseMarkdown } from './exportMarkdown';
import vocabularies from '../../types/contract-vocabularies.json';
import type {
  CaseDetail,
  CaseMessage,
  EvidenceDetails,
  HypothesisSummary,
} from '../../types/cases';

// Minimal shapes: the builder only reads the fields referenced below. Cast the
// fixtures to the full contract types to keep the test focused on output.
const caseDetail = {
  case_id: 'case-42',
  title: 'DB Outage',
  description: 'Primary DB unresponsive',
  // CLOSED, not resolved: `closure_reason` is only ever set for CLOSED cases
  // (RESOLVED carries null), and it is an engine-derived enum key rather than
  // prose. The previous fixture had it both ways round — a resolved case with a
  // hand-written sentence — which is why nothing caught the raw key reaching
  // users under a "Resolution Notes" heading.
  state: 'closed',
  created_at: '2026-07-01T00:00:00Z',
  resolved_at: null,
  closed_at: '2026-07-01T01:00:00Z',
  closure_reason: 'closed_insufficient_evidence',
  // The server's record; its strings are synthetic, so only these fields produce them.
  outcome: {
    closure: {
      reason: 'closed_insufficient_evidence',
      label: 'Server label',
      title: 'Server title',
      short_label: 'Server Short',
      statement: 'Server statement.',
    },
    solution_label: 'Verified',
  },
  current_turn: 4,
  milestones_completed: ['root_cause_identified', 'solution_verified'],
  pending_milestones: [],
  is_terminal: true,
} as unknown as CaseDetail;

// `turn_number` is not decoration here: the label comes from the ROW now, so a
// fixture without one describes a row the server never sent and gets no label.
const messages = [
  { message_id: 'm0', role: 'user', content: 'DB is down', turn_number: 1 },
  { message_id: 'm1', role: 'assistant', content: 'Checking connections', turn_number: 1 },
] as unknown as CaseMessage[];

const evidence = [
  {
    evidence_id: 'e1',
    category: 'log_line',
    summary: 'pool exhausted',
    extract: 'ERROR: connection pool exhausted',
    analysis: 'All connections were in use.',
    collected_at_turn: 2,
    source_file: { filename: 'db.log' },
    related_hypotheses: [],
  },
] as unknown as EvidenceDetails[];

const hypotheses = [
  { hypothesis_id: 'h1', text: 'Pool exhausted', state: 'validated', likelihood: 0.9, evidence_count: 1 },
] as unknown as HypothesisSummary[];

function meaningOf(reason: string): string {
  const entry = vocabularies.ClosureReason.find(({ value }) => value === reason);
  if (!entry) throw new Error(`the vendored contract publishes no meaning for ${reason}`);
  return entry.meaning;
}

/** The export's Closure Reason line for `caseDetail` with `outcome`, or null with no section. */
function closureLine(outcome: unknown): string | null {
  const md = buildCaseMarkdown({
    caseDetail: { ...caseDetail, outcome } as unknown as CaseDetail,
    messages: [],
    evidence: [],
    hypotheses: [],
  });
  expect(md).not.toContain('undefined');
  const lines = md.split('\n');
  const at = lines.indexOf('### Closure Reason');
  return at === -1 ? null : lines[at + 2];
}

describe('buildCaseMarkdown', () => {
  it('assembles a self-contained record with every section', () => {
    const md = buildCaseMarkdown({ caseDetail, messages, evidence, hypotheses });

    expect(md).toContain('# DB Outage');
    expect(md).toContain('**Case ID:** `case-42`');
    expect(md).toContain('## Issue');
    expect(md).toContain('Primary DB unresponsive');
    expect(md).toContain('## Milestones');
    expect(md).toContain('- root cause identified');
    expect(md).toContain('## Hypotheses');
    expect(md).toContain('**[validated]** Pool exhausted');
    expect(md).toContain('## Evidence');
    expect(md).toContain('ERROR: connection pool exhausted');
    expect(md).toContain('_Source: db.log · turn 2_');
    expect(md).toContain('## Resolution');
    // The server's title and statement, then the meaning the contract
    // publishes, verbatim (#2615, FaultMaven/faultmaven#2411); never the key.
    expect(md).toContain('### Closure Reason');
    expect(md).toContain(`**Server title** — Server statement. ${meaningOf('closed_insufficient_evidence')}`);
    expect(md).not.toContain('closed_insufficient_evidence');
    expect(md).toContain('## Transcript');
    expect(md).toContain('#### You · Turn 1');
    expect(md).toContain('#### FaultMaven · Turn 1');
  });

  it('does not attribute a system notice or an unknown role to the user', () => {
    // The export is the archival artifact, so a misattribution recorded here
    // outlives the session. The backend appends runbook-conversion notices to
    // `case.messages` with `role: "system"` and the messages endpoint does not
    // filter them, so this row reaches the exporter on a real case. The `tool`
    // row is the same hazard one step ahead: a role the contract does not yet
    // declare must not fall into the "You" arm either.
    //
    // Attribution consistency with the on-screen renderer is asserted in
    // src/test/lib/messageAttribution.test.tsx — this covers the export path.
    const withNotice = [
      { message_id: 'm0', role: 'user', content: 'DB is down', turn_number: 1 },
      { message_id: 'm1', role: 'assistant', content: 'Checking connections', turn_number: 1 },
      { message_id: 'm2', role: 'system', content: 'Your runbook draft is ready.', turn_number: 1 },
      { message_id: 'm3', role: 'tool', content: 'Something a future backend sent', turn_number: 1 },
    ] as unknown as CaseMessage[];

    const md = buildCaseMarkdown({ caseDetail, messages: withNotice, evidence, hypotheses });

    expect(md).toContain('#### System\n\n> Your runbook draft is ready.');
    expect(md).toContain('#### System\n\n> Something a future backend sent');
    expect(md).not.toMatch(/#### You · Turn 1\n\n(> )?Your runbook draft is ready\./);
    expect(md).not.toMatch(/#### You · Turn 1\n\n(> )?Something a future backend sent/);

    // A notice claims no turn — matching the screen, which prints none.
    expect(md).not.toContain('#### System · Turn');

    // …and the conversational turns around it are untouched.
    expect(md).toContain('#### You · Turn 1\n\nDB is down');
    expect(md).toContain('#### FaultMaven · Turn 1\n\n> Checking connections');
  });

  it('omits optional sections when their data is absent', () => {
    const bare = {
      ...caseDetail,
      description: '',
      outcome: null,
      milestones_completed: [],
    } as unknown as CaseDetail;

    const md = buildCaseMarkdown({ caseDetail: bare, messages: [], evidence: [], hypotheses: [] });

    expect(md).toContain('_No problem statement recorded._');
    expect(md).not.toContain('## Milestones');
    expect(md).not.toContain('## Hypotheses');
    expect(md).not.toContain('## Evidence');
    expect(md).not.toContain('## Transcript');
    expect(md).not.toContain('### Closure Reason');
  });
});

// #2615: the export writes the outcome record's fields, as the Issue tab shows them.
describe('buildCaseMarkdown closure reason', () => {
  const closure = (reason: string, statement: string | null) => ({
    reason, label: `label ${reason}`, title: `Title ${reason}`, short_label: `Short ${reason}`, statement,
  });

  it.each(vocabularies.ClosureReason.map(({ value }) => value))(
    'writes %s as its title, then its statement and published meaning',
    (reason) => {
      expect(closureLine({ closure: closure(reason, `Statement ${reason}.`), solution_label: 'x' })).toBe(
        `**Title ${reason}** — Statement ${reason}. ${meaningOf(reason)}`,
      );
    },
  );

  it('writes the title and the meaning when the record has no statement', () => {
    expect(closureLine({ closure: closure('solution_deferred', null) })).toBe(
      `**Title solution_deferred** — ${meaningOf('solution_deferred')}`,
    );
  });

  it('writes the title, and the statement when present, for a reason this build does not know', () => {
    expect(closureLine({ closure: closure('closed_by_a_newer_core', 'Newer statement.') })).toBe(
      '**Title closed_by_a_newer_core** — Newer statement.',
    );
    expect(closureLine({ closure: closure('closed_by_a_newer_core', null) })).toBe('**Title closed_by_a_newer_core**');
  });

  it.each([
    ['no outcome record', null],
    ['a record folded open (no closure)', { closure: null, solution_label: 'Not verified' }],
    ['a core from 16.8.0 to 16.11.0 (a closure with no title)', { closure: { reason: 'mitigation_sufficient', label: 'l' } }],
  ])('writes no section for %s, though the column is set', (_shape, outcome) => {
    expect(closureLine(outcome)).toBeNull();
  });
});
