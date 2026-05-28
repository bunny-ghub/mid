/**
 * downloader.js — Serialize Midi object and trigger browser download.
 */

/**
 * Download a @tonejs/midi Midi object as a .mid file.
 *
 * @param {import('@tonejs/midi').Midi} midi  - The MIDI object to save
 * @param {string} filename                   - File name (without extension)
 */
export function downloadMidi(midi, filename = 'piano_cover') {
  const safeFilename = filename.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_');
  const midiArray = midi.toArray();
  const blob = new Blob([midiArray], { type: 'audio/midi' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFilename}_piano.mid`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Download raw MusicXML text content as a .musicxml file.
 *
 * @param {string} xmlText - The raw MusicXML string to save
 * @param {string} filename - File name (without extension)
 */
export function downloadMusicXML(xmlText, filename = 'piano_sheet') {
  const safeFilename = filename.replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '_');
  const blob = new Blob([xmlText], { type: 'application/vnd.recordare.musicxml+xml' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `${safeFilename}_piano.musicxml`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
