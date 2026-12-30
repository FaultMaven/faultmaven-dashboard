import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';

/**
 * Putting text into a Markdown document without letting it change the document.
 *
 * Text inserted raw keeps its Markdown meaning: an unclosed fence or HTML
 * comment takes over everything after it, and a pasted `# cat /etc/hosts`
 * becomes a heading. A tag does the same in any viewer that passes HTML
 * through. The document outlives the session it records, so each
 * piece goes in through one of these, by what it is (#313).
 */

const LINE_BREAK = /\r\n|\r|\n/;

/**
 * Text shown exactly as it is: a code block whose fence is longer than any run
 * of backticks inside, so nothing in the text can close it.
 */
export function verbatim(text: string): string {
  let longest = 2;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  return `${fence}\n${text}\n${fence}`;
}

const parser = unified().use(remarkParse).use(remarkGfm);
type Tree = ReturnType<typeof parser.parse>;
type MarkdownNode = Tree | Tree['children'][number];

/** Where a Markdown reader finds HTML, in order: `[start, end)` offsets, never inside code. */
function htmlRanges(markdown: string): [number, number][] {
  const ranges: [number, number][] = [];
  const visit = (node: MarkdownNode): void => {
    if (node.type === 'html' && node.position) {
      ranges.push([node.position.start.offset ?? 0, node.position.end.offset ?? markdown.length]);
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(parser.parse(markdown));
  return ranges;
}

const HTML_PASSES = 5;

/**
 * Markdown with no HTML in it: a complete comment goes, as no reader shows one,
 * and any other tag becomes the text it is on screen in the Dashboard.
 *
 * Many viewers pass HTML through, and there no Markdown block contains it: a
 * comment left open in a quote hides the page to its end. What was inside a tag
 * is read as Markdown once the tag is text, and may hold more, hence the passes;
 * text that outlasts them loses every `<`.
 */
function withoutHtml(markdown: string): string {
  let text = markdown;
  for (let pass = 0; pass < HTML_PASSES; pass++) {
    if (!text.includes('<')) return text;
    const ranges = htmlRanges(text);
    if (ranges.length === 0) return text;
    let from = 0;
    let out = '';
    for (const [start, end] of ranges) {
      out += text.slice(from, start);
      // One pass over both, so no `<` is left for a dropped comment to join up.
      out += text.slice(start, end).replace(/<!--[\s\S]*?-->|</g, (match) => (match === '<' ? '&lt;' : ''));
      from = end;
    }
    text = out + text.slice(from);
  }
  return text.replace(/</g, '&lt;');
}

/**
 * Markdown FaultMaven wrote: still rendered, inside a block quote. The quote's
 * end closes whatever the text left open, and its headings are the quote's.
 */
export function quoted(markdown: string): string {
  const quote = markdown
    .split(LINE_BREAK)
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
  // Read as the quote it will be, not as the text it was.
  return withoutHtml(quote);
}

/** Text whose place holds one line, a heading or a list item: line breaks become spaces, tags text. */
export function oneLine(text: string): string {
  // Read as the heading it will be: alone, a leading `~~~` would make it code.
  const heading = '# ';
  return withoutHtml(heading + text.trim().replace(/\s*[\r\n]\s*/g, ' ')).slice(heading.length);
}

/**
 * One line of a sentence no Markdown reader would change: it does not start
 * like a list, quote or indented block, holds no character that marks anything
 * up, and has no run of spaces to collapse.
 */
const PLAIN_LINE = /^(?![-+=\s]|\d+[.)])(?!.*(?:\s\s|\s$))[^\\`*_~[\]<>#|&$\r\n]+$/;

/**
 * What a user typed. Users paste logs and configs, so it is shown verbatim, as
 * the Transcript tab does, unless it is only plain sentences, which read better
 * as the paragraphs they are and render the same.
 */
export function typed(text: string): string {
  const isPlain = text.split(/\n\n/).every((paragraph) => PLAIN_LINE.test(paragraph));
  return isPlain ? text : verbatim(text);
}
