// Français.

import type { UiStrings } from './en';

export const fr: UiStrings = {
  appLanguage: {
    title: "Langue de l'application",
    system: 'Automatique',
    systemDetail: 'Suit la langue du téléphone.',
    current: (name) => `Langue de l'application : ${name}. Touchez pour changer.`,
  },

  pair: {
    headline: 'Un traducteur en direct\npour deux voix.',
    subhead:
      'Choisissez une langue pour chaque personne. Vous pourrez changer l’une ou l’autre plus tard en touchant son nom dans la conversation.',
    yourLanguage: 'Votre langue',
    otherLanguage: 'Autre langue',
    tapToChoose: 'Touchez pour choisir',
    start: 'Commencer',
    swap: 'Échanger les deux langues',
    settings: 'réglages',
    openSettings: 'Ouvrir les réglages',
    cardFilled: (role, name) =>
      `${role} : ${name}. Touchez pour changer, appui long pour effacer.`,
    cardEmpty: (role) => `${role}. Touchez pour choisir.`,
  },

  picker: {
    title: 'Choisir une langue',
    searchPlaceholder: 'Rechercher une langue',
    empty: 'Aucune langue ne correspond.',
    suggested: 'Suggestions',
    all: 'Toutes les langues',
    close: 'Fermer la liste',
    choose: (name) => `Choisir ${name}`,
  },

  settings: {
    title: 'Réglages.',
    subtitle: 'Les prénoms, l’écouteur et quelques options.',
    subtitleNoEarphone: 'Les prénoms et quelques options.',
    welcomeTitle: 'Bienvenue.',
    welcomeSubtitle: 'Préparons Parly en quatre petites étapes.',
    account: 'Compte Mistral',
    names: 'Prénoms',
    history: 'Historique',
    advanced: 'Avancé',
    advancedHint: 'Les choix recommandés conviennent à presque tout le monde.',
    help: 'Aide',
    namesPlaceholder: 'Camille, Kenta',
    namesLabel: 'Prénoms des personnes de la conversation',
    namesHint:
      'Facultatif. Écrivez les prénoms des personnes qui parlent, avec l’orthographe que vous voulez voir, séparés par des virgules. Les prénoms sont ce que la reconnaissance vocale comprend le plus mal : elle se corrige d’après cette liste.',
    secondLanguage: {
      section: 'Langues',
      label: 'L’autre personne parle aussi',
      none: 'Aucune autre langue',
      hint:
        'Pour quelqu’un qui passe d’une langue à l’autre, comme un réceptionniste qui parle anglais et japonais. Les deux sont traduites dans votre langue, et vos réponses sont traduites dans la dernière qu’il a utilisée. Pour parler vous-même une de ses langues, maintenez votre bouton : en mains libres, Parly vous prendrait pour l’autre personne.',
      remove: 'Retirer cette langue',
    },
    earphone: {
      section: 'Écouteur',
      label: 'Traduction dans l’écouteur',
      hint: 'Quand un écouteur est connecté, ce que dit l’autre personne est traduit uniquement dans votre écouteur, et ce que vous dites est traduit pour elle par le haut-parleur du téléphone.',
      detected: (name) => `Écouteur détecté : ${name}.`,
      none: 'Aucun écouteur connecté. En attendant, les traductions sont lues comme d’habitude.',
      kinds: {
        bluetooth: 'écouteur Bluetooth',
        wired: 'écouteurs filaires',
        usb: 'écouteurs USB',
      },
      testSpeaker: 'Tester le haut-parleur du téléphone',
      testSpeakerHint:
        'Le haut-parleur du téléphone garde son propre volume, que les boutons de volume ne règlent plus une fois l’écouteur connecté : si le test est trop faible, déconnectez l’écouteur, montez le volume, puis reconnectez-le.',
      testPhrase: 'Ceci est le haut-parleur du téléphone.',
      testFailed: 'Le téléphone n’a pas pu lire le test sur son haut-parleur.',
    },
    clearHistory: 'Vider l’écran',
    clearHistoryQuestion: 'Vider les deux moitiés de l’écran ?',
    clearHistoryDetail:
      'La phrase suivante commencera une nouvelle conversation. Les conversations enregistrées sont conservées.',
    clearHistoryConfirm: 'Vider',
    historyCleared: 'L’écran a été vidé.',
    cancel: 'Annuler',
    translation: 'Traduction',
    translationChoices: {
      'mistral-small-latest': 'Rapide (recommandée)',
      'ministral-3b-latest': 'Le plus rapide, moins précis',
      'mistral-large-latest': 'Le plus soigné, nettement plus lent',
    },
    listening: 'Écoute',
    listeningChoices: {
      accurate: 'Soignée (recommandée)',
      fast: 'Réponses plus rapides',
    },
    listeningDetails: {
      accurate: 'Attend un peu plus avant de fixer un mot.',
      fast: 'Répond un peu plus tôt ; plus d’erreurs quand on parle vite.',
    },
    engine: 'Reconnaissance vocale',
    engineCurrent: 'Version actuelle (recommandée)',
    enginePrevious: 'Version précédente',
    engineHint:
      'Si la version actuelle vous comprend mal ou si le mode mains libres ne répond plus, essayez la précédente. Le changement s’applique dès la phrase suivante.',
    retires: (date) => `disponible jusqu’au ${date}`,
    logs: 'Ouvrir le journal de diagnostic',
    logsHint:
      'Un relevé technique de ce que l’application a fait. Utile à envoyer pour signaler un problème.',
  },

  history: {
    title: 'Conversations enregistrées',
    keep: 'Garder les conversations',
    keepHint: 'Ce qui est dit est enregistré uniquement sur ce téléphone, sous forme de texte, jamais les voix. Vous pouvez tout supprimer à tout moment.',
    none: 'Aucune pour le moment',
    count: (n) => (n === 1 ? '1 conversation' : `${n} conversations`),
    empty: 'Vos prochaines conversations apparaîtront ici.',
    emptyOff: 'Les conversations ne sont pas enregistrées. Vous pouvez l’activer dans les réglages.',
    turns: (n) => (n === 1 ? '1 phrase' : `${n} phrases`),
    summary: 'Résumé',
    summarize: 'Résumer',
    summarizeAgain: 'Refaire le résumé',
    todo: 'À faire',
    stale: 'La conversation a continué après ce résumé.',
    check: 'Écrit par une IA : vérifiez ce qui est important dans la conversation ci-dessous.',
    tooShort: 'Trop courte pour avoir besoin d’un résumé.',
    accountError: 'Mistral a refusé la demande. Vérifiez votre clé et votre crédit dans les réglages.',
    networkError: 'Mistral ne répond pas. Vérifiez la connexion Internet et réessayez.',
    failedError: 'Le résumé n’a pas pu être écrit. Réessayez dans un instant.',
    listen: 'Touchez une phrase pour entendre sa traduction.',
    noVoice: 'Ce téléphone n’a pas de voix pour cette langue.',
    share: 'Partager',
    deleteOne: 'Supprimer cette conversation',
    deleteOneQuestion: 'Supprimer cette conversation ?',
    deleteOneDetail: 'Elle sera effacée de ce téléphone, avec son résumé. C’est définitif.',
    deleteAll: 'Supprimer toutes les conversations',
    deleteAllQuestion: 'Supprimer toutes les conversations enregistrées ?',
    deleteAllDetail: 'Elles seront effacées de ce téléphone, avec leurs résumés. C’est définitif.',
    deleteConfirm: 'Supprimer',
    deleteFailed: 'Tout n’a pas pu être supprimé. Réessayez.',
  },

  // Following other people's conversation (FollowScreen).
  follow: {
    // One short word: it sits beside "settings" at the edge of the conversation.
    link: 'groupe',
    title: 'Suivre une conversation',
    intro: "Posez le téléphone au milieu des personnes qui parlent. Parly traduit tout ce qu'elles disent, sans s'arrêter, et ne parle jamais à voix haute.",
    languages: (from: string, to: string) => `${from} → ${to}`,
    tips: "Gardez Parly à l'écran pendant l'écoute, et prévenez les personnes autour de vous.",
    start: "Commencer l'écoute",
    stop: 'Arrêter',
    starting: 'Démarrage…',
    listening: "À l'écoute…",
    reconnecting: 'Connexion perdue. Nouvel essai…',
    voice: "Traduction dans l'oreillette",
    voiceHint: "Lit chaque traduction dans votre oreillette pendant que Parly continue d'écouter.",
    voiceStates: {
      ready: 'Si la conversation va trop vite, certaines phrases sont seulement affichées.',
      'no-earphone': "Connectez une oreillette pour entendre la traduction. Sans elle, le texte s'affiche seulement : le micro entendrait le haut-parleur.",
      'no-voice': "Ce téléphone n'a pas de voix pour votre langue : la traduction s'affiche seulement.",
      unavailable: "Ce téléphone n'a pas envoyé la voix dans l'oreillette : la traduction s'affiche seulement.",
    },
    person: (n: number) => `Personne ${n}`,
    numbers: 'Les numéros distinguent les voix. Ils peuvent se tromper : deux voix proches ont parfois le même.',
    problem: 'Un problème est survenu. Réessayez.',
    failed: 'Non traduit',
  },

  key: {
    cards: {
      valid: {
        title: 'Connecté à Mistral',
        subtitle: 'Votre clé est conservée en sécurité sur ce téléphone.',
      },
      invalid: {
        title: 'La clé ne fonctionne pas',
        subtitle:
          'Collez une nouvelle clé ci-dessous. L’ancienne est conservée tant que la nouvelle n’est pas vérifiée.',
      },
      noApiAccess: {
        title: 'Le compte Mistral n’est pas encore utilisable',
        subtitle: 'La clé est bonne. Activez la facturation chez Mistral, puis vérifiez à nouveau la clé.',
      },
      unvalidated: {
        title: 'Clé enregistrée, pas encore vérifiée',
        subtitle: 'Touchez « Vérifier la clé » pour confirmer qu’elle fonctionne.',
      },
    },
    lines: {
      checking: 'Vérification…',
      ok: 'La clé fonctionne.',
      malformed: 'Cela ne ressemble pas à une clé. Copiez-la de nouveau et collez-la en entier.',
      invalid: 'Mistral a refusé cette clé. Créez-en une nouvelle et collez-la ici.',
      noApiAccess: 'La clé est bonne, mais le compte n’a pas encore d’accès payant.',
      network: 'Pas de connexion Internet. Réessayez une fois connecté.',
      unknown: 'Mistral n’a pas répondu correctement. Réessayez dans une minute.',
    },
    check: 'Vérifier la clé',
    change: 'Changer de clé',
    editHint:
      'Collez la nouvelle clé. La clé actuelle continue de fonctionner tant que la nouvelle n’est pas vérifiée.',
    newKeyPlaceholder: 'Collez la nouvelle clé ici',
    verifyAndReplace: 'Vérifier et remplacer',
    keepCurrent: 'Garder la clé actuelle',
    openKeys: 'Ouvrir la page des clés Mistral',
    billingHelp:
      'La clé est bonne, mais le compte Mistral associé n’a pas encore d’accès payant. Sur la page de facturation de Mistral, activez le paiement à l’usage (« pay-as-you-go ») et ajoutez un peu de crédit, ou choisissez une formule qui inclut l’usage de l’API, puis vérifiez à nouveau la clé.',
    openBilling: 'Ouvrir la facturation Mistral',
  },

  onboarding: {
    intro:
      'Pour comprendre et traduire votre voix, Parly utilise un service d’intelligence artificielle appelé Mistral, avec votre propre compte. Créer le compte est gratuit, mais l’utiliser depuis une application ne l’est pas : Mistral demande une carte bancaire et un peu de crédit prépayé. Une conversation coûte environ un centime par minute.',
    accountTitle: 'Créez votre compte Mistral',
    accountBody:
      'Touchez le bouton ci-dessous : le site de Mistral s’ouvre dans votre navigateur. Inscrivez-vous, ou connectez-vous si vous avez déjà un compte.',
    accountButton: 'Ouvrir Mistral',
    billingTitle: 'Ajoutez un peu de crédit',
    billingBody:
      'Sur la page de facturation, activez le paiement à l’usage (« pay-as-you-go ») et ajoutez un petit montant avec votre carte bancaire ; il suffit pour des heures de conversation. Sans cette étape, la clé ne fonctionnera pas.',
    billingButton: 'Ouvrir la page de facturation',
    keyTitle: 'Créez et copiez votre clé',
    keyBody:
      'Sur la page des clés, créez une nouvelle clé. Un long code s’affiche une seule fois : faites un appui long dessus et copiez-le en entier.',
    keyButton: 'Ouvrir la page des clés',
    pasteTitle: 'Collez-la ici',
    placeholder: 'Collez votre clé ici',
    pasteTip: 'Faites un appui long dans la case, puis touchez Coller.',
    verify: 'Vérifier la clé',
    allSet: 'Tout est prêt. Vous pouvez commencer à parler.',
    start: 'Commencer à parler',
  },

  logs: {
    title: 'Journal de diagnostic',
    eyebrow: (count) => `Parly  ·  diagnostic  ·  ${count} entrées`,
    empty: 'Aucune entrée pour le moment.',
    share: 'Partager',
    shareTitle: 'Journal de diagnostic Parly',
    clear: 'Effacer le journal',
    clearQuestion: 'Effacer tout le journal ?',
    clearDetail: 'Si on vous a demandé de l’envoyer, partagez-le d’abord.',
    clearConfirm: 'Effacer',
  },

  crash: {
    title: 'Un problème est survenu.',
    restart: 'Fermez l’application puis rouvrez-la pour continuer.',
  },

  banner: {
    noKey: {
      eyebrow: 'Avant de commencer',
      body: 'Reliez Parly à votre compte Mistral.',
      hint: 'Touchez ici, nous vous guidons pas à pas.',
    },
    invalid: {
      eyebrow: 'Problème de connexion',
      body: 'La clé ne fonctionne pas.',
      hint: 'Touchez ici pour la corriger.',
    },
  },

  languageNames: {
    en: 'Anglais',
    es: 'Espagnol',
    fr: 'Français',
    de: 'Allemand',
    it: 'Italien',
    pt: 'Portugais',
    nl: 'Néerlandais',
    ru: 'Russe',
    uk: 'Ukrainien',
    pl: 'Polonais',
    cs: 'Tchèque',
    el: 'Grec',
    tr: 'Turc',
    ar: 'Arabe',
    he: 'Hébreu',
    fa: 'Persan',
    hi: 'Hindi',
    bn: 'Bengali',
    ur: 'Ourdou',
    zh: 'Chinois',
    ja: 'Japonais',
    ko: 'Coréen',
    vi: 'Vietnamien',
    th: 'Thaï',
    id: 'Indonésien',
    sv: 'Suédois',
    no: 'Norvégien',
    da: 'Danois',
    fi: 'Finnois',
    ro: 'Roumain',
    hu: 'Hongrois',
    sw: 'Swahili',
  },
};
