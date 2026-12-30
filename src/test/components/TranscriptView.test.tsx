import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TranscriptView } from '../../components/TranscriptView';
import type { CaseMessage } from '../../types/cases';

function makeMessage(overrides: Partial<CaseMessage> & { message_id: string }): CaseMessage {
  return {
    role: 'user',
    content: 'placeholder',
    created_at: '2024-01-01T00:00:00Z',
    turn_number: 1,
    ...overrides,
  };
}

/**
 * A message whose role is outside the generated contract union. The cast is the
 * point of the test: the union describes what the backend *declares*, and this
 * asserts what the component does with a value it did not — a role added
 * server-side and served to a client that predates it.
 */
function makeUnknownRoleMessage(message_id: string, content: string): CaseMessage {
  return {
    message_id,
    role: 'tool',
    content,
    created_at: '2024-01-01T00:00:00Z',
    turn_number: 1,
  } as unknown as CaseMessage;
}

/** The label rendered for a message, read from the row's header. */
function labelFor(content: string): string | null {
  const row = screen.getByText(content).closest('div.pl-4');
  return row?.querySelector('span')?.textContent ?? null;
}

describe('TranscriptView — message attribution', () => {
  it('labels the two conversational roles', () => {
    render(
      <TranscriptView
        messages={[
          makeMessage({ message_id: 'm1', role: 'user', content: 'The database is down' }),
          makeMessage({ message_id: 'm2', role: 'assistant', content: 'When did it start?' }),
        ]}
      />
    );

    expect(labelFor('The database is down')).toBe('You');
    expect(labelFor('When did it start?')).toBe('FaultMaven');
  });

  it('does not attribute a system message to the user', () => {
    // Verbatim shape of the runbook-conversion completion notice the backend
    // appends to `case.messages` (`RunbookCreator._run_runbook_conversion` in
    // milestone_engine/runbook_creation.py).
    // Rendered as "You", it read as the user announcing their own runbook.
    const notice = 'Your runbook draft is ready. View it in the Dashboard.';
    render(
      <TranscriptView
        messages={[
          makeMessage({ message_id: 'm1', role: 'user', content: 'Generate a runbook' }),
          makeMessage({
            message_id: 'm2',
            role: 'system',
            content: notice,
            metadata: { source: 'runbook_conversion_complete' },
          }),
        ]}
      />
    );

    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(labelFor(notice)).not.toBe('You');
    expect(labelFor(notice)).not.toBe('FaultMaven');
    expect(labelFor(notice)).toBe('System');
  });

  it('does not attribute an unrecognised role to the user', () => {
    render(
      <TranscriptView
        messages={[
          makeMessage({ message_id: 'm1', role: 'user', content: 'Generate a runbook' }),
          makeUnknownRoleMessage('m2', 'Something a future backend sent'),
        ]}
      />
    );

    // The safety property, not the instance: whatever an unknown role renders
    // as, it must never claim the reader said it.
    expect(labelFor('Something a future backend sent')).not.toBe('You');
    expect(labelFor('Something a future backend sent')).toBe('System');
  });

  it('gives a notice no turn label, and does not disturb the turns around it', () => {
    render(
      <TranscriptView
        messages={[
          // Real clock turns. The fixture carried `turn_number: 1` on every row
          // while numbering came from POSITIONS; now the number is the row's
          // own, so a fixture that repeats one clock turn describes one turn.
          makeMessage({ message_id: 'm1', role: 'user', content: 'First question', turn_number: 1 }),
          makeMessage({ message_id: 'm2', role: 'assistant', content: 'First answer', turn_number: 1 }),
          makeMessage({ message_id: 'm3', role: 'system', content: 'Draft ready', turn_number: 1 }),
          makeMessage({ message_id: 'm4', role: 'user', content: 'Second question', turn_number: 2 }),
        ]}
      />
    );

    const noticeRow = screen.getByText('Draft ready').closest('div.pl-4');
    expect(noticeRow?.textContent).not.toMatch(/Turn/);

    // The notice sits inside turn 1 chronologically but claims no turn of its
    // own, and the next user message still opens turn 2.
    expect(screen.getByText('First question').closest('div.pl-4')?.textContent).toContain('Turn 1');
    expect(screen.getByText('Second question').closest('div.pl-4')?.textContent).toContain(
      'Turn 2'
    );
  });

  it('renders a notice more quietly than a conversational turn', () => {
    render(
      <TranscriptView
        messages={[
          makeMessage({ message_id: 'm1', role: 'user', content: 'A question' }),
          makeMessage({ message_id: 'm2', role: 'assistant', content: 'An answer' }),
          makeMessage({ message_id: 'm3', role: 'system', content: 'Draft ready' }),
        ]}
      />
    );

    const accentOf = (content: string) =>
      screen.getByText(content).closest('div.pl-4')?.className ?? '';

    expect(accentOf('Draft ready')).toContain('border-fm-border-subtle');
    expect(accentOf('A question')).not.toContain('border-fm-border-subtle');
    expect(accentOf('An answer')).toContain('border-fm-accent');
  });
});

describe("TranscriptView — a user's own message", () => {
  const rowOf = (role: CaseMessage['role'], content: string) => {
    const { container } = render(
      <TranscriptView messages={[makeMessage({ message_id: 'm1', role, content })]} />
    );
    return container.querySelector<HTMLElement>('div.pl-4')!;
  };

  it('keeps pasted text as typed', () => {
    // Each line was damaged by markdown, or deleted by `prepareMarkdown` (#312).
    const pasted = [
      '# cat /etc/hosts',
      '__init__ [ERROR] C:\\*tmp',
      '<server>',
      '  <!-- maxThreads=200 -->',
      '</server>',
    ].join('\n');
    const row = rowOf('user', pasted);
    expect(row.querySelector('p')?.textContent).toBe(pasted);
    expect(row.querySelector('p')?.className).toContain('whitespace-pre-wrap');
    expect(row.querySelector('h1, strong')).toBeNull();
  });

  it('sets fenced blocks and inline code as code', () => {
    const row = rowOf('user', 'Each is under its own `$` line:\n```\n$ ls\n  a\n```');
    expect(row.querySelector('code')?.textContent).toBe('`$`');
    expect(row.querySelector('pre')?.textContent).toBe('$ ls\n  a');
  });

  it.each(['assistant', 'system'] as const)('still renders a row from %s as markdown', (role) => {
    const row = rowOf(role, 'Check **node-local** storage');
    expect(row.querySelector('strong')?.textContent).toBe('node-local');
  });
});
