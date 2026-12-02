/**
 * Pin 1 of #2615: no Dashboard source maps a closure reason to display text.
 *
 * Every closure and solution label is a field of `CaseDetail.outcome`, the
 * server's, and `outcome.closure.reason` is read only to branch on or as the
 * key to its published meaning.
 *
 * PORTED UNCHANGED from the copilot's guard
 * (faultmaven-copilot `src/test/packages/no-closure-text-table.test.ts` at
 * c96078558): the reasons, read from the vendored vocabulary; the walk; the
 * two-keys-per-file threshold; its controls; and where a reason counts as a
 * key mapping to a value:
 * - an object key after `{` or `,`, or opening a line. A key opening a line
 *   whose previous non-blank line ends in `?` is read as a ternary branch;
 * - a `case` label, whose value is its branch up to the next label or `}`;
 * - a `Map` entry or pair, `[reason, value]`, wherever it stands.
 * A file fails with two or more published reasons keyed to TEXT, in a record,
 * a `Map`, a `switch` or a table split across statements.
 *
 * WHAT DIFFERS from the copilot's guard:
 * - Comments never decide. Every rule reads the source with `//` and `/* *\/`
 *   comments blanked, so a comment between entries, or a quote inside one,
 *   changes nothing.
 * - TEXT is a string or template literal whose body (a template's `${…}`
 *   removed) is not a published reason, not a class value and not empty, or
 *   an object literal holding such a literal before its first `}` (a literal
 *   followed by `:` is a key and skipped). A switch branch is text when it
 *   holds one. A CLASS VALUE is one whose every whitespace-separated token is
 *   a utility token: optional variant prefixes (`hover:`, `focus-visible:`,
 *   `group-hover/item:`, `data-[state=open]:`),
 *   an optional `!` or `-`, then a bare utility in `BARE_UTILITIES` or a
 *   prefix in `UTILITY_PREFIXES` followed by `-` and anything. So a
 *   reason-keyed colour map (`'italic'`, `'text-fm-text-primary font-medium'`,
 *   `` `text-${x}` ``) is not a table; a label is text whatever its
 *   punctuation (`'root cause un-reachable'`, `'fix deferred - see runbook'`),
 *   and so is a value mixing a utility token with words.
 * - THE COLUMN PROPERTY, added: no product source reads the `closure_reason`
 *   column (`.closure_reason`, `?.closure_reason`), read with comments and
 *   string contents blanked (a template's `${…}` is code). The closure the
 *   Dashboard shows is the outcome record's, and the column is never a branch
 *   for a label or a colour (the ruling on #3213). It covers the shape no
 *   table rule does, a ternary returning text (`IssueTab.tsx:104-108` before
 *   S5c).
 *
 * Scope: `.ts`/`.tsx` under `src`, skipping test files and directories,
 * `node_modules`, dot-directories and the generated `api.generated.ts` (the
 * JSON files are never read). It does not cover:
 * - a table built by `map.set(reason, …)` calls, or with computed keys;
 * - a value that does not start with a literal or an object (an identifier,
 *   a call), or an object whose only text follows a nested `}`;
 * - a template literal that is all `${…}`, or an empty literal;
 * - a label made only of utility tokens (a label reading `'hidden'`);
 * - an if-chain or ternary returning text on `outcome.closure.reason`;
 * - a line-start key placed right after a line ending in `?`;
 * - the column read by element access or destructuring;
 * - a quote in JSX text, read as a string to the end of its line, and a
 *   regex literal the scanner does not recognise as one (it takes `/` as a
 *   regex after an operator, an opening bracket or a keyword); either can
 *   hide a comment or a read on that line;
 * - `//` or `/*` inside JSX text, read as a comment (`<p>logs/*.log</p>`
 *   blanks up to the next `*\/`), which can hide a table after it, or a
 *   column read on that line;
 * - a correct class value outside the utility lists, read as text: unlisted
 *   utilities (`inset-0`, `list-disc`, `flex-1`, `size-4`), interpolated
 *   tokens (`` `bg-${c}-100` ``) and tone names. They are named here rather
 *   than listed, because widening the lists would pass labels such as
 *   `'self-hosted'` and `'top-level'`;
 * - a file outside `src`.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import vocabularies from '../../../types/contract-vocabularies.json';

const ROOT = process.cwd();
const REASONS = vocabularies.ClosureReason.map(({ value }) => value);
const SKIPPED = new Set(['node_modules', 'test', 'api.generated.ts']);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIPPED.has(name) || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/**
 * `src` with comments blanked (`code`), and with string contents blanked too
 * (`bare`). Newlines are kept, so a line number reads the same in all three.
 */
function scan(src: string): { code: string; bare: string } {
  const code = src.split('');
  const bare = src.split('');
  const blank = (arr: string[], j: number) => {
    if (j < arr.length && arr[j] !== '\n') arr[j] = ' ';
  };
  const stack: { tpl: boolean; depth: number }[] = [];
  let prev = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (top?.tpl) {
      if (c === '\\') { blank(bare, i); blank(bare, i + 1); i += 2; continue; }
      if (c === '`') { stack.pop(); prev = c; i += 1; continue; }
      if (c === '$' && src[i + 1] === '{') { stack.push({ tpl: false, depth: 0 }); i += 2; prev = '{'; continue; }
      blank(bare, i); i += 1; continue;
    }
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      for (; i < src.length && src[i] !== '\n'; i += 1) { blank(code, i); blank(bare, i); }
      continue;
    }
    if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      for (const stop = end === -1 ? src.length : end + 2; i < stop; i += 1) { blank(code, i); blank(bare, i); }
      continue;
    }
    if (c === "'" || c === '"') {
      for (i += 1; i < src.length && src[i] !== c && src[i] !== '\n'; i += 1) {
        if (src[i] === '\\') { blank(bare, i); i += 1; }
        blank(bare, i);
      }
      prev = c; i += 1; continue;
    }
    if (c === '`') { stack.push({ tpl: true, depth: 0 }); i += 1; continue; }
    const regexStarts = '(,=:[!&|?{};+-*%~^'.includes(prev) || prev === ''
      || /(?:^|[^\w$])(?:return|typeof|case|in|of|delete|void|throw|new|yield|await)\s*$/.test(src.slice(Math.max(0, i - 12), i));
    if (c === '/' && regexStarts) {
      let inClass = false;
      for (i += 1; i < src.length && src[i] !== '\n' && (inClass || src[i] !== '/'); i += 1) {
        if (src[i] === '\\') i += 1;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
      }
      prev = '/'; i += 1; continue;
    }
    if (top && c === '{') top.depth += 1;
    if (top && c === '}') {
      if (top.depth === 0) { stack.pop(); i += 1; continue; }
      top.depth -= 1;
    }
    if (!/\s/.test(c)) prev = c;
    i += 1;
  }
  return { code: code.join(''), bare: bare.join('') };
}

/** The literal opening at `at`: its body (a template's `${…}` removed) and the index after it. */
function readLiteral(src: string, at: number): { body: string; end: number } {
  const quote = src[at];
  let body = '';
  let i = at + 1;
  while (i < src.length && src[i] !== quote && (quote === '`' || src[i] !== '\n')) {
    if (src[i] === '\\') { body += src[i + 1] ?? ''; i += 2; continue; }
    if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
      let depth = 0;
      for (i += 2; i < src.length && (depth > 0 || src[i] !== '}'); i += 1) {
        if ('\'"`'.includes(src[i])) i = readLiteral(src, i).end - 1;
        else if (src[i] === '{') depth += 1;
        else if (src[i] === '}') depth -= 1;
      }
      body += ' ';
      i += 1;
      continue;
    }
    body += src[i];
    i += 1;
  }
  return { body, end: i + 1 };
}

/** Bare utilities, and utility prefixes taking `-…` (see the header). */
const BARE_UTILITIES = [
  'italic', 'not-italic', 'underline', 'no-underline', 'line-through', 'uppercase', 'lowercase', 'capitalize',
  'normal-case', 'hidden', 'block', 'inline', 'inline-block', 'inline-flex', 'flex', 'grid', 'truncate',
  'absolute', 'relative', 'fixed', 'sticky', 'visible', 'invisible', 'rounded', 'border', 'shadow', 'ring',
  'transition', 'sr-only', 'shrink-0', 'grow',
];
const UTILITY_PREFIXES = [
  'text', 'bg', 'font', 'border', 'ring', 'shadow', 'rounded', 'outline', 'decoration', 'divide', 'fill', 'stroke',
  'opacity', 'leading', 'tracking', 'whitespace', 'p', 'px', 'py', 'pt', 'pb', 'pl', 'pr', 'm', 'mx', 'my', 'mt',
  'mb', 'ml', 'mr', 'w', 'h', 'min-w', 'min-h', 'max-w', 'max-h', 'gap', 'space-x', 'space-y', 'items', 'justify',
  'z', 'overflow', 'cursor', 'duration', 'ease', 'animate', 'line-clamp', 'col-span', 'grid-cols',
];
const UTILITY_TOKEN = new RegExp(
  `^(?:(?:[a-z0-9-]+(?:\\/[a-z0-9-]+)?|[a-z0-9-]*\\[[^\\]\\s]+\\]):)*[!-]?(?:${BARE_UTILITIES.join('|')}|(?:${UTILITY_PREFIXES.join('|')})-\\S*)$`,
);

/** A literal body that is text: not a published reason, not a class value, not empty. */
function isTextBody(body: string): boolean {
  const tokens = body.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && !REASONS.includes(body) && !tokens.every((t) => UTILITY_TOKEN.test(t));
}

/** Whether the value at `at` is TEXT: a text literal, or an object holding one before its first `}`. */
function textAt(src: string, at: number): boolean {
  let i = at;
  while (/\s/.test(src[i] ?? '')) i += 1;
  if ('\'"`'.includes(src[i] ?? '')) return isTextBody(readLiteral(src, i).body);
  if (src[i] !== '{') return false;
  return textBefore(src, i + 1, (j) => src[j] === '}', true);
}

/** Whether a text literal stands from `at` up to where `stop` holds. */
function textBefore(src: string, at: number, stop: (j: number) => boolean, skipKeys: boolean): boolean {
  for (let i = at; i < src.length && !stop(i); ) {
    if (!'\'"`'.includes(src[i])) { i += 1; continue; }
    const { body, end } = readLiteral(src, i);
    if (!(skipKeys && /^\s*:/.test(src.slice(end))) && isTextBody(body)) return true;
    i = end;
  }
  return false;
}

/** The published reasons `src` maps to text: see the rules above. */
function reasonKeys(src: string): string[] {
  // Blank lines and runs of blanks collapsed: a blanked comment would otherwise
  // make the line-start rule's look-behind scan it again from every line.
  const code = scan(src).code.replace(/\s*\n\s*/g, '\n').replace(/[ \t]+/g, ' ');
  const valuesAfter = (pattern: string, flags: string) =>
    Array.from(code.matchAll(new RegExp(pattern, `g${flags}`)), (m) => (m.index ?? 0) + m[0].length);
  return REASONS.filter((reason) => {
    const quoted = `['"\`]?${reason}['"\`]?`;
    const branchEnds = (j: number) => code[j] === '}' || /^\b(?:case|default)\b/.test(code.slice(j, j + 8));
    return valuesAfter(`([{,]|(?<!\\?\\s*)^)\\s*${quoted}\\s*:`, 'm').some((at) => textAt(code, at))
      || valuesAfter(`\\bcase\\s+${quoted}\\s*:`, '').some((at) => textBefore(code, at, branchEnds, false))
      || valuesAfter(`\\[\\s*['"\`]${reason}['"\`]\\s*,`, '').some((at) => textAt(code, at));
  });
}

/** The 1-based lines of `src` that read the `closure_reason` column, comments and strings aside. */
function columnReads(src: string): number[] {
  return scan(src).bare.split('\n').flatMap((line, i) => (/\??\.closure_reason\b/.test(line) ? [i + 1] : []));
}

// Captured from `git show 1d855d5:<path>`, the shapes S5c removed.
/** `src/lib/cases/closureReason.ts:39-49`. */
const BASE_TABLE = "export const CLOSURE_REASON_DISPLAY: Record<ClosureReason, Pick<ClosureReasonDisplay, 'label'>> = {\n  inquiry_only: { label: 'Inquiry only' },\n  solution_deferred: { label: 'Fix deferred' },\n  closed_rca_infeasible: { label: 'Root cause unreachable' },\n  mitigation_sufficient: { label: 'Mitigation applied' },\n  closed_restatement_held: { label: 'Cause not stated distinctly' },\n  closed_false_alarm: { label: 'False alarm' },\n  // Contract 14.8.0 (FaultMaven/faultmaven#2360).\n  resolution_declined: { label: 'Fix confirmed' },\n  closed_insufficient_evidence: { label: 'Insufficient evidence' },\n};";
/** `src/components/IssueTab.tsx:104-108`. */
const BASE_TERNARY = "  const solution = milestones.includes('solution_verified')\n    ? 'Verified'\n    : caseDetail.closure_reason === 'resolution_declined'\n      ? 'Confirmed to work'\n      : null;";
/** `src/components/IssueTab.tsx:243`. */
const BASE_SECTION = '      {caseDetail.closure_reason && (';
/** `src/lib/cases/exportMarkdown.ts:114`. */
const BASE_EXPORT = '  if (caseDetail.closure_reason) {';
/** `src/lib/cases/exportMarkdown.ts:118`. */
const BASE_EXPORT_LABEL = '    const closure = closureReasonDisplay(caseDetail.closure_reason);';

describe('no Dashboard source maps a closure reason to text (pin 1)', () => {
  const files = walk(join(ROOT, 'src'));
  const rel = files.map((f) => relative(ROOT, f));

  // Guards the guard: an empty walk or vocabulary would pass while checking nothing.
  it('reads the source, and keys on the vendored vocabulary', () => {
    expect(REASONS.length).toBeGreaterThanOrEqual(2);
    expect(rel).toEqual(expect.arrayContaining(['src/components/IssueTab.tsx', 'src/lib/cases/exportMarkdown.ts']));
    expect(files.length).toBeGreaterThanOrEqual(100);
  });

  it('catches the table S5c removed (positive control)', () => {
    expect(reasonKeys(BASE_TABLE).sort()).toEqual([...REASONS].sort());
  });

  it.each([
    ['the solution ternary', BASE_TERNARY, [3]],
    ['the Closure Reason section', BASE_SECTION, [1]],
    ['the export', BASE_EXPORT, [1]],
    ['the export’s label', BASE_EXPORT_LABEL, [1]],
  ])('catches %s reading the column (positive control)', (_shape, fixture, lines) => {
    expect(columnReads(fixture)).toEqual(lines);
  });

  // The copilot guard's own controls, ported with its rules.
  it.each([
    ['a record', `const T = { ${REASONS[0]}: 'One', '${REASONS[1]}': 'Two' };`],
    ['a Map', `new Map([['${REASONS[0]}', 'One'], ["${REASONS[1]}", 'Two']]);`],
    ['a Map laid out one entry per line', `new Map([\n  ['${REASONS[0]}', 'One'],\n  ['${REASONS[1]}', { label: \`Two\` }],\n]);`],
    ['a Map with a comment between entries', `new Map([\n  // first\n  ['${REASONS[0]}', 'One'],\n  // second\n  ['${REASONS[1]}', 'Two'],\n]);`],
    ['a Map with a trailing comment on each entry', `new Map([\n  ['${REASONS[0]}', 'One'], // first\n  ['${REASONS[1]}', 'Two'], // second\n]);`],
    ['a Map with an inline comment before each entry', `new Map([/* a */ ['${REASONS[0]}', 'One'], /* b */ ['${REASONS[1]}', 'Two']]);`],
    ['a Map whose entries end `as const`', `new Map([\n  ['${REASONS[0]}', 'One'] as const,\n  ['${REASONS[1]}', 'Two'] as const,\n]);`],
    ['a Map with nested-object values', `new Map([\n  ['${REASONS[0]}', { label: 'One', s: { x: 'y' } }],\n  ['${REASONS[1]}', { label: 'Two', s: { x: 'y' } }],\n]);`],
    ['a Map with concatenated values', `new Map([['${REASONS[0]}', 'On' + 'e'], ['${REASONS[1]}', 'Tw' + 'o']]);`],
    ['a Map with an escaped quote in its values', `new Map([['${REASONS[0]}', 'It\\'s one'], ['${REASONS[1]}', "Say \\"two\\""]]);`],
    ['pairs passed as call arguments', `register(['${REASONS[0]}', 'One']);\nregister(['${REASONS[1]}', 'Two']);`],
    ['a switch', `switch (r) {\n  case '${REASONS[0]}': return 'One';\n  case '${REASONS[1]}': return 'Two';\n}`],
    ['a split table', `const A = { ${REASONS[0]}: 'One' };\nconst B = { ${REASONS[1]}: { label: 'Two' } };`],
    ['a record whose text follows a class name', `const T = { ${REASONS[0]}: { tone: 'text-fm-success', label: 'One' }, ${REASONS[1]}: { tone: 'text-fm-warning', label: 'Two' } };`],
  ])('catches %s (positive control)', (_shape, fixture) => {
    expect(reasonKeys(fixture)).toEqual(REASONS.slice(0, 2));
  });

  // P-a: a label is text whatever its punctuation; P-b: a utility token beside words is text.
  it.each([
    ['lowercase labels with hyphens', `const T = { ${REASONS[0]}: 'fix deferred - see runbook', ${REASONS[1]}: 'root cause un-reachable' };`],
    ['one-word kebab labels', `const T = { ${REASONS[0]}: 'un-reachable', ${REASONS[1]}: 'self-hosted' };`],
    ['a label with an apostrophe', `const T = { ${REASONS[0]}: "the user's fix", ${REASONS[1]}: 'won\\'t fix' };`],
    ['a class token mixed with words', `const T = { ${REASONS[0]}: 'text-fm-success Fixed', ${REASONS[1]}: { cls: 'font-medium not distinct' } };`],
    ['a switch returning hyphenated labels', `switch (r) {\n  case '${REASONS[0]}': return 'fix-deferred';\n  case '${REASONS[1]}': return \`root-cause \${n}\`;\n}`],
  ])('catches %s (positive control)', (_shape, fixture) => {
    expect(reasonKeys(fixture)).toEqual(REASONS.slice(0, 2));
  });

  it.each([
    ['a reason read as a value', `if (c.reason === '${REASONS[0]}') x = { reason: '${REASONS[1]}' }; m.get(reason);`],
    ['a ternary', `const t = r === x ? '${REASONS[0]}' : '${REASONS[1]}';\nconst u = a\n  ? '${REASONS[0]}'\n  : 'Other';`],
    ['a ternary with `?` at line end', `const t = r === x ?\n  '${REASONS[0]}' :\n\n  '${REASONS[1]}';\nconst u = r === y ?\n  '${REASONS[1]}' :\n  'Other';`],
    ['reason arrays used as sets', `if (['${REASONS[0]}', '${REASONS[1]}'].includes(r)) x = 1;\nconst S = new Set([\n  '${REASONS[0]}',\n  '${REASONS[1]}',\n]);\nconst P = [['${REASONS[0]}', '${REASONS[1]}']];`],
    ['a reason-array set passed as a later argument', `f(x, ['${REASONS[0]}', '${REASONS[1]}'].includes(r));\ng(y, ['${REASONS[1]}', '${REASONS[0]}']);`],
    ['a reason-keyed boolean object', `const SHOWN = { ${REASONS[0]}: true, '${REASONS[1]}': false };`],
    ['a switch branching to no text', `switch (r) {\n  case '${REASONS[0]}': return true;\n  case '${REASONS[1]}': return false;\n}`],
    ['a reason-keyed class name', `const TONE = { ${REASONS[0]}: 'text-fm-success font-medium', '${REASONS[1]}': { cls: 'text-fm-text-tertiary' } };`],
    ['a switch branching to class names', `switch (r) {\n  case '${REASONS[0]}': return 'text-fm-success';\n  case '${REASONS[1]}': return 'text-fm-text-tertiary';\n}`],
    ['a reason mapped to a reason', `const NEXT = { ${REASONS[0]}: '${REASONS[1]}', ${REASONS[1]}: '${REASONS[0]}' };\nnew Map([['${REASONS[0]}', '${REASONS[1]}'], ['${REASONS[1]}', '${REASONS[0]}']]);`],
    // P-b: a value whose every token is a utility token is a class value.
    ['a hyphen-free class', `const TONE = { ${REASONS[0]}: 'italic', ${REASONS[1]}: 'underline' };`],
    ['a two-token class', `const TONE = { ${REASONS[0]}: 'text-fm-text-primary font-medium', ${REASONS[1]}: 'hover:bg-fm-elevated dark:text-fm-text-tertiary' };`],
    ['a template-literal class', `const TONE = { ${REASONS[0]}: \`text-\${x}\`, ${REASONS[1]}: \`\${base} font-medium\` };`],
    // P-b: hyphenated, named-group and arbitrary variants.
    ...[
      'focus-visible:ring-fm-accent',
      'disabled:opacity-50 focus-visible:ring-2',
      'group-hover:text-x',
      'peer-checked:bg-y',
      'group-hover/item:text-z',
      'data-[state=open]:bg-w',
    ].map((cls): [string, string] => [`a class with the variant ${cls}`, `const TONE = { ${REASONS[0]}: '${cls}', ${REASONS[1]}: '${cls}' };`]),
    // P-c: comments never decide.
    ['an apostrophe in a comment inside an object value', `const TONE = { ${REASONS[0]}: { cls: 'text-fm-success' /* don't */ }, ${REASONS[1]}: { cls: 'italic' } };`],
    ['a label table inside a comment', `/* const T = { ${REASONS[0]}: 'One', ${REASONS[1]}: 'Two' }; */\n// switch (r) { case '${REASONS[0]}': return 'One'; case '${REASONS[1]}': return 'Two'; }`],
  ])('passes %s (negative control)', (_shape, fixture) => {
    expect(reasonKeys(fixture)).toEqual([]);
  });

  it.each([
    ['a comment naming the column', '// never the `closure_reason` column'],
    ['the outcome record’s reason', "const grey = outcome?.closure?.reason !== 'resolution_declined';"],
    // P-c: a comment or a string naming the read is not one.
    ['a line comment naming the read', '// it read caseDetail.closure_reason before S5c'],
    ['a block comment naming the read', '/* caseDetail?.closure_reason */ const x = 1;'],
    ['a string naming the read', "const note = 'caseDetail.closure_reason is the column';"],
  ])('reads no column in %s (negative control)', (_shape, fixture) => {
    expect(columnReads(fixture)).toEqual([]);
  });

  it.each([
    ['a read after a comment on its line', '/* note */ if (caseDetail.closure_reason) x();', [1]],
    ['a read inside a template interpolation', 'const s = `reason: ${caseDetail.closure_reason}`;', [1]],
    ['a read after a regex literal holding a quote', "const r = /'/; const y = c.closure_reason;", [1]],
  ])('still catches %s (positive control)', (_shape, fixture, lines) => {
    expect(columnReads(fixture)).toEqual(lines);
  });

  it('finds no such table in the tree', () => {
    const tables = files
      .map((f) => [relative(ROOT, f), reasonKeys(readFileSync(f, 'utf8'))] as const)
      .filter(([, keys]) => keys.length >= 2)
      .map(([f, keys]) => `${f}: keyed on ${keys.join(', ')}`);
    expect(tables, "closure labels are the server's outcome.closure fields (#2615)").toEqual([]);
  });

  it('finds no read of the closure_reason column in the tree', () => {
    const reads = files.flatMap((f) =>
      columnReads(readFileSync(f, 'utf8')).map((line) => `${relative(ROOT, f)}:${line}`),
    );
    expect(reads, "the closure shown is the outcome record's, never the column (#2615)").toEqual([]);
  });
});
