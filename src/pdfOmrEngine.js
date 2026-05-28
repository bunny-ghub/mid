/**
 * pdfOmrEngine.js — Browser-based, offline OMR (Optical Music Recognition) engine
 *
 * Implements a lightweight visual sheet music analyzer entirely in JavaScript.
 * 1. Grayscale and binary thresholding of canvas pixel buffers.
 * 2. Horizontal projection profiling to detect staff lines and group systems.
 * 3. Grand staff pairing (Treble/Bass clef assignments for piano).
 * 4. 2D Connected Component Analysis (Blob Detection) to capture noteheads.
 * 5. Space-to-pitch mapping relative to detected staff spacing S.
 * 6. MusicXML score compiler to generate standard sheet music documents.
 */

// ── Pitch Mapping Constants ──────────────────────────────────────────────────
const MIDI_KEYS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/**
 * Perform Optical Music Recognition (OMR) on rendered PDF pages.
 *
 * @param {HTMLCanvasElement[]} canvases - Array of page canvases rendered by PDF.js
 * @param {Function} onProgress - Progress callback (pct, stageLabel)
 * @returns {Promise<{ noteEvents: NoteEventTime[], musicXml: string }>}
 */
export async function convertPdfToNotes(canvases, onProgress = () => {}) {
  if (!canvases || !canvases.length) {
    throw new Error("No page canvases available to analyze.");
  }

  const allNoteEvents = [];
  const totalPages = canvases.length;

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    const pageNum = pageIdx + 1;
    const pctBase = (pageIdx / totalPages) * 100;
    const pctStep = 100 / totalPages;

    onProgress(pctBase + pctStep * 0.1, `[Page ${pageNum}/${totalPages}] Processing image...`);
    const canvas = canvases[pageIdx];
    const ctx = canvas.getContext("2d");
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const width = imgData.width;
    const height = imgData.height;
    const data = imgData.data;

    // ── 1. Binary Thresholding ───────────────────────────────────────────────
    onProgress(pctBase + pctStep * 0.25, `[Page ${pageNum}/${totalPages}] Thresholding pixels...`);
    const binary = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      binary[i / 4] = gray < 140 ? 1 : 0; // 1 = black pixel, 0 = white
    }

    // ── 2. Staff Line Detection ──────────────────────────────────────────────
    onProgress(pctBase + pctStep * 0.4, `[Page ${pageNum}/${totalPages}] Locating staff lines...`);
    const rowSums = new Int32Array(height);
    for (let y = 0; y < height; y++) {
      let sum = 0;
      const offset = y * width;
      for (let x = 0; x < width; x++) {
        if (binary[offset + x] === 1) sum++;
      }
      rowSums[y] = sum;
    }

    // Identify peaks that represent horizontal staff lines
    const lineThreshold = width * 0.45; // Must span at least 45% of width
    const rawPeaks = [];
    for (let y = 3; y < height - 3; y++) {
      if (rowSums[y] > lineThreshold &&
          rowSums[y] >= rowSums[y - 1] && rowSums[y] >= rowSums[y - 2] &&
          rowSums[y] >= rowSums[y + 1] && rowSums[y] >= rowSums[y + 2]) {
        rawPeaks.push(y);
      }
    }

    // Merge adjacent peaks (due to line thickness)
    const staffLines = [];
    for (const y of rawPeaks) {
      if (staffLines.length === 0 || y - staffLines[staffLines.length - 1] > 4) {
        staffLines.push(y);
      } else {
        if (rowSums[y] > rowSums[staffLines[staffLines.length - 1]]) {
          staffLines[staffLines.length - 1] = y;
        }
      }
    }

    // Group peaks into 5-line staff systems
    const staffSystems = [];
    for (let i = 0; i < staffLines.length - 4; i++) {
      const y0 = staffLines[i];
      const y1 = staffLines[i + 1];
      const y2 = staffLines[i + 2];
      const y3 = staffLines[i + 3];
      const y4 = staffLines[i + 4];

      const d0 = y1 - y0;
      const d1 = y2 - y1;
      const d2 = y3 - y2;
      const d3 = y4 - y3;

      const spacing = (d0 + d1 + d2 + d3) / 4;
      const maxDiff = Math.max(
        Math.abs(d0 - spacing),
        Math.abs(d1 - spacing),
        Math.abs(d2 - spacing),
        Math.abs(d3 - spacing)
      );

      // Typical sheet spacing is 4px to 30px
      if (spacing >= 4 && spacing <= 30 && maxDiff <= 3.5) {
        staffSystems.push({
          y0, y1, y2, y3, y4,
          spacing,
          topBound: Math.round(y0 - 2.5 * spacing),
          bottomBound: Math.round(y4 + 2.5 * spacing)
        });
        i += 4; // Skip the rest of this system's lines
      }
    }

    if (!staffSystems.length) {
      console.warn(`[Page ${pageNum}] No musical staves detected. Skipping page.`);
      continue;
    }

    // ── 3. Grand Staff Pairing (Piano Clef splitting) ───────────────────────
    const pairedSystems = [];
    for (let i = 0; i < staffSystems.length; i++) {
      const current = staffSystems[i];
      if (i < staffSystems.length - 1) {
        const next = staffSystems[i + 1];
        const verticalGap = next.y0 - current.y4;
        
        // Staves in a piano grand staff system are close (usually < 5 * spacing)
        if (verticalGap > 0 && verticalGap < current.spacing * 5.5) {
          pairedSystems.push({ ...current, clef: "treble", hand: "right", sysIdx: i });
          pairedSystems.push({ ...next, clef: "bass", hand: "left", sysIdx: i });
          i++; // Skip the paired bass staff
          continue;
        }
      }
      // Solo staff fallback (Treble)
      pairedSystems.push({ ...current, clef: "treble", hand: "right", sysIdx: i });
    }

    // ── 4. 2D Notehead Blob Detection ────────────────────────────────────────
    onProgress(pctBase + pctStep * 0.65, `[Page ${pageNum}/${totalPages}] Scanning noteheads...`);
    const visited = new Uint8Array(width * height);
    const pageNotes = [];

    // Horizontal boundaries (ignore page margins)
    const scanLeft = Math.round(width * 0.08);
    const scanRight = Math.round(width * 0.92);

    for (let sysIdx = 0; sysIdx < pairedSystems.length; sysIdx++) {
      const system = pairedSystems[sysIdx];
      const spacing = system.spacing;
      const minBlobW = spacing * 0.45;
      const maxBlobW = spacing * 2.2;
      const minBlobH = spacing * 0.45;
      const maxBlobH = spacing * 2.2;

      for (let y = system.topBound; y <= system.bottomBound; y++) {
        if (y < 0 || y >= height) continue;
        const offset = y * width;

        for (let x = scanLeft; x < scanRight; x++) {
          const idx = offset + x;

          if (binary[idx] === 1 && visited[idx] === 0) {
            // Found a dark pixel cluster. Start BFS (flood fill) to measure blob
            const queue = [x, y];
            visited[idx] = 1;

            let minX = x, maxX = x;
            let minY = y, maxY = y;
            let sumX = 0, sumY = 0;
            let count = 0;

            let head = 0;
            while (head < queue.length) {
              const qx = queue[head++];
              const qy = queue[head++];

              count++;
              sumX += qx;
              sumY += qy;

              if (qx < minX) minX = qx;
              if (qx > maxX) maxX = qx;
              if (qy < minY) minY = qy;
              if (qy > maxY) maxY = qy;

              // Check 4 neighbors
              const nbrs = [qx, qy - 1, qx, qy + 1, qx - 1, qy, qx + 1, qy];
              for (let n = 0; n < nbrs.length; n += 2) {
                const nx = nbrs[n];
                const ny = nbrs[n + 1];

                if (nx >= scanLeft && nx < scanRight && ny >= system.topBound && ny <= system.bottomBound) {
                  const nIdx = ny * width + nx;
                  if (binary[nIdx] === 1 && visited[nIdx] === 0) {
                    visited[nIdx] = 1;
                    queue.push(nx, ny);
                  }
                }
              }
            }

            const blobW = maxX - minX + 1;
            const blobH = maxY - minY + 1;
            const cx = sumX / count;
            const cy = sumY / count;

            // Filter circular notehead dimensions
            if (blobW >= minBlobW && blobW <= maxBlobW &&
                blobH >= minBlobH && blobH <= maxBlobH &&
                count > spacing * spacing * 0.18) {
              pageNotes.push({
                cx,
                cy,
                systemIdx: system.sysIdx,
                clef: system.clef,
                hand: system.hand,
                spacing: spacing,
                y2: system.y2
              });
            }
          }
        }
      }
    }

    // ── 5. Pitch and Timings Resolver ────────────────────────────────────────
    onProgress(pctBase + pctStep * 0.85, `[Page ${pageNum}/${totalPages}] Aligning pitches...`);
    
    // Sort page notes chronologically (system index first, then horizontal X)
    pageNotes.sort((a, b) => {
      if (a.systemIdx !== b.systemIdx) return a.systemIdx - b.systemIdx;
      return a.cx - b.cx;
    });

    const systemDurationSec = 8.0; // 8 seconds per system line (approx 4 measures)
    const scanWidth = scanRight - scanLeft;

    for (const note of pageNotes) {
      // 1. Resolve Pitch
      const distFromY2 = (note.y2 - note.cy) / (note.spacing / 2);
      const stepOffset = Math.round(distFromY2);
      let midiNote = 60; // middle C default

      if (note.clef === "treble") {
        // y2 line is B4 (MIDI 71)
        const treblePitches = [71, 72, 74, 76, 77, 79, 81, 83, 84, 86, 88, 89]; // offset 0, 1, 2...
        const trebleNegPitches = [71, 69, 67, 65, 64, 62, 60, 59, 57, 55, 53, 52]; // offset 0, -1, -2...

        if (stepOffset >= 0) {
          midiNote = treblePitches[Math.min(stepOffset, treblePitches.length - 1)];
        } else {
          midiNote = trebleNegPitches[Math.min(Math.abs(stepOffset), trebleNegPitches.length - 1)];
        }
      } else {
        // Bass Clef: y2 line is D3 (MIDI 50)
        const bassPitches = [50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69]; // offset 0, 1, 2...
        const bassNegPitches = [50, 48, 47, 45, 43, 41, 40, 38, 36, 35, 33, 31]; // offset 0, -1, -2...

        if (stepOffset >= 0) {
          midiNote = bassPitches[Math.min(stepOffset, bassPitches.length - 1)];
        } else {
          midiNote = bassNegPitches[Math.min(Math.abs(stepOffset), bassNegPitches.length - 1)];
        }
      }

      // 2. Resolve Timing
      const sysOffset = note.systemIdx;
      const relativeX = Math.max(0, note.cx - scanLeft);
      const timeInSystem = (relativeX / scanWidth) * systemDurationSec;
      
      // Absolute timeline position
      const startTimeSeconds = (pageIdx * pairedSystems.length * systemDurationSec) + 
                               (sysOffset * systemDurationSec) + 
                               timeInSystem;

      // Group chords (round start times within 60ms)
      const roundedStart = Math.round(startTimeSeconds * 20) / 20;

      allNoteEvents.push({
        pitchMidi: midiNote,
        startTimeSeconds: roundedStart,
        durationSeconds: 0.45, // default quarter note duration
        amplitude: 0.8, // default velocity
      });
    }
  }

  // Final sort of all collected pages
  allNoteEvents.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);

  // ── 6. Generate MusicXML ─────────────────────────────────────────────────
  onProgress(95, "Compiling MusicXML sheet score...");
  const musicXml = compileMusicXML(allNoteEvents, "OMR Piano Cover", 120);

  onProgress(100, "OMR scanning complete!");
  return { noteEvents: allNoteEvents, musicXml };
}

/**
 * Format detected pitch list into standard loadable MusicXML score.
 *
 * @param {NoteEventTime[]} notes
 * @param {string} title
 * @param {number} bpm
 * @returns {string} XML Content string
 */
function compileMusicXML(notes, title = "Piano Score", bpm = 120) {
  const beatsPerMeasure = 4;
  const beatUnit = 4; // 4/4 time
  const secPerMeasure = beatsPerMeasure * (60 / bpm); // 2.0s per measure at 120 BPM

  const maxTime = notes.length ? Math.max(...notes.map((n) => n.startTimeSeconds)) : 0;
  const totalMeasures = Math.max(1, Math.ceil(maxTime / secPerMeasure));

  let xml = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE score-partwise PUBLIC
  "-//Recordare//DTD MusicXML 3.0 Partwise//EN"
  "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.0">
  <work>
    <work-title>${escapeXML(title)}</work-title>
  </work>
  <part-list>
    <score-part id="P1">
      <part-name>Piano</part-name>
    </score-part>
  </part-list>
  <part id="P1">`;

  for (let m = 0; m < totalMeasures; m++) {
    const measureStart = m * secPerMeasure;
    const measureEnd = measureStart + secPerMeasure;

    // Filter notes occurring within this measure's window
    const measureNotes = notes.filter((n) => n.startTimeSeconds >= measureStart && n.startTimeSeconds < measureEnd);

    xml += `\n    <measure number="${m + 1}">`;

    if (m === 0) {
      xml += `
      <attributes>
        <divisions>256</divisions>
        <key>
          <fifths>0</fifths>
        </key>
        <time>
          <beats>${beatsPerMeasure}</beats>
          <beat-type>${beatUnit}</beat-type>
        </time>
        <clef>
          <sign>G</sign>
          <line>2</line>
        </clef>
      </attributes>
      <sound tempo="${bpm}"/>`;
    }

    if (!measureNotes.length) {
      // Add a measure rest note
      xml += `
      <note>
        <rest/>
        <duration>1024</duration>
      </note>`;
    } else {
      // Sort inside measure
      measureNotes.sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);

      let lastNoteTime = -1;
      for (const note of measureNotes) {
        const midi = note.pitchMidi;
        const octave = Math.floor(midi / 12) - 1;
        const keyName = MIDI_KEYS[midi % 12];
        const step = keyName[0];
        const alter = keyName.length > 1 ? "1" : "";

        // Check if this note is played concurrently with the previous one (chord)
        const isChord = lastNoteTime !== -1 && Math.abs(note.startTimeSeconds - lastNoteTime) < 0.06;
        lastNoteTime = note.startTimeSeconds;

        xml += `
      <note>${isChord ? "\n        <chord/>" : ""}
        <pitch>
          <step>${step}</step>${alter ? "\n          <alter>1</alter>" : ""}
          <octave>${octave}</octave>
        </pitch>
        <duration>256</duration>
        <voice>1</voice>
        <type>quarter</type>
      </note>`;
      }
    }

    xml += `\n    </measure>`;
  }

  xml += `\n  </part>\n</score-partwise>`;
  return xml;
}

function escapeXML(str) {
  return String(str ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}
