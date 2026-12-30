/**
 * The Markdown export, read back through a Markdown parser (#313).
 *
 * The export is the archival copy, so it is held to what a reader sees when it
 * is rendered: no text inserted into it may change how the text after it
 * renders, and what a user typed reads back as typed.
 *
 * That holds in a viewer that passes HTML through, too. There the end of a block
 * quote does not end a comment or a <style> opened inside it: the browser reads
 * the page after Markdown is done. So every export here must hold no live HTML.
 */
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { buildCaseMarkdown, type CaseMarkdownInputs } from '../../../lib/cases/exportMarkdown';

const F = '```';

interface HastNode {
  type: string;
  value?: string;
  children?: HastNode[];
}

/** The HTML a viewer would pass through: react-markdown marks it `raw`, then makes it text. */
function liveHtml(markdown: string): string[] {
  const found: string[] = [];
  const visit = (node: HastNode) => {
    if (node.type === 'raw') found.push(node.value ?? '');
    node.children?.forEach(visit);
  };
  render(
    <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[() => (tree: HastNode) => visit(tree)]}>
      {markdown}
    </Markdown>,
  ).unmount();
  return found;
}

function exported(over: {
  detail?: object;
  messages?: { role: string; content: string }[];
  evidence?: object[];
  hypotheses?: object[];
}): HTMLElement {
  const markdown = buildCaseMarkdown({
    caseDetail: {
      case_id: 'case-1',
      title: 'Title',
      description: 'Problem',
      state: 'investigating',
      created_at: '2026-07-01T00:00:00Z',
      current_turn: 1,
      ...over.detail,
    },
    messages: (over.messages ?? []).map((m, i) => ({ message_id: `m${i}`, turn_number: 1, ...m })),
    evidence: (over.evidence ?? []).map((e) => ({
      category: 'log_line',
      summary: 'summary',
      collected_at_turn: 1,
      ...e,
    })),
    hypotheses: over.hypotheses ?? [],
  } as unknown as CaseMarkdownInputs);
  expect(liveHtml(markdown)).toEqual([]);
  return render(<Markdown remarkPlugins={[remarkGfm]}>{markdown}</Markdown>).container;
}

/** The document's own headings: those no message brought with it. */
const outline = (doc: HTMLElement) =>
  [...doc.querySelectorAll('h1, h2, h3, h4')].filter((h) => !h.closest('blockquote')).map((h) => h.textContent);

/** Text that, inserted raw, takes over what follows it. */
const BREAKS_OUT: [string, string][] = [
  ['an unclosed fence', `look:\n${F}\nERR a`],
  ['a longer unclosed fence', `look:\n${F}${F}\nERR ${F} a`],
  ['an unclosed tilde fence', 'look:\n~~~\nERR a'],
  ['an unclosed HTML comment', 'look:\n<!-- maxThreads=200'],
  ['an unclosed HTML block', 'look:\n<pre>\n\nERR a'],
  ['an unclosed tag inside a line', 'look <textarea> or <style> here'],
  ['an HTML comment holding a fence', `<!--\n${F}\n-->\n${F}\n<script>\n${F}\n<style>`],
  ['a comment whose removal would join up another', 'a <!-<!-- x -->- maxThreads=200'],
  ['a comment HTML ends early', 'a <!-- b --!> <script> --> c'],
  ['headings', '# cat /etc/hosts\n## Resolution\ntext\n---'],
  ['a list left open', '- a\n  - b'],
  ['a lone carriage return before a fence', `look:\r${F}\rERR a`],
];

describe('the export contains the text it inserts', () => {
  const FRAME = ['Title', 'Issue', 'Resolution', 'Transcript'];

  it.each(BREAKS_OUT)('a message with %s, from any author', (_label, content) => {
    for (const role of ['user', 'assistant', 'system']) {
      const doc = exported({ messages: [{ role, content }, { role: 'assistant', content: 'Next **reply**' }] });
      const who = { user: 'You · Turn 1', assistant: 'FaultMaven · Turn 1', system: 'System' }[role];
      expect(outline(doc), role).toEqual([...FRAME, who, 'FaultMaven · Turn 1']);
      expect(doc.querySelector('blockquote:last-of-type strong')?.textContent, role).toBe('reply');
    }
  });

  it.each(BREAKS_OUT)('a problem statement, evidence extract and analysis with %s', (_label, text) => {
    const doc = exported({
      detail: { description: text },
      evidence: [{ extract: text, analysis: text }, { extract: 'second' }],
    });
    expect(outline(doc)).toEqual([
      'Title',
      'Issue',
      'Evidence',
      'log line — summary',
      'log line — summary',
      'Resolution',
    ]);
  });

  it('text that must stay on one line, when it holds a line break', () => {
    const text = `a\n\n# b\r\n${F}\nc`;
    const doc = exported({
      detail: { title: text },
      evidence: [{ summary: text, source_file: { filename: text } }],
      hypotheses: [{ text, state: 'active', likelihood: 0.5, evidence_count: 1 }],
    });
    const line = `a # b ${F} c`;
    expect(outline(doc)).toEqual([line, 'Issue', 'Hypotheses', 'Evidence', `log line — ${line}`, 'Resolution']);
  });
});

describe('Markdown FaultMaven wrote', () => {
  const reply = (content: string) =>
    exported({ messages: [{ role: 'assistant', content }] }).querySelector('blockquote:last-of-type')!;

  it('shows a placeholder as text, and leaves code alone', () => {
    const doc = reply(`Run it on <pod-name>, as in \`exec <pod-name>\`:\n${F}\ncat <file\n<!-- kept -->\n${F}`);
    expect(doc.querySelector('p')?.textContent).toBe('Run it on <pod-name>, as in exec <pod-name>:');
    expect(doc.querySelector('pre')?.textContent).toBe('cat <file\n<!-- kept -->\n');
  });

  it('drops a complete comment outside code, which no viewer shows', () => {
    expect(reply('before <!-- note --> after').textContent?.trim()).toBe('before  after');
    expect(reply('<!-- note\nover lines -->\n\n**after**').textContent?.trim()).toBe('after');
  });

  it('keeps a link in angle brackets a link', () => {
    expect(reply('See <https://example.com/a>.').querySelector('a')?.getAttribute('href')).toBe('https://example.com/a');
  });
});

it.each([
  'fails in <style> and <!-- x',
  // Code on their own, but not in a heading.
  '~~~ <style>',
  '``` <style>',
])('a title, summary, filename and hypothesis show their tags as text: %s', (text) => {
  const doc = exported({
    detail: { title: text },
    evidence: [{ summary: text, source_file: { filename: text } }],
    hypotheses: [{ text, state: 'active', likelihood: 0.5, evidence_count: 1 }],
  });
  expect(outline(doc)).toEqual([text, 'Issue', 'Hypotheses', 'Evidence', `log line — ${text}`, 'Resolution']);
  expect(doc.textContent?.split(text)).toHaveLength(5);
});

describe('what a user typed reads back as typed', () => {
  const PASTES: [string, string][] = [
    ...BREAKS_OUT.filter(([, text]) => !text.includes('\r')),
    ['a shell session', '# cat /etc/hosts\n127.0.0.1   localhost\n\n\n__init__ C:\\*tmp &amp; <PERSON>'],
    ['a complete fence of its own', `out:\n${F}bash\n$ ls\n  a\n${F}\nwhy?`],
    ['indentation', 'spec:\n  containers:\n    - name: api'],
    ['two lines of prose', 'first line\nsecond line'],
    ['inline code', 'why does `a` fail?'],
    ['what reads as a list or a rule', '- a'],
    ['a numbered line', '1) restart it'],
  ];

  it.each(PASTES)('%s', (_label, content) => {
    const doc = exported({ messages: [{ role: 'user', content }] });
    // The code block's text ends with the newline before its closing fence.
    expect(doc.querySelector('pre')?.textContent).toBe(`${content}\n`);
  });

  it('an evidence extract too, whatever fences it holds', () => {
    const extract = `a\n${F}\nb\n${F}${F}\n  c`;
    expect(exported({ evidence: [{ extract }] }).querySelector('pre')?.textContent).toBe(`${extract}\n`);
  });

  it('plain sentences stay a paragraph, not a code block', () => {
    const doc = exported({ messages: [{ role: 'user', content: "The DB's down since 10:20 (UTC).\n\nWhy, and is it (still) safe?" }] });
    expect(doc.querySelector('pre')).toBeNull();
    expect([...doc.querySelectorAll('p')].slice(-2).map((p) => p.textContent)).toEqual([
      "The DB's down since 10:20 (UTC).",
      'Why, and is it (still) safe?',
    ]);
  });
});
