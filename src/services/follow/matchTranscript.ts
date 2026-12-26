// Finds one line of the live transcript inside a second transcript of the same
// moments. The second one covers more than the line, since hearing what came
// before is what makes it better, and carries no times to cut it by. So the two
// texts are aligned letter by letter: the lines before hold the place, and the
// line itself may differ as much as it needs to.

const MATCH = 2;
const SUBSTITUTE = -0.5;
const SKIP = -1;

/** How far a cut may move to land between two sentences. */
const SNAP = 6;
/** A reading this many times longer or shorter is not of the same words. */
const MAX_RATIO = 3;
/** Letters of the line found again, at least. Below that it is another
 *  sentence: people talking over each other are heard in a different order. */
const MIN_COMMON = 0.25;

const LETTER = /[\p{L}\p{N}]/u;
const PAUSE = /[.。！？．؟।!?…」』、，,]/;

interface Letters {
  readonly chars: readonly string[];
  /** Where each letter is in the text it came from. */
  readonly at: readonly number[];
}

function lettersOf(text: string): Letters {
  const chars: string[] = [];
  const at: number[] = [];
  let index = 0;
  for (const char of text) {
    if (LETTER.test(char)) {
      chars.push(char.normalize('NFKC').toLowerCase());
      at.push(index);
    }
    index += char.length;
  }
  return { chars, at };
}

/** The nearest place between two sentences or clauses, or `at` when there is none near. */
function snap(text: string, at: number): number {
  const isBreak = (i: number): boolean =>
    i <= 0 || i >= text.length || (PAUSE.test(text[i - 1]) && !PAUSE.test(text[i]));
  for (let distance = 0; distance <= SNAP; distance += 1) {
    if (isBreak(at - distance)) return Math.max(0, at - distance);
    if (isBreak(at + distance)) return Math.min(text.length, at + distance);
  }
  return at;
}

/**
 * The part of `second` that says what `line` says, or null when that cannot be
 * told. `before` is the live transcript leading up to the line.
 */
export function matchTranscript(before: string, line: string, second: string): string | null {
  const lead = lettersOf(before).chars;
  const wanted = lettersOf(line).chars;
  const live = [...lead, ...wanted];
  const other = lettersOf(second);
  if (wanted.length === 0 || other.chars.length === 0) return null;

  // Best score of aligning live[..i] with other[..j]. Either text may start
  // earlier than the other, so its beginning is skipped for free; `other` may
  // also run on past the line.
  const rows = live.length + 1;
  const columns = other.chars.length + 1;
  const score = new Float32Array(rows * columns);
  const cell = (i: number, j: number): number => i * columns + j;
  const pair = (i: number, j: number): number => (live[i - 1] === other.chars[j - 1] ? MATCH : SUBSTITUTE);
  for (let i = 1; i < rows; i += 1) {
    score[cell(i, 0)] = i <= lead.length ? 0 : score[cell(i - 1, 0)] + SKIP;
    for (let j = 1; j < columns; j += 1) {
      score[cell(i, j)] = Math.max(
        score[cell(i - 1, j - 1)] + pair(i, j),
        score[cell(i - 1, j)] + SKIP,
        score[cell(i, j - 1)] + SKIP,
      );
    }
  }

  let j = 0;
  for (let k = 1; k < columns; k += 1) {
    if (score[cell(rows - 1, k)] >= score[cell(rows - 1, j)]) j = k;
  }
  const end = j;
  let start = j;
  let common = 0;
  let i = rows - 1;
  while (i > 0 && j > 0) {
    const here = score[cell(i, j)];
    if (here === score[cell(i - 1, j - 1)] + pair(i, j)) {
      if (i > lead.length && live[i - 1] === other.chars[j - 1]) common += 1;
      i -= 1;
      j -= 1;
    } else if (here === score[cell(i - 1, j)] + SKIP) i -= 1;
    else j -= 1;
    if (i >= lead.length) start = j;
  }
  if (common < wanted.length * MIN_COMMON || end <= start) return null;

  const from = start === 0 ? 0 : snap(second, other.at[start]);
  const to = snap(second, other.at[end - 1] + 1);
  const found = second.slice(from, to).trim();
  const length = lettersOf(found).chars.length;
  if (length === 0 || length > wanted.length * MAX_RATIO + 4 || wanted.length > length * MAX_RATIO + 4) {
    return null;
  }
  return found;
}
