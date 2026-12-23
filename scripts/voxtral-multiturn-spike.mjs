#!/usr/bin/env node
// Multi-turn spike — does one Voxtral WebSocket survive several
// audio.append → input_audio.flush → transcription.done cycles?
//
// That cycle is how the app's hands-free mode closes a segment, and it is the
// one thing about a new model generation that cannot be read off the docs: the
// 3.x guide describes transcription.done as the answer to input_audio.end and
// introduces input_audio.flush_now / transcription.flush_done for mid-session
// flushes, while the official SDK still sends the legacy input_audio.flush.
// Whether legacy flush still returns transcription.done on 3.x, and leaves the
// socket open afterwards, is what this run answers. Run it before trusting a
// model in the app.
//
// Usage:
//   MISTRAL_API_KEY=… node scripts/voxtral-multiturn-spike.mjs [options]
//
//   --model <id>     Default: voxtral-mini-transcribe-realtime-3-1.
//                    Legacy: voxtral-mini-transcribe-realtime-2602.
//   --delay <ms>     target_streaming_delay_ms. Default: 480. A multiple of 80
//                    from 80 to 1200, or 2400.
//   --wav <file>     Use this recording (16-bit PCM WAV, 16 kHz mono) as each
//                    utterance instead of the synthetic vowel. Synthetic audio
//                    proves the protocol; only speech proves the transcript.
//   --lang <codes>   Language hint(s), 3.x only: one code → `language`, two to
//                    five comma-separated → `languages`. Example: --lang fr,en
//   --bias "A,B"     context_bias entries, 3.x only.
//   --timeout <ms>   How long to wait for each transcription.done. Default 15000.
//
// Needs Node 22+ (global WebSocket) and nothing else.
//
// Exit code: 0 when all three utterances got transcription.done and the socket
// was still open after each; 2 otherwise; 1 when the session never started.

import fs from 'node:fs';

// Overridable so the script can be exercised against a local stand-in.
const ENDPOINT =
  process.env.VOXTRAL_REALTIME_URL ?? 'wss://api.mistral.ai/v1/audio/transcriptions/realtime';
const DEFAULT_MODEL = 'voxtral-mini-transcribe-realtime-3-1';
const SAMPLE_RATE = 16_000;
const UTTERANCES = 3;
const OPEN = 1;

// Mirrors isVoxtral3Model() in src/services/stt/VoxtralRealtimeClient.ts.
const isVoxtral3Model = (model) =>
  /^voxtral-mini-transcribe-realtime-(?:3(?:-\d+)?|latest)$/.test(model);
const isValidDelay = (ms) =>
  Number.isInteger(ms) && (ms === 2400 || (ms >= 80 && ms <= 1200 && ms % 80 === 0));

function parseArgs(argv) {
  const out = { model: DEFAULT_MODEL, delay: 480, wav: null, lang: [], bias: [], timeout: 15_000 };
  const list = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) { console.error(`${a} needs a value`); process.exit(1); }
      return v;
    };
    if (a === '--model') out.model = next();
    else if (a === '--delay') out.delay = parseInt(next(), 10);
    else if (a === '--wav') out.wav = next();
    else if (a === '--lang') out.lang = list(next());
    else if (a === '--bias') out.bias = list(next());
    else if (a === '--timeout') out.timeout = parseInt(next(), 10);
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

// Generate synthetic "ah-ah-ah" — three formant-modulated bursts that
// approximate a vowel sequence so the transcriber sees voice-like energy.
// Formants approximate Spanish "a" (700, 1220, 2600 Hz).
function vowelPcmRaw(durationSeconds = 1.2) {
  const samples = Math.floor(SAMPLE_RATE * durationSeconds);
  const buf = Buffer.alloc(samples * 2);
  const fundamental = 130;
  const formants = [700, 1220, 2600];
  const formantGains = [0.45, 0.30, 0.18];
  for (let i = 0; i < samples; i++) {
    const t = i / SAMPLE_RATE;
    let s = 0;
    for (let f = 0; f < formants.length; f++) {
      s += formantGains[f] * Math.sin(2 * Math.PI * formants[f] * t);
    }
    s *= 0.5 + 0.5 * Math.abs(Math.sin(2 * Math.PI * fundamental * t));
    const phase = (t / durationSeconds) * 3;
    const burstPhase = phase - Math.floor(phase);
    const env = burstPhase < 0.7 ? Math.sin(Math.PI * burstPhase / 0.7) : 0;
    s *= env;
    const val = Math.max(-1, Math.min(1, s)) * 12000;
    buf.writeInt16LE(Math.floor(val), i * 2);
  }
  return buf;
}

function silencePcmRaw(durationSeconds) {
  const samples = Math.floor(SAMPLE_RATE * durationSeconds);
  return Buffer.alloc(samples * 2, 0);
}

/** The PCM of a 16-bit, 16 kHz, mono WAV. Anything else is refused rather than
 *  converted — voxtral-wer-bench.mjs is the tool that resamples. */
function readWavPcm(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${file}: not a RIFF/WAVE file`);
  }
  let fmt = null;
  let data = null;
  for (let offset = 12; offset + 8 <= buf.length; ) {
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
    offset += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`${file}: missing fmt or data chunk`);
  if (fmt.format !== 1 || fmt.bits !== 16 || fmt.channels !== 1 || fmt.sampleRate !== SAMPLE_RATE) {
    throw new Error(
      `${file}: need 16-bit PCM, mono, ${SAMPLE_RATE} Hz ` +
      `(got format=${fmt.format} bits=${fmt.bits} channels=${fmt.channels} rate=${fmt.sampleRate})`,
    );
  }
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stream a raw PCM buffer in real-time-ish chunks (CHUNK_MS each), simulating
// the cadence of a real mic. Voxtral's vLLM backend rejects bursts of audio
// faster than wallclock with QueueOverflowError.
async function streamPcm(ws, pcmBuffer, chunkMs = 100) {
  const samplesPerChunk = (SAMPLE_RATE * chunkMs) / 1000;
  const bytesPerChunk = samplesPerChunk * 2;
  for (let off = 0; off < pcmBuffer.length; off += bytesPerChunk) {
    if (ws.readyState !== OPEN) return false;
    const slice = pcmBuffer.subarray(off, Math.min(off + bytesPerChunk, pcmBuffer.length));
    ws.send(JSON.stringify({ type: 'input_audio.append', audio: slice.toString('base64') }));
    await sleep(chunkMs);
  }
  return ws.readyState === OPEN;
}

const yesNo = (v) => (v ? 'YES' : 'NO ');

async function runSpike(opts, apiKey) {
  const is3x = isVoxtral3Model(opts.model);
  const session = {
    audio_format: { encoding: 'pcm_s16le', sample_rate: SAMPLE_RATE },
    target_streaming_delay_ms: opts.delay,
  };
  let hinted = false;
  if (is3x) {
    if (opts.lang.length === 1) { session.language = opts.lang[0]; hinted = true; }
    else if (opts.lang.length >= 2) { session.languages = opts.lang; hinted = true; }
    if (opts.bias.length > 0) { session.context_bias = opts.bias; hinted = true; }
  } else if (opts.lang.length > 0 || opts.bias.length > 0) {
    console.log('[spike] --lang/--bias ignored: not a 3.x model, its session schema refuses them');
  }

  console.log(`[spike] model=${opts.model} (${is3x ? '3.x' : 'legacy'}) delay=${opts.delay} ms`);
  console.log(`[spike] session.update → ${JSON.stringify(session)}`);

  const url = `${ENDPOINT}?model=${encodeURIComponent(opts.model)}`;
  // Node's WebSocket takes headers in its options argument; browsers do not.
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } });

  let created = false;
  let updated = false;
  let closeInfo = null;
  let language = null;
  let partial = '';
  let onDone = null;
  let onSessionEvent = null;
  const serverErrors = [];
  const eventCounts = new Map();

  ws.addEventListener('open', () => {
    console.log('[spike] WS open — sending session.update');
    ws.send(JSON.stringify({ type: 'session.update', session }));
  });

  ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(String(ev.data)); } catch { return; }
    eventCounts.set(msg.type, (eventCounts.get(msg.type) ?? 0) + 1);

    if (msg.type === 'session.created') {
      created = true;
      console.log(`[spike] session.created ${JSON.stringify(msg.session ?? {})}`);
      onSessionEvent?.();
    } else if (msg.type === 'session.updated') {
      updated = true;
      console.log(`[spike] session.updated ${JSON.stringify(msg.session ?? {})}`);
      onSessionEvent?.();
    } else if (msg.type === 'transcription.text.delta') {
      partial += msg.text ?? '';
      process.stdout.write(msg.text ?? '');
    } else if (msg.type === 'transcription.language') {
      // The field is audio_language; `language` is what the app used to read.
      language = msg.audio_language ?? msg.language ?? null;
      console.log(`\n[spike] transcription.language: ${language} (raw ${JSON.stringify(msg)})`);
    } else if (msg.type === 'transcription.done') {
      if (msg.language) language = msg.language;
      onDone?.(msg);
    } else if (msg.type === 'error') {
      // Logged, not thrown: whether the socket outlives an error is itself
      // part of what this run is here to find out.
      serverErrors.push(msg.error);
      console.error(`\n[spike] server error: ${JSON.stringify(msg.error)}`);
      onSessionEvent?.();
    } else {
      console.log(`\n[spike] event ${msg.type}: ${JSON.stringify(msg)}`);
    }
  });

  ws.addEventListener('error', (e) => {
    console.error(`\n[spike] WS error: ${e.message ?? e.type ?? e}`);
  });

  ws.addEventListener('close', (e) => {
    closeInfo = `code=${e.code} reason="${e.reason}"`;
    console.log(`\n[spike] WS closed — ${closeInfo}`);
    onDone?.(null);
    onSessionEvent?.();
  });

  // ── Handshake ─────────────────────────────────────────────────────────────
  // session.created is enough to start, as in the app — but when hints were
  // sent, wait a moment for session.updated first: the settings lock at the
  // first audio chunk, and the echo shows whether the server applied them.
  const waitFor = async (condition, ms) => {
    const deadline = Date.now() + ms;
    while (!condition() && closeInfo === null && Date.now() < deadline) {
      await Promise.race([new Promise((r) => { onSessionEvent = r; }), sleep(100)]);
    }
    onSessionEvent = null;
    return condition();
  };

  if (!(await waitFor(() => created, 10_000))) {
    throw new Error(
      closeInfo ? `socket closed before session.created (${closeInfo})` : 'timeout waiting for session.created',
    );
  }
  if (hinted) {
    await waitFor(() => updated || serverErrors.length > 0, 1_500);
    if (serverErrors.length > 0) {
      console.log('[spike] ✗ session.update with hints was REFUSED — the app would retry without them.');
    } else if (!updated) {
      console.log('[spike] ⚠ no session.updated within 1.5 s — cannot tell whether the hints applied.');
    }
  }
  const sessionUpdateRefused = serverErrors.length > 0;

  // ── Utterances ────────────────────────────────────────────────────────────
  const utterancePcm = opts.wav
    ? Buffer.concat([silencePcmRaw(0.2), readWavPcm(opts.wav), silencePcmRaw(0.4)])
    : Buffer.concat([silencePcmRaw(0.2), vowelPcmRaw(1.2), silencePcmRaw(0.4)]);

  const results = [];
  for (let i = 1; i <= UTTERANCES; i++) {
    console.log(`\n[spike] ── utterance ${i} ──`);
    if (ws.readyState !== OPEN) {
      results.push({ sent: false, done: false, ms: null, text: '', language: null, alive: false });
      continue;
    }
    partial = '';
    language = null;
    const errorsBefore = serverErrors.length;

    const sent = await streamPcm(ws, utterancePcm, 100);

    let done = null;
    let ms = null;
    if (sent) {
      const flushedAt = Date.now();
      const answered = new Promise((res) => { onDone = res; });
      ws.send(JSON.stringify({ type: 'input_audio.flush' }));
      console.log('\n[spike] input_audio.flush sent — awaiting transcription.done');
      done = await Promise.race([answered, sleep(opts.timeout).then(() => null)]);
      onDone = null;
      if (done) ms = Date.now() - flushedAt;
    }

    // Brief pause between utterances; also lets a close that follows the
    // answer land before the socket is judged alive.
    await sleep(200);
    const alive = ws.readyState === OPEN;
    const text = done ? (done.text ?? '') : partial;
    results.push({
      sent,
      done: done !== null,
      ms,
      text,
      language,
      alive,
      errors: serverErrors.length - errorsBefore,
    });
    console.log(
      `[spike] utterance ${i}: transcription.done=${yesNo(done !== null)} ` +
      `flush→done=${ms ?? '—'} ms  socket open after=${yesNo(alive)}  ` +
      `language=${language ?? '—'}  text=${JSON.stringify(text)}`,
    );
  }

  // ── Close session ─────────────────────────────────────────────────────────
  if (ws.readyState === OPEN) {
    ws.send(JSON.stringify({ type: 'input_audio.end' }));
    ws.close(1000, 'spike-done');
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log('\n[spike] ══ summary ══');
  console.log(`  model: ${opts.model}   delay: ${opts.delay} ms   audio: ${opts.wav ?? 'synthetic vowel'}`);
  console.log('  utt  legacy flush → done   flush→done ms   socket survived   language');
  results.forEach((r, i) => {
    console.log(
      `  ${String(i + 1).padEnd(3)}  ${yesNo(r.done).padEnd(20)}  ${String(r.ms ?? '—').padEnd(14)}  ` +
      `${yesNo(r.alive).padEnd(16)}  ${r.language ?? '—'}`,
    );
  });
  console.log(`  events seen: ${[...eventCounts].map(([t, n]) => `${t}×${n}`).join(', ') || 'none'}`);
  if (hinted) {
    console.log(`  hints: ${sessionUpdateRefused ? 'REFUSED' : updated ? 'accepted (session.updated received)' : 'unanswered'}`);
  }
  if (serverErrors.length > 0) {
    console.log(`  server errors: ${serverErrors.map((e) => JSON.stringify(e)).join(' | ')}`);
  }

  const doneCount = results.filter((r) => r.done).length;
  const survived = results.every((r) => r.alive);
  const latencies = results.filter((r) => r.ms !== null).map((r) => r.ms);

  console.log(`\n[spike] legacy input_audio.flush returned transcription.done: ${doneCount}/${UTTERANCES}`);
  console.log(`[spike] socket survived every utterance: ${survived ? 'YES' : 'NO'}`);
  if (latencies.length > 0) {
    const avg = latencies.reduce((s, v) => s + v, 0) / latencies.length;
    console.log(`[spike] flush→done: avg ${avg.toFixed(0)} ms (${latencies.join(', ')})`);
  }

  if (doneCount === UTTERANCES && survived) {
    console.log('[spike] ✓ PASS — legacy flush closes segments on this model and the socket stays open. Session mode is viable as the app implements it.');
    return 0;
  }
  if (!survived) {
    console.log('[spike] ✗ FAIL — the socket closed during the run. Session mode is NOT viable on this model as implemented; the app would need a socket per turn.');
  } else if (doneCount === 0) {
    console.log('[spike] ✗ FAIL — the socket stayed open but legacy flush never returned transcription.done.');
    console.log(`[spike]   ${eventCounts.has('transcription.flush_done')
      ? 'transcription.flush_done WAS seen: this model answers flushes with flush_done, and the app must close segments on that instead.'
      : 'No flush_done either. With synthetic audio this can mean "no speech recognised" — re-run with --wav <real recording> before concluding.'}`);
  } else {
    console.log(`[spike] ⚠ PARTIAL — ${UTTERANCES - doneCount} utterance(s) got no transcription.done. Re-run with --wav <real recording>; if it persists, the app's close timeout (salvage of the streamed text) is what users would get.`);
  }
  return 2;
}

const opts = parseArgs(process.argv.slice(2));
const apiKey = process.env.MISTRAL_API_KEY;
if (!apiKey) {
  console.error('Set MISTRAL_API_KEY before running this spike.');
  process.exit(1);
}
if (!isValidDelay(opts.delay)) {
  console.error(`--delay ${opts.delay}: the API takes a multiple of 80 from 80 to 1200, or 2400.`);
  process.exit(1);
}
if (typeof WebSocket === 'undefined') {
  console.error('This script needs Node 22 or newer (global WebSocket).');
  process.exit(1);
}

runSpike(opts, apiKey).then(
  (code) => process.exit(code),
  (e) => {
    console.error('[spike] fatal:', e.message);
    process.exit(1);
  },
);
