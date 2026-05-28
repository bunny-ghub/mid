/**
 * main.js — SongToMIDI App Entry Point
 *
 * Three conversion modes:
 *   🎧 Audio Upload  — upload any audio file, run AI (basic-pitch), download .mid
 *   ⚡ Stream Preview — select a song → iTunes 30s preview auto-fetched → AI → .mid
 *   🎼 Piano Sheet   — upload MusicXML file → instant parse → download .mid (no AI)
 */

import './style.css';
import { searchSongs, getCoverArt, debounce } from './search.js';
import { processAudioFile } from './audioProcessor.js';
import { buildPianoMidi, estimateBPM } from './midiBuilder.js';
import { downloadMidi, downloadMusicXML } from './downloader.js';
import { fetchItunesPreview, fetchPreviewAudio } from './itunesSearch.js';
import { parseMusicXML, getMusicXMLMeta } from './sheetProcessor.js';
import { convertPdfToNotes } from './pdfOmrEngine.js';

// ════════════════════════════════════════════════════════════════════════
// State
// ════════════════════════════════════════════════════════════════════════
const state = {
  selectedSong:   null,   // { id, title, artist, releaseId, duration, durationMs }
  selectedFile:   null,   // File object (audio upload mode)
  itunesTrack:    null,   // { previewUrl, artworkUrl, trackName, artistName }
  sheetFile:      null,   // File object (sheet mode)
  sheetXmlText:   null,   // raw MusicXML string
  omrXmlText:     null,   // custom scanned OMR MusicXML string
  midiResult:     null,   // { midi, stats }
  activeMode:     'audio',// 'audio' | 'preview' | 'sheet'
};

// ════════════════════════════════════════════════════════════════════════
// DOM refs
// ════════════════════════════════════════════════════════════════════════
const $ = (id) => document.getElementById(id);

const searchInput         = $('search-input');
const searchClear         = $('search-clear');
const suggestionsDropdown = $('suggestions-dropdown');
const suggestionsList     = $('suggestions-list');
const suggestionsLoading  = $('suggestions-loading');
const suggestionsEmpty    = $('suggestions-empty');

const songCard     = $('song-card');
const songArt      = $('song-art');
const songTitle    = $('song-title');
const songArtist   = $('song-artist');
const songDuration = $('song-duration');
const songAlbum    = $('song-album');

const uploadSection = $('upload-section');

// Mode tabs
const tabAudio   = $('tab-audio');
const tabPreview = $('tab-preview');
const tabSheet   = $('tab-sheet');
const panelAudio   = $('panel-audio');
const panelPreview = $('panel-preview');
const panelSheet   = $('panel-sheet');

// Audio upload panel
const uploadZone  = $('upload-zone');
const browseBtn   = $('browse-btn');
const fileInput   = $('file-input');
const fileInfo    = $('file-info');
const fileName    = $('file-name');
const fileSize    = $('file-size');
const generateBtn = $('generate-btn');

// Preview panel
const previewCard        = $('preview-card');
const previewArt         = $('preview-art');
const previewName        = $('preview-name');
const previewArtist      = $('preview-artist');
const previewError       = $('preview-error');
const previewGenerateBtn = $('preview-generate-btn');

// Sheet panel
const sheetUploadZone  = $('sheet-upload-zone');
const sheetBrowseBtn   = $('sheet-browse-btn');
const sheetFileInput   = $('sheet-file-input');
const sheetInfoCard    = $('sheet-info-card');
const sheetInfoTitle   = $('sheet-info-title');
const sheetInfoMeta    = $('sheet-info-meta');
const sheetGenerateBtn = $('sheet-generate-btn');

// PDF refs
const pdfPreviewGallery = $('pdf-preview-gallery');
const pdfFileName       = $('pdf-file-name');
const pdfPagesScroll    = $('pdf-pages-scroll');
const pdfCloseBtn       = $('pdf-close-btn');
const pdfOmrGuide       = $('pdf-omr-guide');
const pdfScanBtn        = $('pdf-scan-btn');
const downloadXmlBtn    = $('download-xml-btn');

// Processing + download
const processingPanel  = $('processing-panel');
const processingStage  = $('processing-stage');
const progressFill     = $('progress-fill');
const progressPct      = $('progress-pct');
const progressBarWrap  = $('progress-bar-wrapper');
const downloadPanel    = $('download-panel');
const downloadSubtitle = $('download-subtitle');
const downloadBtn      = $('download-btn');
const convertAgainBtn  = $('convert-again-btn');

const statNotes    = $('stat-notes');
const statDuration = $('stat-duration');
const statBpm      = $('stat-bpm');
const statLeft     = $('stat-left');
const statRight    = $('stat-right');

const pianoRollCanvas = $('pianoRollCanvas');
const rollCtx = pianoRollCanvas?.getContext('2d');

// ════════════════════════════════════════════════════════════════════════
// Piano Keys Banner (decorative)
// ════════════════════════════════════════════════════════════════════════
function buildPianoBanner() {
  const container = $('pianoKeys');
  if (!container) return;
  const pattern = [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0];
  for (let oct = 0; oct < 3; oct++) {
    pattern.forEach((isBlack) => {
      const key = document.createElement('div');
      key.className = isBlack ? 'key-black' : 'key-white';
      container.appendChild(key);
    });
  }
  setInterval(() => {
    const keys = container.querySelectorAll('.key-white, .key-black');
    keys.forEach((k) => k.classList.remove('active'));
    const count = Math.floor(Math.random() * 3) + 1;
    for (let i = 0; i < count; i++) {
      const idx = Math.floor(Math.random() * keys.length);
      keys[idx]?.classList.add('active');
    }
  }, 600);
}

// ════════════════════════════════════════════════════════════════════════
// Floating Notes Animation
// ════════════════════════════════════════════════════════════════════════
function spawnFloatingNotes() {
  const container = $('floatNotes');
  if (!container) return;
  const noteChars = ['♩', '♪', '♫', '♬', '𝅗𝅥', '𝅘𝅥𝅯'];
  setInterval(() => {
    const note = document.createElement('div');
    note.className = 'float-note';
    note.textContent = noteChars[Math.floor(Math.random() * noteChars.length)];
    note.style.left = `${Math.random() * 100}%`;
    note.style.bottom = `${Math.random() * 30}%`;
    note.style.animationDuration = `${4 + Math.random() * 4}s`;
    note.style.animationDelay = `${Math.random() * 2}s`;
    note.style.fontSize = `${16 + Math.random() * 16}px`;
    container.appendChild(note);
    setTimeout(() => note.remove(), 8000);
  }, 1800);
}

// ════════════════════════════════════════════════════════════════════════
// Mode Tab Switching
// ════════════════════════════════════════════════════════════════════════
function switchMode(mode) {
  state.activeMode = mode;

  [tabAudio, tabPreview, tabSheet].forEach((t) => {
    t.classList.remove('active');
    t.setAttribute('aria-selected', 'false');
  });
  [panelAudio, panelPreview, panelSheet].forEach((p) => p.classList.remove('active'));

  if (mode === 'audio') {
    tabAudio.classList.add('active');   tabAudio.setAttribute('aria-selected', 'true');
    panelAudio.classList.add('active');
  } else if (mode === 'preview') {
    tabPreview.classList.add('active'); tabPreview.setAttribute('aria-selected', 'true');
    panelPreview.classList.add('active');
  } else if (mode === 'sheet') {
    tabSheet.classList.add('active');   tabSheet.setAttribute('aria-selected', 'true');
    panelSheet.classList.add('active');
  }
}

tabAudio.addEventListener('click',   () => switchMode('audio'));
tabPreview.addEventListener('click', () => switchMode('preview'));
tabSheet.addEventListener('click',   () => switchMode('sheet'));

// ════════════════════════════════════════════════════════════════════════
// Search / Autocomplete
// ════════════════════════════════════════════════════════════════════════
let focusedSuggestionIndex = -1;
let currentSuggestions = [];

function openDropdown()  { suggestionsDropdown.classList.add('open');    searchInput.closest('.search-box')?.setAttribute('aria-expanded', 'true'); }
function closeDropdown() { suggestionsDropdown.classList.remove('open'); searchInput.closest('.search-box')?.setAttribute('aria-expanded', 'false'); focusedSuggestionIndex = -1; }

function showLoading() {
  suggestionsList.innerHTML = '';
  suggestionsLoading.style.display = 'flex';
  suggestionsEmpty.style.display = 'none';
  openDropdown();
}

function showSuggestions(songs) {
  suggestionsLoading.style.display = 'none';
  suggestionsEmpty.style.display = 'none';
  suggestionsList.innerHTML = '';
  currentSuggestions = songs;

  if (!songs.length) { suggestionsEmpty.style.display = 'flex'; openDropdown(); return; }

  songs.forEach((song, idx) => {
    const li = document.createElement('li');
    li.className = 'suggestion-item';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    li.setAttribute('data-index', idx);
    li.id = `suggestion-${idx}`;

    li.innerHTML = `
      <div class="suggestion-art" data-release="${song.releaseId || ''}">🎵</div>
      <div class="suggestion-info">
        <div class="suggestion-title">${escapeHTML(song.title)}</div>
        <div class="suggestion-meta">${escapeHTML(song.artist)} ${song.releaseName ? '· ' + escapeHTML(song.releaseName) : ''}</div>
      </div>
      <div class="suggestion-duration">${song.duration}</div>
    `;

    li.addEventListener('click', () => selectSong(song, li));
    li.addEventListener('mouseenter', () => { focusedSuggestionIndex = idx; highlightFocused(); });
    suggestionsList.appendChild(li);

    if (song.releaseId) {
      loadArtIntoSuggestion(li.querySelector('.suggestion-art'), song.releaseId);
    }
  });

  openDropdown();
}

async function loadArtIntoSuggestion(artEl, releaseId) {
  const url = await getCoverArt(releaseId);
  if (url && artEl) artEl.innerHTML = `<img src="${url}" alt="Album art" loading="lazy" />`;
}

function highlightFocused() {
  document.querySelectorAll('.suggestion-item').forEach((el, i) => {
    el.classList.toggle('focused', i === focusedSuggestionIndex);
    if (i === focusedSuggestionIndex) el.scrollIntoView({ block: 'nearest' });
  });
}

const debouncedSearch = debounce(async (query) => {
  if (!query || query.trim().length < 2) { closeDropdown(); return; }
  showLoading();
  try {
    const songs = await searchSongs(query, 8);
    showSuggestions(songs);
  } catch (err) {
    console.error('Search error:', err);
    suggestionsLoading.style.display = 'none';
    suggestionsEmpty.style.display = 'flex';
    suggestionsEmpty.textContent = '⚠️ Search temporarily unavailable. Try again.';
  }
}, 450);

searchInput.addEventListener('input', (e) => {
  const v = e.target.value;
  searchClear.classList.toggle('visible', v.length > 0);
  debouncedSearch(v);
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  closeDropdown();
  searchInput.focus();
});

searchInput.addEventListener('keydown', (e) => {
  const items = document.querySelectorAll('.suggestion-item');
  if (!suggestionsDropdown.classList.contains('open')) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); focusedSuggestionIndex = Math.min(focusedSuggestionIndex + 1, items.length - 1); highlightFocused(); }
  else if (e.key === 'ArrowUp')  { e.preventDefault(); focusedSuggestionIndex = Math.max(focusedSuggestionIndex - 1, -1); highlightFocused(); }
  else if (e.key === 'Enter')    { e.preventDefault(); if (focusedSuggestionIndex >= 0 && currentSuggestions[focusedSuggestionIndex]) selectSong(currentSuggestions[focusedSuggestionIndex], items[focusedSuggestionIndex]); }
  else if (e.key === 'Escape')   { closeDropdown(); }
});

document.addEventListener('click', (e) => { if (!e.target.closest('.search-section')) closeDropdown(); });

// ════════════════════════════════════════════════════════════════════════
// Song Selection
// ════════════════════════════════════════════════════════════════════════
async function selectSong(song, listItemEl) {
  state.selectedSong = song;
  state.itunesTrack  = null;
  closeDropdown();
  searchInput.value = song.title;
  searchClear.classList.add('visible');

  songTitle.textContent   = song.title;
  songArtist.textContent  = song.artist || 'Unknown Artist';
  songDuration.textContent = song.duration || '--:--';
  songAlbum.textContent   = song.releaseName || '';
  songArt.innerHTML = '🎵';

  songCard.classList.add('visible');
  uploadSection.classList.add('visible');
  downloadPanel.classList.remove('visible');
  processingPanel.classList.remove('visible');
  state.midiResult = null;

  // Cover art for song card
  if (song.releaseId) {
    getCoverArt(song.releaseId).then((url) => {
      if (url) songArt.innerHTML = `<img src="${url}" alt="${escapeHTML(song.title)} album art" />`;
    });
  }

  uploadSection.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  // ── Background: fetch iTunes preview for Stream Preview mode ──────────
  resetPreviewPanel();
  const itunesQuery = `${song.title} ${song.artist}`;
  fetchItunesPreview(itunesQuery).then((track) => {
    state.itunesTrack = track;
    if (track) {
      showPreviewReady(track);
    } else {
      previewCard.classList.add('error');
    }
  });
}

function resetPreviewPanel() {
  previewCard.classList.remove('loaded', 'error');
  previewGenerateBtn.disabled = true;
}

function showPreviewReady(track) {
  previewCard.classList.add('loaded');
  previewArt.innerHTML = track.artworkUrl
    ? `<img src="${track.artworkUrl}" alt="Album art" />`
    : '🎵';
  previewName.textContent   = track.trackName;
  previewArtist.textContent = track.artistName;
  previewGenerateBtn.disabled = false;
}

// ════════════════════════════════════════════════════════════════════════
// Audio Upload (Mode 1)
// ════════════════════════════════════════════════════════════════════════
browseBtn.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') fileInput.click(); });

fileInput.addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) handleAudioFile(f);
});

uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('drag-over'); });
uploadZone.addEventListener('dragleave', (e) => { if (!uploadZone.contains(e.relatedTarget)) uploadZone.classList.remove('drag-over'); });
uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadZone.classList.remove('drag-over');
  const f = e.dataTransfer.files?.[0];
  if (f && (f.type.startsWith('audio/') || /\.(mp3|wav|flac|m4a|ogg|aac)$/i.test(f.name || ''))) {
    handleAudioFile(f);
  } else {
    alert('Please drop an audio file (MP3, WAV, FLAC, M4A, OGG, AAC).');
  }
});

function handleAudioFile(file) {
  state.selectedFile = file;
  fileName.textContent = file.name;
  fileSize.textContent = formatBytes(file.size);
  fileInfo.classList.add('visible');
  generateBtn.disabled = false;
  generateBtn.setAttribute('aria-disabled', 'false');
}

generateBtn.addEventListener('click', () => startGeneration('audio'));

// ════════════════════════════════════════════════════════════════════════
// Sheet Music Upload (Mode 3)
// ════════════════════════════════════════════════════════════════════════
sheetBrowseBtn.addEventListener('click', () => sheetFileInput.click());
sheetUploadZone.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') sheetFileInput.click(); });

sheetFileInput.addEventListener('change', (e) => {
  const f = e.target.files?.[0];
  if (f) handleSheetFile(f);
});

sheetUploadZone.addEventListener('dragover', (e) => { e.preventDefault(); sheetUploadZone.classList.add('drag-over'); });
sheetUploadZone.addEventListener('dragleave', (e) => { if (!sheetUploadZone.contains(e.relatedTarget)) sheetUploadZone.classList.remove('drag-over'); });
sheetUploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  sheetUploadZone.classList.remove('drag-over');
  const f = e.dataTransfer.files?.[0];
  if (f) handleSheetFile(f);
  else alert('Please drop a PDF sheet music or MusicXML (.xml / .musicxml) file.');
});

// Close/Remove PDF logic
pdfCloseBtn.addEventListener('click', () => {
  state.sheetFile = null;
  state.sheetXmlText = null;
  state.omrXmlText = null;
  sheetFileInput.value = '';
  pdfPreviewGallery.style.display = 'none';
  pdfOmrGuide.style.display = 'none';
  sheetUploadZone.style.display = 'flex';
  sheetInfoCard.classList.remove('visible');
  sheetGenerateBtn.disabled = true;
  sheetGenerateBtn.setAttribute('aria-disabled', 'true');
});

// Trigger Custom Offline PDF-to-MIDI OMR Scanner
pdfScanBtn.addEventListener('click', () => startGeneration('pdf'));

async function handleSheetFile(file) {
  state.sheetFile = file;
  
  // Clear any existing preview panels or states
  pdfPreviewGallery.style.display = 'none';
  pdfOmrGuide.style.display = 'none';
  sheetInfoCard.classList.remove('visible');
  sheetGenerateBtn.disabled = true;
  sheetGenerateBtn.setAttribute('aria-disabled', 'true');

  const isPdf = file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';

  if (isPdf) {
    try {
      sheetUploadZone.style.display = 'none';
      pdfFileName.textContent = file.name;
      pdfPreviewGallery.style.display = 'block';
      pdfPagesScroll.innerHTML = '<div style="color:var(--text-secondary);font-size:14px;padding:20px;text-align:center;">⌛ Rendering PDF sheet music pages...</div>';
      
      const pdfjsLib = window.pdfjsLib;
      if (!pdfjsLib) {
        throw new Error('PDF.js library did not load correctly. Please check your internet connection.');
      }
      
      // Setup worker
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
      
      const arrayBuffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      
      pdfPagesScroll.innerHTML = '';
      
      // Render first 10 pages for top performance
      const maxPages = Math.min(pdf.numPages, 10);
      for (let i = 1; i <= maxPages; i++) {
        const page = await pdf.getPage(i);
        
        const wrapper = document.createElement('div');
        wrapper.className = 'pdf-page-wrapper';
        
        const canvas = document.createElement('canvas');
        canvas.className = 'pdf-page-canvas';
        
        wrapper.appendChild(canvas);
        pdfPagesScroll.appendChild(wrapper);
        
        // Render at high resolution viewport scale
        const viewport = page.getViewport({ scale: 1.5 });
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        
        const renderContext = {
          canvasContext: canvas.getContext('2d'),
          viewport: viewport
        };
        await page.render(renderContext).promise;
      }
      
      // Show OMR Step Guide below rendered pages
      pdfOmrGuide.style.display = 'block';
      pdfOmrGuide.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      
    } catch (err) {
      console.error('PDF rendering failed:', err);
      pdfPagesScroll.innerHTML = `<div style="color:#ef4444;font-size:13px;padding:20px;text-align:center;">⚠️ Failed to render PDF preview: ${escapeHTML(err.message)}</div>`;
      sheetUploadZone.style.display = 'flex';
      pdfOmrGuide.style.display = 'none';
      alert('Could not render PDF. It may be password-protected or corrupted. Error: ' + err.message);
    }
  } else {
    // Process standard MusicXML files
    try {
      sheetUploadZone.style.display = 'flex';
      const text = await file.text();
      state.sheetXmlText = text;
      const meta = getMusicXMLMeta(text);
      sheetInfoTitle.textContent = meta.title || file.name.replace(/\.[^.]+$/, '');
      sheetInfoMeta.textContent  = `${meta.measures} measures · ${meta.parts} part${meta.parts !== 1 ? 's' : ''}${meta.composer ? ' · ' + meta.composer : ''}`;
      sheetInfoCard.classList.add('visible');
      sheetGenerateBtn.disabled = false;
      sheetGenerateBtn.setAttribute('aria-disabled', 'false');
    } catch (err) {
      alert('Could not read MusicXML file. Ensure it is exported as a valid uncompressed XML/MusicXML file. Error: ' + err.message);
    }
  }
}

sheetGenerateBtn.addEventListener('click', () => startGeneration('sheet'));

// ════════════════════════════════════════════════════════════════════════
// Preview Generate (Mode 2)
// ════════════════════════════════════════════════════════════════════════
previewGenerateBtn.addEventListener('click', () => startGeneration('preview'));

// ════════════════════════════════════════════════════════════════════════
// Central Generation Router
// ════════════════════════════════════════════════════════════════════════
async function startGeneration(mode) {
  // Show processing panel
  uploadSection.classList.remove('visible');
  songCard.classList.remove('visible');
  downloadPanel.classList.remove('visible');
  processingPanel.classList.add('visible');
  processingPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  setProgress(0, 'Starting…');
  clearPianoRoll();

  try {
    let noteEvents;
    let songName;
    let bpm = 120;

    if (mode === 'sheet') {
      // ── Piano Sheet mode: parse MusicXML directly (no AI) ─────────────
      songName = state.selectedSong?.title || state.sheetFile?.name?.replace(/\.[^.]+$/, '') || 'Sheet Music';
      setProgress(10, 'Reading MusicXML file…');

      const { noteEvents: sheetNotes, bpm: sheetBpm, title } = parseMusicXML(state.sheetXmlText);
      noteEvents = sheetNotes;
      bpm = sheetBpm;
      if (title && title !== 'Sheet Music') songName = title;

      setProgress(60, `Parsed ${noteEvents.length} notes…`);
      await new Promise((r) => setTimeout(r, 300)); // brief pause for UX
      setProgress(95, 'Building MIDI tracks…');

    } else if (mode === 'preview') {
      // ── Preview mode: fetch iTunes 30s preview → AI pipeline ──────────
      if (!state.itunesTrack?.previewUrl) throw new Error('No preview URL available. Please select a song first.');
      songName = state.selectedSong?.title || state.itunesTrack.trackName || 'Preview';

      setProgress(5, 'Downloading 30-second preview…');
      const arrayBuffer = await fetchPreviewAudio(
        state.itunesTrack.previewUrl,
        (pct) => setProgress(Math.round(5 + pct * 0.1), `Downloading preview… ${pct}%`),
      );

      setProgress(15, 'Decoding preview audio…');
      // Convert ArrayBuffer to File-like for processAudioFile
      const blob = new Blob([arrayBuffer], { type: 'audio/mpeg' });
      const fakeFile = new File([blob], `${songName}.mp3`, { type: 'audio/mpeg' });

      noteEvents = await processAudioFile(fakeFile, (pct, label) => {
        setProgress(15 + Math.round(pct * 0.82), label);
        if (pct > 20 && pct < 95) drawPianoRollFrame();
      });

    } else if (mode === 'pdf') {
      // ── Custom OMR PDF mode: scan rendered canvas pixels locally ────────
      songName = state.selectedSong?.title || state.sheetFile?.name?.replace(/\.[^.]+$/, '') || 'Sheet Music';
      setProgress(5, 'Extracting PDF page buffers...');
      
      const canvases = Array.from(pdfPagesScroll.querySelectorAll('canvas'));
      if (!canvases.length) {
        throw new Error('No PDF pages rendered yet. Please wait for pages to load or re-upload.');
      }
      
      setProgress(15, 'Running custom offline note scanner...');
      const { noteEvents: detectedNotes, musicXml } = await convertPdfToNotes(canvases, (pct, stage) => {
        setProgress(15 + Math.round(pct * 0.75), stage);
      });
      
      noteEvents = detectedNotes;
      state.omrXmlText = musicXml;
      
      setProgress(92, `Extracted ${noteEvents.length} notes from sheet music...`);
      await new Promise((r) => setTimeout(r, 450));
      setProgress(96, 'Assembling grand piano MIDI...');

    } else {
      // ── Audio Upload mode: standard AI pipeline ────────────────────────
      if (!state.selectedFile) return;
      songName = state.selectedSong?.title || state.selectedFile.name.replace(/\.[^.]+$/, '');

      noteEvents = await processAudioFile(state.selectedFile, (pct, label) => {
        setProgress(pct, label);
        if (pct > 20 && pct < 95) drawPianoRollFrame();
      });
    }

    setProgress(98, 'Building piano arrangement…');

    if (mode !== 'sheet' && mode !== 'pdf') bpm = estimateBPM(noteEvents);
    const { midi, stats } = buildPianoMidi(noteEvents, songName, bpm);
    state.midiResult = { midi, stats, noteEvents, songName };

    setProgress(100, 'Done!');
    drawCompletePianoRoll(noteEvents);
    setTimeout(() => showDownloadPanel(stats, songName), 600);

  } catch (err) {
    console.error('Generation error:', err);
    processingPanel.classList.remove('visible');
    uploadSection.classList.add('visible');
    songCard.classList.add('visible');

    const errDiv = document.createElement('div');
    errDiv.style.cssText = 'background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:12px;padding:16px;margin-top:12px;font-size:14px;color:#f87171;';
    errDiv.innerHTML = `⚠️ <strong>Conversion failed:</strong> ${escapeHTML(err.message || 'Unknown error')}. Please try again.`;
    uploadSection.appendChild(errDiv);
    setTimeout(() => errDiv.remove(), 8000);
  }
}

function setProgress(pct, label) {
  progressFill.style.width = `${pct}%`;
  progressPct.textContent = `${Math.round(pct)}%`;
  processingStage.textContent = label;
  progressBarWrap.setAttribute('aria-valuenow', Math.round(pct));
}

// ════════════════════════════════════════════════════════════════════════
// Piano Roll Canvas
// ════════════════════════════════════════════════════════════════════════
function resizeCanvas() {
  if (!pianoRollCanvas) return;
  pianoRollCanvas.width  = pianoRollCanvas.offsetWidth  * window.devicePixelRatio;
  pianoRollCanvas.height = pianoRollCanvas.offsetHeight * window.devicePixelRatio;
  if (rollCtx) rollCtx.scale(window.devicePixelRatio, window.devicePixelRatio);
}

function clearPianoRoll() {
  if (!rollCtx || !pianoRollCanvas) return;
  resizeCanvas();
  const w = pianoRollCanvas.offsetWidth;
  const h = pianoRollCanvas.offsetHeight;
  rollCtx.fillStyle = 'rgba(0,0,0,0.3)';
  rollCtx.fillRect(0, 0, w, h);
  rollCtx.strokeStyle = 'rgba(255,255,255,0.05)';
  rollCtx.lineWidth = 1;
  for (let i = 0; i < 8; i++) {
    const y = (h / 8) * i;
    rollCtx.beginPath(); rollCtx.moveTo(0, y); rollCtx.lineTo(w, y); rollCtx.stroke();
  }
}

function drawCompletePianoRoll(noteEvents) {
  if (!rollCtx || !noteEvents?.length || !pianoRollCanvas) return;
  resizeCanvas();
  const w = pianoRollCanvas.offsetWidth;
  const h = pianoRollCanvas.offsetHeight;
  rollCtx.fillStyle = 'rgba(0,0,0,0.5)';
  rollCtx.fillRect(0, 0, w, h);

  const maxTime    = Math.max(...noteEvents.map((e) => e.startTimeSeconds + (e.durationSeconds || 0)));
  const pitchRange = 88;

  for (const event of noteEvents) {
    const pitch = event.pitchMidi;
    if (pitch < 21 || pitch > 108) continue;
    const x     = (event.startTimeSeconds / maxTime) * w;
    const noteW = Math.max(2, (event.durationSeconds / maxTime) * w);
    const y     = h - ((pitch - 21) / pitchRange) * h;
    const noteH = Math.max(2, h / pitchRange);
    const amp   = event.amplitude ?? 0.8;

    rollCtx.globalAlpha = 0.6 + amp * 0.4;
    rollCtx.fillStyle = pitch >= 60
      ? `hsl(270, 80%, ${50 + amp * 30}%)`
      : `hsl(245, 70%, ${45 + amp * 25}%)`;
    rollCtx.beginPath();
    rollCtx.roundRect(x, y - noteH / 2, noteW, noteH, 1);
    rollCtx.fill();
  }
  rollCtx.globalAlpha = 1;
}

function drawPianoRollFrame() {
  if (!rollCtx || !pianoRollCanvas) return;
  const w = pianoRollCanvas.offsetWidth;
  const h = pianoRollCanvas.offsetHeight;
  rollCtx.fillStyle = 'rgba(0,0,0,0.05)';
  rollCtx.fillRect(0, 0, w, h);
  for (let i = 0; i < 3; i++) {
    const x = Math.random() * w;
    rollCtx.globalAlpha = 0.3 + Math.random() * 0.7;
    rollCtx.fillStyle = Math.random() > 0.5 ? '#a855f7' : '#6366f1';
    rollCtx.fillRect(x, Math.random() * h, 4 + Math.random() * 20, 2 + Math.random() * 4);
  }
  rollCtx.globalAlpha = 1;
}

// ════════════════════════════════════════════════════════════════════════
// Download Panel
// ════════════════════════════════════════════════════════════════════════
function showDownloadPanel(stats, songName) {
  processingPanel.classList.remove('visible');
  downloadPanel.classList.add('visible');
  statNotes.textContent    = stats.totalNotes.toLocaleString();
  statDuration.textContent = formatSeconds(stats.durationSec);
  statBpm.textContent      = stats.bpm;
  statLeft.textContent     = stats.leftHandNotes.toLocaleString();
  statRight.textContent    = stats.rightHandNotes.toLocaleString();
  downloadSubtitle.textContent = `"${songName}" — Piano arrangement ready`;

  // Dynamically toggle MusicXML download option
  if (state.omrXmlText || state.sheetXmlText) {
    downloadXmlBtn.style.display = 'block';
  } else {
    downloadXmlBtn.style.display = 'none';
  }

  downloadPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

downloadBtn.addEventListener('click', () => {
  if (!state.midiResult) return;
  downloadMidi(state.midiResult.midi, state.midiResult.songName);
  downloadBtn.textContent = '✅ Downloaded MIDI!';
  setTimeout(() => { downloadBtn.innerHTML = '<span>⬇️</span> Download Piano .mid File'; }, 2500);
});

downloadXmlBtn.addEventListener('click', () => {
  const xml = state.omrXmlText || state.sheetXmlText;
  if (!xml) return;
  downloadMusicXML(xml, state.midiResult?.songName || 'sheet_music');
  downloadXmlBtn.textContent = '✅ Downloaded MusicXML!';
  setTimeout(() => { downloadXmlBtn.innerHTML = '<span>🎼</span> Download Sheet .musicxml File'; }, 2500);
});

convertAgainBtn.addEventListener('click', resetApp);

function resetApp() {
  state.selectedSong = null; state.selectedFile = null; state.midiResult = null;
  state.itunesTrack = null; state.sheetFile = null; state.sheetXmlText = null;

  searchInput.value = '';
  searchClear.classList.remove('visible');
  fileInput.value = ''; fileInfo.classList.remove('visible');
  generateBtn.disabled = true;
  sheetFileInput.value = ''; sheetInfoCard.classList.remove('visible');
  sheetGenerateBtn.disabled = true;
  previewCard.classList.remove('loaded', 'error');
  previewGenerateBtn.disabled = true;

  // Clear PDF UI
  pdfPreviewGallery.style.display = 'none';
  pdfOmrGuide.style.display = 'none';
  sheetUploadZone.style.display = 'flex';
  pdfPagesScroll.innerHTML = '';

  songCard.classList.remove('visible');
  uploadSection.classList.remove('visible');
  processingPanel.classList.remove('visible');
  downloadPanel.classList.remove('visible');

  switchMode('audio');
  clearPianoRoll();
  setProgress(0, '');
  searchInput.focus();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ════════════════════════════════════════════════════════════════════════
// Utilities
// ════════════════════════════════════════════════════════════════════════
function escapeHTML(str) {
  return String(str ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatSeconds(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

// ════════════════════════════════════════════════════════════════════════
// Init
// ════════════════════════════════════════════════════════════════════════
buildPianoBanner();
spawnFloatingNotes();
clearPianoRoll();
window.addEventListener('resize', () => { resizeCanvas(); clearPianoRoll(); });
