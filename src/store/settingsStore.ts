import { create } from 'zustand';
import { persist, type PersistStorage } from 'zustand/middleware';
import * as RNFS from '@dr.pogodin/react-native-fs';
import { isJsonObject, isString, parseJson, type JsonValue } from '../app/json';
import { LANGUAGES } from '../app/languages';
import { DEFAULT_PEOPLE, isLegacySeededPeople } from '../app/names';
import { asAppLanguage, type AppLanguage } from '../i18n/ui/registry';
import {
  DEFAULT_VOXTRAL_REALTIME_MODEL,
  VOXTRAL_REALTIME_3_1,
  VOXTRAL_REALTIME_LEGACY,
} from '../services/stt/VoxtralRealtimeClient';
import { TRANSLATION_MODEL_CATALOG } from '../services/translation/MistralTranslator';

/** Per-speaker config — language is the primary axis; displayName is UI cosmetic. */
export interface PersonConfig {
  readonly language: string;     // BCP-47 short, '' until selected
  readonly displayName: string;
}

export type TranslationModelId = (typeof TRANSLATION_MODEL_CATALOG)[number]['id'];

/** Mistral chat models available for the translation pipeline. The
 *  translator's catalog is the one list of what exists; this keeps the id and
 *  the product name. What each choice means to the person choosing is said in
 *  their language, in src/i18n/ui (`settings.translationChoices`), and the
 *  name is the small print under it. */
export const TRANSLATION_MODELS: ReadonlyArray<{
  readonly id: TranslationModelId;
  readonly name: string;
}> = TRANSLATION_MODEL_CATALOG.map(m => ({ id: m.id, name: m.label }));

const DEFAULT_TRANSLATION_MODEL: TranslationModelId = 'mistral-small-latest';

/**
 * Realtime transcription models. 3.1 is the default; the previous generation
 * stays selectable because it is the one this app was actually measured on,
 * and whoever finds 3.1 misbehaving on their device needs a way back that is
 * not a reinstall. It goes away with the model, on its `retires` date.
 */
export const STT_MODELS = [
  { id: VOXTRAL_REALTIME_3_1, name: 'Voxtral Realtime 3.1', retires: null },
  { id: VOXTRAL_REALTIME_LEGACY, name: 'Voxtral Realtime 2602', retires: '2027-04-30' },
] as const satisfies ReadonlyArray<{ id: string; name: string; retires: string | null }>;

export type SttModelId = (typeof STT_MODELS)[number]['id'];

/**
 * Whether the stored API key has ever validated against Mistral.
 *  - 'none'        — no key entered.
 *  - 'unvalidated' — key present, no successful check yet (background
 *                    validation is racing; conversation stays enabled).
 *  - 'valid'       — a validation call returned ok.
 *  - 'invalid'     — a validation call returned a definitive auth failure.
 *  - 'noApiAccess' — the key authenticates, and the account behind it cannot
 *                    pay for a model request (HTTP 402). Billing's to fix.
 * Only 'valid' earns the green "Connected" treatment; only 'invalid'
 * disables the discs — a merely-unchecked key must not punish offline use,
 * and neither must a billing verdict that adding credit makes stale.
 */
export type KeyStatus = 'none' | 'unvalidated' | 'valid' | 'invalid' | 'noApiAccess';

const KEY_STATUSES: readonly KeyStatus[] = [
  'none', 'unvalidated', 'valid', 'invalid', 'noApiAccess',
];

/**
 * How much right context Voxtral gets before it commits words.
 *  - 'accurate' — 480 ms, where Mistral says the realtime model matches their
 *                 offline one. The default: this app is used across a table by
 *                 people who speak quickly, and a wrong word costs more than
 *                 160 ms.
 *  - 'fast'     — 320 ms. Every reply arrives ~160 ms sooner and ordinary
 *                 sentences still transcribe fine; fast or slurred speech is
 *                 where the difference shows up.
 */
export type TranscriptionMode = 'accurate' | 'fast';

export const TRANSCRIPTION_MODES = [
  { id: 'accurate' },
  { id: 'fast' },
] as const satisfies ReadonlyArray<{ id: TranscriptionMode }>;

interface SettingsState {
  readonly personA: PersonConfig;
  readonly personB: PersonConfig;
  readonly mistralApiKey: string;
  readonly keyStatus: KeyStatus;
  readonly translationModel: TranslationModelId;
  readonly transcriptionMode: TranscriptionMode;
  readonly sttModel: SttModelId;
  /** The people in this conversation, spelled the way they should appear.
   *  Feeds both the phonetic repair of the transcript and the translator's
   *  glossary — see src/app/names.ts. */
  readonly people: readonly string[];
  readonly languagePairConfigured: boolean;
  /** Whether this user has ever engaged the hands-free control. Until true,
   *  the seam wave carries a labelled hint — an unlabelled 66×28 pill is
   *  invisible to someone who was never told it exists. */
  readonly hfDiscovered: boolean;
  /** The language of the app's own interface (not of either speaker): one of
   *  the languages src/i18n/ui ships, or 'system' to follow the phone. */
  readonly appLanguage: AppLanguage;
  /** "Translation in the earphone": with an earphone connected, what the
   *  guest says is spoken in the earphone only, and what the owner says comes
   *  out of the phone's loudspeaker. Off until the owner asks for it, and
   *  without an earphone it changes nothing (see RoutedTTSService). */
  readonly earphoneTranslation: boolean;
  /** A second language the other person may switch to mid-conversation, or ''
   *  for none. See src/app/guestLanguage.ts for when it counts. */
  readonly guestSecondLanguage: string;
  /** Whether finished conversations are kept on the phone (historyStore).
   *  Turning it off keeps those already saved. */
  readonly keepConversations: boolean;
}

interface SettingsActions {
  setPersonLanguage: (which: 'A' | 'B', language: string) => void;
  /** User-driven key change: resets keyStatus to unvalidated/none. */
  setMistralApiKey: (key: string) => void;
  /** Startup hydration from the keychain — must NOT touch keyStatus (the
   *  persisted status carries whether this key ever validated). */
  hydrateMistralApiKey: (key: string) => void;
  setKeyStatus: (status: KeyStatus) => void;
  setTranslationModel: (model: TranslationModelId) => void;
  setTranscriptionMode: (mode: TranscriptionMode) => void;
  setSttModel: (model: SttModelId) => void;
  setPeople: (people: readonly string[]) => void;
  setLanguagePairConfigured: (v: boolean) => void;
  setHfDiscovered: (v: boolean) => void;
  setAppLanguage: (language: AppLanguage) => void;
  setEarphoneTranslation: (v: boolean) => void;
  setGuestSecondLanguage: (language: string) => void;
  setKeepConversations: (v: boolean) => void;
}

const initialState: SettingsState = {
  personA: { language: '', displayName: 'You' },
  personB: { language: '', displayName: 'Other' },
  mistralApiKey: '',
  keyStatus: 'none',
  translationModel: DEFAULT_TRANSLATION_MODEL,
  transcriptionMode: 'accurate',
  sttModel: DEFAULT_VOXTRAL_REALTIME_MODEL,
  people: DEFAULT_PEOPLE,
  languagePairConfigured: false,
  hfDiscovered: false,
  appLanguage: 'system',
  earphoneTranslation: false,
  guestSecondLanguage: '',
  keepConversations: true,
};

/** What reaches disk: everything except the key itself, which lives in the
 *  keychain. */
export type PersistedSettings = Omit<SettingsState, 'mistralApiKey'>;

/**
 * Bumped when a field is added or a stored value stops being offered. The
 * number is written to the file and nothing branches on it: every read goes
 * through `decodePersistedSettings`, which is the migration from any older
 * shape at once.
 *   0 — before `sttModel` existed (persist's implicit default).
 *   1 — adds `sttModel`.
 *   2 — adds `appLanguage`; the name list no longer ships pre-filled, and a
 *       stored list that is still exactly the old default is emptied.
 *   3 — adds `earphoneTranslation`, off for every existing install.
 *   4 — adds `guestSecondLanguage`, none for every existing install.
 *   5 — adds `keepConversations`, on.
 */
export const SETTINGS_VERSION = 5;

function decodePerson(raw: JsonValue | undefined, fallback: PersonConfig): PersonConfig {
  if (!isJsonObject(raw)) return fallback;
  return {
    language: isString(raw.language) ? raw.language : fallback.language,
    displayName: isString(raw.displayName) ? raw.displayName : fallback.displayName,
  };
}

/**
 * The saved name list. Names somebody typed are kept as typed, an emptied
 * list stays empty; the one list nobody typed (the default older builds
 * shipped with, see names.ts) reads as empty.
 */
function decodePeople(raw: JsonValue | undefined): readonly string[] {
  if (!Array.isArray(raw)) return initialState.people;
  const people = raw.filter(isString);
  return isLegacySeededPeople(people) ? [] : people;
}

/**
 * A settings file, whatever version of the app wrote it, as this version's
 * settings.
 *
 * Field by field, and each one keeps its default unless the file holds a value
 * this build still offers. That is what lets an install from before `sttModel`
 * keep its languages, names and key status and simply gain the new default —
 * and what stops a model id that has since been withdrawn from being sent to
 * the API by an app whose picker no longer shows it selected.
 */
export function decodePersistedSettings(raw: JsonValue | undefined): PersistedSettings {
  const stored = isJsonObject(raw) ? raw : {};
  const {
    keyStatus,
    translationModel,
    transcriptionMode,
    sttModel,
    people,
    languagePairConfigured,
    hfDiscovered,
    appLanguage,
    earphoneTranslation,
    guestSecondLanguage,
    keepConversations,
  } = stored;
  return {
    personA: decodePerson(stored.personA, initialState.personA),
    personB: decodePerson(stored.personB, initialState.personB),
    keyStatus:
      KEY_STATUSES.find(status => status === keyStatus) ?? initialState.keyStatus,
    translationModel:
      TRANSLATION_MODELS.find(m => m.id === translationModel)?.id ?? initialState.translationModel,
    transcriptionMode:
      TRANSCRIPTION_MODES.find(m => m.id === transcriptionMode)?.id ?? initialState.transcriptionMode,
    sttModel: STT_MODELS.find(m => m.id === sttModel)?.id ?? initialState.sttModel,
    people: decodePeople(people),
    languagePairConfigured:
      languagePairConfigured === true || languagePairConfigured === false
        ? languagePairConfigured
        : initialState.languagePairConfigured,
    hfDiscovered:
      hfDiscovered === true || hfDiscovered === false ? hfDiscovered : initialState.hfDiscovered,
    // A language this build does not ship (or no choice at all, in a file
    // from before the selector) follows the phone.
    appLanguage:
      (isString(appLanguage) ? asAppLanguage(appLanguage) : undefined) ?? initialState.appLanguage,
    // Opt-in: only a stored `true` turns it on.
    earphoneTranslation: earphoneTranslation === true,
    guestSecondLanguage:
      LANGUAGES.find(l => l.code === guestSecondLanguage)?.code ?? initialState.guestSecondLanguage,
    // Only a stored `false`, the owner's own refusal, turns it off.
    keepConversations: keepConversations !== false,
  };
}

/** The part of react-native-fs the settings file needs. */
export interface SettingsFiles {
  readonly DocumentDirectoryPath: string;
  exists(path: string): Promise<boolean>;
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, contents: string, encoding: 'utf8'): Promise<void>;
  unlink(path: string): Promise<void>;
}

// Persistence adapter over react-native-fs (already a dependency for the log
// store) — no extra native module. The API key itself stays in the keychain
// (secureStorage); everything else is non-secret preference data, and losing
// it on every restart made the app re-interrogate a returning user about
// their languages on every single open.
//
// It decodes as it reads rather than leaving that to persist's `migrate`:
// this is the I/O boundary, and persist hands `migrate` an untyped value from
// the far side of it. A file from an older version therefore comes back
// already in the current shape and under the current version number, which is
// also what keeps persist from discarding it for a version mismatch.
//
// The file system is a parameter so the tests can put a file from an older
// release in front of it.
export function settingsStorageOn(fs: SettingsFiles): PersistStorage<PersistedSettings> {
  return {
    getItem: async (name) => {
      try {
        const path = `${fs.DocumentDirectoryPath}/${name}.json`;
        if (!(await fs.exists(path))) return null;
        const file = parseJson(await fs.readFile(path, 'utf8'));
        if (!isJsonObject(file)) return null;
        return { state: decodePersistedSettings(file.state), version: SETTINGS_VERSION };
      } catch {
        return null;
      }
    },
    setItem: async (name, value) => {
      try {
        await fs.writeFile(
          `${fs.DocumentDirectoryPath}/${name}.json`,
          JSON.stringify(value),
          'utf8',
        );
      } catch {
        // Disk full / permissions — settings simply won't survive the restart.
      }
    },
    removeItem: async (name) => {
      try {
        await fs.unlink(`${fs.DocumentDirectoryPath}/${name}.json`);
      } catch {
        /* already gone */
      }
    },
  };
}

export const useSettingsStore = create<SettingsState & SettingsActions>()(
  persist(
    set => ({
      ...initialState,

      setPersonLanguage: (which, language) =>
        set(state => ({
          [which === 'A' ? 'personA' : 'personB']: {
            ...(which === 'A' ? state.personA : state.personB),
            language,
          },
        })),

      setMistralApiKey: key =>
        set({ mistralApiKey: key, keyStatus: key.trim() === '' ? 'none' : 'unvalidated' }),

      hydrateMistralApiKey: key => set({ mistralApiKey: key }),

      setKeyStatus: keyStatus => set({ keyStatus }),

      setTranslationModel: translationModel => set({ translationModel }),

      setTranscriptionMode: transcriptionMode => set({ transcriptionMode }),

      setSttModel: sttModel => set({ sttModel }),

      setPeople: people => set({ people }),

      setLanguagePairConfigured: languagePairConfigured =>
        set({ languagePairConfigured }),

      setHfDiscovered: hfDiscovered => set({ hfDiscovered }),

      setAppLanguage: appLanguage => set({ appLanguage }),

      setEarphoneTranslation: earphoneTranslation => set({ earphoneTranslation }),

      setKeepConversations: keepConversations => set({ keepConversations }),

      setGuestSecondLanguage: guestSecondLanguage => set({ guestSecondLanguage }),
    }),
    {
      name: 'parly-settings',
      version: SETTINGS_VERSION,
      storage: settingsStorageOn(RNFS),
      partialize: (state): PersistedSettings => ({
        personA: state.personA,
        personB: state.personB,
        keyStatus: state.keyStatus,
        translationModel: state.translationModel,
        transcriptionMode: state.transcriptionMode,
        sttModel: state.sttModel,
        people: state.people,
        languagePairConfigured: state.languagePairConfigured,
        hfDiscovered: state.hfDiscovered,
        appLanguage: state.appLanguage,
        earphoneTranslation: state.earphoneTranslation,
        guestSecondLanguage: state.guestSecondLanguage,
        keepConversations: state.keepConversations,
      }),
    },
  ),
);
