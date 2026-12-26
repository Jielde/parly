import { matchTranscript } from '../matchTranscript';

// Real pairs: the live model and the file model on the same loudspeaker audio.
describe('matchTranscript', () => {
  it('finds the line after what led up to it', () => {
    expect(
      matchTranscript('ほんまに?先輩、銭湯よく来るんですか?', 'まあ、家の袋を壊れとるからな。', '来るんですか？まあ、家の風呂壊れとるからな。え、いつからですか？'),
    ).toBe('まあ、家の風呂壊れとるからな。');
  });

  it('takes a badly heard first line whole', () => {
    expect(matchTranscript('', '今だ濡れとるね。', '髪まだ濡れとるね。')).toBe('髪まだ濡れとるね。');
  });

  it('cuts at a comma when the second transcript runs two sentences together', () => {
    expect(matchTranscript('顔は赤いで。', 'お湯が熱かっただけです。', '顔赤いで、お湯が熱かっただけです。')).toBe('お湯が熱かっただけです。');
  });

  it.each([
    ['昼ご飯はどこで', 'いいですね。そうしましょう。'],
    ['そこは予約が必要ですか。', '去年来ました。はい、'],
    ['はい。', ''],
  ])('refuses another sentence in place of %s', (line, second) => {
    expect(matchTranscript('', line, second)).toBeNull();
  });

  it('works in an alphabet with spaces', () => {
    expect(matchTranscript('Are you ready? ', 'We live at nine.', 'you ready? We leave at nine. OK')).toBe('We leave at nine.');
  });
});
