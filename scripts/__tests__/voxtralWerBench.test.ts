/**
 * The bench's scoring half. The script is an ES module Jest's transform does
 * not reach, so it is imported by the Node it is written for and asked to
 * print; no socket is opened and no key is read.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';

const BENCH = path.resolve(__dirname, '..', 'voxtral-wer-bench.mjs');

/** Evaluate `expression` with the bench's exports in scope; one JSON line back. */
function bench(expression: string): string {
  const program =
    `const b = await import(${JSON.stringify(`file://${BENCH}`)});` +
    `console.log(JSON.stringify(${expression}));`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', program], {
    encoding: 'utf8',
  }).trim();
}

const rate = (ref: string, hyp: string, unit: 'word' | 'char') =>
  bench(
    `(() => { const r = b.tokens(${JSON.stringify(ref)}, '${unit}');` +
      ` return [b.editDistance(r, b.tokens(${JSON.stringify(hyp)}, '${unit}')), r.length]; })()`,
  );

describe('voxtral-wer-bench — scoring', () => {
  it('scores Latin text per word, as before', () => {
    expect(bench(`b.words("Bonjour, je m'appelle Cycy !")`)).toBe('["bonjour","je","m","appelle","cycy"]');
    expect(rate('the quick brown fox', 'the quick brown box', 'word')).toBe('[1,4]');
    expect(bench(`b.scoringUnit(["Bonjour tout le monde", "¿De dónde eres?"])`)).toBe('"word"');
  });

  it('picks characters for references written without spaces', () => {
    expect(bench(`b.scoringUnit(["はい、そうです。明日の会議は三時からです。"])`)).toBe('"char"');
    expect(bench(`b.scoringUnit(["你好，我叫保罗"])`)).toBe('"char"');
    expect(bench(`b.scoringUnit(["สวัสดีครับ"])`)).toBe('"char"');
    // Spaced scripts stay on words, and so does a Latin set with one CJK name in it.
    expect(bench(`b.scoringUnit(["Привет, как дела?"])`)).toBe('"word"');
    expect(bench(`b.scoringUnit(["안녕하세요 반갑습니다"])`)).toBe('"word"');
    expect(bench(`b.scoringUnit(["Je suis à Tokyo 東京 demain matin"])`)).toBe('"word"');
    expect(bench(`b.scoringUnit([])`)).toBe('"word"');
  });

  it('counts one wrong character in a Japanese sentence as one error, not the sentence', () => {
    // Per word this was 1/1 = 100%.
    expect(rate('はい、そうです。明日の会議は三時からです。', 'はい、そうです。明日の会議は3時からです。', 'char'))
      .toBe('[1,18]');
  });

  it('does not score CJK punctuation, full-width forms or spacing as errors', () => {
    // Per word this was 2/1 = 200%.
    expect(rate('はい、そうです。', 'はい そうです', 'char')).toBe('[0,6]');
    expect(rate('「本当ですか？」', '本当ですか?', 'char')).toBe('[0,5]');
    expect(rate('３時です！', '3時です!', 'char')).toBe('[0,4]');
  });

  it('finds a name inside unspaced text when scoring per character', () => {
    expect(bench(`b.nameScore("田中さんは明日来ます。", "田中さんは明日来ます", ["田中"], "char")`))
      .toBe('{"expected":1,"found":1}');
    expect(bench(`b.nameScore("田中さんは明日来ます。", "棚化さんは明日来ます", ["田中"], "char")`))
      .toBe('{"expected":1,"found":0}');
    expect(bench(`b.nameScore("Hello Cycy.", "hello sisi", ["Cycy"])`)).toBe('{"expected":1,"found":0}');
  });

  it('reads --unit, and leaves it to the references when absent', () => {
    expect(bench(`b.parseArgs(["--unit", "char"]).unit`)).toBe('"char"');
    expect(bench(`b.parseArgs([]).unit`)).toBe('null');
  });
});
