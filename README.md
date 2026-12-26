# Parly

**Real-time conversation translator for two people sharing one phone.**

Lay the phone flat on the table. Each half of the screen faces one speaker — rotated so both read upright. One person talks; the other reads the translation as it streams in and hears it spoken aloud moments later. Push-to-talk, or fully hands-free.

## About this fork

Parly was designed and built by **Pablo Bruno Romero** — the concept, the "Dusk" interface, the whole speech → translation → voice pipeline and the hands-free mode are his work, published at [PabloBR99/parly](https://github.com/PabloBR99/parly) under the MIT licence. This repository is a fork that builds on it; the demo recordings below are upstream's.

What the fork changes:

- **Speech recognition on Voxtral 3.1** (`voxtral-mini-transcribe-realtime-3-1`), with language hints and the names list sent to the recogniser. The previous model stays selectable in Settings.
- **Hands-free works with Silero VAD v5** — the model needs 64 samples of context in front of every frame; without them it never detected speech.
- **A sturdier translator stream** — in-stream errors, stalls and deadlines, empty completions, CJK-aware sentence chunking, and prompts tuned for Japanese, Chinese and Korean targets.
- **The conversation as a thread** — your own sentences on the right in a thin outline, the other person's translations on the left, live dictation written straight into the thread, smaller discs in hands-free, and the language and connection status pinned to each reader's bottom corners.
- **A guest who switches languages** — set a second language for the other person (a receptionist using English and Japanese, say): both are translated for you, and you are answered for in the one they used last.
- **Conversations you can come back to** — finished turns are saved as text on the phone (Settings → History; on by default, with a switch and a delete), can be replayed and shared, and summed up on request in the owner's language.
- **Following other people's conversation** — "group", beside the settings link: the phone lies in the middle of the table, listens without a break, shows every sentence translated with a number for each voice, hears each one twice to get the words right, and reads it into the owner's earphone.
- **Hands-free in a noisy room** — once the voice detector has proven itself on a phone, loudness no longer counts as speech, so the end of a sentence is noticed over a restaurant (simulated with real recordings; see docs/ARCHITECTURE.md).
- **Clearer failures** — problems only the phone's owner can fix (key, credit, microphone, missing voice) are shown on the owner's half, notices clear themselves, and hands-free never stops silently. A key without API access is recognised and explained.
- **An interface language** — setup, settings and the language picker ship in English, French, Japanese, Spanish and German (see `src/i18n/ui`; adding a language is one file and one line). Settings were reorganised for non-technical owners.
- **Small things** — the screen stays on while the app is open, a visible stop on the discs while a translation is spoken, a TalkBack-operable disc, and a text-to-speech voice picker that prefers the exact locale.

How far it has been verified:

- The unit suite, typecheck and lint pass (`npm test && npm run typecheck && npm run lint`).
- The Voxtral client was run against the live API with `scripts/voxtral-multiturn-spike.mjs`: session mode, language hints and the legacy flush all work on 3.1 and on the old model, with real French and Japanese speech.
- The app has been used on one Android phone, French ↔ Japanese. The most recent changes (notice routing, the interface languages, the reorganised settings, scroll anchoring, TalkBack) have only been through the unit suite so far.
- No latency or accuracy comparison between the two speech models has been made. `npm run bench:wer` exists for that and wants your own recordings.

<div align="center">
<table>
  <tr>
    <td align="center" width="50%"><img src="docs/demo.gif" width="270" alt="Push-to-talk demo: the Spanish half at the top rotated 180° asks 'Hola, ¿cómo te llamas?', the English half at the bottom shows the streaming translation 'Hi, what's your name?', and the reply flows back the other way." /></td>
    <td align="center" width="50%"><img src="docs/demo-handsfree.gif" width="270" alt="Hands-free demo: the welcome cards read 'Just speak.' — with no button presses, 'Hi, what's your name?' streams onto the Spanish half as 'Hola, ¿cómo te llamas?' and the reply flows back, voice activity detection taking the turns." /></td>
  </tr>
  <tr>
    <td align="center" width="50%"><sub><b>Push-to-talk</b> — hold, speak, release</sub></td>
    <td align="center" width="50%"><sub><b>Hands-free</b> — VAD takes the turns</sub></td>
  </tr>
</table>

<sub><a href="docs/demo-handsfree.mp4">🔊 Watch the hands-free demo with sound</a></sub>
</div>

Built on [Mistral](https://mistral.ai)'s realtime APIs — Voxtral for streaming speech-to-text, chat completions for streaming translation — with the OS's own text-to-speech voices. Bring your own Mistral API key; the app has no backend of its own. The key is free to create but not free to use — see *What it costs*.

## Features

- **Two-sided by construction** — every piece of UI on each half (status, notices, hints, history) renders in that half's reader's language. 32 languages.
- **Hands-free mode** — on-device voice activity detection (Silero VAD) takes turns automatically: talk, pause, hear the translation, reply. No buttons.
- **Streaming end to end** — transcription, translation and speech all stream; the first translated sentence is spoken while the rest is still arriving.
- **Long turns welcome** — live partial transcripts while you speak, adaptive timeouts, and graceful salvage if the connection hiccups mid-monologue.
- **Scrollable history** — each side can scroll back through the conversation in their own language, then jump back to live.
- **Interruptible** — tap the translation while it's being spoken to skip the readback.
- **Names spelled right** — proper nouns are what speech recognition gets wrong most. Parly keeps a glossary of the people in the conversation, repairs the transcript towards it phonetically, and hands it to the translator as well. On Voxtral 3.x the realtime socket can finally be told about them too (`context_bias`), so the recogniser gets the list before it guesses.
- **Private by design** — no backend, no telemetry, no accounts. The only server the app ever talks to is `api.mistral.ai`, under your own key.

## Languages

English, Spanish, French, German, Italian, Portuguese, Dutch, Russian, Ukrainian, Polish, Czech, Greek, Turkish, Arabic, Hebrew, Persian, Hindi, Bengali, Urdu, Chinese, Japanese, Korean, Vietnamese, Thai, Indonesian, Swedish, Norwegian, Danish, Finnish, Romanian, Hungarian and Swahili — any pair, in either direction.

Transcription quality is not flat across that list, and it is not possible to say exactly where it dips. Mistral describes the 3.x realtime models as covering "46 languages and dialects" and does not publish which ones. The list it does publish is for Voxtral 3 *file* transcription — 54 languages — and 29 of Parly's 32 are on it; **Hebrew, Urdu and Swahili are not**. Being on the file list is not a promise about the realtime model, so take it as a guide: those three are where to expect the least, and nothing here has been measured (see *Fork status*). The previous model, still selectable, was trained and evaluated on thirteen: English, Spanish, French, German, Italian, Portuguese, Dutch, Russian, Arabic, Hindi, Chinese, Japanese and Korean. Whatever the transcript does, the surface, the routing and the translation are built for all 32.

Spoken output uses the voices installed on the device; if the OS has no voice for a language, Parly shows the text and tells the listener rather than reading it with a wrong-language voice.

## Getting started

### Install the APK (Android 7+, arm64)

Download `app-release.apk` from the [latest release](https://github.com/PabloBR99/parly/releases) — that is the upstream build, without this fork's changes; to get them, build from source (see *Development*). On first launch the app walks you through creating a Mistral API key — three steps, no jargon.

### What it costs

The app is free. Mistral is not, and the onboarding used to say otherwise. A Mistral account in Free mode can create API keys, but in Mistral's words it includes "no API usage": "Model requests made with these keys, such as chat completions, fail with HTTP status `402` (code `2314`)" until you "enable pay-as-you-go with prepaid credits, or move to a plan that includes API usage: Pro, Max, or Team." So before the key does anything: [admin.mistral.ai](https://admin.mistral.ai/subscription) → Billing → pay-as-you-go, and add credit.

After that it is cheap. Voxtral realtime 3.1 is listed at $0.008 per minute of audio, plus a few tokens of chat per sentence for the translation — about a cent a minute of talking, charged by Mistral to your account, not by Parly.

### Build from source

```bash
npm install
npm start          # Metro bundler
npm run android    # in a second terminal, with a device/emulator attached
```

> **Android only for now.** The `ios/` directory is standard React Native scaffolding, but there is no functional iOS build — the audio pipeline has never been wired or tested on iOS. Contributions welcome.

## How it works

```
mic ──► Voxtral realtime (WebSocket) ──► Mistral chat (SSE) ──► OS text-to-speech
         streaming transcription          streaming translation     spoken per sentence
```

The recogniser is `voxtral-mini-transcribe-realtime-3-1`, and on 3.x the session is told what it is listening for. Push-to-talk pins it to the language of the disc that was pressed. Hands-free, where one socket hears both people, narrows detection to the pair — unless one of the two is a language Mistral does not document or does not accept as a candidate, in which case no language hint is sent and the model detects on its own, because pinning half a conversation to the wrong language is worse than no hint. Either way the names in the glossary go along as `context_bias`. If the server refuses the hints, the session is retried once without them.

Settings → *Speech recognition model* switches back to `voxtral-mini-transcribe-realtime-2602`, which takes none of that and is sent none of it. It is there because it is the generation the app was actually measured on, and whoever finds 3.1 misbehaving needs a way back that is not a reinstall. It is deprecated since 2026-10-31 and goes away with the model on 2027-04-30. The change takes effect on the next turn, or the next time hands-free is switched on.

Transcription is tuned for the word, not the millisecond: the recogniser gets 480 ms of right context before it commits (Mistral's own figure for where the realtime model matches their offline one), and the mid-utterance flush that shortens the wait is held until the transcript stops growing, so it can never cut through a word still being written. Settings → *Transcription* trades that back for ~160 ms if you want it.

A strict half-duplex state machine drives each turn: the microphone and the speaker are never live at the same time, so the phone can't transcribe its own voice. (Following a conversation is the exception: it speaks in an earphone or not at all, so it never stops listening.) In hands-free mode, on-device VAD detects when you stop talking (600 ms of silence) and dispatches the turn; while the phone speaks, the mic is gated and re-armed clean afterwards. Turn direction is decided from the transcript itself, not just the audio's language tag — which is what keeps same-language misdetections from echo-looping.

Translation is spoken sentence by sentence as it streams, and "sentence" is not one rule for every script. Japanese, Chinese and Korean pack more into fewer characters and often run long between full stops, so for those targets a sentence may be as short as eight characters, a `？` or `！` written in ASCII still counts, and a clause that has run past 25 characters is spoken at the next `、` instead of waiting for the `。`. The translator is also told what a Japanese listener expects to hear — です/ます by default, native script, names kept as given — and, when Japanese is the source, to recover the subject the speaker left out from context instead of inventing one. A translation that stalls is cut off (8 s to the first token, 8 s between tokens) instead of holding the turn open, and one that comes back empty or cut short says so instead of ending in silence.

The full picture — state machines, echo gating, latency decisions, the UI design language — is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Stack

| | |
|---|---|
| **App** | React Native 0.84 (bare) + TypeScript, Reanimated 4, Zustand 5 |
| **Speech-to-text** | Voxtral realtime over WebSocket (`voxtral-mini-transcribe-realtime-3-1`; `…-2602` still selectable) |
| **Translation** | Mistral chat completions, streaming SSE (`mistral-small-latest`) |
| **Text-to-speech** | `react-native-tts` — OS-native voices |
| **Voice activity detection** | Silero VAD v5 on-device via `onnxruntime-react-native` |
| **Key storage** | `react-native-keychain` (Android Keystore) |

## Development

```bash
npm test             # Jest
npm run lint         # ESLint, then Oxlint + anti-slop
npm run typecheck    # tsc --noEmit
```

CI runs typecheck, lint and tests on every pull request, and before every build. A push to `main` that touches the app then builds a release APK; it is published as a `dev-<sha>` prerelease only when it is signed with the release key (below).

### Signing releases

Without a release key, builds are signed with the debug key committed in this repository. Anyone can sign an "update" with that key, so CI keeps such an APK as a workflow artifact and never publishes it. To set up the real key, once:

```bash
keytool -genkeypair -v -keystore parly-release.keystore -alias parly \
  -keyalg RSA -keysize 4096 -validity 10000
gh secret set PARLY_KEYSTORE_BASE64 --body "$(base64 -w0 parly-release.keystore)"
gh secret set PARLY_KEYSTORE_PASSWORD
gh secret set PARLY_KEY_ALIAS --body parly
gh secret set PARLY_KEY_PASSWORD
```

Keep the keystore and its password somewhere safe, outside the repository: an app signed with it can never be updated without it. For a local signed build, put `PARLY_KEYSTORE_FILE` (absolute path), `PARLY_KEYSTORE_PASSWORD`, `PARLY_KEY_ALIAS` and `PARLY_KEY_PASSWORD` in `~/.gradle/gradle.properties`. Phones that have a debug-signed build must uninstall it before installing one signed with the new key.

### anti-slop

Lint runs [anti-slop](https://github.com/dmmulroy/anti-slop) — opinionated Oxlint rules that reject low-evidence typing — with thirteen of its fifteen rules at `error`. The plugin is vendored at `tools/oxlint/anti-slop/`, as it is meant to be; `.oxlintrc.json` is where it is configured.

What it enforces, in short: values crossing an I/O boundary get decoded there, once, into a named type — not carried around as `unknown` and re-inspected with `typeof` wherever they happen to be used. Two modules exist for that:

- **`src/app/json.ts`** — `JsonValue`, `JsonObject`, and the guards over them.
- **`src/app/errors.ts`** — `toError` / `errorMessage` / `isAbortError`, for the one thing a `catch` block never knows the type of.

Two rules are off, `no-runtime-typeof` and `no-known-value-widening`, with the reasoning next to them in `.oxlintrc.json`. A third, `no-module-mocking`, is off only for the four files that mock native modules — there is no JS implementation of Reanimated, the keychain, the TTS engine or the ONNX runtime to inject under Jest. It stays on everywhere else, so mocking one of *our* modules is still an error: services take their dependencies as parameters instead (the WebSocket factory, the streaming fetcher, the ONNX session factory, `App`'s reachability probe).

## Troubleshooting

- **TTS speaks with the wrong accent, or stutters before each sentence** — Parly picks, among the installed voices for a language, the one in the expected locale (`ja` → ja-JP, `pt` → pt-BR, `es` → es-ES), then one that works offline, then the highest quality. If the only voice for a language is another region's or a network one, that is the one you get; install the right one in the same place as below.
- **TTS doesn't speak a language** — the OS has no voice installed for it. Android: *Settings → Accessibility → Text-to-speech → Install voice data*. The app shows the text and tells the listener, rather than reading it with a wrong-language voice.
- **KEY HAS NO API ACCESS** (or a key that verified once and now "stopped working") — the key is fine; the Mistral account behind it cannot pay for the request. Most often that is Free mode, which includes no API usage at all; it can also be credits or a spending limit running out. All of them are HTTP 402 from Mistral. Fix it at [admin.mistral.ai](https://admin.mistral.ai/subscription) — enable pay-as-you-go with some credit, or pick a plan that includes API usage — then verify again. Regenerating the key changes nothing. (Verification finds this by asking the key for one token of chat, which on a paying account costs a few millionths of a dollar.)
- **Key won't verify** — regenerate it at [console.mistral.ai/api-keys](https://console.mistral.ai/api-keys) and paste the whole thing. If you're offline, verification retries automatically once you're back. *NOT A KEY — CHECK THE PASTE* means the clipboard held something else entirely (it happens); *KEY REJECTED* means the key reached Mistral and was turned down.
- **Logs** — Settings → *Diagnostics* → *View logs*. Raw pipeline errors land there; the conversation surface only ever shows plain-language notices.

## Privacy

Parly has no backend. Microphone audio streams directly from your device to Mistral's servers for transcription, and the transcribed text goes to Mistral's chat API for translation — all under **your** API key, governed by [Mistral's terms and privacy policy](https://mistral.ai/terms/). Finished turns are saved as text in the app's private storage, on the device only (Android backup is off), until you delete them; Settings → History turns this off. Asking for a summary sends that conversation's text to Mistral once more. What the microphone hears is never written to storage. The diagnostics log is kept on the device, and records timings, languages and lengths, not what was said. Your API key is kept in the platform secure store and leaves the device only to authenticate against Mistral's API.

## License

[MIT](LICENSE) © 2026 Pablo Bruno Romero. The fork's changes are released under the same licence.
