/**
 * sheetProcessor.js — MusicXML → NoteEventTime[] converter
 *
 * Parses MusicXML 3.x files (.xml / .musicxml) entirely in the browser
 * using the built-in DOMParser. No AI, no extra libraries — instant conversion.
 *
 * MusicXML is the universal export format from:
 *   • MuseScore (free) — File → Export → MusicXML
 *   • Finale, Sibelius, Dorico, LilyPond
 *   • Most online sheet music sites (e.g. musescore.com download)
 *
 * Returns the same NoteEventTime[] shape used by basic-pitch, so the
 * existing midiBuilder.js works unchanged.
 */

// ── Constants ──────────────────────────────────────────────────────────────
const STEP_SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const DYNAMICS_AMP = {
  pppp: 0.08, ppp: 0.14, pp: 0.22, p: 0.32,
  mp:   0.47, mf:  0.62, f: 0.76, ff: 0.88,
  fff:  0.94, ffff: 1.0,
};

// ══════════════════════════════════════════════════════════════════════════════
// Public API
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Parse a MusicXML file and return note events + metadata.
 *
 * @param {string} xmlText  - Raw XML string content of the .xml file
 * @returns {{
 *   noteEvents: NoteEventTime[],
 *   bpm:        number,
 *   title:      string,
 *   composer:   string,
 *   measures:   number,
 *   parts:      number,
 * }}
 */
export function parseMusicXML(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');

  // Guard: XML parse error
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('This file is not valid XML. Please export from MuseScore as MusicXML.');
  }

  // Guard: not a MusicXML document
  const root = doc.documentElement.tagName;
  if (!['score-partwise', 'score-timewise', 'score'].includes(root)) {
    throw new Error(`Unexpected root element <${root}>. Please upload a MusicXML file.`);
  }

  // ── Metadata ───────────────────────────────────────────────────────────
  const title    = doc.querySelector('work-title, movement-title')?.textContent?.trim()
                 || doc.querySelector('credit-words')?.textContent?.trim()
                 || 'Sheet Music';
  const composer = doc.querySelector('creator[type="composer"]')?.textContent?.trim() || '';

  // ── Parse all parts ────────────────────────────────────────────────────
  const parts = [...doc.querySelectorAll('part')];
  if (!parts.length) throw new Error('No musical parts found in this MusicXML file.');

  const allNoteEvents = [];

  for (const part of parts) {
    const events = parsePart(part);
    allNoteEvents.push(...events);
  }

  if (!allNoteEvents.length) {
    throw new Error('No notes found. Make sure the file contains musical notation, not just metadata.');
  }

  // ── Detect BPM ────────────────────────────────────────────────────────
  const tempoEl = doc.querySelector('sound[tempo]');
  const bpm = tempoEl ? Math.round(parseFloat(tempoEl.getAttribute('tempo') || '120')) : 120;

  // Sort by start time
  allNoteEvents.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);

  return {
    noteEvents: allNoteEvents,
    bpm:        Math.max(40, Math.min(220, bpm)),
    title,
    composer,
    measures:   doc.querySelectorAll('measure').length,
    parts:      parts.length,
  };
}

/**
 * Quick metadata peek at a MusicXML file without full note parsing.
 * Used to show info in the UI before the user clicks "Generate MIDI".
 *
 * @param {string} xmlText
 * @returns {{ title, composer, measures, parts }}
 */
export function getMusicXMLMeta(xmlText) {
  try {
    const doc      = new DOMParser().parseFromString(xmlText, 'application/xml');
    const title    = doc.querySelector('work-title, movement-title')?.textContent?.trim() || 'Sheet Music';
    const composer = doc.querySelector('creator[type="composer"]')?.textContent?.trim() || '';
    const measures = doc.querySelectorAll('measure').length;
    const parts    = doc.querySelectorAll('part').length;
    return { title, composer, measures, parts };
  } catch {
    return { title: 'Sheet Music', composer: '', measures: 0, parts: 0 };
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// Internal — Part parsing
// ══════════════════════════════════════════════════════════════════════════════

function parsePart(partEl) {
  const noteEvents = [];

  let divisions       = 4;     // ticks per quarter note (updated per measure)
  let bpm             = 120;   // current tempo (updated by <sound tempo="...">)
  let currentTick     = 0;     // absolute position in divisions
  let currentAmp      = 0.7;   // current dynamic level (updated by <dynamics>)
  let lastNoteTickDur = 0;     // used for <chord> time alignment

  for (const measure of partEl.querySelectorAll('measure')) {
    let measureTick = currentTick; // local position within this measure

    for (const el of measure.children) {
      // ── Attributes: update divisions / key / time ──────────────────────
      if (el.tagName === 'attributes') {
        const divEl = el.querySelector('divisions');
        if (divEl) divisions = Math.max(1, parseInt(divEl.textContent) || divisions);
      }

      // ── Direction: update tempo / dynamics ────────────────────────────
      if (el.tagName === 'direction') {
        const soundEl = el.querySelector('sound[tempo]');
        if (soundEl) bpm = parseFloat(soundEl.getAttribute('tempo')) || bpm;

        const dynEl = el.querySelector('dynamics');
        if (dynEl) {
          const dynType = dynEl.firstElementChild?.tagName?.toLowerCase();
          currentAmp = DYNAMICS_AMP[dynType] ?? currentAmp;
        }
      }

      // ── Note ──────────────────────────────────────────────────────────
      if (el.tagName === 'note') {
        const isRest  = !!el.querySelector('rest');
        const isChord = !!el.querySelector('chord');
        const tickDur = parseInt(el.querySelector('duration')?.textContent || '0');

        // Chord notes go BACK to where the previous note started
        if (isChord) measureTick -= lastNoteTickDur;

        if (!isRest && tickDur > 0) {
          const pitchEl = el.querySelector('pitch');
          if (pitchEl) {
            const step   = pitchEl.querySelector('step')?.textContent?.trim() || 'C';
            const octave = parseInt(pitchEl.querySelector('octave')?.textContent || '4');
            const alter  = parseFloat(pitchEl.querySelector('alter')?.textContent || '0');

            const midiNote = stepOctaveToMidi(step, octave, alter);

            if (midiNote >= 21 && midiNote <= 108) {
              const secPerTick     = (60 / bpm) / divisions;
              const startTimeSeconds = measureTick * secPerTick;
              const durationSeconds  = Math.max(0.04, tickDur * secPerTick * 0.92); // 8% gap for articulation

              // Per-note dynamics override
              const noteDynEl = el.querySelector('dynamics');
              const amp = noteDynEl
                ? (DYNAMICS_AMP[noteDynEl.firstElementChild?.tagName?.toLowerCase()] ?? currentAmp)
                : currentAmp;

              noteEvents.push({ pitchMidi: midiNote, startTimeSeconds, durationSeconds, amplitude: amp });
            }
          }
        }

        // Advance tick position (for non-chord notes)
        if (!isChord) lastNoteTickDur = tickDur;
        measureTick += tickDur;
      }

      // ── Backup / Forward elements (for multi-voice scores) ─────────────
      if (el.tagName === 'backup') {
        measureTick -= parseInt(el.querySelector('duration')?.textContent || '0');
      }
      if (el.tagName === 'forward') {
        measureTick += parseInt(el.querySelector('duration')?.textContent || '0');
      }
    }

    currentTick = measureTick;
  }

  return noteEvents;
}

// ══════════════════════════════════════════════════════════════════════════════
// Helpers
// ══════════════════════════════════════════════════════════════════════════════

/** Convert MusicXML step + octave + chromatic alteration to MIDI note number. */
function stepOctaveToMidi(step, octave, alter) {
  const semitone = STEP_SEMITONE[step.toUpperCase()] ?? 0;
  return Math.round((octave + 1) * 12 + semitone + alter);
}
