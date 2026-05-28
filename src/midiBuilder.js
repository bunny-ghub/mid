/**
 * midiBuilder.js — Convert basic-pitch NoteEventTime[] into a downloadable piano MIDI.
 *
 * NoteEventTime fields (from @spotify/basic-pitch):
 *   startTimeSeconds, durationSeconds, pitchMidi, amplitude, pitchBends?
 *
 * Strategy:
 *  - Left hand  (Track 1): MIDI 21–59  (below middle C — bass & chords)
 *  - Right hand (Track 2): MIDI 60–108 (C4 and above — melody)
 *  - Both tracks use Program 0 = Acoustic Grand Piano
 *  - Velocity derived from note amplitude (0.0–1.0)
 *  - BPM detected from note onset density
 */

import { Midi } from '@tonejs/midi';

/** MIDI note range for an 88-key piano */
const PIANO_LOW  = 21;  // A0
const PIANO_HIGH = 108; // C8
const SPLIT_POINT = 60; // Middle C (C4) — boundary between hands

/**
 * Build a Midi object from basic-pitch note events.
 *
 * @param {Array}  noteEvents  - Output of addPitchBendsToNoteEvents()
 * @param {string} songTitle   - Used for MIDI metadata
 * @param {number} bpm         - Detected or default BPM (default 120)
 * @returns {{ midi: Midi, stats: Object }}
 */
export function buildPianoMidi(noteEvents, songTitle = 'Piano Cover', bpm = 120) {
  const midi = new Midi();

  // ── Metadata ──────────────────────────────────────────────────────────────
  midi.name = songTitle;
  midi.header.setTempo(bpm);

  // ── Create two tracks ─────────────────────────────────────────────────────
  const leftTrack  = midi.addTrack();
  const rightTrack = midi.addTrack();

  leftTrack.name  = 'Left Hand (Bass)';
  rightTrack.name = 'Right Hand (Melody)';

  // Program 0 = Acoustic Grand Piano
  leftTrack.instrument.number  = 0;
  rightTrack.instrument.number = 0;

  // ── Stats counters ────────────────────────────────────────────────────────
  let totalNotes   = 0;
  let skipped      = 0;
  let leftCount    = 0;
  let rightCount   = 0;
  let maxTime      = 0;

  // ── Write notes ───────────────────────────────────────────────────────────
  for (const event of noteEvents) {
    const pitch    = event.pitchMidi;
    const startSec = event.startTimeSeconds;
    const durSec   = event.durationSeconds;   // NoteEventTime uses durationSeconds
    const amp      = Math.max(0, Math.min(1, event.amplitude ?? 0.8));

    // Clamp to piano range
    if (pitch < PIANO_LOW || pitch > PIANO_HIGH) {
      skipped++;
      continue;
    }

    // Noise gate: very quiet low notes are almost always background bleed
    // (kick drum overtones, bass string resonance, room noise) — not real piano
    if (pitch < 48 && amp < 0.15) {  // below C3 and very quiet → skip
      skipped++;
      continue;
    }

    const duration = Math.max(0.05, durSec); // min 50ms
    const velocity = Math.round(40 + amp * 87); // map 0-1 → 40-127
    const endSec   = startSec + duration;

    const note = {
      midi:     pitch,
      time:     startSec,
      duration: duration,
      velocity: velocity,
    };

    if (pitch < SPLIT_POINT) {
      leftTrack.addNote(note);
      leftCount++;
    } else {
      rightTrack.addNote(note);
      rightCount++;
    }

    if (endSec > maxTime) maxTime = endSec;
    totalNotes++;
  }

  // ── Stats ─────────────────────────────────────────────────────────────────
  const stats = {
    totalNotes,
    leftHandNotes:  leftCount,
    rightHandNotes: rightCount,
    skipped,
    durationSec:    Math.round(maxTime),
    bpm,
  };

  return { midi, stats };
}

/**
 * Estimate BPM from note onset timestamps using inter-onset intervals.
 * Falls back to 120 if detection is unreliable.
 *
 * @param {Array} noteEvents
 * @returns {number} bpm
 */
export function estimateBPM(noteEvents) {
  if (!noteEvents || noteEvents.length < 10) return 120;

  // Sort by start time — NoteEventTime has startTimeSeconds
  const times = noteEvents
    .map((e) => e.startTimeSeconds)
    .sort((a, b) => a - b);

  // Compute inter-onset intervals (IOIs)
  const iois = [];
  for (let i = 1; i < times.length; i++) {
    const diff = times[i] - times[i - 1];
    if (diff > 0.05 && diff < 2.0) iois.push(diff); // filter extremes
  }

  if (iois.length < 5) return 120;

  // Median IOI → BPM
  iois.sort((a, b) => a - b);
  const medianIOI = iois[Math.floor(iois.length / 2)];
  const rawBPM = 60 / medianIOI;

  // Round to nearest 5 and clamp to sane range
  const bpm = Math.round(rawBPM / 5) * 5;
  return Math.max(40, Math.min(240, bpm));
}
