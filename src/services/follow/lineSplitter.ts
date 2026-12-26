// Cuts the running transcript of a followed conversation into lines: one
// sentence, from one voice. Nothing is ever flushed at the server here, so its
// own punctuation, the voice labels and the pauses are what there is to cut on.

export interface HeardLine {
  readonly id: number;
  /** The server's label for the voice, null when it gives none. */
  readonly voice: string | null;
  readonly text: string;
  /** No more text will be added. */
  readonly complete: boolean;
}

const CJK = '\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uff66-\\uff9f';

// A full stop needs the space after it to be one ("10.30", "M."); a question
// mark does not.
const SENTENCE_END = /[。！？．؟।!?…]+[」』）】”’"]*|\.+(?=\s)/;
const HAS_WORD = /[\p{L}\p{N}]/u;
const HAS_CJK = new RegExp(`[${CJK}]`);
const COMMAS = /[、，,;；]/g;

/** Past this, somebody is talking without the server hearing a sentence end:
 *  cut at a comma rather than keep the reader waiting. */
const LONG_LINE = 180;
const LONG_LINE_CJK = 70;

/** Whether what is there reads as a finished sentence. */
export function endsSentence(text: string): boolean {
  return /[.。！？．؟।!?…][」』）】”’"]*\s*$/.test(text);
}

interface OpenLine {
  readonly id: number;
  readonly voice: string | null;
  text: string;
}

export class LineSplitter {
  private current: OpenLine | null = null;
  private nextId: number;

  constructor(firstId = 1) {
    this.nextId = firstId;
  }

  /** What is being said and not yet complete. */
  get pending(): string {
    return this.current?.text ?? '';
  }

  /** Add a piece of transcript; returns the lines it changed, in order. */
  push(piece: string, voice: string | null): HeardLine[] {
    const changed: HeardLine[] = [];
    // Punctuation belongs to the words before it, whatever its label.
    const wordless = !HAS_WORD.test(piece);
    if (this.current === null && wordless) return changed;
    if (this.current !== null && !wordless && this.current.voice !== voice) {
      changed.push(...this.close());
    }
    this.current ??= { id: this.nextId++, voice, text: '' };
    this.current.text += piece;

    for (;;) {
      const cut = this.cutPoint(this.current.text);
      if (cut === null) break;
      const whole: OpenLine = this.current;
      const rest = whole.text.slice(cut);
      changed.push({ ...whole, text: whole.text.slice(0, cut).trim(), complete: true });
      if (!HAS_WORD.test(rest)) {
        this.current = null;
        return changed;
      }
      this.current = { id: this.nextId++, voice: whole.voice, text: rest };
    }
    changed.push({ ...this.current, text: this.current.text.trim(), complete: false });
    return changed;
  }

  /** The voice has paused, changed or gone: what is there is a line. */
  close(): HeardLine[] {
    const line = this.current;
    this.current = null;
    return line === null ? [] : [{ ...line, text: line.text.trim(), complete: true }];
  }

  private cutPoint(text: string): number | null {
    const end = SENTENCE_END.exec(text);
    if (end !== null && HAS_WORD.test(text.slice(0, end.index))) return end.index + end[0].length;
    if (text.length < (HAS_CJK.test(text) ? LONG_LINE_CJK : LONG_LINE)) return null;
    const comma = [...text.matchAll(COMMAS)].at(-1);
    return comma === undefined || comma.index < text.length / 3 ? null : comma.index + 1;
  }
}
