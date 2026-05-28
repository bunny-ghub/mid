/**
 * search.js — MusicBrainz API integration for song search & autocomplete
 * Free API, no key required, CORS-enabled
 */

const MB_BASE = 'https://musicbrainz.org/ws/2';
const CAA_BASE = 'https://coverartarchive.org/release';
const USER_AGENT = 'SongToMIDI/1.0 (piano-midi-generator)';

// Cache to avoid repeat lookups
const artCache = new Map();

/**
 * Search for recordings (songs) matching the query.
 * Returns up to `limit` results with title, artist, duration, and release info.
 */
export async function searchSongs(query, limit = 8) {
  if (!query || query.trim().length < 2) return [];

  const url = new URL(`${MB_BASE}/recording/`);
  url.searchParams.set('query', query);
  url.searchParams.set('fmt', 'json');
  url.searchParams.set('limit', limit);

  const res = await fetch(url.toString(), {
    headers: { 'User-Agent': USER_AGENT },
  });

  if (!res.ok) throw new Error(`MusicBrainz error: ${res.status}`);

  const data = await res.json();
  const recordings = data.recordings || [];

  return recordings.map((r) => {
    const artistCredit = r['artist-credit'] || [];
    const artist = artistCredit.map((a) => a.name || a.artist?.name || '').join(', ');
    const release = r.releases?.[0];
    const releaseId = release?.id || null;
    const releaseName = release?.title || '';
    const durationMs = r.length || 0;

    return {
      id: r.id,
      title: r.title,
      artist,
      releaseId,
      releaseName,
      durationMs,
      duration: formatDuration(durationMs),
    };
  });
}

/**
 * Fetch cover art URL for a MusicBrainz release ID.
 * Returns a thumbnail URL or null if not available.
 */
export async function getCoverArt(releaseId) {
  if (!releaseId) return null;
  if (artCache.has(releaseId)) return artCache.get(releaseId);

  try {
    const res = await fetch(`${CAA_BASE}/${releaseId}`, {
      headers: { 'User-Agent': USER_AGENT },
    });
    if (!res.ok) {
      artCache.set(releaseId, null);
      return null;
    }
    const data = await res.json();
    const front = data.images?.find((img) => img.front) || data.images?.[0];
    const url = front?.thumbnails?.small || front?.thumbnails?.['250'] || front?.image || null;
    artCache.set(releaseId, url);
    return url;
  } catch {
    artCache.set(releaseId, null);
    return null;
  }
}

/**
 * Debounce helper — returns a debounced version of fn.
 */
export function debounce(fn, delay = 400) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function formatDuration(ms) {
  if (!ms) return '--:--';
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}
