/**
 * itunesSearch.js — Fetch 30-second song previews from iTunes
 *
 * iTunes Search API is free, no API key needed.
 * - The search endpoint doesn't support CORS, so we use JSONP.
 * - Preview MP3 URLs (audio-ssl.itunes.apple.com) DO support CORS,
 *   so we can fetch them as ArrayBuffers directly in the browser.
 *
 * This powers the "Stream Preview" mode — no file upload needed.
 */

/**
 * Search iTunes for a track and return the first result that has a preview URL.
 *
 * @param {string} query  - e.g. "Tum Hi Ho Arijit Singh" or "Shape of You Ed Sheeran"
 * @returns {Promise<ItunesTrack | null>}
 *
 * ItunesTrack: {
 *   previewUrl:  string  — 30-second MP3 stream URL
 *   artworkUrl:  string  — 300×300 artwork image URL
 *   trackName:   string
 *   artistName:  string
 *   albumName:   string
 *   duration:    30       — always 30 seconds
 * }
 */
export function fetchItunesPreview(query) {
  return new Promise((resolve) => {
    // Use a unique callback name to avoid collisions
    const cb  = `__itcb_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const script = document.createElement('script');

    // Timeout after 10s — resolve null so the UI degrades gracefully
    const timer = setTimeout(() => {
      cleanup();
      resolve(null);
    }, 10000);

    function cleanup() {
      clearTimeout(timer);
      delete window[cb];
      script.remove();
    }

    window[cb] = (data) => {
      cleanup();
      // Find first result with a valid preview URL
      const track = (data.results || []).find((r) => r.previewUrl) ?? null;
      if (!track) { resolve(null); return; }

      resolve({
        previewUrl: track.previewUrl,
        // Upgrade artwork from 100×100 to 300×300
        artworkUrl: (track.artworkUrl100 || '').replace('100x100bb', '300x300bb'),
        trackName:  track.trackName  || query,
        artistName: track.artistName || '',
        albumName:  track.collectionName || '',
        duration:   30,
      });
    };

    script.onerror = () => { cleanup(); resolve(null); };
    script.src = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&limit=8&callback=${cb}`;
    document.head.appendChild(script);
  });
}

/**
 * Fetch a 30-second preview MP3 as an ArrayBuffer.
 * iTunes CDN (audio-ssl.itunes.apple.com) sends Access-Control-Allow-Origin: *
 * so this works directly from the browser with no proxy needed.
 *
 * @param {string}   previewUrl
 * @param {Function} onProgress - (percent 0-100) callback
 * @returns {Promise<ArrayBuffer>}
 */
export async function fetchPreviewAudio(previewUrl, onProgress) {
  const res = await fetch(previewUrl);
  if (!res.ok) throw new Error(`Preview download failed (HTTP ${res.status})`);

  // Stream with progress tracking
  const contentLength = res.headers.get('content-length');
  if (!contentLength || !res.body) {
    // Fall back to non-streaming read
    onProgress?.(50);
    const buf = await res.arrayBuffer();
    onProgress?.(100);
    return buf;
  }

  const total = parseInt(contentLength);
  const reader = res.body.getReader();
  const chunks = [];
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onProgress?.(Math.round((received / total) * 100));
  }

  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged.buffer;
}
