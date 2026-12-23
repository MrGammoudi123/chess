"use strict";

// Original, procedurally synthesized chess sound effects.
// Medieval-library atmosphere: warm, wooden, subtle; nothing electronic or arcade.
const fs = require("fs");
const path = require("path");

const SAMPLE_RATE = 44100;
let seed = 8191;
function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }

function writeWAV(filePath, samplesMono, peak = 0.3) {
  // Normalize to target peak.
  let max = 0;
  for (let i = 0; i < samplesMono.length; i++) max = Math.max(max, Math.abs(samplesMono[i]));
  const gain = max === 0 ? 0 : peak / max;

  const stereo = new Float32Array(samplesMono.length * 2);
  for (let i = 0; i < samplesMono.length; i++) {
    const v = samplesMono[i] * gain;
    stereo[i * 2] = v;
    stereo[i * 2 + 1] = v;
  }

  const bytesPerSample = 2;
  const blockAlign = 2 * bytesPerSample;
  const dataSize = stereo.length * bytesPerSample;
  const buffer = Buffer.alloc(44 + dataSize);

  const writeString = (offset, str) => {
    for (let i = 0; i < str.length; i++) buffer[offset + i] = str.charCodeAt(i);
  };
  writeString(0, "RIFF");
  buffer.writeUInt32LE(36 + dataSize, 4);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(2, 22); // channels
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * blockAlign, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(16, 34);
  writeString(36, "data");
  buffer.writeUInt32LE(40, dataSize);

  let offset = 44;
  for (let i = 0; i < stereo.length; i++) {
    const s = Math.max(-1, Math.min(1, stereo[i]));
    buffer.writeInt16LE(Math.max(-0x8000, Math.min(0x7fff, s * 0x7fff) | 0), offset);
    offset += 2;
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return { filePath, duration: samplesMono.length / SAMPLE_RATE };
}

// --- synthesis primitives ---

function freq(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function adsr(t, dur, { attack = 0.05, decay = 0.1, sustain = 0.7, release = 0.3 } = {}) {
  const releaseStart = Math.max(0, dur - release);
  if (t < attack) return t / attack;
  if (t < attack + decay) return 1 - (1 - sustain) * ((t - attack) / decay);
  if (t < releaseStart) return sustain;
  if (t < dur) return sustain * (1 - (t - releaseStart) / release);
  return 0;
}

function lowpass(x, prev, cutoff) {
  const rc = 1 / (2 * Math.PI * cutoff);
  const dt = 1 / SAMPLE_RATE;
  const alpha = dt / (rc + dt);
  return prev + alpha * (x - prev);
}

function noise() {
  return random() * 2 - 1;
}

function mix(...tracks) {
  const len = Math.max(...tracks.map((t) => t.length));
  const out = new Float32Array(len);
  for (const t of tracks) {
    for (let i = 0; i < t.length; i++) out[i] += t[i] || 0;
  }
  return out;
}

function delayEcho(samples, delaySec, gain, taps = 2) {
  const out = new Float32Array(samples.length);
  const delaySamples = Math.floor(delaySec * SAMPLE_RATE);
  for (let i = 0; i < samples.length; i++) {
    let v = samples[i];
    for (let tap = 1; tap <= taps; tap++) {
      const j = i - delaySamples * tap;
      if (j >= 0) v += samples[j] * (gain ** tap);
    }
    out[i] = v;
  }
  return out;
}

function sustainChord(notes, dur, options = {}) {
  const { attack = 1.0, release = 1.0, vibrato = 0, detune = 0.003 } = options;
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  for (const note of notes) {
    const f = freq(note) * (1 + (random() - 0.5) * detune);
    for (let i = 0; i < len; i++) {
      const t = i / SAMPLE_RATE;
      const vib = vibrato ? Math.sin(t * 2 * Math.PI * 5.5) * 0.003 : 0;
      const osc = Math.sin(t * 2 * Math.PI * (f + vib)) * 0.5;
      const osc2 = Math.sin(t * 2 * Math.PI * f * 2) * 0.25; // harmonic warmth
      const env = adsr(t, dur, { attack, decay: 0.2, sustain: 0.6, release });
      out[i] += (osc + osc2) * env;
    }
  }
  return out;
}

function woodImpact(dur, { thumpHz = 110, noiseDecay = 0.07, thumpDecay = 0.15, body = 1.0 } = {}) {
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  let lpPrev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / noiseDecay);
    const thumpEnv = Math.exp(-t / thumpDecay);
    const thump = Math.sin(t * 2 * Math.PI * thumpHz * body) * thumpEnv * 0.5;
    const n = noise() * env * 0.9;
    lpPrev = lowpass(n, lpPrev, 1800);
    out[i] = thump * 0.6 + lpPrev * 0.5;
  }
  return out;
}

const OUTPUT_DIR = path.join(process.cwd(), "public/sounds");
const results = [];

// 1. Game begins — subtle cinematic swell, warm minor chord with slow attack/release.
{
  const dur = 2.6;
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  // Sub-bass warmth.
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    out[i] += Math.sin(t * 2 * Math.PI * 55) * 0.15 * adsr(t, dur, { attack: 2.0, release: 1.2 });
  }
  // Chord swell: A2 C3 E3 A3 (open, airy).
  const chord = sustainChord([45, 48, 52, 57], dur, { attack: 1.4, release: 1.6, vibrato: 1, detune: 0.002 });
  for (let i = 0; i < len; i++) out[i] += chord[i] * 0.5;
  results.push(writeWAV(path.join(OUTPUT_DIR, "game-begins.wav"), delayEcho(out, 0.45, 0.35, 1), 0.22));
}

// 2. Normal move — wooden piece touching the board, short and dry.
{
  const dur = 0.3;
  results.push(
    writeWAV(
      path.join(OUTPUT_DIR, "move-normal.wav"),
      delayEcho(woodImpact(dur, { thumpHz: 130, noiseDecay: 0.055, thumpDecay: 0.12 }), 0.17, 0.3, 1),
      0.26,
    ),
  );
}

// 3. Piece capture — stronger, slightly lower wooden impact with a soft echo.
{
  const dur = 0.5;
  const main = woodImpact(dur, { thumpHz: 95, noiseDecay: 0.09, thumpDecay: 0.2 });
  const echo = new Float32Array(main.length);
  const delaySamples = Math.floor(0.13 * SAMPLE_RATE);
  for (let i = delaySamples; i < main.length; i++) echo[i] = main[i - delaySamples] * 0.5;
  results.push(writeWAV(path.join(OUTPUT_DIR, "move-capture.wav"), mix(main, echo), 0.34));
}

// 4. Check — short, recognizable warning: tense minor-second dyad with tremolo.
{
  const dur = 0.62;
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const tremolo = 1 + 0.35 * Math.sin(t * 2 * Math.PI * 7);
    const dyad =
      (Math.sin(t * 2 * Math.PI * freq(60)) + Math.sin(t * 2 * Math.PI * freq(63))) * 0.5;
    const n = noise() * Math.exp(-t / 0.15) * 0.15;
    out[i] = (dyad * tremolo + n) * adsr(t, dur, { attack: 0.02, decay: 0.15, sustain: 0.5, release: 0.4 });
  }
  results.push(writeWAV(path.join(OUTPUT_DIR, "check.wav"), delayEcho(out, 0.12, 0.4, 1), 0.3));
}

// 5. Checkmate — dramatic but elegant: low strike, diminished arpeggio swell, fading chord.
{
  const dur = 2.0;
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  // Low dramatic strike at start.
  const strike = woodImpact(0.6, { thumpHz: 70, noiseDecay: 0.14, thumpDecay: 0.3 });
  for (let i = 0; i < strike.length; i++) out[i] += strike[i] * 0.9;
  // Diminished arpeggio: G#2 B2 D3 F3, each swelling in sequence.
  const arp = [44, 47, 50, 53];
  for (let k = 0; k < arp.length; k++) {
    const noteStart = k * 0.18;
    const noteDur = dur - noteStart;
    for (let i = Math.floor(noteStart * SAMPLE_RATE); i < len; i++) {
      const t = (i / SAMPLE_RATE) - noteStart;
      if (t > noteDur) continue;
      const env = adsr(t, noteDur, { attack: 0.15, decay: 0.1, sustain: 0.7, release: 1.4 });
      out[i] += Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * freq(arp[k])) * env * 0.35;
    }
  }
  results.push(writeWAV(path.join(OUTPUT_DIR, "checkmate.wav"), delayEcho(out, 0.5, 0.3, 2), 0.3));
}

// 6. Game ends — subtle conclusion: soft major chord pluck with long gentle decay.
{
  const dur = 1.2;
  const len = Math.floor(dur * SAMPLE_RATE);
  const out = new Float32Array(len);
  const notes = [57, 61, 64, 69]; // A3 C#4 E4 A4
  for (let k = 0; k < notes.length; k++) {
    const noteStart = k * 0.07;
    const noteDur = dur - noteStart;
    for (let i = Math.floor(noteStart * SAMPLE_RATE); i < len; i++) {
      const t = (i / SAMPLE_RATE) - noteStart;
      if (t > noteDur) continue;
      const env = adsr(t, noteDur, { attack: 0.04, decay: 0.15, sustain: 0.5, release: 1.0 });
      out[i] += Math.sin((i / SAMPLE_RATE) * 2 * Math.PI * freq(notes[k])) * env * 0.25;
    }
  }
  // Gentle low A2 tail.
  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    out[i] += Math.sin(t * 2 * Math.PI * 110) * Math.exp(-t / 0.9) * 0.12;
  }
  results.push(writeWAV(path.join(OUTPUT_DIR, "game-ends.wav"), out, 0.2));
}

for (const r of results) {
  console.log(`generated ${r.filePath} (${r.duration.toFixed(2)}s)`);
}
