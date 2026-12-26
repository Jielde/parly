// English — the source of truth for the app's own interface.
//
// Every other language file is typed against this object (`UiStrings`), so a
// key added here and forgotten elsewhere is a compile error, not a blank on
// somebody's phone. Sentences that carry a value are small functions: the
// word order is the translator's to choose, never the call site's.

export const en = {
  appLanguage: {
    title: 'App language',
    system: 'Automatic',
    systemDetail: "Follows the phone's language.",
    current: (name: string) => `App language: ${name}. Tap to change.`,
  },

  pair: {
    headline: 'A live translator\nfor two voices.',
    subhead:
      'Choose a language for each person. You can change either one later by tapping its name in the conversation.',
    yourLanguage: 'Your language',
    otherLanguage: 'Other language',
    tapToChoose: 'Tap to choose',
    start: 'Start',
    swap: 'Swap the two languages',
    settings: 'settings',
    openSettings: 'Open settings',
    cardFilled: (role: string, name: string) =>
      `${role}: ${name}. Tap to change, long-press to clear.`,
    cardEmpty: (role: string) => `${role}. Tap to choose.`,
  },

  picker: {
    title: 'Choose a language',
    searchPlaceholder: 'Search for a language',
    empty: 'No language matches.',
    suggested: 'Suggested',
    all: 'All languages',
    close: 'Close the list',
    choose: (name: string) => `Choose ${name}`,
  },

  settings: {
    title: 'Settings.',
    subtitle: 'The names, your earphone, and a few options.',
    // On a phone that cannot route speech, where the page has no earphone section.
    subtitleNoEarphone: 'The names and a few options.',
    welcomeTitle: 'Welcome.',
    welcomeSubtitle: "Let's get Parly ready in four short steps.",
    account: 'Mistral account',
    names: 'Names',
    history: 'History',
    advanced: 'Advanced',
    advancedHint: 'The recommended choices suit almost everyone.',
    help: 'Help',
    namesPlaceholder: 'Camille, Kenta',
    namesLabel: 'Names of the people in the conversation',
    namesHint:
      'Optional. Write the names of the people talking, spelled the way you want to see them, separated by commas. Names are what speech recognition gets wrong most often, and this list is what it corrects towards.',
    secondLanguage: {
      section: 'Languages',
      label: 'The other person may also speak',
      none: 'None',
      hint:
        'For someone who switches between two languages, like a receptionist using English and Japanese. Both are translated into yours, and what you say is translated into the one they used last. To speak one of their languages yourself, hold your button: in hands-free, Parly would take you for the other person.',
      remove: 'Remove this language',
    },
    earphone: {
      section: 'Earphone',
      label: 'Translation in your earphone',
      hint: 'With an earphone connected, what the other person says is translated into your earphone only, and what you say is translated for them through the phone speaker.',
      detected: (name: string) => `Earphone detected: ${name}.`,
      none: 'No earphone connected. Until one is, translations play as usual.',
      // Said in place of a name, for an earphone that does not give one.
      kinds: {
        bluetooth: 'Bluetooth earphone',
        wired: 'wired earphones',
        usb: 'USB earphones',
      },
      testSpeaker: 'Test the phone speaker',
      testSpeakerHint:
        'The phone speaker keeps a volume of its own, which the volume buttons no longer change once an earphone is connected: if the test is too quiet, disconnect the earphone, turn the volume up and connect it again.',
      // Spoken aloud by the test, not shown.
      testPhrase: 'This is the phone speaker.',
      testFailed: 'The phone could not play the test on its speaker.',
    },
    clearHistory: 'Clear the screen',
    clearHistoryQuestion: 'Empty both halves of the screen?',
    clearHistoryDetail:
      'The next sentence starts a new conversation. Saved conversations are kept.',
    clearHistoryConfirm: 'Clear',
    historyCleared: 'The screen has been emptied.',
    cancel: 'Cancel',
    translation: 'Translation',
    translationChoices: {
      'mistral-small-latest': 'Fast (recommended)',
      'ministral-3b-latest': 'Fastest, less precise',
      'mistral-large-latest': 'Most careful, noticeably slower',
    },
    listening: 'Listening',
    listeningChoices: {
      accurate: 'Careful (recommended)',
      fast: 'Quicker replies',
    },
    listeningDetails: {
      accurate: 'Waits a little longer before settling on a word.',
      fast: 'Answers slightly sooner; more mistakes on fast speech.',
    },
    engine: 'Speech recognition',
    engineCurrent: 'Current version (recommended)',
    enginePrevious: 'Previous version',
    engineHint:
      'If the current version mishears you or hands-free stops answering, try the previous one. The change applies from the next sentence.',
    retires: (date: string) => `available until ${date}`,
    logs: 'Open the diagnostic log',
    logsHint: 'A technical record of what the app did. Useful to send when reporting a problem.',
  },

  history: {
    title: 'Saved conversations',
    keep: 'Keep conversations',
    keepHint: 'What is said is saved on this phone only, as text, never the voices. You can delete any of it at any time.',
    none: 'None yet',
    count: (n: number) => (n === 1 ? '1 conversation' : `${n} conversations`),
    empty: 'Your next conversations will appear here.',
    emptyOff: 'Conversations are not being kept. You can turn this on in Settings.',
    turns: (n: number) => (n === 1 ? '1 sentence' : `${n} sentences`),
    summary: 'Summary',
    summarize: 'Summarize',
    summarizeAgain: 'Summarize again',
    todo: 'To do',
    stale: 'The conversation went on after this summary.',
    check: 'Written by an AI: check anything important in the conversation below.',
    tooShort: 'Too short to need a summary.',
    accountError: 'Mistral refused the request. Check your key and credit in Settings.',
    networkError: 'No answer from Mistral. Check the internet connection and try again.',
    failedError: 'The summary could not be written. Try again in a moment.',
    listen: 'Tap a sentence to hear its translation.',
    noVoice: 'This phone has no voice for that language.',
    share: 'Share',
    deleteOne: 'Delete this conversation',
    deleteOneQuestion: 'Delete this conversation?',
    deleteOneDetail: 'It is erased from this phone, with its summary. This cannot be undone.',
    deleteAll: 'Delete all conversations',
    deleteAllQuestion: 'Delete all saved conversations?',
    deleteAllDetail: 'They are erased from this phone, with their summaries. This cannot be undone.',
    deleteConfirm: 'Delete',
    deleteFailed: 'Not everything could be deleted. Try again.',
  },

  // Following other people's conversation (FollowScreen).
  follow: {
    // One short word: it sits beside "settings" at the edge of the conversation.
    link: 'group',
    title: 'Follow a conversation',
    intro: 'Put the phone in the middle of the people talking. Parly translates everything they say, without stopping, and never speaks out loud.',
    languages: (from: string, to: string) => `${from} → ${to}`,
    tips: 'Keep Parly on the screen while it listens, and tell the people around you that it does.',
    start: 'Start listening',
    stop: 'Stop',
    starting: 'Starting…',
    listening: 'Listening…',
    reconnecting: 'Connection lost. Trying again…',
    voice: 'Translation in the earphone',
    voiceHint: 'Reads each translation into your earphone while Parly goes on listening.',
    voiceStates: {
      ready: 'When the conversation goes too fast, some sentences are only shown.',
      'no-earphone': 'Connect an earphone to hear the translation. Without one it is only shown: the microphone would hear the loudspeaker.',
      'no-voice': 'This phone has no voice for your language, so the translation is only shown.',
      unavailable: 'This phone did not play the voice in the earphone, so the translation is only shown.',
    },
    person: (n: number) => `Person ${n}`,
    numbers: 'The numbers tell voices apart. They can be wrong: two similar voices may share one.',
    problem: 'Something went wrong. Try again.',
    failed: 'Not translated',
  },

  key: {
    cards: {
      valid: {
        title: 'Connected to Mistral',
        subtitle: 'Your key is stored securely on this phone.',
      },
      invalid: {
        title: "The key isn't working",
        subtitle: 'Paste a new key below. The old one is kept until the new one is verified.',
      },
      noApiAccess: {
        title: "The Mistral account can't be used yet",
        subtitle: 'The key is fine. Turn on billing at Mistral, then check the key again.',
      },
      unvalidated: {
        title: 'Key saved, not checked yet',
        subtitle: 'Tap "Check the key" to confirm it works.',
      },
    },
    lines: {
      checking: 'Checking…',
      ok: 'The key works.',
      malformed: "This doesn't look like a key. Copy it again and paste it whole.",
      invalid: 'Mistral refused this key. Create a new one and paste it here.',
      noApiAccess: 'The key is right, but the account has no paid access yet.',
      network: 'No internet connection. Try again once you are online.',
      unknown: 'Mistral did not answer properly. Try again in a minute.',
    },
    check: 'Check the key',
    change: 'Change key',
    editHint: 'Paste the new key. Your current key keeps working until the new one is verified.',
    newKeyPlaceholder: 'Paste the new key here',
    verifyAndReplace: 'Verify and replace',
    keepCurrent: 'Keep current key',
    openKeys: 'Open the Mistral keys page',
    billingHelp:
      'The key is right, but the Mistral account behind it has no paid access yet. On the Mistral billing page, turn on pay-as-you-go and add a little credit (or pick a plan that includes API usage), then check the key again.',
    openBilling: 'Open Mistral billing',
  },

  onboarding: {
    intro:
      'To understand and translate your voice, Parly uses an AI service called Mistral, through your own account there. Creating the account is free, but using it from an app is not: Mistral asks for a bank card and a little prepaid credit. A conversation costs about a cent a minute.',
    accountTitle: 'Create your Mistral account',
    accountBody:
      "Tap the button below: Mistral's website opens in your browser. Sign up, or log in if you already have an account.",
    accountButton: 'Open Mistral',
    billingTitle: 'Add a little credit',
    billingBody:
      'On the billing page, turn on pay-as-you-go and add a small amount of credit with your bank card; it lasts for hours of conversation. Without this step the key will not work.',
    billingButton: 'Open the billing page',
    keyTitle: 'Create and copy your key',
    keyBody:
      'On the keys page, create a new key. A long code appears once: press and hold it, then copy the whole thing.',
    keyButton: 'Open the keys page',
    pasteTitle: 'Paste it here',
    placeholder: 'Paste your key here',
    pasteTip: 'Press and hold the box, then tap Paste.',
    verify: 'Verify key',
    allSet: 'All set. You can start talking now.',
    start: 'Start talking',
  },

  logs: {
    title: 'Diagnostic log',
    eyebrow: (count: number) => `Parly  ·  diagnostics  ·  ${count} entries`,
    empty: 'No entries yet.',
    share: 'Share',
    shareTitle: 'Parly diagnostic log',
    clear: 'Clear the log',
    clearQuestion: 'Erase the whole log?',
    clearDetail: 'If you were asked to send it, share it first.',
    clearConfirm: 'Erase',
  },

  // The screen shown when the app itself breaks (ErrorBoundary).
  crash: {
    title: 'Something went wrong.',
    restart: 'Close the app and open it again to continue.',
  },

  banner: {
    noKey: {
      eyebrow: 'Before we start',
      body: 'Connect Parly to your Mistral account.',
      hint: "Tap here and we'll walk you through it.",
    },
    invalid: {
      eyebrow: 'Connection problem',
      body: "The key isn't working.",
      hint: 'Tap here to fix it.',
    },
  },

  // Every language the conversation offers, named in THIS language. The picker
  // shows it under the language's own name and searches it.
  languageNames: {
    en: 'English',
    es: 'Spanish',
    fr: 'French',
    de: 'German',
    it: 'Italian',
    pt: 'Portuguese',
    nl: 'Dutch',
    ru: 'Russian',
    uk: 'Ukrainian',
    pl: 'Polish',
    cs: 'Czech',
    el: 'Greek',
    tr: 'Turkish',
    ar: 'Arabic',
    he: 'Hebrew',
    fa: 'Persian',
    hi: 'Hindi',
    bn: 'Bengali',
    ur: 'Urdu',
    zh: 'Chinese',
    ja: 'Japanese',
    ko: 'Korean',
    vi: 'Vietnamese',
    th: 'Thai',
    id: 'Indonesian',
    sv: 'Swedish',
    no: 'Norwegian',
    da: 'Danish',
    fi: 'Finnish',
    ro: 'Romanian',
    hu: 'Hungarian',
    sw: 'Swahili',
  },
};

export type UiStrings = typeof en;
