# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Parly is a two-person, one-phone conversation translator: bare React Native 0.84 + TypeScript. This repo is a fork of PabloBR99/parly. **Android only**: `ios/` is scaffolding whose audio pipeline has never been wired or tested.

## Commands

```bash
npm ci
npm test                                    # Jest, all suites
npx jest src/services/stt                   # one directory or file
npx jest src/services/pipeline/__tests__/ConversationOrchestrator.test.ts -t "name"   # one test
npm run typecheck                           # tsc --noEmit
npm run lint                                # ESLint, then Oxlint + anti-slop
npm run lint:anti-slop                      # Oxlint only

npm start                                   # Metro
npm run android                             # needs a device/emulator, JDK 17 and the Android SDK
```

- `ConversationOrchestrator.test.ts` takes most of the suite's time (~40 s); target other files while iterating.
- Lint passes with about 90 existing warnings and 0 errors. Only errors fail it.
- Debug builds embed the JS bundle too (`debuggableVariants = []` in `android/app/build.gradle`), so they can run without Metro.
- CI (`.github/workflows/build-apk.yml`) runs typecheck, lint and tests on pull requests and before each build. A push to `main` touching the app builds an arm64 release APK, and publishes it as a `dev-<sha>` prerelease only if the release-signing secrets are set (see *Signing releases* in the README).
- `patches/` is applied by `patch-package` on install. The `react-native-audio-record` patch stops the library from writing every capture to a WAV file; keep it when upgrading.
- `scripts/voxtral-multiturn-spike.mjs` (protocol smoke test, run it before trusting a new STT model) and `npm run bench:wer` (accuracy/latency on your own recordings) call the live, billed Mistral API and need `MISTRAL_API_KEY`.

## Architecture

`docs/ARCHITECTURE.md` is the detailed reference, including the measurements behind most timing constants; read the relevant section before changing turn-taking, latency or audio behaviour. `PLAN.md` (Spanish) is largely a historical log.

```
mic → SpeechAgc → VoxtralRealtimeClient (WebSocket) → nameRepair → MistralTranslator (SSE) → TTS, per sentence
        └ the VAD and level meter branch off before the AGC, on raw samples
```

- **`src/services/pipeline/`** owns turn-taking. `ConversationOrchestrator.ts` is the public face and runs push-to-talk (a new WebSocket per turn); `HandsFree.ts` runs hands-free (one session socket, Silero VAD endpointing). What both share is in `TurnContext.ts`, the collaborators' interfaces are in `contracts.ts`, and `orchestrator.ts` wires the real singletons.
- **Strictly half-duplex.** The mic is never fed to the transcriber or the VAD while the phone speaks. That gate is the only echo defence, as there is no hardware echo cancellation.
- **`src/services/follow/`** is the exception to half-duplex: it follows other people's conversation without turn-taking, and may only ever speak in an earphone (`EarphoneVoice`), because its microphone stays open.
- **Hands-free state lives on the `Utterance` object.** Async work closes over its utterance and checks that it is still the current one, instead of using sequence numbers or reset lists. Keep new per-utterance state there. The decisions are each made in one place: `evaluateEndpoint` (finished?), `takeTurn` (what was said?), `routeUtterance` (which direction?).
- **Direction comes from the transcript text** (`textLangId.ts`), with the audio language tag as fallback.
- **State** is in Zustand stores (`src/store`). The orchestrator writes turns and notices to `conversationStore` and the screens render from it. Mic level goes over `audioLevelBus` instead, to avoid ~31 store updates a second. Settings persist to disk through a versioned decoder in `settingsStore`; the API key is kept in the keychain, not in that file.
- **TTS** goes through `RoutedTTSService`, a pass-through to `NativeTTSService` unless earphone translation is on and an earphone is connected. Then it uses the Kotlin module `RoutedSpeechModule`/`RoutedSpeechPlayer` in `android/app/src/main/java/com/parly/`.
- **React Native's `fetch` cannot stream**, so the translator picks its transport (XHR on device) before sending anything. Falling back after a fetch would send, and bill, each translation twice.
- **The API key must pass `isSendableKey` before going into any header**: non-ASCII characters crash Android's network stack below any `catch`.

### Two separate i18n systems

- `src/i18n/strings.ts`: everything on the conversation surface, in 32 languages. Each half renders in *its reader's* language, never the app language.
- `src/i18n/ui/`: onboarding, settings, pickers and logs, in the app language (en, fr, ja, es, de). `en.ts` is the source of truth and the others are typed against it. To add a language, add one file and one line in `registry.ts`.

Never log what was said, or names: the diagnostics log is kept on disk and users share it. Log lengths, counts and languages.

Services never carry display text: they log the raw error and post a `NoticeKey`. `notices.ts` decides which half sees it. `person_a` is the phone's owner (bottom half), `person_b` the guest (rotated top half); problems only the owner can fix go to the owner's half.

### Conversation UI

- In `SpeakerHalf.tsx` only the feed may shrink. The disc and edge row are never sized by content (`halfLayout.ts` plans the space).
- No element may show the edge of its own box: no tinted rectangles, hard-edged scrims or clipped glows. Fade text with a mask (`FadeEdges`), not a dark overlay.

## Conventions

- **anti-slop** (vendored in `tools/oxlint/anti-slop/`, configured in `.oxlintrc.json`): decode I/O data once, at the boundary, into a named type using `src/app/json.ts`. Handle caught values with `src/app/errors.ts`. Every type assertion needs a `// SAFETY:` comment.
- **Don't mock our own modules in tests**; lint rejects it. Pass dependencies as parameters, as the services do. Only native modules are mocked, globally in `jest.setup.js` and in the few suites listed in `.oxlintrc.json`. To swap globals such as `fetch`, use `src/testing/globals.ts`.
- Screen logic is kept in pure modules beside the components (`halfLayout.ts`, `threadScroll.ts`, `keyStatus.ts`…) so it can be tested without rendering.
