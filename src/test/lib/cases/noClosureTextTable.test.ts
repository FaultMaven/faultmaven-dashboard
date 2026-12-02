/**
 * Pin 1 of #2615: no Dashboard source maps a closure reason to display text.
 *
 * Every closure and solution label is a field of `CaseDetail.outcome`, the
 * server's, and `outcome.closure.reason` is read only to branch or as the key
 * to its published meaning. The copilot's guard
 * (faultmaven-copilot `src/test/packages/no-closure-text-table.test.ts`) is
 * ported with its table rules unchanged, and one property is added.
 *
 * THE TABLE RULES. A file fails with a record, `Map`, `switch` or table split
 * across statements whose KEYS are two or more of the published
 * `ClosureReason` values, read from the vendored vocabulary, so a reason the
 * contract adds is covered without an edit. A reason counts as a key only
 * where it maps to text:
 * - an object key after `{` or `,`, or opening a line. A key opening a line
 *   whose previous non-blank line ends in `?` is read as a ternary branch;
 * - a `case` label whose branch holds text before the next label;
 * - a `Map` entry or pair, `[reason, value]` wherever it stands, whose value
 *   is text.
 * TEXT is a value that starts with a string or template literal, or an object
 * literal with one before its first `}`. A literal that is a published reason,
 * or a class name (lowercase tokens, one with a `-`), is not text, and neither
 * is a boolean. So a reason-keyed colour or boolean, a reason mapped to a
 * reason, a ternary and a reason set (`[a, b].includes(r)`) are not tables.
 *
 * THE PROPERTY. No product source reads the `closure_reason` column
 * (`.closure_reason`, `?.closure_reason`): the closure the Dashboard shows is
 * the outcome record's, and the column is never a branch for a label or a
 * colour (the ruling on #3213). It covers the shape no table rule does, a
 * ternary returning text (`IssueTab.tsx:104-108` before S5c).
 *
 * Scope: `.ts`/`.tsx` under `src`, skipping test files and directories,
 * `node_modules`, dot-directories and the generated `api.generated.ts` (the
 * JSON files are never read). It does not cover:
 * - a table built by `map.set(reason, …)` calls, or with computed keys;
 * - a value that does not start with a literal (an identifier, a call), or an
 *   object whose only text follows a nested `}`;
 * - a comment between a key and its value;
 * - an if-chain or ternary returning text on `outcome.closure.reason`;
 * - a line-start key placed right after a line ending in `?`;
 * - a label in kebab case, read as a class name;
 * - the column read by element access or destructuring;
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

/** A literal's body that is not text: a published reason, or a class name. */
const NOT_TEXT = `(?:${REASONS.join('|')}|(?=[^'"\`]*-)[a-z0-9:/.\\[\\]!-]+(?: [a-z0-9:/.\\[\\]!-]+)*)['"\`]`;
/** A whole literal that is not text. */
const NOT_TEXT_LITERAL = `['"\`]${NOT_TEXT}`;
/** The opening quote of a literal that is text. */
const TEXT_LITERAL = `['"\`](?!${NOT_TEXT})`;
/** TEXT at the start of a value: a text literal, or an object with one before its first `}`. */
const TEXT = `\\s*(${TEXT_LITERAL}|\\{(?:[^}'"\`]|${NOT_TEXT_LITERAL})*${TEXT_LITERAL})`;

/** The published reasons `src` maps to text: see the rules above. */
function reasonKeys(src: string): string[] {
  return REASONS.filter((reason) => {
    const quoted = `['"\`]?${reason}['"\`]?`;
    return new RegExp(`([{,]|(?<!\\?\\s*)^)\\s*${quoted}\\s*:${TEXT}`, 'm').test(src)
      || new RegExp(`\\bcase\\s+${quoted}\\s*:(?:(?!\\bcase\\b|\\bdefault\\b)[^}'"\`]|${NOT_TEXT_LITERAL})*?${TEXT_LITERAL}`).test(src)
      || new RegExp(`\\[\\s*['"\`]${reason}['"\`]\\s*,${TEXT}`).test(src);
  });
}

/** The 1-based lines of `src` that read the `closure_reason` column. */
function columnReads(src: string): number[] {
  return src.split('\n').flatMap((line, i) => (/\??\.closure_reason\b/.test(line) ? [i + 1] : []));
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
  ])('passes %s (negative control)', (_shape, fixture) => {
    expect(reasonKeys(fixture)).toEqual([]);
  });

  it.each([
    ['a comment naming the column', '// never the `closure_reason` column'],
    ['the outcome record’s reason', "const grey = outcome?.closure?.reason !== 'resolution_declined';"],
  ])('reads no column in %s (negative control)', (_shape, fixture) => {
    expect(columnReads(fixture)).toEqual([]);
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
