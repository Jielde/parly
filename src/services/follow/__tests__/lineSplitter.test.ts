import { LineSplitter } from '../lineSplitter';

/** Feed pieces and return the complete lines, as `voice:text`. */
function linesOf(pieces: readonly (readonly [string, string | null])[], close = true): string[] {
  const splitter = new LineSplitter();
  const heard = pieces.flatMap(([text, voice]) => splitter.push(text, voice));
  if (close) heard.push(...splitter.close());
  return heard.filter((l) => l.complete).map((l) => `${l.voice}:${l.text}`);
}

describe('LineSplitter', () => {
  it('makes one line of each sentence', () => {
    expect(linesOf([['みな', 'a'], ['さん、明日', 'a'], ['です。何時', 'a'], ['ですか。', 'a']], false)).toEqual([
      'a:みなさん、明日です。',
      'a:何時ですか。',
    ]);
  });

  it('starts a new line when the voice changes, full stop or not', () => {
    expect(linesOf([['八時は', 'a'], ['いいですね', 'b'], ['。', 'a']])).toEqual(['a:八時は', 'b:いいですね。']);
  });

  it('shows the same line growing, under one id', () => {
    const splitter = new LineSplitter(7);
    expect(splitter.push('昼ご飯', 'a')).toEqual([{ id: 7, voice: 'a', text: '昼ご飯', complete: false }]);
    expect(splitter.push('は？', 'a')).toEqual([{ id: 7, voice: 'a', text: '昼ご飯は？', complete: true }]);
    expect(splitter.pending).toBe('');
  });

  it('does not take the point of a number for a full stop', () => {
    expect(linesOf([['It leaves at 10', null], ['.30 sharp', null], ['. Do not', null], [' be late.', null]])).toEqual([
      'null:It leaves at 10.30 sharp.',
      'null:Do not be late.',
    ]);
  });

  it('ignores punctuation with nothing before it', () => {
    expect(linesOf([['。', 'a'], [' ', 'b']])).toEqual([]);
  });

  it('cuts somebody who never stops at a comma', () => {
    const lines = linesOf([['あ'.repeat(40) + '、', 'a'], ['い'.repeat(40), 'a']], false);
    expect(lines).toEqual([`a:${'あ'.repeat(40)}、`]);
  });
});
