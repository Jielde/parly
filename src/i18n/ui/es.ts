// Español.

import type { UiStrings } from './en';

export const es: UiStrings = {
  appLanguage: {
    title: 'Idioma de la aplicación',
    system: 'Automático',
    systemDetail: 'Sigue el idioma del teléfono.',
    current: (name) => `Idioma de la aplicación: ${name}. Toca para cambiarlo.`,
  },

  pair: {
    headline: 'Un traductor en directo\npara dos voces.',
    subhead:
      'Elige un idioma para cada persona. Podrás cambiar cualquiera de los dos más tarde tocando su nombre en la conversación.',
    yourLanguage: 'Tu idioma',
    otherLanguage: 'Otro idioma',
    tapToChoose: 'Toca para elegir',
    start: 'Empezar',
    swap: 'Intercambiar los dos idiomas',
    settings: 'ajustes',
    openSettings: 'Abrir los ajustes',
    cardFilled: (role, name) =>
      `${role}: ${name}. Toca para cambiarlo, mantén pulsado para borrarlo.`,
    cardEmpty: (role) => `${role}. Toca para elegir.`,
  },

  picker: {
    title: 'Elegir un idioma',
    searchPlaceholder: 'Buscar un idioma',
    empty: 'Ningún idioma coincide.',
    suggested: 'Sugeridos',
    all: 'Todos los idiomas',
    close: 'Cerrar la lista',
    choose: (name) => `Elegir ${name}`,
  },

  settings: {
    title: 'Ajustes.',
    subtitle: 'Los nombres, el auricular y algunas opciones.',
    subtitleNoEarphone: 'Los nombres y algunas opciones.',
    welcomeTitle: 'Te damos la bienvenida.',
    welcomeSubtitle: 'Vamos a preparar Parly en cuatro pasos cortos.',
    account: 'Cuenta de Mistral',
    names: 'Nombres',
    history: 'Historial',
    advanced: 'Avanzado',
    advancedHint: 'Las opciones recomendadas sirven para casi todo el mundo.',
    help: 'Ayuda',
    namesPlaceholder: 'Camille, Kenta',
    namesLabel: 'Nombres de las personas de la conversación',
    namesHint:
      'Opcional. Escribe los nombres de quienes hablan, tal como quieres verlos, separados por comas. Los nombres son lo que peor entiende el reconocimiento de voz, y esta lista es lo que usa para corregirlos.',
    secondLanguage: {
      section: 'Idiomas',
      label: 'La otra persona también habla',
      none: 'Ningún otro idioma',
      hint:
        'Para alguien que cambia de un idioma a otro, como un recepcionista que habla inglés y japonés. Los dos se traducen a tu idioma, y lo que dices tú se traduce al último que haya usado. Si quieres hablar tú uno de sus idiomas, mantén pulsado tu botón: en manos libres, Parly te tomaría por la otra persona.',
      remove: 'Quitar este idioma',
    },
    earphone: {
      section: 'Auricular',
      label: 'Traducción en el auricular',
      hint: 'Con un auricular conectado, lo que dice la otra persona se traduce solo en tu auricular, y lo que dices tú se traduce para ella por el altavoz del teléfono.',
      detected: (name) => `Auricular detectado: ${name}.`,
      none: 'Ningún auricular conectado. Mientras tanto, las traducciones suenan como siempre.',
      kinds: {
        bluetooth: 'auricular Bluetooth',
        wired: 'auriculares con cable',
        usb: 'auriculares USB',
      },
      testSpeaker: 'Probar el altavoz del teléfono',
      testSpeakerHint:
        'El altavoz del teléfono tiene su propio volumen, que los botones de volumen ya no cambian cuando hay un auricular conectado: si la prueba suena muy baja, desconecta el auricular, sube el volumen y vuelve a conectarlo.',
      testPhrase: 'Este es el altavoz del teléfono.',
      testFailed: 'El teléfono no ha podido reproducir la prueba por su altavoz.',
    },
    clearHistory: 'Vaciar la pantalla',
    clearHistoryQuestion: '¿Vaciar las dos mitades de la pantalla?',
    clearHistoryDetail:
      'La próxima frase empezará una conversación nueva. Las conversaciones guardadas se conservan.',
    clearHistoryConfirm: 'Vaciar',
    historyCleared: 'La pantalla se ha vaciado.',
    cancel: 'Cancelar',
    translation: 'Traducción',
    translationChoices: {
      'mistral-small-latest': 'Rápida (recomendada)',
      'ministral-3b-latest': 'La más rápida, menos precisa',
      'mistral-large-latest': 'La más cuidada, bastante más lenta',
    },
    listening: 'Escucha',
    listeningChoices: {
      accurate: 'Cuidadosa (recomendada)',
      fast: 'Respuestas más rápidas',
    },
    listeningDetails: {
      accurate: 'Espera un poco más antes de dar una palabra por buena.',
      fast: 'Responde algo antes; más errores cuando se habla deprisa.',
    },
    engine: 'Reconocimiento de voz',
    engineCurrent: 'Versión actual (recomendada)',
    enginePrevious: 'Versión anterior',
    engineHint:
      'Si la versión actual te entiende mal o el modo manos libres deja de responder, prueba la anterior. El cambio se aplica a partir de la siguiente frase.',
    retires: (date) => `disponible hasta el ${date}`,
    logs: 'Abrir el registro de diagnóstico',
    logsHint:
      'Un registro técnico de lo que ha hecho la aplicación. Útil para enviarlo al informar de un problema.',
  },

  history: {
    title: 'Conversaciones guardadas',
    keep: 'Guardar las conversaciones',
    keepHint: 'Lo que se dice se guarda solo en este teléfono, como texto, nunca las voces. Puedes borrarlo todo cuando quieras.',
    none: 'Ninguna por ahora',
    count: (n) => (n === 1 ? '1 conversación' : `${n} conversaciones`),
    empty: 'Tus próximas conversaciones aparecerán aquí.',
    emptyOff: 'Las conversaciones no se están guardando. Puedes activarlo en los ajustes.',
    turns: (n) => (n === 1 ? '1 frase' : `${n} frases`),
    summary: 'Resumen',
    summarize: 'Resumir',
    summarizeAgain: 'Resumir de nuevo',
    todo: 'Pendiente',
    stale: 'La conversación siguió después de este resumen.',
    check: 'Escrito por una IA: comprueba lo importante en la conversación de abajo.',
    tooShort: 'Demasiado corta para necesitar un resumen.',
    accountError: 'Mistral ha rechazado la petición. Revisa la clave y el saldo en los ajustes.',
    networkError: 'Mistral no responde. Comprueba la conexión a Internet e inténtalo de nuevo.',
    failedError: 'No se ha podido escribir el resumen. Inténtalo de nuevo en un momento.',
    listen: 'Toca una frase para oír su traducción.',
    noVoice: 'Este teléfono no tiene voz para ese idioma.',
    share: 'Compartir',
    deleteOne: 'Eliminar esta conversación',
    deleteOneQuestion: '¿Eliminar esta conversación?',
    deleteOneDetail: 'Se borra de este teléfono, con su resumen. No se puede deshacer.',
    deleteAll: 'Eliminar todas las conversaciones',
    deleteAllQuestion: '¿Eliminar todas las conversaciones guardadas?',
    deleteAllDetail: 'Se borran de este teléfono, con sus resúmenes. No se puede deshacer.',
    deleteConfirm: 'Eliminar',
    deleteFailed: 'No se ha podido eliminar todo. Inténtalo de nuevo.',
  },

  // Following other people's conversation (FollowScreen).
  follow: {
    // One short word: it sits beside "settings" at the edge of the conversation.
    link: 'grupo',
    title: 'Seguir una conversación',
    intro: 'Pon el teléfono en medio de las personas que hablan. Parly traduce todo lo que dicen, sin parar, y nunca habla en voz alta.',
    languages: (from: string, to: string) => `${from} → ${to}`,
    tips: 'Deja Parly en pantalla mientras escucha y avisa a las personas que te rodean.',
    start: 'Empezar a escuchar',
    stop: 'Parar',
    starting: 'Iniciando…',
    listening: 'Escuchando…',
    reconnecting: 'Conexión perdida. Reintentando…',
    voice: 'Traducción en el auricular',
    voiceHint: 'Lee cada traducción en tu auricular mientras Parly sigue escuchando.',
    voiceStates: {
      ready: 'Si la conversación va muy rápido, algunas frases solo se muestran.',
      'no-earphone': 'Conecta un auricular para oír la traducción. Sin él solo se muestra: el micrófono oiría el altavoz.',
      'no-voice': 'Este teléfono no tiene voz para tu idioma: la traducción solo se muestra.',
      unavailable: 'Este teléfono no envió la voz al auricular: la traducción solo se muestra.',
    },
    person: (n: number) => `Persona ${n}`,
    numbers: 'Los números distinguen las voces. Pueden equivocarse: dos voces parecidas a veces comparten uno.',
    problem: 'Algo salió mal. Inténtalo de nuevo.',
    failed: 'Sin traducir',
  },

  key: {
    cards: {
      valid: {
        title: 'Conectado a Mistral',
        subtitle: 'Tu clave está guardada de forma segura en este teléfono.',
      },
      invalid: {
        title: 'La clave no funciona',
        subtitle:
          'Pega una clave nueva aquí abajo. La anterior se conserva hasta que la nueva esté verificada.',
      },
      noApiAccess: {
        title: 'La cuenta de Mistral todavía no se puede usar',
        subtitle: 'La clave está bien. Activa la facturación en Mistral y vuelve a comprobar la clave.',
      },
      unvalidated: {
        title: 'Clave guardada, sin comprobar',
        subtitle: 'Toca «Comprobar la clave» para confirmar que funciona.',
      },
    },
    lines: {
      checking: 'Comprobando…',
      ok: 'La clave funciona.',
      malformed: 'Esto no parece una clave. Cópiala otra vez y pégala entera.',
      invalid: 'Mistral ha rechazado esta clave. Crea una nueva y pégala aquí.',
      noApiAccess: 'La clave es correcta, pero la cuenta aún no tiene acceso de pago.',
      network: 'No hay conexión a Internet. Inténtalo de nuevo cuando tengas conexión.',
      unknown: 'Mistral no ha respondido bien. Inténtalo de nuevo dentro de un minuto.',
    },
    check: 'Comprobar la clave',
    change: 'Cambiar la clave',
    editHint:
      'Pega la clave nueva. La clave actual sigue funcionando hasta que la nueva esté verificada.',
    newKeyPlaceholder: 'Pega aquí la clave nueva',
    verifyAndReplace: 'Verificar y sustituir',
    keepCurrent: 'Conservar la clave actual',
    openKeys: 'Abrir la página de claves de Mistral',
    billingHelp:
      'La clave es correcta, pero la cuenta de Mistral a la que pertenece aún no tiene acceso de pago. En la página de facturación de Mistral, activa el pago por uso («pay-as-you-go») y añade un poco de saldo, o elige un plan que incluya el uso de la API; después vuelve a comprobar la clave.',
    openBilling: 'Abrir la facturación de Mistral',
  },

  onboarding: {
    intro:
      'Para entender y traducir tu voz, Parly utiliza un servicio de inteligencia artificial llamado Mistral, con tu propia cuenta. Crear la cuenta es gratis, pero usarla desde una aplicación no lo es: Mistral pide una tarjeta bancaria y un poco de saldo de prepago. Una conversación cuesta alrededor de un céntimo por minuto.',
    accountTitle: 'Crea tu cuenta de Mistral',
    accountBody:
      'Toca el botón de abajo: la web de Mistral se abrirá en tu navegador. Regístrate, o inicia sesión si ya tienes cuenta.',
    accountButton: 'Abrir Mistral',
    billingTitle: 'Añade un poco de saldo',
    billingBody:
      'En la página de facturación, activa el pago por uso («pay-as-you-go») y añade una pequeña cantidad con tu tarjeta; da para horas de conversación. Sin este paso, la clave no funcionará.',
    billingButton: 'Abrir la página de facturación',
    keyTitle: 'Crea y copia tu clave',
    keyBody:
      'En la página de claves, crea una clave nueva. Aparecerá un código largo una sola vez: mantenlo pulsado y cópialo entero.',
    keyButton: 'Abrir la página de claves',
    pasteTitle: 'Pégala aquí',
    placeholder: 'Pega aquí tu clave',
    pasteTip: 'Mantén pulsada la casilla y toca Pegar.',
    verify: 'Verificar la clave',
    allSet: 'Todo listo. Ya puedes empezar a hablar.',
    start: 'Empezar a hablar',
  },

  logs: {
    title: 'Registro de diagnóstico',
    eyebrow: (count) => `Parly  ·  diagnóstico  ·  ${count} entradas`,
    empty: 'Todavía no hay entradas.',
    share: 'Compartir',
    shareTitle: 'Registro de diagnóstico de Parly',
    clear: 'Borrar el registro',
    clearQuestion: '¿Borrar todo el registro?',
    clearDetail: 'Si te han pedido que lo envíes, compártelo antes.',
    clearConfirm: 'Borrar',
  },

  crash: {
    title: 'Algo salió mal.',
    restart: 'Cierra la aplicación y vuelve a abrirla para continuar.',
  },

  banner: {
    noKey: {
      eyebrow: 'Antes de empezar',
      body: 'Conecta Parly con tu cuenta de Mistral.',
      hint: 'Toca aquí y te guiamos paso a paso.',
    },
    invalid: {
      eyebrow: 'Problema de conexión',
      body: 'La clave no funciona.',
      hint: 'Toca aquí para arreglarlo.',
    },
  },

  languageNames: {
    en: 'Inglés',
    es: 'Español',
    fr: 'Francés',
    de: 'Alemán',
    it: 'Italiano',
    pt: 'Portugués',
    nl: 'Neerlandés',
    ru: 'Ruso',
    uk: 'Ucraniano',
    pl: 'Polaco',
    cs: 'Checo',
    el: 'Griego',
    tr: 'Turco',
    ar: 'Árabe',
    he: 'Hebreo',
    fa: 'Persa',
    hi: 'Hindi',
    bn: 'Bengalí',
    ur: 'Urdu',
    zh: 'Chino',
    ja: 'Japonés',
    ko: 'Coreano',
    vi: 'Vietnamita',
    th: 'Tailandés',
    id: 'Indonesio',
    sv: 'Sueco',
    no: 'Noruego',
    da: 'Danés',
    fi: 'Finés',
    ro: 'Rumano',
    hu: 'Húngaro',
    sw: 'Suajili',
  },
};
