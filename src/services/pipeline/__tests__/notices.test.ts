import {
  clearOfflineNoticeOnReconnect,
  isOwnerOnly,
  routeHandsFreeStopped,
  routeNotice,
  routeNoVoice,
} from '../notices';
import type { NoticeKey } from '../../../store/conversationStore';

describe('routeNotice', () => {
  const ownerOnly: NoticeKey[] = ['keyInvalid', 'noApiAccess', 'rateLimit', 'micPermission'];

  it.each(ownerOnly)('gives %s to the owner alone when the owner spoke', (key) => {
    const routed = routeNotice(key, 'person_a', 'ptt');
    expect(routed).toHaveLength(1);
    expect(routed[0].to).toBe('person_a');
    expect(routed[0].notice.key).toBe(key);
  });

  it.each(ownerOnly)('never puts %s on the guest\'s half', (key) => {
    for (const mode of ['ptt', 'hf'] as const) {
      for (const speaker of ['person_b', null] as const) {
        const routed = routeNotice(key, speaker, mode);
        expect(routed.find(r => r.to === 'person_a')?.notice.key).toBe(key);
        // The guest waited on this turn, so they get a line — a neutral one.
        expect(routed.find(r => r.to === 'person_b')?.notice).toEqual({
          key: 'ownerAttention',
          kind: 'info',
        });
      }
    }
  });

  it('offers the owner the action that fits the problem', () => {
    const action = (key: NoticeKey) => routeNotice(key, 'person_a', 'ptt')[0].notice.action;
    expect(action('keyInvalid')).toBe('parlySettings');
    expect(action('noApiAccess')).toBe('parlySettings');
    expect(action('micPermission')).toBe('phoneSettings');
    // Waiting is the fix; there is nothing to open.
    expect(action('rateLimit')).toBeUndefined();
  });

  it('leaves what the speaker can fix with the speaker', () => {
    expect(routeNotice('connectionDropped', 'person_b', 'ptt')).toEqual([
      { to: 'person_b', notice: { key: 'connectionDropped', kind: 'error' } },
    ]);
    expect(routeNotice('didntCatch', 'person_a', 'ptt')).toEqual([
      { to: 'person_a', notice: { key: 'didntCatch', kind: 'info' } },
    ]);
  });

  it('never says "press and hold" in hands-free', () => {
    const worded = (key: NoticeKey) => routeNotice(key, 'person_b', 'hf')[0].notice.key;
    expect(worded('connectionDropped')).toBe('connectionDroppedHf');
    expect(worded('generic')).toBe('genericHf');
    expect(worded('didntCatch')).toBe('didntCatchHf');
    // Sentences with no such instruction are the same in both modes.
    expect(worded('offline')).toBe('offline');
  });

  it('tells both halves when nobody in particular was speaking', () => {
    const routed = routeNotice('didntCatch', null, 'hf');
    expect(routed.map(r => r.to).sort()).toEqual(['person_a', 'person_b']);
    expect(routed.every(r => r.notice.key === 'didntCatchHf')).toBe(true);
  });

  it('knows which problems are the owner\'s', () => {
    expect(isOwnerOnly('noApiAccess')).toBe(true);
    expect(isOwnerOnly('noVoiceOwner')).toBe(true);
    expect(isOwnerOnly('connectionDropped')).toBe(false);
    expect(isOwnerOnly('ownerAttention')).toBe(false);
  });
});

describe('routeNoVoice', () => {
  it('tells the owner what to install even when the guest is the one listening', () => {
    expect(routeNoVoice('ja', 'person_b')).toEqual([
      {
        to: 'person_a',
        notice: { key: 'noVoiceOwner', kind: 'info', action: 'ttsSettings', lang: 'ja' },
      },
      { to: 'person_b', notice: { key: 'noVoice', kind: 'info', lang: 'ja' } },
    ]);
  });

  it('says nothing to a guest who is not waiting for audio', () => {
    const routed = routeNoVoice('fr', 'person_a');
    expect(routed).toHaveLength(1);
    expect(routed[0].to).toBe('person_a');
    expect(routed[0].notice.key).toBe('noVoiceOwner');
  });
});

describe('routeHandsFreeStopped', () => {
  it('is never silent, whatever the cause', () => {
    const causes: (NoticeKey | null)[] = [
      null, 'connectionDropped', 'generic', 'keyInvalid', 'noApiAccess', 'rateLimit',
    ];
    for (const cause of causes) {
      const routed = routeHandsFreeStopped(cause);
      expect(routed.map(r => r.to).sort()).toEqual(['person_a', 'person_b']);
    }
  });

  it('says the connection was lost when it was', () => {
    for (const r of routeHandsFreeStopped('connectionDropped')) {
      expect(r.notice).toEqual({ key: 'hfStopped', kind: 'error' });
    }
  });

  it('gives the owner the real cause when it is theirs to fix', () => {
    const routed = routeHandsFreeStopped('keyInvalid');
    expect(routed.find(r => r.to === 'person_a')?.notice.key).toBe('keyInvalid');
    expect(routed.find(r => r.to === 'person_b')?.notice.key).toBe('ownerAttention');
  });

  it('does not blame the connection for a failure that was not one', () => {
    // Back in push-to-talk by now, so its wording is the right one.
    for (const r of routeHandsFreeStopped('generic')) expect(r.notice.key).toBe('generic');
  });
});

describe('clearOfflineNoticeOnReconnect', () => {
  function network() {
    let listener: ((next: { state: string }, previous: { state: string }) => void) | null = null;
    let current = { state: 'unknown' };
    return {
      subscribe: (l: (next: { state: string }, previous: { state: string }) => void) => {
        listener = l;
        return () => { listener = null; };
      },
      go: (state: string) => {
        const previous = current;
        current = { state };
        listener?.(current, previous);
      },
    };
  }

  it('takes the offline notice down when the connection returns, and only then', () => {
    const net = network();
    const clearNotices = jest.fn();
    const stop = clearOfflineNoticeOnReconnect(net, { getState: () => ({ clearNotices }) });

    net.go('offline');
    expect(clearNotices).not.toHaveBeenCalled();
    net.go('online');
    expect(clearNotices).toHaveBeenCalledTimes(1);
    expect(clearNotices).toHaveBeenCalledWith(['offline']);
    // Staying online is not a return.
    net.go('online');
    expect(clearNotices).toHaveBeenCalledTimes(1);

    stop();
    net.go('offline');
    net.go('online');
    expect(clearNotices).toHaveBeenCalledTimes(1);
  });
});
