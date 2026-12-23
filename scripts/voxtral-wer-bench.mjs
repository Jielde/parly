#!/usr/bin/env node
//
// voxtral-wer-bench — measure the transcript, and the latency next to it.
//
// This app has three rounds of on-device latency measurement behind it, broken
// down per link of the chain, and had exactly zero measurements of accuracy.
// That asymmetry is how `target_streaming_delay_ms` came to be lowered to 320
// with a comment calling the accuracy cost "marginal": the latency it bought
// was measured to the millisecond, and the thing it spent was guessed at. This
// script exists so the next such decision is made with numbers on both sides.
//
// What it does: replays real recordings through the real Voxtral realtime
// socket at wallclock speed — the same protocol, pacing and flush behaviour the
// app uses — under each combination of settings you ask for, and scores the
// transcripts against your own references.
//
// Usage:
//   MISTRAL_API_KEY=… node scripts/voxtral-wer-bench.mjs --dir ./bench-audio
//
//   --dir <path>        Directory of NAME.wav + NAME.txt pairs (the .txt is
//                       the reference transcript). Required.
//   --delay 320,480     Streaming delays to compare (ms). Default: 320,480.
//   --agc on,off        Level normalisation before sending. Default: off,on.
//   --endpoint <modes>  How segments are closed. Default: end,pause,settled.
//                         end     — one segment, flushed when the file ends.
//                         pause   — flush at every silence ≥280 ms, the moment
//                                   it is detected. What the app did before.
//                         settled — flush at the same silences, but only once
//                                   the transcript has been quiet for 140 ms.
//                                   What the app does now.
//   --names "A,B,C"     Also score these names specifically.
//   --unit word|char    What an error is counted in. Words (WER) mean nothing
//                       for a script written without spaces — a Japanese
//                       sentence is one "word", and one wrong character in it
//                       scores 100% — so those are scored per character (CER).
//                       Default: decided from the references — char when they
//                       are mostly Han, kana or Thai, word otherwise. One unit
//                       for the whole run, so every row is comparable.
//   --model <ids>       Models to compare, comma-separated — a matrix axis like
//                       the others. Default: voxtral-mini-transcribe-realtime-3-1.
//                       The previous generation is
//                       voxtral-mini-transcribe-realtime-2602.
//   --lang <codes>      The language(s) of the recordings, sent as a session
//                       hint to 3.x models only (the legacy session schema
//                       refuses it): one code → `language`, two to five
//                       comma-separated → `languages`. Example: --lang fr,en.
//                       A refused hint is retried without, and the row says so.
//   --runs <n>          Repeats per configuration (default 1). The server is
//                       not deterministic; 2-3 runs make small gaps readable.
//   --verbose           Print every hypothesis, not just the summary.
//
// Latency, reported per configuration as median / p90 over files and runs:
//   first  — first audio chunk sent → first transcription.text.delta. Includes
//            whatever silence the recording opens with, so compare it between
//            configurations, not against a stopwatch.
//   flush  — input_audio.flush → transcription.done, every flush in the file.
//   end    — last audio chunk sent → the final transcription.done. What a
//            speaker waits after they stop.
// The audio is replayed at wallclock speed, which is what makes these
// comparable to live use.
//
// Needs Node 22+ (global WebSocket) and nothing else.
//
// Recording the fixtures: record the way the app is actually used — the phone
// flat on a table between two people, at normal conversational speed, with
// whatever background the room has. A bench made of clean close-mic audio will
// tell you every setting is fine, which is exactly the answer that sent us
// here. Include the names that get mangled. Twenty utterances is enough to see
// a real difference; five is not.
//
// WAV files must be 16-bit PCM. Sample rate and channel count are converted if
// needed, but recording at 16 kHz mono avoids the question.

import fs from 'node:fs';
import path from 'node:path';

// Overridable so the socket half can be exercised against a local stand-in.
const ENDPOINT =
  process.env.VOXTRAL_REALTIME_URL ?? 'wss://api.mistral.ai/v1/audio/transcriptions/realtime';
const DEFAULT_MODEL = 'voxtral-mini-transcribe-realtime-3-1';
const SAMPLE_RATE = 16_000;
const CHUNK_MS = 100;

// Endpointing constants, mirrored from the app so the bench measures what ships.
// ConversationOrchestrator: PARTIAL_SETTLED_MS. SileroVadService: the pause
// hint at 280 ms, and the entry/sustain RMS thresholds.
const PAUSE_HINT_MS = 280;
const PARTIAL_SETTLED_MS = 140;
const VAD_ENTRY_RMS = 0.05;
const VAD_SUSTAIN_RMS = VAD_ENTRY_RMS * 0.4;
const VAD_FRAME = 512;

// SpeechAgc, mirrored. Kept in sync by hand — src/services/audio/SpeechAgc.ts
// is the source of truth, and these five numbers are the whole of it.
const AGC = {
  targetDbfs: -21,
  maxGainDb: 15,
  minGainDb: -6,
  floorDbfs: -55,
  upMs: 1_200,
  downMs: 180,
};

// Mirrors of isVoxtral3Model() / isValidStreamingDelayMs() in
// src/services/stt/VoxtralRealtimeClient.ts.
const isVoxtral3Model = (model) =>
  /^voxtral-mini-transcribe-realtime-(?:3(?:-\d+)?|latest)$/.test(model);
const isValidDelay = (ms) =>
  Number.isInteger(ms) && (ms === 2400 || (ms >= 80 && ms <= 1200 && ms % 80 === 0));

/** The session fields a model gets beyond audio format and delay. */
function languageHint(model, lang) {
  if (!isVoxtral3Model(model) || lang.length === 0) return null;
  return lang.length === 1 ? { language: lang[0] } : { languages: lang };
}

// ── Arguments ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = {
    dir: null,
    delay: [320, 480],
    agc: [false, true],
    endpoint: ['end', 'pause', 'settled'],
    names: [],
    unit: null,
    model: [DEFAULT_MODEL],
    lang: [],
    runs: 1,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--dir') out.dir = next();
    else if (a === '--delay') out.delay = next().split(',').map((n) => parseInt(n, 10));
    else if (a === '--agc') out.agc = next().split(',').map((v) => v === 'on' || v === 'true');
    else if (a === '--endpoint') out.endpoint = next().split(',');
    else if (a === '--names') out.names = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--unit') out.unit = next();
    else if (a === '--model') out.model = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--lang') out.lang = next().split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (a === '--runs') out.runs = parseInt(next(), 10);
    else if (a === '--verbose') out.verbose = true;
    else if (a === '--help' || a === '-h') { printHelp(); process.exit(0); }
    else { console.error(`Unknown argument: ${a}`); process.exit(1); }
  }
  return out;
}

function printHelp() {
  const header = fs.readFileSync(new URL(import.meta.url), 'utf8')
    .split('\n')
    .slice(1)
    .filter((l) => l.startsWith('//'))
    .map((l) => l.replace(/^\/\/ ?/, ''))
    .join('\n');
  console.log(header);
}

// ── WAV ──────────────────────────────────────────────────────────────────────

/** Read a 16-bit PCM WAV into mono Int16 at 16 kHz. */
function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${path.basename(file)}: not a RIFF/WAVE file`);
  }
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = buf.subarray(offset + 8, offset + 8 + size);
    if (id === 'fmt ') {
      fmt = {
        format: body.readUInt16LE(0),
        channels: body.readUInt16LE(2),
        sampleRate: body.readUInt32LE(4),
        bits: body.readUInt16LE(14),
      };
    } else if (id === 'data') {
      data = body;
    }
    offset += 8 + size + (size % 2); // chunks are word-aligned
  }
  if (!fmt || !data) throw new Error(`${path.basename(file)}: missing fmt or data chunk`);
  if (fmt.format !== 1 || fmt.bits !== 16) {
    throw new Error(`${path.basename(file)}: only 16-bit PCM is supported (got format=${fmt.format} bits=${fmt.bits})`);
  }

  const interleaved = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.length / 2));
  const mono = fmt.channels === 1 ? interleaved : downmix(interleaved, fmt.channels);
  return fmt.sampleRate === SAMPLE_RATE ? mono : resample(mono, fmt.sampleRate, SAMPLE_RATE);
}

function downmix(pcm, channels) {
  const frames = Math.floor(pcm.length / channels);
  const out = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += pcm[i * channels + c];
    out[i] = (sum / channels) | 0;
  }
  return out;
}

/** Linear resample. Good enough for a bench; record at 16 kHz for real work. */
function resample(pcm, from, to) {
  const ratio = from / to;
  const out = new Int16Array(Math.floor(pcm.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(pcm.length - 1, i0 + 1);
    const t = src - i0;
    out[i] = (pcm[i0] * (1 - t) + pcm[i1] * t) | 0;
  }
  return out;
}

// ── Level normalisation (mirror of SpeechAgc) ────────────────────────────────

function applyAgc(pcm) {
  const out = new Int16Array(pcm.length);
  const chunk = Math.round((SAMPLE_RATE * CHUNK_MS) / 1000);
  let gainDb = 0;
  let applied = 1;
  for (let start = 0; start < pcm.length; start += chunk) {
    const end = Math.min(pcm.length, start + chunk);
    let sumSquares = 0;
    let peak = 0;
    for (let i = start; i < end; i++) {
      sumSquares += pcm[i] * pcm[i];
      const abs = Math.abs(pcm[i]);
      if (abs > peak) peak = abs;
    }
    const n = end - start;
    const rms = Math.sqrt(sumSquares / n) / 32768;
    const dbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
    if (dbfs > AGC.floorDbfs) {
      const desired = Math.min(AGC.maxGainDb, Math.max(AGC.minGainDb, AGC.targetDbfs - dbfs));
      const tau = desired < gainDb ? AGC.downMs : AGC.upMs;
      gainDb += (desired - gainDb) * (1 - Math.exp((-n / SAMPLE_RATE) * 1000 / tau));
    }
    let target = Math.pow(10, gainDb / 20);
    if (peak > 0) target = Math.min(target, 32000 / peak);
    const step = n > 1 ? (target - applied) / (n - 1) : 0;
    for (let i = 0; i < n; i++) {
      const v = pcm[start + i] * (applied + step * i);
      out[start + i] = v > 32000 ? 32000 : v < -32000 ? -32000 : v | 0;
    }
    applied = target;
  }
  return out;
}

// ── Pause detection (mirror of the VAD's two thresholds) ─────────────────────

/** Sample offsets where the app's pause hint would fire, one per silence. */
function pauseOffsets(pcm) {
  const offsets = [];
  let speaking = false;
  let quietSince = -1;
  let firedForThisPause = false;
  for (let start = 0; start + VAD_FRAME <= pcm.length; start += VAD_FRAME) {
    let sumSquares = 0;
    for (let i = start; i < start + VAD_FRAME; i++) sumSquares += pcm[i] * pcm[i];
    const rms = Math.sqrt(sumSquares / VAD_FRAME) / 32768;
    const threshold = speaking ? VAD_SUSTAIN_RMS : VAD_ENTRY_RMS;
    if (rms >= threshold) {
      speaking = true;
      quietSince = -1;
      firedForThisPause = false;
    } else if (speaking) {
      if (quietSince < 0) quietSince = start;
      const quietMs = ((start + VAD_FRAME - quietSince) / SAMPLE_RATE) * 1000;
      if (!firedForThisPause && quietMs >= PAUSE_HINT_MS) {
        offsets.push(start + VAD_FRAME);
        firedForThisPause = true;
      }
    }
  }
  return offsets;
}

// ── Scoring ──────────────────────────────────────────────────────────────────

/**
 * Case, punctuation and spacing are the recogniser's to tidy; words are not.
 * NFKC first, so full-width forms (！ ？ ３) are the same characters as their
 * ASCII twins, and \p{P} rather than a list, so 、。「」・ go the way of . , " '.
 */
function normalize(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\p{P}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function words(text) {
  const n = normalize(text);
  return n.length === 0 ? [] : n.split(' ');
}

/** Characters, spacing dropped: where a script has no spaces, whether the
 *  recogniser put one in is not an error and not a word boundary either. */
function chars(text) {
  return Array.from(normalize(text).replace(/ /g, ''));
}

/** The units a transcript is scored in: 'word' → WER, 'char' → CER. */
function tokens(text, unit) {
  return unit === 'char' ? chars(text) : words(text);
}

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const LETTER = /\p{L}/u;

/**
 * 'char' when the references are mostly written in a script without spaces.
 * Decided once over all of them rather than per file: a run that mixed units
 * would add word errors to character errors and call the sum a rate.
 */
function scoringUnit(references) {
  let letters = 0;
  let unspaced = 0;
  for (const reference of references) {
    for (const ch of reference) {
      if (!LETTER.test(ch)) continue;
      letters++;
      if (UNSPACED.test(ch)) unspaced++;
    }
  }
  return letters > 0 && unspaced * 2 > letters ? 'char' : 'word';
}

/** Levenshtein over tokens: substitutions + insertions + deletions. */
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 });
  let curr = Array.from({ length: b.length + 1 });
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      curr[j] = Math.min(
        prev[j] + 1,
        curr[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

/** How many of the reference's occurrences of each name survived. */
function nameScore(reference, hypothesis, names, unit = 'word') {
  let expected = 0;
  let found = 0;
  const refWords = tokens(reference, unit);
  const hypWords = tokens(hypothesis, unit);
  for (const name of names) {
    const parts = tokens(name, unit);
    if (parts.length === 0) continue;
    const count = (haystack) => {
      let n = 0;
      for (let i = 0; i + parts.length <= haystack.length; i++) {
        if (parts.every((p, k) => haystack[i + k] === p)) n++;
      }
      return n;
    };
    const want = count(refWords);
    if (want === 0) continue;
    expected += want;
    found += Math.min(want, count(hypWords));
  }
  return { expected, found };
}

/** Nearest-rank percentile of an unsorted sample; null when it is empty. */
function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

/** "median / p90" in ms, or a dash when nothing was measured. */
function formatLatency(values) {
  if (values.length === 0) return '—';
  return `${Math.round(percentile(values, 50))}/${Math.round(percentile(values, 90))}`;
}

// ── One transcription ────────────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function encodeChunk(pcm, from, to) {
  return Buffer.from(pcm.buffer, pcm.byteOffset + from * 2, (to - from) * 2).toString('base64');
}

/**
 * Replay one recording through the realtime socket and return the transcript
 * the app would have assembled from it, with how long the server took.
 */
async function transcribe(pcm, { delay, endpoint, model, apiKey, lang = [] }) {
  const ws = new WebSocket(`${ENDPOINT}?model=${encodeURIComponent(model)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  let segments = [];
  let accumulated = '';
  let lastDeltaAt = 0;
  let firstDeltaAt = null;
  let pendingDone = null;
  let created = false;
  let updated = false;
  let closed = false;
  let failure = null;
  let wake = null;
  const sessionErrors = [];
  const poke = () => { wake?.(); wake = null; };

  const base = {
    audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
    target_streaming_delay_ms: delay,
  };
  const hint = languageHint(model, lang);
  let streaming = false;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'session.update', session: { ...base, ...hint } }));
  });
  ws.addEventListener('error', (e) => {
    failure ??= new Error(`socket error: ${e.message ?? e.type ?? e}`);
    poke();
  });
  ws.addEventListener('close', (e) => {
    closed = true;
    if (!streaming) failure ??= new Error(`socket closed during handshake (code=${e.code})`);
    pendingDone?.(false);
    pendingDone = null;
    poke();
  });
  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    if (msg.type === 'session.created') { created = true; poke(); return; }
    if (msg.type === 'session.updated') { updated = true; poke(); return; }
    if (msg.type === 'transcription.text.delta') {
      accumulated += msg.text ?? '';
      lastDeltaAt = Date.now();
      firstDeltaAt ??= lastDeltaAt;
      return;
    }
    if (msg.type === 'transcription.done') {
      segments.push((msg.text ?? accumulated).trim());
      accumulated = '';
      pendingDone?.(true);
      pendingDone = null;
      return;
    }
    if (msg.type === 'error') {
      // Before audio, an error answers the session.update and the handshake
      // below decides what to do with it. After, it ends the file: a row
      // scored on half a transcript would look like a model being bad.
      if (streaming) failure ??= new Error(JSON.stringify(msg.error));
      else sessionErrors.push(msg.error);
      poke();
    }
  });

  const waitFor = async (condition, ms) => {
    const deadline = Date.now() + ms;
    while (!condition() && failure === null && Date.now() < deadline) {
      await Promise.race([new Promise((r) => { wake = r; }), sleep(50)]);
    }
    return condition();
  };

  // ── Handshake — the app's, step for step ──────────────────────────────────
  // Without a hint, session.created is enough. With one, the answer to the
  // session.update is waited for (the settings lock at the first audio chunk);
  // a refusal is retried once without the hint, and a server that says nothing
  // gets its audio anyway.
  let hintRefused = false;
  try {
    if (!(await waitFor(() => created, 10_000))) throw failure ?? new Error('handshake timeout');
    if (hint !== null) {
      await waitFor(() => updated || sessionErrors.length > 0, 1_500);
      if (sessionErrors.length > 0 && !updated) {
        hintRefused = true;
        const refusals = sessionErrors.length;
        ws.send(JSON.stringify({ type: 'session.update', session: base }));
        await waitFor(() => updated || sessionErrors.length > refusals, 1_500);
        if (sessionErrors.length > refusals) throw new Error(JSON.stringify(sessionErrors.at(-1)));
      }
    } else if (sessionErrors.length > 0) {
      throw new Error(JSON.stringify(sessionErrors[0]));
    }
    if (failure) throw failure;
  } catch (e) {
    try { ws.close(); } catch { /* already closed */ }
    throw e;
  }
  streaming = true;

  const flushToDone = [];
  let flushTimeouts = 0;
  /** Flush, wait for the answer, and time it. */
  const flush = async (timeoutMs) => {
    const answered = new Promise((r) => { pendingDone = r; });
    const flushedAt = Date.now();
    ws.send(JSON.stringify({ type: 'input_audio.flush' }));
    const got = await Promise.race([answered, sleep(timeoutMs).then(() => false)]);
    if (got) flushToDone.push(Date.now() - flushedAt);
    else flushTimeouts++;
    return got;
  };

  const flushPoints = endpoint === 'end' ? [] : pauseOffsets(pcm);
  const samplesPerChunk = (SAMPLE_RATE * CHUNK_MS) / 1000;
  let nextFlush = 0;
  let firstChunkAt = null;

  for (let off = 0; off < pcm.length && !closed && failure === null; off += samplesPerChunk) {
    const end = Math.min(off + samplesPerChunk, pcm.length);
    firstChunkAt ??= Date.now();
    ws.send(JSON.stringify({ type: 'input_audio.append', audio: encodeChunk(pcm, off, end) }));
    await sleep(CHUNK_MS); // vLLM rejects audio arriving faster than wallclock

    while (nextFlush < flushPoints.length && flushPoints[nextFlush] <= end && !closed) {
      nextFlush++;
      if (endpoint === 'settled') {
        // What the app does now: hold the flush until the transcript has been
        // quiet for PARTIAL_SETTLED_MS, so the cut cannot land inside words the
        // server is still emitting.
        while (Date.now() - lastDeltaAt < PARTIAL_SETTLED_MS) await sleep(20);
      }
      await flush(4_000);
    }
  }

  const audioEndedAt = Date.now();
  let endToDone = null;
  if (!closed && failure === null) {
    if (await flush(6_000)) endToDone = Date.now() - audioEndedAt;
    if (!closed) {
      ws.send(JSON.stringify({ type: 'input_audio.end' }));
      ws.close();
    }
  }
  if (failure) throw failure;
  if (closed && endToDone === null) throw new Error('socket closed before the final transcription.done');

  const tail = accumulated.trim();
  if (tail.length > 0) segments.push(tail);
  return {
    text: segments.filter(Boolean).join(' '),
    hintRefused,
    latency: {
      firstDelta: firstDeltaAt !== null && firstChunkAt !== null ? firstDeltaAt - firstChunkAt : null,
      flushToDone,
      flushTimeouts,
      endToDone,
    },
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const apiKey = process.env.MISTRAL_API_KEY;
  if (!apiKey) {
    console.error('Set MISTRAL_API_KEY before running the bench.');
    process.exit(1);
  }
  if (!opts.dir) {
    console.error('Pass --dir <directory of NAME.wav + NAME.txt pairs>. --help for details.');
    process.exit(1);
  }

  const files = fs.readdirSync(opts.dir)
    .filter((f) => f.toLowerCase().endsWith('.wav'))
    .sort()
    .map((f) => {
      const base = path.join(opts.dir, f.replace(/\.wav$/i, ''));
      const ref = `${base}.txt`;
      if (!fs.existsSync(ref)) throw new Error(`${f} has no reference transcript (${path.basename(ref)})`);
      return { name: f, pcm: readWav(path.join(opts.dir, f)), reference: fs.readFileSync(ref, 'utf8').trim() };
    });

  if (files.length === 0) {
    console.error(`No .wav files in ${opts.dir}`);
    process.exit(1);
  }

  const badDelay = opts.delay.find((d) => !isValidDelay(d));
  if (badDelay !== undefined) {
    console.error(`--delay ${badDelay}: the API takes a multiple of 80 from 80 to 1200, or 2400.`);
    process.exit(1);
  }
  if (opts.unit !== null && opts.unit !== 'word' && opts.unit !== 'char') {
    console.error(`--unit ${opts.unit}: word or char.`);
    process.exit(1);
  }
  const unit = opts.unit ?? scoringUnit(files.map((f) => f.reference));
  const rate = unit === 'char' ? 'CER' : 'WER';
  const unitPlural = unit === 'char' ? 'chars' : 'words';
  if (opts.lang.length > 5) {
    console.error('--lang: `languages` takes 2 to 5 candidates.');
    process.exit(1);
  }

  const totalSeconds = files.reduce((s, f) => s + f.pcm.length / SAMPLE_RATE, 0);
  const configs = [];
  for (const model of opts.model) {
    for (const delay of opts.delay) {
      for (const agc of opts.agc) {
        for (const endpoint of opts.endpoint) configs.push({ model, delay, agc, endpoint });
      }
    }
  }

  console.log(`${files.length} recordings, ${totalSeconds.toFixed(0)} s of audio`);
  console.log(`scored per ${unit} (${rate})${opts.unit === null ? ' — read off the references; --unit overrides' : ''}`);
  console.log(`${configs.length} configuration(s) × ${opts.runs} run(s) — roughly ${
    Math.ceil((totalSeconds * configs.length * opts.runs) / 60)
  } min of wallclock, since audio is replayed in real time.\n`);

  const rows = [];
  for (const config of configs) {
    const hint = languageHint(config.model, opts.lang);
    const label =
      `model=${config.model} delay=${config.delay} agc=${config.agc ? 'on' : 'off'} ` +
      `endpoint=${config.endpoint}` +
      (hint ? ` lang=${opts.lang.join('+')}` : '');
    const firstDelta = [];
    const flushToDone = [];
    const endToDone = [];
    let flushTimeouts = 0;
    let hintRefusals = 0;
    let failed = 0;
    let errors = 0;
    let refWords = 0;
    let namesExpected = 0;
    let namesFound = 0;

    for (let run = 0; run < opts.runs; run++) {
      for (const file of files) {
        const pcm = config.agc ? applyAgc(file.pcm) : file.pcm;
        let hypothesis;
        let latency;
        try {
          const result = await transcribe(pcm, { ...config, lang: opts.lang, apiKey });
          hypothesis = result.text;
          latency = result.latency;
          if (result.hintRefused) hintRefusals++;
        } catch (e) {
          failed++;
          console.error(`  ! ${file.name} under ${label}: ${e.message}`);
          continue;
        }
        if (latency.firstDelta !== null) firstDelta.push(latency.firstDelta);
        flushToDone.push(...latency.flushToDone);
        if (latency.endToDone !== null) endToDone.push(latency.endToDone);
        flushTimeouts += latency.flushTimeouts;
        const ref = tokens(file.reference, unit);
        const hyp = tokens(hypothesis, unit);
        const distance = editDistance(ref, hyp);
        errors += distance;
        refWords += ref.length;
        if (opts.names.length > 0) {
          const score = nameScore(file.reference, hypothesis, opts.names, unit);
          namesExpected += score.expected;
          namesFound += score.found;
        }
        if (opts.verbose) {
          console.log(`  ${file.name} [${label}] ${rate.toLowerCase()}=${((distance / Math.max(1, ref.length)) * 100).toFixed(1)}%`);
          console.log(`    ref: ${file.reference}`);
          console.log(`    hyp: ${hypothesis}`);
          console.log(
            `    first-delta=${latency.firstDelta ?? '—'} ms  ` +
            `flush→done=[${latency.flushToDone.join(', ')}] ms  ` +
            `end→done=${latency.endToDone ?? '—'} ms` +
            (latency.flushTimeouts > 0 ? `  (${latency.flushTimeouts} flush(es) unanswered)` : ''),
          );
        }
      }
    }

    const wer = refWords > 0 ? (errors / refWords) * 100 : NaN;
    const nameAccuracy = namesExpected > 0 ? (namesFound / namesExpected) * 100 : null;
    const latencyText =
      `first ${formatLatency(firstDelta)}  flush ${formatLatency(flushToDone)}  ` +
      `end ${formatLatency(endToDone)} ms`;
    // Things that make a row not mean what its label says.
    const caveats = [];
    if (hintRefusals > 0) caveats.push(`language hint refused ×${hintRefusals} — ran without`);
    if (flushTimeouts > 0) caveats.push(`${flushTimeouts} flush(es) got no transcription.done`);
    if (failed > 0) caveats.push(`${failed} file run(s) failed and are not scored`);
    rows.push({ label, wer, nameAccuracy, errors, refWords, latencyText, caveats });
    console.log(`${label}  →  ${rate} ${wer.toFixed(2)}%${
      nameAccuracy === null ? '' : `  names ${nameAccuracy.toFixed(0)}%`
    }  |  ${latencyText}`);
    for (const caveat of caveats) console.log(`    ! ${caveat}`);
  }

  // A configuration where nothing was scored has no rate; it goes last.
  rows.sort((a, b) => (Number.isNaN(a.wer) ? Infinity : a.wer) - (Number.isNaN(b.wer) ? Infinity : b.wer));
  console.log('\n── ranked by ${rate} (latency: median/p90 ms) ──');
  for (const r of rows) {
    console.log(
      `  ${r.wer.toFixed(2).padStart(6)}%  ${r.label}` +
      `${r.nameAccuracy === null ? '' : `  (names ${r.nameAccuracy.toFixed(0)}%)`}` +
      `  [${r.errors}/${r.refWords} ${unitPlural}]`,
    );
    console.log(`           ${r.latencyText}${r.caveats.length > 0 ? `  ! ${r.caveats.join('; ')}` : ''}`);
  }
  console.log(
    `\nA gap smaller than roughly 1 ${rate} point on a set this size is noise, not\n` +
    'a result — raise --runs or record more utterances before acting on one.',
  );
}

// Exported so the pure half — WAV reading, levelling, pause detection and the
// scoring — can be exercised without a network or an API key.
export {
  readWav, applyAgc, pauseOffsets, words, chars, tokens, scoringUnit, editDistance, nameScore, normalize,
  percentile, formatLatency, languageHint, isVoxtral3Model, isValidDelay, parseArgs, transcribe,
};

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;

if (invokedDirectly) {
  main().catch((e) => {
    console.error(`bench failed: ${e.message}`);
    process.exit(1);
  });
}
