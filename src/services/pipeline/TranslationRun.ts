import { sameUtterance } from './utteranceText';

/** Callbacks a real turn attaches to a translation already in flight. */
export interface TranslationSink {
  onFirstToken: (at: number) => void;
  onDelta: (fullSoFar: string) => void;
  onSentence: (sentence: string) => void;
  onDone: (fullText: string) => void;
  onError: (err: Error) => void;
}

/**
 * One translation request, from the moment it is sent to the moment its last
 * sentence is spoken.
 *
 * There is exactly one of these per turn, whether it was started early on a
 * guess or started by the turn itself. That is the point: the request to
 * Mistral is by far the longest link in the chain — longer than the silence
 * the endpointer is still waiting out when a guess starts — so it is worth
 * sending before the turn is certain, but a codebase with a speculative path
 * AND a normal path has two of everything and tests only the one that is easy
 * to reach. Here the "normal" path is a run whose buffer happens to be empty
 * when the turn attaches to it.
 *
 * Nothing reaches the screen or the speaker until a turn attaches, and a turn
 * only attaches to a run whose source text and direction match what the
 * utterance actually turned out to be. A miss costs one request; a hit costs
 * nothing and started several hundred milliseconds early.
 */
export class TranslationRun {
  readonly abort = new AbortController();
  readonly startedAt = Date.now();
  firstTokenAt: number | null = null;
  openedAt: number | null = null;
  fullText = '';

  private state: 'running' | 'done' | 'error' = 'running';
  private error: Error | null = null;
  private readonly buffered: string[] = [];
  private sink: TranslationSink | null = null;
  private finish: (() => void) | null = null;
  private settleWaiters: Array<() => void> = [];

  constructor(
    readonly sourceText: string,
    readonly sourceLang: string,
    readonly targetLang: string,
  ) {}

  /** Whether this run is a translation of THIS utterance, in THIS direction. */
  answers(sourceText: string, sourceLang: string, targetLang: string): boolean {
    return (
      this.state !== 'error' &&
      this.sourceLang === sourceLang &&
      this.targetLang === targetLang &&
      sameUtterance(this.sourceText, sourceText)
    );
  }

  // ── The producer side: what the translator reports ──────────────────────
  noteOpen(at: number): void {
    if (this.openedAt === null) this.openedAt = at;
  }
  noteFirstToken(at: number): void {
    if (this.firstTokenAt === null) this.firstTokenAt = at;
    this.sink?.onFirstToken(this.firstTokenAt);
  }
  noteDelta(fullSoFar: string): void {
    this.fullText = fullSoFar;
    this.sink?.onDelta(fullSoFar);
  }
  noteSentence(sentence: string): void {
    if (this.sink) this.sink.onSentence(sentence);
    else this.buffered.push(sentence);
  }
  noteDone(fullText: string): void {
    this.fullText = fullText;
    this.state = 'done';
    this.sink?.onDone(fullText);
    this.finish?.();
    this.markSettled();
  }
  noteError(err: Error): void {
    this.state = 'error';
    this.error = err;
    this.sink?.onError(err);
    this.finish?.();
    this.markSettled();
  }

  private markSettled(): void {
    for (const w of this.settleWaiters.splice(0, this.settleWaiters.length)) w();
  }

  /** Resolves when the stream has ended, whether or not a turn is listening.
   *  Lets a caller read the result before deciding to show it to anyone. */
  settled(): Promise<void> {
    if (this.state !== 'running') return Promise.resolve();
    return new Promise<void>((resolve) => { this.settleWaiters.push(resolve); });
  }

  /**
   * The model handed back its own input.
   *
   * A translation that equals its source is not a translation: it is what
   * comes out when a language is translated into itself, which is what asking
   * in the wrong direction looks like from the outside — the speaker hears the
   * app parrot them. Compared with punctuation, case and accents folded away,
   * because a parrot that capitalises is still a parrot.
   *
   * Some words genuinely survive translation ("Madrid", "hotel", "OK"), so
   * this is evidence that the direction was wrong, not proof — the caller
   * checks the other direction before believing it.
   */
  returnedItsInput(sourceText: string): boolean {
    return this.fullText.trim().length > 0 && sameUtterance(this.fullText, sourceText);
  }

  /**
   * Hand the stream to the turn that took it: replay whatever already arrived,
   * then let the rest flow straight through. Resolves when the stream ends, so
   * a turn awaits this identically whether the request flew early or was sent
   * a millisecond ago.
   */
  attach(sink: TranslationSink): Promise<void> {
    return new Promise<void>((resolve) => {
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        resolve();
      };
      this.finish = finish;
      this.sink = sink;

      // Replay what landed before this turn existed to receive it.
      if (this.firstTokenAt !== null) sink.onFirstToken(this.firstTokenAt);
      if (this.fullText.length > 0) sink.onDelta(this.fullText);
      for (const sentence of this.buffered.splice(0, this.buffered.length)) {
        sink.onSentence(sentence);
      }

      if (this.state === 'done') { sink.onDone(this.fullText); finish(); }
      else if (this.state === 'error') {
        sink.onError(this.error ?? new Error('Translation failed'));
        finish();
      }
    });
  }
}
