/**
 * Putting text into a Markdown document without letting it change the document.
 *
 * Text inserted raw keeps its Markdown meaning: an unclosed fence or HTML
 * comment takes over everything after it, and a pasted `# cat /etc/hosts`
 * becomes a heading. The document outlives the session it records, so each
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

/**
 * Markdown FaultMaven wrote: still rendered, inside a block quote. The quote's
 * end closes whatever the text left open, and its headings are the quote's.
 */
export function quoted(markdown: string): string {
  return markdown
    .split(LINE_BREAK)
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}

/** Text whose place holds one line, a heading or a list item: its line breaks become spaces. */
export function oneLine(text: string): string {
  return text.trim().replace(/\s*[\r\n]\s*/g, ' ');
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
