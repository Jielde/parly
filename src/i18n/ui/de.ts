// Deutsch.

import type { UiStrings } from './en';

export const de: UiStrings = {
  appLanguage: {
    title: 'Sprache der App',
    system: 'Automatisch',
    systemDetail: 'Richtet sich nach der Sprache des Telefons.',
    current: (name) => `Sprache der App: ${name}. Zum Ändern tippen.`,
  },

  pair: {
    headline: 'Ein Live-Übersetzer\nfür zwei Stimmen.',
    subhead:
      'Wählen Sie für jede Person eine Sprache. Beide lassen sich später ändern, indem Sie im Gespräch auf den Namen der Sprache tippen.',
    yourLanguage: 'Ihre Sprache',
    otherLanguage: 'Andere Sprache',
    tapToChoose: 'Zum Wählen tippen',
    start: 'Starten',
    swap: 'Die beiden Sprachen tauschen',
    settings: 'Einstellungen',
    openSettings: 'Einstellungen öffnen',
    cardFilled: (role, name) =>
      `${role}: ${name}. Tippen zum Ändern, lange drücken zum Löschen.`,
    cardEmpty: (role) => `${role}. Zum Wählen tippen.`,
  },

  picker: {
    title: 'Sprache wählen',
    searchPlaceholder: 'Sprache suchen',
    empty: 'Keine passende Sprache gefunden.',
    suggested: 'Vorschläge',
    all: 'Alle Sprachen',
    close: 'Liste schließen',
    choose: (name) => `${name} wählen`,
  },

  settings: {
    title: 'Einstellungen.',
    subtitle: 'Die Namen, der Kopfhörer und ein paar Optionen.',
    subtitleNoEarphone: 'Die Namen und ein paar Optionen.',
    welcomeTitle: 'Willkommen.',
    welcomeSubtitle: 'Richten wir Parly in vier kurzen Schritten ein.',
    account: 'Mistral-Konto',
    names: 'Namen',
    history: 'Verlauf',
    advanced: 'Erweitert',
    advancedHint: 'Die empfohlenen Einstellungen passen für fast alle.',
    help: 'Hilfe',
    namesPlaceholder: 'Camille, Kenta',
    namesLabel: 'Namen der Personen im Gespräch',
    namesHint:
      'Optional. Schreiben Sie die Namen der Sprechenden so, wie sie angezeigt werden sollen, durch Kommas getrennt. Namen versteht die Spracherkennung am häufigsten falsch; anhand dieser Liste werden sie korrigiert.',
    secondLanguage: {
      section: 'Sprachen',
      label: 'Die andere Person spricht auch',
      none: 'Keine weitere Sprache',
      hint:
        'Für jemanden, der zwischen zwei Sprachen wechselt, etwa an einer Rezeption mit Englisch und Japanisch. Beide werden in Ihre Sprache übersetzt, und was Sie sagen, wird in die zuletzt verwendete übersetzt. Wenn Sie selbst eine dieser Sprachen sprechen möchten, halten Sie Ihre Taste gedrückt: Im Freisprechmodus würde Parly Sie für die andere Person halten.',
      remove: 'Diese Sprache entfernen',
    },
    earphone: {
      section: 'Kopfhörer',
      label: 'Übersetzung im Kopfhörer',
      hint: 'Ist ein Kopfhörer verbunden, hören Sie die Übersetzung dessen, was die andere Person sagt, nur im Kopfhörer, und was Sie sagen, wird für sie über den Lautsprecher des Telefons übersetzt.',
      detected: (name) => `Kopfhörer erkannt: ${name}.`,
      none: 'Kein Kopfhörer verbunden. Bis dahin werden Übersetzungen wie gewohnt wiedergegeben.',
      kinds: {
        bluetooth: 'Bluetooth-Kopfhörer',
        wired: 'kabelgebundener Kopfhörer',
        usb: 'USB-Kopfhörer',
      },
      testSpeaker: 'Lautsprecher des Telefons testen',
      testSpeakerHint:
        'Der Lautsprecher des Telefons hat eine eigene Lautstärke, die sich mit den Lautstärketasten nicht mehr ändern lässt, sobald ein Kopfhörer verbunden ist: Ist der Test zu leise, trennen Sie den Kopfhörer, stellen Sie die Lautstärke höher und verbinden Sie ihn wieder.',
      testPhrase: 'Das ist der Lautsprecher des Telefons.',
      testFailed: 'Das Telefon konnte den Test nicht über seinen Lautsprecher wiedergeben.',
    },
    clearHistory: 'Bildschirm leeren',
    clearHistoryQuestion: 'Beide Bildschirmhälften leeren?',
    clearHistoryDetail:
      'Der nächste Satz beginnt ein neues Gespräch. Gespeicherte Gespräche bleiben erhalten.',
    clearHistoryConfirm: 'Leeren',
    historyCleared: 'Der Bildschirm wurde geleert.',
    cancel: 'Abbrechen',
    translation: 'Übersetzung',
    translationChoices: {
      'mistral-small-latest': 'Schnell (empfohlen)',
      'ministral-3b-latest': 'Am schnellsten, weniger genau',
      'mistral-large-latest': 'Am sorgfältigsten, deutlich langsamer',
    },
    listening: 'Zuhören',
    listeningChoices: {
      accurate: 'Sorgfältig (empfohlen)',
      fast: 'Schnellere Antworten',
    },
    listeningDetails: {
      accurate: 'Wartet etwas länger, bevor ein Wort feststeht.',
      fast: 'Antwortet etwas früher; mehr Fehler bei schnellem Sprechen.',
    },
    engine: 'Spracherkennung',
    engineCurrent: 'Aktuelle Version (empfohlen)',
    enginePrevious: 'Vorherige Version',
    engineHint:
      'Wenn die aktuelle Version Sie falsch versteht oder der Freisprechmodus nicht mehr reagiert, probieren Sie die vorherige. Die Änderung gilt ab dem nächsten Satz.',
    retires: (date) => `verfügbar bis ${date}`,
    logs: 'Diagnoseprotokoll öffnen',
    logsHint:
      'Eine technische Aufzeichnung dessen, was die App getan hat. Hilfreich, wenn Sie ein Problem melden.',
  },

  history: {
    title: 'Gespeicherte Gespräche',
    keep: 'Gespräche speichern',
    keepHint: 'Das Gesagte wird nur auf diesem Telefon gespeichert, als Text, nie die Stimmen. Sie können alles jederzeit löschen.',
    none: 'Noch keine',
    count: (n) => (n === 1 ? '1 Gespräch' : `${n} Gespräche`),
    empty: 'Ihre nächsten Gespräche erscheinen hier.',
    emptyOff: 'Gespräche werden nicht gespeichert. Sie können das in den Einstellungen einschalten.',
    turns: (n) => (n === 1 ? '1 Satz' : `${n} Sätze`),
    summary: 'Zusammenfassung',
    summarize: 'Zusammenfassen',
    summarizeAgain: 'Neu zusammenfassen',
    todo: 'Zu erledigen',
    stale: 'Das Gespräch ging nach dieser Zusammenfassung weiter.',
    check: 'Von einer KI geschrieben: Prüfen Sie Wichtiges im Gespräch darunter.',
    tooShort: 'Zu kurz für eine Zusammenfassung.',
    accountError: 'Mistral hat die Anfrage abgelehnt. Prüfen Sie Schlüssel und Guthaben in den Einstellungen.',
    networkError: 'Mistral antwortet nicht. Prüfen Sie die Internetverbindung und versuchen Sie es erneut.',
    failedError: 'Die Zusammenfassung konnte nicht erstellt werden. Versuchen Sie es gleich noch einmal.',
    listen: 'Tippen Sie auf einen Satz, um die Übersetzung zu hören.',
    noVoice: 'Dieses Telefon hat keine Stimme für diese Sprache.',
    share: 'Teilen',
    deleteOne: 'Dieses Gespräch löschen',
    deleteOneQuestion: 'Dieses Gespräch löschen?',
    deleteOneDetail: 'Es wird samt Zusammenfassung von diesem Telefon gelöscht. Das lässt sich nicht rückgängig machen.',
    deleteAll: 'Alle Gespräche löschen',
    deleteAllQuestion: 'Alle gespeicherten Gespräche löschen?',
    deleteAllDetail: 'Sie werden samt Zusammenfassungen von diesem Telefon gelöscht. Das lässt sich nicht rückgängig machen.',
    deleteConfirm: 'Löschen',
    deleteFailed: 'Es konnte nicht alles gelöscht werden. Versuchen Sie es erneut.',
  },

  // Following other people's conversation (FollowScreen).
  follow: {
    // One short word: it sits beside "settings" at the edge of the conversation.
    link: 'Gruppe',
    title: 'Einem Gespräch folgen',
    intro: 'Legen Sie das Telefon in die Mitte der Sprechenden. Parly übersetzt alles ohne Pause und spricht nie laut.',
    languages: (from: string, to: string) => `${from} → ${to}`,
    tips: 'Lassen Sie Parly beim Zuhören auf dem Bildschirm und sagen Sie den Menschen um Sie herum Bescheid.',
    start: 'Zuhören starten',
    stop: 'Beenden',
    starting: 'Startet…',
    listening: 'Hört zu…',
    reconnecting: 'Verbindung verloren. Neuer Versuch…',
    voice: 'Übersetzung im Ohrhörer',
    voiceHint: 'Liest jede Übersetzung in Ihren Ohrhörer, während Parly weiter zuhört.',
    voiceStates: {
      ready: 'Wenn das Gespräch zu schnell ist, werden manche Sätze nur angezeigt.',
      'no-earphone': 'Verbinden Sie einen Ohrhörer, um die Übersetzung zu hören. Ohne ihn wird sie nur angezeigt: Das Mikrofon würde den Lautsprecher hören.',
      'no-voice': 'Dieses Telefon hat keine Stimme für Ihre Sprache: Die Übersetzung wird nur angezeigt.',
      unavailable: 'Dieses Telefon hat die Stimme nicht in den Ohrhörer geleitet: Die Übersetzung wird nur angezeigt.',
    },
    person: (n: number) => `Person ${n}`,
    numbers: 'Die Nummern unterscheiden Stimmen. Sie können falsch sein: Ähnliche Stimmen teilen sich manchmal eine.',
    problem: 'Etwas ist schiefgelaufen. Versuchen Sie es noch einmal.',
    failed: 'Nicht übersetzt',
  },

  key: {
    cards: {
      valid: {
        title: 'Mit Mistral verbunden',
        subtitle: 'Ihr Schlüssel ist sicher auf diesem Telefon gespeichert.',
      },
      invalid: {
        title: 'Der Schlüssel funktioniert nicht',
        subtitle:
          'Fügen Sie unten einen neuen Schlüssel ein. Der alte bleibt erhalten, bis der neue geprüft ist.',
      },
      noApiAccess: {
        title: 'Das Mistral-Konto ist noch nicht nutzbar',
        subtitle:
          'Der Schlüssel ist in Ordnung. Aktivieren Sie die Abrechnung bei Mistral und prüfen Sie den Schlüssel dann erneut.',
      },
      unvalidated: {
        title: 'Schlüssel gespeichert, noch nicht geprüft',
        subtitle: 'Tippen Sie auf „Schlüssel prüfen“, um zu bestätigen, dass er funktioniert.',
      },
    },
    lines: {
      checking: 'Wird geprüft…',
      ok: 'Der Schlüssel funktioniert.',
      malformed:
        'Das sieht nicht nach einem Schlüssel aus. Kopieren Sie ihn noch einmal und fügen Sie ihn vollständig ein.',
      invalid:
        'Mistral hat diesen Schlüssel abgelehnt. Erstellen Sie einen neuen und fügen Sie ihn hier ein.',
      noApiAccess: 'Der Schlüssel stimmt, aber das Konto hat noch keinen bezahlten Zugang.',
      network: 'Keine Internetverbindung. Versuchen Sie es erneut, sobald Sie online sind.',
      unknown: 'Mistral hat nicht richtig geantwortet. Versuchen Sie es in einer Minute erneut.',
    },
    check: 'Schlüssel prüfen',
    change: 'Schlüssel ändern',
    editHint:
      'Fügen Sie den neuen Schlüssel ein. Der aktuelle Schlüssel funktioniert weiter, bis der neue geprüft ist.',
    newKeyPlaceholder: 'Neuen Schlüssel hier einfügen',
    verifyAndReplace: 'Prüfen und ersetzen',
    keepCurrent: 'Aktuellen Schlüssel behalten',
    openKeys: 'Mistral-Schlüsselseite öffnen',
    billingHelp:
      'Der Schlüssel stimmt, aber das zugehörige Mistral-Konto hat noch keinen bezahlten Zugang. Aktivieren Sie auf der Abrechnungsseite von Mistral die nutzungsbasierte Abrechnung („pay-as-you-go“) und laden Sie etwas Guthaben auf, oder wählen Sie einen Tarif mit API-Nutzung. Prüfen Sie den Schlüssel danach erneut.',
    openBilling: 'Mistral-Abrechnung öffnen',
  },

  onboarding: {
    intro:
      'Um Ihre Stimme zu verstehen und zu übersetzen, nutzt Parly einen KI-Dienst namens Mistral, und zwar über Ihr eigenes Konto. Das Konto ist kostenlos, die Nutzung aus einer App heraus aber nicht: Mistral verlangt eine Bankkarte und etwas vorausbezahltes Guthaben. Ein Gespräch kostet etwa einen Cent pro Minute.',
    accountTitle: 'Mistral-Konto erstellen',
    accountBody:
      'Tippen Sie auf die Schaltfläche unten: Die Website von Mistral öffnet sich im Browser. Registrieren Sie sich, oder melden Sie sich an, falls Sie schon ein Konto haben.',
    accountButton: 'Mistral öffnen',
    billingTitle: 'Etwas Guthaben aufladen',
    billingBody:
      'Aktivieren Sie auf der Abrechnungsseite die nutzungsbasierte Abrechnung („pay-as-you-go“) und laden Sie mit Ihrer Bankkarte einen kleinen Betrag auf; er reicht für stundenlange Gespräche. Ohne diesen Schritt funktioniert der Schlüssel nicht.',
    billingButton: 'Abrechnungsseite öffnen',
    keyTitle: 'Schlüssel erstellen und kopieren',
    keyBody:
      'Erstellen Sie auf der Schlüsselseite einen neuen Schlüssel. Ein langer Code wird nur einmal angezeigt: Halten Sie ihn gedrückt und kopieren Sie ihn vollständig.',
    keyButton: 'Schlüsselseite öffnen',
    pasteTitle: 'Hier einfügen',
    placeholder: 'Schlüssel hier einfügen',
    pasteTip: 'Halten Sie das Feld gedrückt und tippen Sie auf „Einfügen“.',
    verify: 'Schlüssel prüfen',
    allSet: 'Alles bereit. Sie können jetzt sprechen.',
    start: 'Gespräch beginnen',
  },

  logs: {
    title: 'Diagnoseprotokoll',
    eyebrow: (count) => `Parly  ·  Diagnose  ·  ${count} Einträge`,
    empty: 'Noch keine Einträge.',
    share: 'Teilen',
    shareTitle: 'Parly-Diagnoseprotokoll',
    clear: 'Protokoll löschen',
    clearQuestion: 'Das gesamte Protokoll löschen?',
    clearDetail: 'Falls Sie gebeten wurden, es zu senden, teilen Sie es zuerst.',
    clearConfirm: 'Löschen',
  },

  crash: {
    title: 'Etwas ist schiefgelaufen.',
    restart: 'Schließen Sie die App und öffnen Sie sie erneut, um fortzufahren.',
  },

  banner: {
    noKey: {
      eyebrow: 'Bevor es losgeht',
      body: 'Verbinden Sie Parly mit Ihrem Mistral-Konto.',
      hint: 'Tippen Sie hier, wir führen Sie Schritt für Schritt.',
    },
    invalid: {
      eyebrow: 'Verbindungsproblem',
      body: 'Der Schlüssel funktioniert nicht.',
      hint: 'Tippen Sie hier, um das zu beheben.',
    },
  },

  languageNames: {
    en: 'Englisch',
    es: 'Spanisch',
    fr: 'Französisch',
    de: 'Deutsch',
    it: 'Italienisch',
    pt: 'Portugiesisch',
    nl: 'Niederländisch',
    ru: 'Russisch',
    uk: 'Ukrainisch',
    pl: 'Polnisch',
    cs: 'Tschechisch',
    el: 'Griechisch',
    tr: 'Türkisch',
    ar: 'Arabisch',
    he: 'Hebräisch',
    fa: 'Persisch',
    hi: 'Hindi',
    bn: 'Bengalisch',
    ur: 'Urdu',
    zh: 'Chinesisch',
    ja: 'Japanisch',
    ko: 'Koreanisch',
    vi: 'Vietnamesisch',
    th: 'Thailändisch',
    id: 'Indonesisch',
    sv: 'Schwedisch',
    no: 'Norwegisch',
    da: 'Dänisch',
    fi: 'Finnisch',
    ro: 'Rumänisch',
    hu: 'Ungarisch',
    sw: 'Suaheli',
  },
};
