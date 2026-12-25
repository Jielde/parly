// 日本語。

import type { UiStrings } from './en';

export const ja: UiStrings = {
  appLanguage: {
    title: 'アプリの言語',
    system: '自動',
    systemDetail: 'スマートフォンの言語に合わせます。',
    current: (name) => `アプリの言語：${name}。タップして変更します。`,
  },

  pair: {
    headline: 'ふたりの声をつなぐ\nリアルタイム翻訳。',
    subhead:
      'それぞれの人の言語を選んでください。あとから会話画面で言語名をタップすれば、どちらも変更できます。',
    yourLanguage: 'あなたの言語',
    otherLanguage: '相手の言語',
    tapToChoose: 'タップして選択',
    start: 'はじめる',
    swap: 'ふたつの言語を入れ替える',
    settings: '設定',
    openSettings: '設定を開く',
    cardFilled: (role, name) => `${role}：${name}。タップで変更、長押しで消去します。`,
    cardEmpty: (role) => `${role}。タップして選択します。`,
  },

  picker: {
    title: '言語を選択',
    searchPlaceholder: '言語を検索',
    empty: '該当する言語がありません。',
    suggested: 'おすすめ',
    all: 'すべての言語',
    close: '一覧を閉じる',
    choose: (name) => `${name}を選択`,
  },

  settings: {
    title: '設定',
    subtitle: '名前、イヤホン、いくつかのオプション。',
    subtitleNoEarphone: '名前と、いくつかのオプション。',
    welcomeTitle: 'ようこそ',
    welcomeSubtitle: '4 つの簡単なステップで Parly を準備しましょう。',
    account: 'Mistral アカウント',
    names: '名前',
    history: '履歴',
    advanced: '詳細設定',
    advancedHint: 'ほとんどの場合、おすすめの設定のままで大丈夫です。',
    help: 'ヘルプ',
    namesPlaceholder: 'Camille, 健太',
    namesLabel: '会話に参加する人の名前',
    namesHint:
      '任意です。話す人の名前を、表示したい表記でカンマ区切りで入力してください。名前は音声認識がいちばん間違えやすい部分で、このリストをもとに修正されます。',
    secondLanguage: {
      section: '言語',
      label: '相手が話すもう一つの言語',
      none: 'なし',
      hint:
        '英語と日本語を使い分けるホテルの受付係のように、相手が二つの言語を切り替えて話す場合に使います。どちらもあなたの言語に翻訳され、あなたの言葉は相手が最後に使った言語に翻訳されます。あなた自身が相手の言語を話すときは、ボタンを押しながら話してください。ハンズフリーでは相手の発言と判断されます。',
      remove: 'この言語を外す',
    },
    earphone: {
      section: 'イヤホン',
      label: 'イヤホンで翻訳を聞く',
      hint: 'イヤホンを接続していると、相手の言葉の翻訳はあなたのイヤホンだけに流れ、あなたの言葉の翻訳は相手のためにスマートフォンのスピーカーから流れます。',
      detected: (name) => `イヤホンを検出しました：${name}`,
      none: 'イヤホンが接続されていません。接続するまで、翻訳はこれまでどおり再生されます。',
      kinds: {
        bluetooth: 'Bluetooth イヤホン',
        wired: '有線イヤホン',
        usb: 'USB イヤホン',
      },
      testSpeaker: 'スマートフォンのスピーカーをテスト',
      testSpeakerHint:
        'スマートフォンのスピーカーには専用の音量があり、イヤホンを接続している間は音量ボタンで変えられません。テストの音が小さい場合は、イヤホンの接続を解除して音量を上げてから、もう一度接続してください。',
      testPhrase: 'こちらはスマートフォンのスピーカーです。',
      testFailed: 'スピーカーでテストを再生できませんでした。',
    },
    clearHistory: '履歴を消去',
    clearHistoryQuestion: '会話をすべて消去しますか？',
    clearHistoryDetail: '画面の上下どちらの内容も消えます。元に戻せません。',
    clearHistoryConfirm: '消去する',
    historyCleared: '会話を消去しました。',
    cancel: 'キャンセル',
    translation: '翻訳',
    translationChoices: {
      'mistral-small-latest': '速い（おすすめ）',
      'ministral-3b-latest': '最速、精度は低め',
      'mistral-large-latest': '最も丁寧、かなり遅い',
    },
    listening: '聞き取り',
    listeningChoices: {
      accurate: '丁寧（おすすめ）',
      fast: '返答を速く',
    },
    listeningDetails: {
      accurate: '単語を確定するまで少し長く待ちます。',
      fast: '少し早く返答しますが、早口では間違いが増えます。',
    },
    engine: '音声認識',
    engineCurrent: '現在のバージョン（おすすめ）',
    enginePrevious: '以前のバージョン',
    engineHint:
      '現在のバージョンで聞き間違いが多いときや、ハンズフリーが反応しなくなったときは、以前のバージョンをお試しください。次の発話から切り替わります。',
    retires: (date) => `${date} まで利用可能`,
    logs: '診断ログを開く',
    logsHint: 'アプリの動作の技術的な記録です。不具合を報告するときに役立ちます。',
  },

  key: {
    cards: {
      valid: {
        title: 'Mistral に接続済み',
        subtitle: 'キーはこのスマートフォンに安全に保存されています。',
      },
      invalid: {
        title: 'キーが使えません',
        subtitle: '下に新しいキーを貼り付けてください。新しいキーが確認されるまで、古いキーは残ります。',
      },
      noApiAccess: {
        title: 'Mistral アカウントがまだ使えません',
        subtitle: 'キーは正しいです。Mistral で支払い設定を有効にしてから、もう一度キーを確認してください。',
      },
      unvalidated: {
        title: 'キーを保存しました（未確認）',
        subtitle: '「キーを確認」をタップして、使えるか確かめてください。',
      },
    },
    lines: {
      checking: '確認中…',
      ok: 'キーは使えます。',
      malformed: 'キーではないようです。もう一度コピーして、全体を貼り付けてください。',
      invalid: 'Mistral がこのキーを拒否しました。新しいキーを作成して、ここに貼り付けてください。',
      noApiAccess: 'キーは正しいですが、アカウントにまだ有料アクセスがありません。',
      network: 'インターネットに接続されていません。接続してからもう一度お試しください。',
      unknown: 'Mistral から正しい応答がありませんでした。1 分ほどしてからもう一度お試しください。',
    },
    check: 'キーを確認',
    change: 'キーを変更',
    editHint: '新しいキーを貼り付けてください。新しいキーが確認されるまで、現在のキーはそのまま使えます。',
    newKeyPlaceholder: '新しいキーをここに貼り付け',
    verifyAndReplace: '確認して置き換える',
    keepCurrent: '現在のキーを使い続ける',
    openKeys: 'Mistral のキーのページを開く',
    billingHelp:
      'キーは正しいですが、その Mistral アカウントにはまだ有料アクセスがありません。Mistral の支払いページで従量課金（pay-as-you-go）を有効にしてクレジットを少し追加するか、API の利用を含むプランを選んでから、もう一度キーを確認してください。',
    openBilling: 'Mistral の支払いページを開く',
  },

  onboarding: {
    intro:
      'Parly は、あなたの声を聞き取って翻訳するために、Mistral という AI サービスをあなた自身のアカウントで利用します。アカウントの作成は無料ですが、アプリから使うには料金がかかります。Mistral ではクレジットカードの登録と少額の前払いクレジットが必要です。会話の料金は 1 分あたりおよそ 1 セントです。',
    accountTitle: 'Mistral アカウントを作成',
    accountBody:
      '下のボタンをタップすると、ブラウザで Mistral のサイトが開きます。新規登録するか、すでにアカウントがあればログインしてください。',
    accountButton: 'Mistral を開く',
    billingTitle: 'クレジットを少し追加',
    billingBody:
      '支払いページで従量課金（pay-as-you-go）を有効にし、クレジットカードで少額を追加してください。少額でも何時間も会話できます。この手順を省くと、キーは使えません。',
    billingButton: '支払いページを開く',
    keyTitle: 'キーを作成してコピー',
    keyBody:
      'キーのページで新しいキーを作成します。長いコードが一度だけ表示されるので、長押しして全体をコピーしてください。',
    keyButton: 'キーのページを開く',
    pasteTitle: 'ここに貼り付け',
    placeholder: 'キーをここに貼り付け',
    pasteTip: '入力欄を長押しして「貼り付け」をタップします。',
    verify: 'キーを確認',
    allSet: '準備ができました。会話を始められます。',
    start: '会話を始める',
  },

  logs: {
    title: '診断ログ',
    eyebrow: (count) => `Parly  ·  診断  ·  ${count} 件`,
    empty: 'まだ記録はありません。',
    share: '共有',
    shareTitle: 'Parly 診断ログ',
    clear: 'ログを消去',
    clearQuestion: 'ログをすべて消去しますか？',
    clearDetail: '送るよう頼まれている場合は、先に共有してください。',
    clearConfirm: '消去する',
  },

  crash: {
    title: '問題が発生しました。',
    restart: 'アプリを閉じて、もう一度開いてください。',
  },

  banner: {
    noKey: {
      eyebrow: 'はじめる前に',
      body: 'Parly を Mistral アカウントに接続してください。',
      hint: 'ここをタップすると、手順をご案内します。',
    },
    invalid: {
      eyebrow: '接続の問題',
      body: 'キーが使えません。',
      hint: 'ここをタップして修正してください。',
    },
  },

  languageNames: {
    en: '英語',
    es: 'スペイン語',
    fr: 'フランス語',
    de: 'ドイツ語',
    it: 'イタリア語',
    pt: 'ポルトガル語',
    nl: 'オランダ語',
    ru: 'ロシア語',
    uk: 'ウクライナ語',
    pl: 'ポーランド語',
    cs: 'チェコ語',
    el: 'ギリシャ語',
    tr: 'トルコ語',
    ar: 'アラビア語',
    he: 'ヘブライ語',
    fa: 'ペルシャ語',
    hi: 'ヒンディー語',
    bn: 'ベンガル語',
    ur: 'ウルドゥー語',
    zh: '中国語',
    ja: '日本語',
    ko: '韓国語',
    vi: 'ベトナム語',
    th: 'タイ語',
    id: 'インドネシア語',
    sv: 'スウェーデン語',
    no: 'ノルウェー語',
    da: 'デンマーク語',
    fi: 'フィンランド語',
    ro: 'ルーマニア語',
    hu: 'ハンガリー語',
    sw: 'スワヒリ語',
  },
};
