# Parly — Real-Time Conversation Translator

App de traducción de conversaciones bidireccional. El teléfono se coloca tumbado entre dos personas; cada mitad de la pantalla está rotada 180° para que ambos lean al derecho. Half-duplex push-to-talk con STT streaming, traducción streaming y TTS OS-nativo — cada etapa empieza antes de que la anterior termine.

Bring-your-own Mistral API key. La app guía a usuarios no técnicos a obtenerla en tres pasos en español plano la primera vez que abren Parly. La key es gratis de crear pero no de usar: el Free mode de Mistral no incluye uso de API (HTTP 402, código 2314) hasta activar pay-as-you-go con crédito prepago o un plan Pro/Max/Team — ver Fase 8.

> **Estado del fork:** este fork migra el STT a Voxtral 3.1. El cliente se ha ejecutado contra la API real (sesión, pistas de idioma y flush legacy funcionan en 3.1) y la app se ha usado en un teléfono Android (francés ↔ japonés); los cambios más recientes solo han pasado los tests unitarios — ver Fase 8.

---

## Stack

| Capa | Tecnología |
|------|-----------|
| UI | React Native 0.84 (bare) + TypeScript, reanimated 4.3, safe-area-context |
| Estado | Zustand 5 (inmutable) |
| STT | Voxtral realtime via WebSocket — `wss://api.mistral.ai/v1/audio/transcriptions/realtime` (model `voxtral-mini-transcribe-realtime-3-1`, $0.008/min; `voxtral-mini-transcribe-realtime-2602` sigue seleccionable — deprecado 2026-10-31, se retira 2027-04-30) |
| Traducción | Mistral chat completions, streaming SSE — `mistral-small-latest` |
| TTS | `react-native-tts` (voces OS-nativas; la voz se elige por locale → offline → calidad, ver Fase 8) |
| Captura audio | `react-native-audio-record` — PCM 16 kHz mono, base64 |
| Secret storage | `react-native-keychain` — la API key solo viaja en `Authorization: Bearer …` a `api.mistral.ai` |
| Tests | Jest 29, 63 verdes (orchestrator / Voxtral client / translator / network monitor) |

Sin modelos ML on-device. Sin assets de audio bundled. La única egress es `api.mistral.ai`.

**Conectividad:** requerida durante conversaciones. El estado de red es visible en la chip-pill (`en línea` / `conectando` / `sin conexión`); los errores por turno se muestran en el panel del oyente.

---

## Arquitectura del pipeline

```
PTT pulsado ──► AudioCaptureService (PCM 16 kHz mono, base64)
                      │
                      ▼
                VoxtralRealtimeClient (WebSocket)
                      │  transcription.text.delta  → partial en vivo
                      │  transcription.done        → final
                      ▼
                MistralTranslator (POST /v1/chat/completions, SSE)
                      │  sentence-boundary chunking (regex, ≥ 15 chars)
                      │  emit por frase
                      ▼
                NativeTTSService.speakChunk()  ── cola en motor nativo
                      │  Promise.all de todos los chunks
                      │  + 250 ms tail silence (flush sink Android)
                      ▼
                  turno done — lock half-duplex liberado
```

State machine del orquestador:

```
idle ─► recording ─► transcribing ─► translating ─► speaking ─► idle
                                                       │
                                                       └── error ─► idle
```

Cada transición es guardada; el lock release es un único punto auditable. Por qué tan estricto:

> En una demo diplomática el peor fallo no es un turno lento — es un turno *confuso* (mic todavía caliente durante TTS, dos turnos interleaved, lock leak que impide la siguiente pulsación).

La WS se abre fresca por turno. WSs idle sufren timeouts opacos del servidor (30–90 s observados) y drops de cambio de red en mobile. El coste de una conexión nueva es ~50–150 ms (TLS session reuse mantiene la ruta cálida).

---

## UI — Vertical PTT Layout (Redesign v5, commit a43525e)

**Concepto:** el teléfono está tumbado sobre la mesa entre dos personas. Cada persona tiene su botón PTT en su EXTREMO FÍSICO del dispositivo — partner arriba (rotado), user abajo — así el pulgar cae naturalmente. El texto traducido se inclina hacia el centro, donde ocurre la conversación real. **No hay divisor hairline** — el silencio entre las dos líneas fuente ES el seam.

**Layout de `SpeakerHalf` (top-down, orden de lectura):**
1. Source line — texto capturado MIENTRAS habla, o fuente del partner post-turn (pequeño, near center)
2. Big translated text — `displayHero` (34 pt, weight 300, -0.6 tracking) — QUÉ LEE ESTA PERSONA
3. Identity chip — language endonym + state morph + microcopy (ESCUCHANDO / PENSANDO / HABLANDO)
4. PTT button — object metaphor con bloom acuarela
5. Edge chrome — online/offline pill (partner) o `ajustes` link (user)

**PTTButton object metaphor:**
- Disc 96 pt con bloom acuarela asimétrica (no halos concéntricos)
- Idle: bloom respira sutilmente (±1 px, opacidad 0.92–1.00), tempos 7.4 / 8.0 / 8.6 s para ritmo meditativo
- Activo: outer ring respira cada 1.6 s; waveform 30 pt alto, 5 barras; bloom se acopla al RMS del audio
- Label: clean horizontal mic-affordance tick (14 × 1.5 pt) — SIN texto de idioma en el disco
- Acentos: platinum amber `#F2B473` ("you") / ice blue `#86BFFF` ("them")
- Bloom de acento: tinta de tres gradientes radiales con falloff largo (5 stops) que simula blur CSS en RN. Cálido (apricot/peach/terracotta) vs. frío (periwinkle/seafoam/iris).

**Theme tokens:**
- `color.accentAGlow`, `color.accentBGlow`, `color.accentAWhisper`, `color.accentBWhisper` — obsoleto, reemplazado por bloom
- `color.fgWhisper` (0.07 opacity) — tier de foreground para microcopy
- `font.displayHero` (34 pt, weight 300, -0.6 tracking) — main translated text
- `motion.glacial` (800 ms) — slow breath animation

---

## Estructura del proyecto

```
parly/
├── src/
│   ├── app/
│   │   ├── languages.ts             # Metadata: endonym, emoji, scripts
│   │   └── types.ts                 # PersonId, Language, etc.
│   ├── store/
│   │   ├── conversationStore.ts     # Turns, activeTurnId, transitions
│   │   ├── settingsStore.ts         # PersonA/B language, API key, model
│   │   └── networkStore.ts          # 'unknown' | 'online' | 'offline'
│   ├── services/
│   │   ├── pipeline/
│   │   │   ├── ConversationOrchestrator.ts
│   │   │   └── orchestrator.ts      # Singleton DI wiring
│   │   ├── stt/
│   │   │   └── VoxtralRealtimeClient.ts
│   │   ├── translation/
│   │   │   └── MistralTranslator.ts
│   │   ├── tts/
│   │   │   └── NativeTTSService.ts
│   │   ├── audio/
│   │   │   └── AudioCaptureService.ts
│   │   ├── auth/
│   │   │   └── validateApiKey.ts
│   │   ├── network/
│   │   │   ├── NetworkMonitor.ts
│   │   │   ├── monitor.ts
│   │   │   └── mistralProbe.ts
│   │   ├── storage/
│   │   │   └── secureStorage.ts     # react-native-keychain wrapper
│   │   └── log/
│   │       └── logStore.ts          # Ring buffer para LogsScreen
│   ├── ui/
│   │   ├── primitives/
│   │   │   ├── PTTButton.tsx
│   │   │   ├── LanguagePickerSheet.tsx
│   │   │   ├── LanguageCard.tsx
│   │   │   ├── SwapButton.tsx
│   │   │   ├── Surface.tsx
│   │   │   ├── Button.tsx
│   │   │   └── Text.tsx
│   │   ├── animations/
│   │   │   ├── Waveform.tsx
│   │   │   └── StateMorph.tsx
│   │   ├── theme.ts                 # Diplomatic design tokens
│   │   ├── haptics.ts               # tap/pulse/tick/done/error
│   │   └── index.ts
│   ├── screens/
│   │   ├── ConversationScreen.tsx
│   │   ├── LanguagePairScreen.tsx
│   │   ├── SettingsScreen.tsx       # Onboarding Mom-tier + estado de conexión
│   │   └── LogsScreen.tsx
│   └── navigation/
│       └── types.ts
├── android/                         # Bare RN Android
├── ios/                             # Bare RN iOS
├── __tests__/                       # Test integración App-level
└── App.tsx
```

---

## Fases

### Fases 0–4 — Camino on-device (DESCARTADO por el pivot a v4)

> **Contexto del pivot:** las fases 0–4 reflejan una primera arquitectura *all-on-device* (whisper.rn STT + iOS Translation framework / Android ML Kit + ZipVoice voice-cloning via sherpa-onnx). Se descartó al pivotar a un pipeline cloud (Voxtral STT + Mistral translation + TTS OS-nativo) porque la calidad multilingüe en cloud supera lo que cabe localmente, el footprint baja de ~800 MB a esencialmente cero, y el streaming end-to-end compensa la latencia de red. El log original se conserva aquí como registro del pivot, no como código actual.

<details>
<summary>Log histórico de Fases 0–4 (referencias y decisiones que YA NO aplican)</summary>

#### Fase 0 — Spike (validar antes de construir)
- Voxtral Q4 GGUF via llama.rn — **DESCARTADO** (2026-04-03): llama.rn sin API TTS output, codec VQ-FSQ sin implementar
- TTS alternativo evaluado: **ZipVoice distill-int8** via `react-native-sherpa-onnx` — VIABLE en el momento, finalmente descartado en el pivot v4
- Whisper small transcribe en <3s — pendiente cuando se pivotó
- ZipVoice + Whisper en memoria simultáneamente (~800 MB pico estimado) — preocupación que el pivot v4 elimina
- Voice cloning usando audio PTT como referencia (resample 16→24 kHz, trim 5 s) — abandonado en favor de TTS OS-nativo
- Fallback TTS: AVSpeechSynthesizer / Android TTS — pasó a ser el TTS principal en v4

#### Fase 1 — Shell + PTT + STT
- React Native project inicializado ✓
- Split-screen con rotación 180° — completado en v5 redesign con concepto distinto (vertical PTT axis)
- Grabación PTT → Whisper STT — sustituido por Voxtral WS streaming en v4

#### Fase 2 — Traducción
- iOS Translation bridge (Swift) — `TranslationBridge.swift` — sustituido por Mistral SSE en v4
- Android ML Kit bridge (Kotlin) — `TranslationModule.kt` — sustituido por Mistral SSE en v4
- PipelineOrchestrator inicial — refactorizado a `ConversationOrchestrator` con state machine estricta en v4

#### Fase 3 — TTS ZipVoice
- `react-native-sherpa-onnx@0.3.0` integrado, modelo `sherpa-onnx-zipvoice-distill-int8` (~104 MB) descargable
- `ZipVoiceService.ts` con `createTTS` / `TtsEngine` y `audioUtils.readWavAsVoiceRef`
- Probado en Android — funcionaba pero el pivot v4 abandonó voice-cloning para evitar el footprint de 104 MB y simplificar el pipeline

#### Fase 4 — VAD + Polish
- VAD energy-based con `VADService` + `VADController` + `WavWriter`
- StatusIndicator con dot pulsante — superseded por `StateMorph` en v5
- SettingsScreen inicial con `autoPlay` toggle, `ttsNumSteps` (5/10/15/20), borrar conversación — los toggles específicos de ZipVoice se eliminaron en el pivot v4

</details>

### Fase v4 — Pivot a cloud (Voxtral + Mistral + native TTS) ✅

- [x] **ConversationOrchestrator** — state machine half-duplex con guards estrictos por estado y lock auditable. Tests: `ConversationOrchestrator.test.ts`.
- [x] **VoxtralRealtimeClient** — WebSocket + frame protocol (`session.created`, `transcription.text.delta`, `transcription.done`, `error`). Tests: `VoxtralRealtimeClient.test.ts`.
- [x] **MistralTranslator** — `POST /v1/chat/completions` SSE con sentence-boundary chunking (regex multi-script, mín. 15 chars) para que TTS empiece antes de que termine la traducción. Tests: `MistralTranslator.test.ts`.
- [x] **NativeTTSService** — wrapper de `react-native-tts` con tracking per-utterance (match `utteranceId` en `tts-finish` / `tts-cancel` / `tts-error`) y queue cap de 15 s.
- [x] Singleton wiring en `orchestrator.ts`; `configure()` actualiza API key + modelo entre turnos sin recrear el orquestador.
- [x] `validateMistralApiKey` via `GET /v1/models` con clasificación `ok` / `invalid` / `network` / `httpStatus`. (Fase 8 añade `noApiAccess`.)
- [x] `react-native-keychain` + `secureStorage.ts` para persistir la API key fuera del estado de Zustand.
- [x] `NetworkMonitor` + `mistralProbe` con chip-pill `en línea` / `conectando` / `sin conexión`.
- [x] Voxtral language hint, key validator inline, key prefix sanitization (commits `95d0eb0`, `e9b5b51`, `e907da0`).

**Shipped after v5 — Picker overhaul, bloom redesign, settings polish:**
- [x] **LanguagePickerSheet: Native Modal → Reanimated overlay** (commits `3ef41cd`, `c11602e`). La Android Dialog nativa causaba un visual jump hacia arriba en cada touch dentro del Modal. Reemplazo: overlay in-screen siempre montado, animado por Reanimated `translateY`. Dual-side support: `side='top'` (docks a screen-top con contenido rotado 180°) vs. `side='bottom'` (convencional). ConversationScreen ahora renderiza DOS pickers (uno por slot); cada uno lleva su propio `excludeCode` constante, evitando la necesidad de recomputo de exclusión en el padre. El frozen-exclude se snapshotea via ref **en render** (no en useEffect) para evitar el flicker de dos frames que el sheet bottom-anchored convertía en salto.
- [x] **Bloom: gradiente más ancho y suave** (commit `f7dfd68`). El mockup HTML usa `filter: blur(30px)` + `mix-blend-mode: screen` que RN no soporta. Sin ellos, nuestro bloom de 280 px con falloff tight quedaba como un anillo pequeño y mate. Tres cambios: BLOOM_SIZE 280 → 480, stops `0/.18/.42/.72/1` → `0/.22/.50/.80/1` con factores de alpha `1/.66/.32/.11/0` → `1/.78/.50/.22/0`, y peak alphas (warm 0.42/0.38/0.34 → 0.55/0.50/0.45; cool 0.48/0.44/0.40 → 0.62/0.56/0.50). Stain offsets escalados ~1.7× para mantener la silueta asimétrica.
- [x] **PTTButton: disc sin texto, tintado por acento** (commits `65a17ce`, `3ef41cd`). El código de idioma (es/en) dentro del disco fuera. `accessibilityLabel` persiste. El disco ocioso ahora tintado con el acento: `bg = ${accent}1A` (10% idle) / `${accent}26` (15% active); `border = ${accent}66` (~40% idle) / `accentRing` (active) — sin label se quedaba casi invisible.
- [x] **SettingsScreen: scroll-to-input al abrir teclado** (commit `65a17ce`). Reemplazado el frágil `scrollToEnd-on-focus` con un `Keyboard.didShow` listener que mide la posición del input, calcula el overlap con el teclado, y hace `scrollTo` ~48 px por encima del borde del teclado para un long-press → Paste cómodo. `paddingBottom` subido a `insets.bottom + space.xxl + 280`. Fuera el `KeyboardAvoidingView` (en Android `adjustResize` + listener combination hace el trabajo). Toque ligero de Dusk en el header (DuskBackdrop, eyebrow con dots peach/periwinkle, `serifHero` "Welcome." / "Settings.").
- [x] **LanguagePairScreen: copy + tipografía** (commit `79f9a83`). Headline cambiado de "Two suns meeting at the edge of the day." a "A live translator for two voices." LanguageCard endonym de `displayHuge` (48 px) a `displayLarge` (36 px) — drop sutil para que la card respire.

### Fase 5 — UI Redesign ✅ (Commit a43525e)
- [x] **Vertical PTT axis:** Botón PTT en cada EXTREMO FÍSICO del teléfono (partner arriba, user abajo)
  - [x] Sin divisor central de hairline — el silencio entre dos líneas fuente ES el divisor
  - [x] Layout de lectura en `SpeakerHalf`: fuente → texto grande → chip identidad → PTT → edge chrome
  - [x] Rotación 180° en mitad superior para que partner lea al derecho
- [x] **PTTButton object metaphor:** disc 96 pt con bloom acuarela asimétrica (no halos concéntricos)
  - [x] Bloom respira sutilmente en idle (±1 px, opacidad 0.92–1.00), tempos meditativas 7.4 / 8.0 / 8.6 s
  - [x] Activo: outer ring respira cada 1.6 s; waveform 30 pt alto, 5 barras; bloom se acopla al RMS
  - [x] Sustitución: label con language code → clean horizontal mic-affordance tick (14×1.5 pt), SIN texto en disco
- [x] **Tema — palette de acentos + nuevos tokens:**
  - [x] Desaturación ligera: amber #F4B26A → #F2B473 (platinum amber), azure #7AB8FF → #86BFFF (ice blue)
  - [x] Nuevos tokens por acento: `accentAGlow`/`accentBGlow` (~0.10 opacity), `accentAWhisper`/`accentBWhisper` (~0.045)
  - [x] Nuevo `font.displayHero` (34 pt / weight 300 / -0.6 tracking) para big translated text
  - [x] Nuevos tokens: `color.fgWhisper` (0.07), `motion.glacial` (800 ms)
  - [x] Tighter `letterSpacing` en display sizes
- [x] **Polish auxiliar:**
  - [x] LanguagePairScreen: headline editorial "A live translator for two voices" + subhead, breathing room
  - [x] SettingsScreen: header reescrito con subhead; eyebrow tracking 2.4, section labels tracking 1.8; scroll-to-input en keyboard show
  - [x] LanguageCard: endonym tamaño bajado de displayHuge (48px) a displayLarge (36px)
  - [x] LanguagePickerSheet: reemplazado Native Modal por overlay animado con Reanimated (sin Dialog jump en Android)
  - [x] SwapButton: floating glyph, drop flanking hairlines

### Fase 6 — Polish final ✅ (Commit a34e6e7)

**Objetivo:** los detalles que separan a una app correcta de una memorable. Apoyado todo en infraestructura existente — cero dependencias nativas nuevas.

- [x] **Coreografía háptica completa** — el módulo `haptics` ya tenía pulse/tick/done/error definidos pero solo `tap` estaba cableado. Wired a las transiciones del state machine del orquestador:
  - [x] `pulse` en transiciones de pipeline (recording→transcribing, transcribing→translating)
  - [x] `tick` al primer token hablado (translating→speaking)
  - [x] `done` al cerrar el turno (terminal hook por-speaker via `useTerminalHaptic`)
  - [x] `error` en fallo
  - [x] `tick` al elegir un idioma en el LanguagePickerSheet
- [x] **Tap-to-replay** — el texto grande (y un sutil "↺ REPETIR" en la chip-row) re-pronuncia la última traducción del partner via `nativeTTSService.speakChunk`. Gated en idle (`activeTurn === null`) para que el audio nunca colisione con TTS del orquestador en vuelo. `nativeTTSService.stop()` defensivo antes de re-speak.
- [x] **Microcopy junto a StateMorph** — ESCUCHANDO / PENSANDO / HABLANDO / ERROR. Caption mono uppercase tracking 1.6. El glifo solo era ambiguo; dos palabras hacen el sistema audible.
- [x] **Reveal con `translateY`** — incoming text fade-opacity AND drift-up 6 px en la primera aparición. Driven por una transición booleana (`hasIncomingText`) en lugar de la longitud del texto, para que cada chunk de streaming no re-dispare la entrada y haga jiggle.
- [x] **Hint de primer uso** — "mantén pulsado para hablar" bajo cada disco hasta que cualquier lado complete su primer turno. Press-and-hold no es universal, especialmente para usuarios mayores que esperan tap. `firstRun = !noKey && turns.length === 0`. Desaparece para siempre tras el primer turno.
- [x] **Onboarding de la API key — Mom-tier** — la barra subió: "mi madre debe saber usar esta app".
  - [x] Primer uso: header "Bienvenido" + 3 pasos guiados en español plano. Step 1 abre `console.mistral.ai/api-keys` via `Linking.openURL`. Step 2 explica "Create new key" sin jerga. Step 3 input + botón primario "Verificar clave" + camino de éxito "Empezar a hablar →" que llama `navigation.goBack()`.
  - [x] Returning user: tarjeta compacta "Conectado a Mistral", botones COMPROBAR / CAMBIAR CLAVE.
  - [x] Banner de la conversación suavizado: "Conecta Parly con su cerebro. Te guiamos paso a paso."
  - [x] Toda la jerga eliminada: ni "API key", ni "Authorization", ni "sk-", ni "llavero".
  - [x] Secciones técnicas (limpiar historial, ver logs) ocultas en primer uso para mantener el foco del welcome.
- [x] **Picker bug fix** (sitting uncommitted): `frozenExclude` snapshot — previene que el sheet anclado al `bottom: 0` crezca de alto a mitad de la animación de cierre cuando el padre flippa `excludeCode` a undefined. La snapshot solo se actualiza mientras `visible === true`.

### Fase 7 — *Dusk* (rediseño visual) — 🚧 PLANIFICADA

![Parly — Dusk concept mockup: phone laid flat with a cool periwinkle/seafoam/iris bloom on the partner half (top, rotated) and a warm apricot/peach/terracotta bloom on the user half (bottom). A subtle horizontal seam at the centre marks where their lights meet. Translation text in pure white, language codes in serif italic.](./mockups/dusk-concept.png)

> **Fuente de verdad visual:** [`mockups/dusk-concept.html`](./mockups/dusk-concept.html) · captura arriba ([`mockups/dusk-concept.png`](./mockups/dusk-concept.png)). Aprobado por el usuario tras revisión:
> *"Wow. Es espectacular. Quiero que se vea exactamente así."*
>
> La implementación debe coincidir con ese mockup pixel-cercano. Si en algún momento un compromiso técnico fuerza divergencia, se actualiza el mockup primero y luego el código — el HTML manda.

**El cambio de metáfora.** La narrativa anterior — *Diplomatic*, dos partes que negocian — presuponía desconfianza. Lo que Parly habilita es lo opuesto: dos extraños deciden hablarse igualmente. La nueva metáfora: el teléfono es la mesa, **cada hablante es un sol al borde**. Sus luces se vierten desde sus respectivos extremos hacia el centro, donde no chocan — se sangran una en otra como la luz del atardecer encontrándose con la del anochecer.

**Tokens de color (canónicos):**

| Token | Valor | Uso |
|------|-------|-----|
| `bg.coolEdge` | `#0A0E14` | Fondo, borde frío del teléfono |
| `bg.warmEdge` | `#0E0B12` | Fondo, borde cálido del teléfono |
| `bg.seam` | mezcla `#0B0C13` ↔ `#0D0B11` (50%) | Costura central, generada por gradiente |
| `bloom.warm.apricot` | `#FFB37A` | Bloom cálido — capa superior |
| `bloom.warm.peach` | `#FF8E76` | Bloom cálido — capa media |
| `bloom.warm.terracotta` | `#E26F5C` | Bloom cálido — capa profunda |
| `bloom.cool.periwinkle` | `#A8B2FF` | Bloom frío — capa superior |
| `bloom.cool.seafoam` | `#7FD8C9` | Bloom frío — capa media |
| `bloom.cool.iris` | `#9C8AE6` | Bloom frío — capa profunda |
| `fg.text` | `#FFFFFF` | Texto traducido — *blanco puro, intocable* |
| `fg.serif` | `rgba(255,255,255,0.42)` | Códigos `es`/`en` y source-line en serif itálica |
| `seam.line` | `rgba(255,255,255,0.18)` (centro) | Hairline de la costura, fade hacia los lados |

**Tipografía:**
- El texto traducido se queda en sans, weight 300, 32 pt / line-height 40 — sin tocar.
- Los códigos de idioma (`es`, `en`) pasan de **mono industrial → serif itálica humanista** (Georgia o equivalente), tamaño 13 pt. Suaviza el filo técnico.
- Los labels (`source-line`, `microcopy`, edge chrome) en la misma serif itálica, tracking 1.4–1.5.
- El version tag: `PARLY — DUSK` en serif itálica, 10.5 pt, tracking 1.8.

**Tres momentos firma:**

1. **La costura del atardecer** — banda horizontal de 80 pt al centro, blur 8 pt, gradiente vertical de periwinkle (frío) a apricot (cálido) en torno a la línea media. La línea misma (1 pt) hace shimmer de 8 s ease-in-out alternate. Se desplaza sutilmente hacia el lado contrario al hablante activo (push by amplitude). Es el registro visual del turn-taking — *el divisor deja de ser ausencia, pasa a ser encuentro*.

2. **El bloom asimétrico** — sustituye los tres halos concéntricos translúcidos del PTTButton actual. Cada disco emite una mancha de color de 320 pt (blur 30 pt, mix-blend-mode: screen) compuesta de tres `radial-gradient` con stops desplazados (32%/38%, 68%/62%, 50%/80%). Respira con `breathe-warm` / `breathe-cool` — escala 0.92 ↔ 1.06, traslación ±4 px, rotación ±6–8°, opacidad 0.70 ↔ 0.95, periodo 5.4–6.0 s. **En activo, el bloom se acopla al RMS del PCM** que ya pasa por `feedAudio`: amplitud → escala extra (×1.0–1.15), saturación extra (×1.0–1.3). Acuarela, no neón.

3. **El primer toque** — primerísima vez por sesión que se aprieta cualquiera de los dos discos: una línea fina del color del hablante sube desde su disco, atraviesa la costura central, llega al borde del partner. Duración 900 ms, easing `Easing.out(Easing.quad)`, fade 200 ms al final. Solo una vez por sesión (gated por flag boolean en `settingsStore` que se setea en `true` tras el primer turno completado y persiste con la API key — se resetea con `CHANGE KEY`).

**Detalles micro:**
- Vignette interna del teléfono (radial-gradient transparent → `rgba(0,0,0,0.55)`, `mix-blend-mode: multiply`) — mantiene foco en la costura, evita que los blooms sangren a los bordes.
- Los chips de identidad pasan de borde `color.hairline` a `rgba(255,255,255,0.09)` con bg `rgba(255,255,255,0.015)` — más translúcidos, dejan respirar al bloom de detrás.
- El disco mantiene su grain — borde `rgba(255,255,255,0.10)`, inset highlight `rgba(255,255,255,0.07)`, sombra exterior `0 8px 24px rgba(0,0,0,0.55)`. Cambia el halo, no el objeto.
- Network pill (`online`) pasa al borde inferior del *partner half* en serif itálica. El dot verde `#7FD8C9` (seafoam, parte del palette frío — coherencia) con glow `0 0 10px rgba(127,216,201,0.7)`.

**Lo que cambia simbólicamente:**

- `PARLY v4.2 — DIPLOMATIC` → **`PARLY — DUSK`**. La versión semántica deja de exhibirse — el nombre es la única firma. Two suns meeting at the edge of the day.
- El concepto "no divisor central" de v5 se mantiene en espíritu pero se **invierte**: ahora hay una costura visible, pero su naturaleza es de unión, no separación.

**Lo que NO es:**
- ❌ El borde iridiscente de Apple Intelligence — esa metáfora es teléfono-como-portal.
- ❌ El portal verde de Pi — eso es uno-a-uno con una IA.
- ❌ El split-screen de DeepL — esa es estética de herramienta funcional.
- ❌ Halos concéntricos láser — sustituidos por el bloom acuarela.

**Plan de implementación (en este orden):**

- [ ] **(1) La costura** — fondo del teléfono pasa de `#000` plano a gradiente vertical cool↔warm; añadir capa `Seam` con shimmer y push lateral por amplitud del hablante activo. (~120 LoC, `ConversationScreen.tsx` + nuevo `ui/animations/Seam.tsx`)
- [ ] **(2) Los blooms cálido/frío** — sustituir los tres halos del `PTTButton` por la nueva mancha asimétrica con tres `radial-gradient`. Acoplar amplitud al RMS del PCM cuando activo. Añadir tokens al `theme.ts`. (~100 LoC en `PTTButton.tsx`, ~30 LoC nuevos tokens)
- [ ] **(3) Tipografía serif itálica** — sustituir mono por Georgia (o cargar font asset si conviene) en códigos, source-line, microcopy, version tag. Mantener sans en texto traducido. (~varios pequeños edits en primitives)
- [ ] **(4) El primer toque** — animación one-shot. Flag en `settingsStore`. Reanimated `withTiming` + `withDelay`. (~80 LoC, nuevo `ui/animations/FirstTouchTrace.tsx`)
- [ ] **(5) Rebrand interno** — `PARLY v4.2 — DIPLOMATIC` → `PARLY — DUSK` en `SettingsScreen.tsx`.

**Selector de idiomas y ajustes** se quedan para una segunda pasada — primero queremos ver Dusk respirar.

**Estado actual:** mockup HTML listo y aprobado. Implementación pendiente del OK del usuario tras probar el último APK (run `25014005876`, commit `70f35e2`).

---

### Fase 8 — Fork: migración a Voxtral 3.1 — ✅ IMPLEMENTADA, VERIFICADA EN PARTE

Escrita a partir de la documentación de Mistral y de su SDK. Pasan los tests unitarios, typecheck y lint. Después, `scripts/voxtral-multiturn-spike.mjs` se ejecutó contra la API real (3.1 con y sin pistas, y 2602: todo PASS, con voz real en francés y japonés) y la app se usó en un teléfono. `[x]` aquí significa "implementado y con tests"; lo comprobado en real se indica expresamente.

**STT — `VoxtralRealtimeClient`**
- [x] Modelo por defecto del cliente `voxtral-mini-transcribe-realtime-3-1` (publicado 2026-12-21, Public Preview, $0.008/min). Fijado, no `-latest`: ese alias aún apunta a 3.0 y un alias que se mueve cambia las transcripciones sin release.
- [x] `voxtral-mini-transcribe-realtime-2602` se mantiene seleccionable (deprecado 2026-10-31, retirada 2027-04-30): es la única generación contra la que este cliente ha corrido de verdad.
- [x] Ajuste persistido `sttModel` (Settings → *Speech recognition model*: "Voxtral Realtime 3.1 · recommended" / "Voxtral Realtime 2602 · retires 2027-04-30"). Se aplica al siguiente turno PTT o a la siguiente sesión manos libres. Un fichero de ajustes anterior al campo adopta el valor por defecto sin perder el resto.
- [x] El orquestador pasa lo que sabe: PTT → el idioma del disco pulsado (fija la sesión); manos libres y su reconexión → el par; ambos → el glosario de nombres.
- [x] `session.update` en 3.x lleva pistas de idioma — `language` (uno) o `languages` (2–5 candidatos) — y `context_bias` con el glosario de nombres (máx. 100). En 2602 no se envía nada de eso (`extra_forbidden`).
- [x] Conservador a propósito: solo códigos de la lista publicada de Voxtral 3; si un idioma del par no está (o Mistral lo rechaza como candidato: `hi`, `ur`, `pa`, `mr`, `gu`), no se envía ninguna pista de idioma — fijar la sesión al otro transcribiría media conversación en el idioma equivocado.
- [x] Una pista rechazada no cuesta el turno: el audio espera a `session.updated` (máx. 1 s) y un `session.update` rechazado se reintenta una vez sin pistas. Un delay inválido (no múltiplo de 80 entre 80 y 1200, ni 2400) se sustituye por 480.
- [x] Eventos 3.x (`transcription.flush_done`, `turn.*`) reconocidos e ignorados.
- [x] **Verificado contra la API real:** el `input_audio.flush` legacy sigue devolviendo `transcription.done` en 3.x con el socket abierto (el modo manos libres depende de ello).

**Idiomas.** El párrafo de "trece idiomas" era de 2602. Para 3.x en tiempo real Mistral dice "46 languages and dialects" y **no publica la lista**. La lista publicada es la de transcripción de ficheros (54 idiomas): 29 de los 32 de Parly están; hebreo, urdu y suajili no. No se afirma más que eso.

**Traducción — `MistralTranslator`**
- [x] Chunking CJK: para destino `ja`/`zh`/`ko`, mínimo 8 caracteres (15 en el resto), `?`/`!` ASCII pegado a un carácter CJK cuenta como fin de frase, y corte suave en `、`/`，` a partir de 25 caracteres pendientes.
- [x] Addenda de prompt: destino japonés → です/ます por defecto, solo escritura nativa, puntuación japonesa, nombres del glosario tal cual y otros nombres extranjeros en katakana; origen japonés → resolver el sujeto omitido por contexto sin inventarlo; equivalentes para chino y coreano.
- [x] Plazos: 8 s al primer token, 8 s entre frames, 30 s al primer texto. Frames de error dentro del stream, `finish_reason` distinto de `stop` y respuestas vacías acaban en `onError` en vez de en silencio. Se descartan `thinking` y `<think>…</think>`.
- [x] `reasoning_effort`: `none` en Small, `low` en Large 4 (rechaza `none`); un 400 se reintenta una vez sin el campo.

**Key y facturación**
- [x] El onboarding ya no dice "es gratis". Docs de Mistral: *"Free mode includes a monthly allowance for trying Vibe and Studio, but no API usage … Model requests made with these keys, such as chat completions, fail with HTTP status `402` (code `2314`)"*.
- [x] `validateMistralApiKey`: tras `GET /v1/models` 200 pide un token de chat; un 402 devuelve el estado nuevo `noApiAccess` (línea *KEY HAS NO API ACCESS — ENABLE BILLING AT MISTRAL* + frase de ayuda allí donde se verifica una key — la sección CONNECTION, porque el onboarding se desmonta en cuanto hay key — y estado de key propio `noApiAccess`: la tarjeta deja de decir *Connected*, los discos siguen activos y la pantalla de conversación lo revalida en segundo plano). Solo un 402 falla la sonda; cualquier otra cosa deja la key como válida.
- [x] `classifyError` reconoce el 402 y los códigos 2300–2314 (`isBillingBlocked`) y lo manda a `keyInvalid` ("abre Ajustes"), nunca a "se cortó la conexión".
- [ ] Aviso propio en la superficie de conversación: requiere un `NoticeKey` nuevo en `conversationStore` y 32 traducciones.

**TTS**
- [x] `pickVoice`: ya no gana la primera voz instalada del idioma. Orden: locale esperado (`ja` → ja-JP, `pt` → pt-BR) → no requiere red → mayor calidad → id (desempate estable). Nunca cruza de idioma; el aviso de "sin voz" no cambia.

**Scripts**
- [x] `scripts/voxtral-multiturn-spike.mjs` — smoke test, **se ejecuta primero**: un socket, tres ciclos append → flush → done; `--model`, `--wav`, `--lang`, `--bias`, `--delay`; informa flush→done por enunciado y si las pistas se aceptaron; exit 0 solo si todo pasó con el socket abierto.
- [x] `scripts/voxtral-wer-bench.mjs` — `--model a,b` como eje de la matriz, `--lang` como pista 3.x, y latencia mediana/p90 por configuración: `first` (primer chunk → primer delta), `flush` (cada flush → su done), `end` (último chunk → done final).

**Verificación, en este orden** (con una key con uso de API activado):

```bash
export MISTRAL_API_KEY=…
node scripts/voxtral-multiturn-spike.mjs                                    # 1. smoke test en 3.1
node scripts/voxtral-multiturn-spike.mjs --wav ./bench-audio/NAME.wav --lang fr,ja --bias "Cycy,Gonzalo"
node scripts/voxtral-multiturn-spike.mjs --model voxtral-mini-transcribe-realtime-2602   # referencia
npm run bench:wer -- --dir ./bench-audio \
  --model voxtral-mini-transcribe-realtime-3-1,voxtral-mini-transcribe-realtime-2602 --lang ja   # 2. CER (ja/zh/th; WER en el resto, --unit lo fuerza) + latencia
npm test && npm run typecheck && npm run lint                               # 3.
npm run android                                                             # 4. conversación real; leer [voxtral] y [hf_turn] en los logs
```

- [x] Spike en 3.1 con audio sintético y con voz real (francés y japonés): PASS, también en 2602.
- [ ] Bench 3.1 vs 2602 con grabaciones propias (incluido japonés).
- [ ] Conversación en dispositivo, PTT y manos libres; repetir las medidas de latencia de `docs/ARCHITECTURE.md`, que son todas de 2602.
- [ ] Comprobar con una key en Free mode que el 402 se presenta como se ha supuesto (HTTP y WebSocket).

---

## Riesgos

| Riesgo | Severidad | Mitigación |
|--------|-----------|------------|
| Sin red durante conversación | Alto | `NetworkMonitor` + chip-pill, banners por turno; el orquestador falla cleanly y libera el lock |
| API key inválida o cuota agotada | Alto | `validateMistralApiKey` en settings; banner Mom-tier explica re-generar |
| Key sin acceso a la API (Free mode, HTTP 402) | Alto | La validación pide un token de chat y lo dice (`noApiAccess`); el onboarding ya no promete que es gratis |
| Voxtral 3.1 no se comporta como dicen los docs (flush legacy, pistas) | Alto | Verificado con el spike contra la API real; se mantiene el reintento sin pistas y 2602 sigue seleccionable hasta 2027-04-30 |
| Retirada de 2602 (2027-04-30) | Medio | 3.1 es el modelo por defecto del cliente; verificarlo antes de esa fecha |
| Feedback loop mic / altavoz | Alto | Half-duplex estricto: el orquestador no abre el mic durante `speaking`; tail-silence 250 ms tras `tts-finish` |
| Latencia variable (cloud) | Medio | Streaming end-to-end: primer audio ~beat tras release; prewarm TLS al iniciar la app + nudge en `onFirstToken` |
| Voz OS faltante en idioma destino | Medio | El texto siempre se muestra; el pipeline no se bloquea si TTS no encuentra voz |
| WS idle drop entre turnos | Bajo | WS fresca por turno (no se mantiene abierta); TLS session reuse mantiene handshake cálido |

---

## Decisiones de diseño

- **STT y traducción cloud, TTS on-device.** Voxtral cubre la lista de la app con calidad superior a un whisper-small bundleable (3.x en tiempo real: "46 languages and dialects" según Mistral, lista no publicada); la traducción de Mistral en streaming permite que TTS hable la primera frase mientras llega la segunda. TTS OS-nativo evita instalación de modelos.
- **Streaming end-to-end.** Voxtral WS streamea partials; Mistral SSE streamea tokens; TTS encola por frase. Primer audio ~50–150 ms tras release con TLS warm.
- **Strict half-duplex state machine.** Mic y altavoz nunca a la vez. Lock release en un único punto auditable. Hard sequential states hacen que cada code path termine demostrablemente.
- **WS fresca por turno.** Idle WS sufren timeouts opacos del servidor (30–90 s) y drops de cambio de red en mobile. TLS session reuse mantiene handshakes cálidos.
- **API key en keychain del OS.** `react-native-keychain` (iOS Keychain / Android Keystore). Solo egress a `api.mistral.ai`. Sin telemetría, sin analytics.
- **Vertical PTT axis, sin divisor, halos para profundidad.** Ver UI section. Metáfora del teléfono tumbado.
- **Onboarding Mom-tier.** Toda la jerga de API key eliminada del primer uso. Si una usuaria no técnica consigue una key con éxito, el resto de la UI ya es legible.
