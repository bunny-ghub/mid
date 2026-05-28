/**
 * audioProcessor.js — Decode audio file and run @spotify/basic-pitch
 * ML-based polyphonic pitch detection entirely in-browser (no server needed).
 *
 * Pipeline:
 *   File → ArrayBuffer → AudioBuffer (any SR) → Resample to 22050 Hz mono
 *        → Bandpass filter (80 Hz – 4200 Hz) to isolate melodic content
 *        → BasicPitch.evaluateModel → outputToNotesPoly → addPitchBendsToNoteEvents
 *        → noteFramesToTime → NoteEventTime[]
 *
 * The bandpass filter step is the key accuracy improvement for original songs:
 *   - High-pass at 80 Hz  → removes kick drum, bass guitar, sub-bass rumble
 *   - Low-pass at 4200 Hz → removes cymbals, hi-hats, sibilance, hiss noise
 *   - Keeps the full piano melodic range intact (piano: A0=27Hz → C8=4186Hz)
 */

import {
  BasicPitch,
  outputToNotesPoly,
  addPitchBendsToNoteEvents,
  noteFramesToTime,
} from '@spotify/basic-pitch';

// Hosted model from unpkg (no download needed by user)
const MODEL_URL = 'https://unpkg.com/@spotify/basic-pitch@1.0.1/model/model.json';

let basicPitchInstance = null;

/** Lazily load the BasicPitch model (cached after first load). */
async function getModel() {
  if (!basicPitchInstance) {
    basicPitchInstance = new BasicPitch(MODEL_URL);
  }
  return basicPitchInstance;
}

/**
 * Main processing function.
 *
 * @param {File}     file          - Audio file (MP3, WAV, M4A, FLAC, OGG)
 * @param {Function} onProgress    - Called with (percent 0-100, stageLabel)
 * @returns {Promise<NoteEventTime[]>} - Array of note events ready for midiBuilder
 */
export async function processAudioFile(file, onProgress) {
  // ── Stage 1: Decode audio ──────────────────────────────────────────────
  onProgress(2, 'Decoding audio file…');

  const arrayBuffer = await file.arrayBuffer();

  // Decode at native sample rate first
  const nativeCtx = new (window.AudioContext || window.webkitAudioContext)();
  const nativeBuffer = await nativeCtx.decodeAudioData(arrayBuffer);
  await nativeCtx.close();

  onProgress(10, 'Resampling to 22 050 Hz (mono)…');

  // ── Stage 2: Resample to mono 22 050 Hz (required by basic-pitch) ──────
  const targetSR = 22050;
  const monoBuffer = await resampleMono(nativeBuffer, targetSR);

  // ── Stage 3: Bandpass filter — isolate melodic content ────────────────
  //
  //  WHY THIS MATTERS:
  //  Original songs contain drums, bass guitar, guitar, vocals, synths —
  //  all of which produce frequencies that Basic Pitch will detect as "notes"
  //  and write into your MIDI. The bandpass filter keeps only the frequency
  //  band where piano melody lives, dramatically reducing false detections.
  //
  //  Filter chain (all using Web Audio BiquadFilterNode — no extra libraries):
  //    1. High-pass  80 Hz  (2nd order) — cuts kick drum, bass guitar, sub-bass
  //    2. High-pass  80 Hz  (2nd order) — second pass for steeper 4th-order roll-off
  //    3. Low-pass 4200 Hz  (2nd order) — cuts cymbals, hi-hats, tape hiss, sibilance
  //    4. Low-pass 4200 Hz  (2nd order) — second pass for steeper roll-off
  //
  //  Piano range: A0 (27.5 Hz) → C8 (4186 Hz)
  //  Our window:  80 Hz → 4200 Hz  — catches C2 upward, misses only lowest 1.5 octaves
  //  (those lowest keys are rarely used in Bollywood/pop melody; bass line comes from bass)
  //
  onProgress(14, 'Applying melody filter (removing drums & bass)…');
  const filteredBuffer = await applyMelodyBandpass(monoBuffer, targetSR);

  onProgress(18, 'Loading AI model… (first time may take a moment)');

  // ── Stage 4: Load model ────────────────────────────────────────────────
  const model = await getModel();

  onProgress(22, 'Detecting pitches with AI… this may take a few minutes');

  // ── Stage 5: Run BasicPitch model ────────────────────────────────────
  const frames    = [];
  const onsets    = [];
  const contours  = [];

  await model.evaluateModel(
    filteredBuffer,                  // ← filtered buffer, not raw mono
    (f, o, c) => {
      frames.push(...f);
      onsets.push(...o);
      contours.push(...c);
    },
    (pct) => {
      const mapped = 22 + Math.round(pct * 66);
      onProgress(mapped, `Analyzing audio… ${Math.round(pct * 100)}% complete`);
    },
  );

  onProgress(90, 'Converting frames to note events…');

  // ── Stage 6: Convert raw output → note events ──────────────────────────
  const rawNotes = outputToNotesPoly(
    frames,
    onsets,
    0.5,   // onsetThreshold
    0.3,   // frameThreshold
    11,    // minNoteLen (frames, ~110ms at basic-pitch frame rate)
    true,  // inferOnsets
    null,  // maxFreq (no limit — already handled by low-pass filter above)
    65,    // minFreq Hz — C2 safety floor, catches anything filter didn't fully cut
    true,  // melodiaTrick — reduces remaining polyphonic noise
  );

  onProgress(95, 'Adding pitch bends…');
  const notesWithBends = addPitchBendsToNoteEvents(contours, rawNotes);

  onProgress(98, 'Finalizing note timeline…');
  const noteEvents = noteFramesToTime(notesWithBends);

  onProgress(100, 'Done!');
  return noteEvents;
}

/**
 * Apply a melody-focused bandpass filter to an AudioBuffer.
 *
 * Uses two cascaded high-pass filters + two cascaded low-pass filters
 * to create a steeper (4th-order, ~80 dB/decade) roll-off on both ends.
 * This isolates the 80 Hz – 4200 Hz band that contains piano melody.
 *
 * Runs in an OfflineAudioContext so it's fast and non-blocking.
 *
 * @param {AudioBuffer} buffer   - Input mono buffer at targetSR
 * @param {number}      sampleRate
 * @returns {Promise<AudioBuffer>} Filtered buffer, same length & sample rate
 */
async function applyMelodyBandpass(buffer, sampleRate) {
  const offlineCtx = new OfflineAudioContext(1, buffer.length, sampleRate);

  const source = offlineCtx.createBufferSource();
  source.buffer = buffer;

  // ── High-pass chain: roll off everything below 80 Hz ──────────────────
  const hp1 = offlineCtx.createBiquadFilter();
  hp1.type = 'highpass';
  hp1.frequency.value = 80;   // Hz — above bass guitar open E (~41 Hz), kick (~60-80 Hz)
  hp1.Q.value = 0.707;        // Butterworth — maximally flat, no ringing

  const hp2 = offlineCtx.createBiquadFilter();
  hp2.type = 'highpass';
  hp2.frequency.value = 80;   // Second pass → 4th-order (~80 dB/oct) steeper cut
  hp2.Q.value = 0.707;

  // ── Low-pass chain: roll off everything above 4200 Hz ─────────────────
  const lp1 = offlineCtx.createBiquadFilter();
  lp1.type = 'lowpass';
  lp1.frequency.value = 4200; // Hz — just above piano top C8 (4186 Hz)
  lp1.Q.value = 0.707;        // cuts cymbals (~8-16 kHz), hi-hats, sibilance

  const lp2 = offlineCtx.createBiquadFilter();
  lp2.type = 'lowpass';
  lp2.frequency.value = 4200; // Second pass → steeper roll-off
  lp2.Q.value = 0.707;

  // ── Chain: source → hp1 → hp2 → lp1 → lp2 → output ──────────────────
  source.connect(hp1);
  hp1.connect(hp2);
  hp2.connect(lp1);
  lp1.connect(lp2);
  lp2.connect(offlineCtx.destination);

  source.start(0);
  return offlineCtx.startRendering();
}

/**
 * Resample an AudioBuffer to a target sample rate and mix down to mono.
 * Uses OfflineAudioContext for high-quality resampling.
 */
async function resampleMono(buffer, targetSR) {
  const duration     = buffer.duration;
  const targetLength = Math.ceil(duration * targetSR);

  const offlineCtx = new OfflineAudioContext(1, targetLength, targetSR);

  const source = offlineCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(offlineCtx.destination);
  source.start(0);

  return offlineCtx.startRendering();
}
