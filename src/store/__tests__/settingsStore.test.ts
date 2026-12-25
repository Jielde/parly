import { LEGACY_SEEDED_PEOPLE } from '../../app/names';
import {
  DEFAULT_VOXTRAL_REALTIME_MODEL,
  VOXTRAL_REALTIME_3_1,
  VOXTRAL_REALTIME_LEGACY,
} from '../../services/stt/VoxtralRealtimeClient';
import { TRANSLATION_MODEL_CATALOG } from '../../services/translation/MistralTranslator';
import {
  SETTINGS_VERSION,
  STT_MODELS,
  TRANSLATION_MODELS,
  decodePersistedSettings,
  settingsStorageOn,
  useSettingsStore,
  type SettingsFiles,
} from '../settingsStore';

/** A settings file exactly as the release before `sttModel` wrote it. */
const V0_FILE = {
  state: {
    personA: { language: 'fr', displayName: 'You' },
    personB: { language: 'ja', displayName: 'Other' },
    keyStatus: 'valid',
    translationModel: 'ministral-3b-latest',
    transcriptionMode: 'fast',
    people: ['Cycy', 'Haruka'],
    languagePairConfigured: true,
    hfDiscovered: true,
  },
  version: 0,
};

describe('model lists', () => {
  it('offers 3.1 first and by default, and the legacy model as the way back', () => {
    expect(STT_MODELS.map(m => m.id)).toEqual([VOXTRAL_REALTIME_3_1, VOXTRAL_REALTIME_LEGACY]);
    expect(useSettingsStore.getInitialState().sttModel).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
    expect(STT_MODELS[0].retires).toBeNull();
    expect(STT_MODELS[1].retires).toBe('2027-04-30');
  });

  it('offers exactly the translator catalog, under its product names', () => {
    expect(TRANSLATION_MODELS.map(m => m.id)).toEqual(TRANSLATION_MODEL_CATALOG.map(m => m.id));
    for (const m of TRANSLATION_MODEL_CATALOG) {
      expect(TRANSLATION_MODELS.find(r => r.id === m.id)?.name).toBe(m.label);
    }
    expect(useSettingsStore.getInitialState().translationModel).toBe('mistral-small-latest');
  });
});

describe('decodePersistedSettings', () => {
  it('keeps everything an older install saved, and gives it the new default', () => {
    expect(decodePersistedSettings(V0_FILE.state)).toEqual({
      ...V0_FILE.state,
      sttModel: DEFAULT_VOXTRAL_REALTIME_MODEL,
      appLanguage: 'system',
      earphoneTranslation: false,
      guestSecondLanguage: '',
      keepConversations: true,
    });
  });

  it('keeps a second guest language this build offers, and nothing else', () => {
    const stored = (guestSecondLanguage: string | boolean) =>
      decodePersistedSettings({ ...V0_FILE.state, guestSecondLanguage }).guestSecondLanguage;
    expect(stored('en')).toBe('en');
    expect(stored('xx')).toBe('');
    expect(stored(true)).toBe('');
  });

  it('stops keeping conversations only on a stored refusal', () => {
    const stored = (keepConversations: boolean | string) =>
      decodePersistedSettings({ ...V0_FILE.state, keepConversations }).keepConversations;
    expect(stored(false)).toBe(false);
    expect(stored(true)).toBe(true);
    expect(stored('no')).toBe(true);
  });

  it('keeps a choice of the legacy model', () => {
    const decoded = decodePersistedSettings({ ...V0_FILE.state, sttModel: VOXTRAL_REALTIME_LEGACY });
    expect(decoded.sttModel).toBe(VOXTRAL_REALTIME_LEGACY);
  });

  it('replaces a model that is no longer offered with the default', () => {
    const decoded = decodePersistedSettings({
      ...V0_FILE.state,
      sttModel: 'voxtral-mini-realtime-latest',
      translationModel: 'mistral-medium-latest',
    });
    expect(decoded.sttModel).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
    expect(decoded.translationModel).toBe('mistral-small-latest');
    // …without costing the rest of the file.
    expect(decoded.personB.language).toBe('ja');
  });

  it('keeps a stored billing verdict across a restart', () => {
    const decoded = decodePersistedSettings({ ...V0_FILE.state, keyStatus: 'noApiAccess' });
    expect(decoded.keyStatus).toBe('noApiAccess');
  });

  it('reads a damaged field as its default and the rest as written', () => {
    const decoded = decodePersistedSettings({
      ...V0_FILE.state,
      personA: 'fr',
      keyStatus: 7,
      transcriptionMode: 'turbo',
      people: ['Cycy', 3, null],
      hfDiscovered: 'yes',
    });
    expect(decoded.personA).toEqual({ language: '', displayName: 'You' });
    expect(decoded.keyStatus).toBe('none');
    expect(decoded.transcriptionMode).toBe('accurate');
    expect(decoded.people).toEqual(['Cycy']);
    expect(decoded.hfDiscovered).toBe(false);
    expect(decoded.languagePairConfigured).toBe(true);
  });

  it('starts with no names, and keeps an emptied list empty', () => {
    expect(decodePersistedSettings({ ...V0_FILE.state, people: [] }).people).toEqual([]);
    expect(decodePersistedSettings({}).people).toEqual([]);
    expect(useSettingsStore.getInitialState().people).toEqual([]);
  });

  it('empties the list older builds shipped with, and only that exact list', () => {
    const stored = (people: readonly string[]) =>
      decodePersistedSettings({ ...V0_FILE.state, people: [...people] }).people;

    expect(stored(LEGACY_SEEDED_PEOPLE)).toEqual([]);
    // Anything the owner touched is theirs: one name added, removed or moved.
    expect(stored([...LEGACY_SEEDED_PEOPLE, 'Haruka'])).toEqual([...LEGACY_SEEDED_PEOPLE, 'Haruka']);
    expect(stored(LEGACY_SEEDED_PEOPLE.slice(1))).toEqual(LEGACY_SEEDED_PEOPLE.slice(1));
    expect(stored([...LEGACY_SEEDED_PEOPLE].reverse())).toEqual([...LEGACY_SEEDED_PEOPLE].reverse());
  });

  it('keeps a chosen app language, and follows the phone for anything else', () => {
    const stored = (appLanguage: string | number) =>
      decodePersistedSettings({ ...V0_FILE.state, appLanguage }).appLanguage;

    expect(stored('fr')).toBe('fr');
    expect(stored('ja')).toBe('ja');
    expect(stored('system')).toBe('system');
    expect(stored('ko')).toBe('system');
    expect(stored(3)).toBe('system');
    expect(decodePersistedSettings(V0_FILE.state).appLanguage).toBe('system');
  });

  it('leaves translation in the earphone off unless the file says it was turned on', () => {
    const stored = (earphoneTranslation: boolean | string) =>
      decodePersistedSettings({ ...V0_FILE.state, earphoneTranslation }).earphoneTranslation;
    expect(decodePersistedSettings(V0_FILE.state).earphoneTranslation).toBe(false);
    expect(stored(true)).toBe(true);
    expect(stored(false)).toBe(false);
    expect(stored('true')).toBe(false);
    expect(useSettingsStore.getInitialState().earphoneTranslation).toBe(false);
  });

  it('answers the defaults for something that is not a settings object at all', () => {
    const defaults = decodePersistedSettings({});
    expect(decodePersistedSettings(undefined)).toEqual(defaults);
    expect(decodePersistedSettings('corrupt')).toEqual(defaults);
    expect(decodePersistedSettings([1, 2])).toEqual(defaults);
    expect(defaults.sttModel).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
  });
});

describe('settings on disk', () => {
  /** One file in memory, behind the same four calls the real one answers. */
  function disk(initial: string | null): SettingsFiles & { file: string | null } {
    const d: SettingsFiles & { file: string | null } = {
      DocumentDirectoryPath: '/docs',
      file: initial,
      exists: async () => d.file !== null,
      readFile: async () => d.file ?? '',
      writeFile: async (_path, contents) => { d.file = contents; },
      unlink: async () => { d.file = null; },
    };
    return d;
  }

  afterEach(() => {
    useSettingsStore.persist.setOptions({ storage: settingsStorageOn(disk(null)) });
    useSettingsStore.setState(useSettingsStore.getInitialState());
  });

  it('reads an older file as the current version, already in the current shape', async () => {
    const stored = await settingsStorageOn(disk(JSON.stringify(V0_FILE))).getItem('parly-settings');

    expect(stored?.version).toBe(SETTINGS_VERSION);
    expect(stored?.state).toEqual({
      ...V0_FILE.state,
      sttModel: DEFAULT_VOXTRAL_REALTIME_MODEL,
      appLanguage: 'system',
      earphoneTranslation: false,
      guestSecondLanguage: '',
      keepConversations: true,
    });
  });

  it('answers nothing for a missing or unreadable file', async () => {
    expect(await settingsStorageOn(disk(null)).getItem('parly-settings')).toBeNull();
    expect(await settingsStorageOn(disk('{"state":')).getItem('parly-settings')).toBeNull();
    expect(await settingsStorageOn(disk('[]')).getItem('parly-settings')).toBeNull();
  });

  it('loads a file from before the version bump instead of discarding it', async () => {
    useSettingsStore.getState().hydrateMistralApiKey('sk-kept');
    useSettingsStore.persist.setOptions({
      storage: settingsStorageOn(disk(JSON.stringify(V0_FILE))),
    });

    await useSettingsStore.persist.rehydrate();

    const s = useSettingsStore.getState();
    expect(s.personA.language).toBe('fr');
    expect(s.personB.language).toBe('ja');
    expect(s.keyStatus).toBe('valid');
    expect(s.translationModel).toBe('ministral-3b-latest');
    expect(s.transcriptionMode).toBe('fast');
    expect(s.people).toEqual(['Cycy', 'Haruka']);
    expect(s.languagePairConfigured).toBe(true);
    expect(s.sttModel).toBe(DEFAULT_VOXTRAL_REALTIME_MODEL);
    // The key is not in the file and must not be wiped by reading it.
    expect(s.mistralApiKey).toBe('sk-kept');
  });

  it('writes the model choice, under the current version, and never the key', async () => {
    const d = disk(null);
    useSettingsStore.persist.setOptions({ storage: settingsStorageOn(d) });
    useSettingsStore.getState().hydrateMistralApiKey('sk-secret');

    useSettingsStore.getState().setSttModel(VOXTRAL_REALTIME_LEGACY);
    await Promise.resolve();

    expect(d.file).not.toBeNull();
    expect(d.file).not.toContain('sk-secret');
    const reread = await settingsStorageOn(d).getItem('parly-settings');
    expect(reread?.version).toBe(SETTINGS_VERSION);
    expect(reread?.state.sttModel).toBe(VOXTRAL_REALTIME_LEGACY);
  });

  it('writes the app language and reads it back', async () => {
    const d = disk(null);
    useSettingsStore.persist.setOptions({ storage: settingsStorageOn(d) });

    useSettingsStore.getState().setAppLanguage('ja');
    await Promise.resolve();

    const reread = await settingsStorageOn(d).getItem('parly-settings');
    expect(reread?.state.appLanguage).toBe('ja');
  });

  it('writes the earphone choice and reads it back', async () => {
    const d = disk(null);
    useSettingsStore.persist.setOptions({ storage: settingsStorageOn(d) });

    useSettingsStore.getState().setEarphoneTranslation(true);
    await Promise.resolve();

    const reread = await settingsStorageOn(d).getItem('parly-settings');
    expect(reread?.version).toBe(SETTINGS_VERSION);
    expect(reread?.state.earphoneTranslation).toBe(true);
  });
});
