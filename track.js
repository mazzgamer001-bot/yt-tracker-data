const fs = require('fs');

const API_KEY = process.env.YT_API_KEY;
if (!API_KEY) {
  console.error('Missing YT_API_KEY secret');
  process.exit(1);
}

const CHANNELS = [
  '@wirtzzgta',
  '@gta6-like',
  '@gta-tomik',
  '@gtanexus-y5k',
  '@gta_ginger',
  '@gtavlanen',
  '@gta_peaker',
  '@gtahype7',
  '@gtainferno2',
  'UCVSGuWJwP6mTYnzArippetw', // @gtaheaven05
  'UCR7q5dW4-UJla14ru-aYxmg', // @numberoneson78
  'UCb1U2OyJhkTgDEZCDU4R7Pw', // @zumagtaaa
  'UCI-hrnXll6faF94EbBb_xUQ', // @gtaaura-j3n
];
const VIDEOS = [];
const FILE = 'yt-tracker-backup.json';

let S = {
  key: '', items: [], channels: [], snaps: {}, likesComments: {}, meta: {},
  int: 10, lo: 2.15, hi: 2.85, thr: 8, mode: 'stepped', autoPrem: true, run: false
};

if (fs.existsSync(FILE)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    S = Object.assign(S, parsed);
  } catch (e) {
    console.error('Backup parse failed, keeping defaults:', e.message);
  }
}

S.items = Array.isArray(S.items) ? S.items : [];
S.channels = Array.isArray(S.channels) ? S.channels : [];
S.snaps = S.snaps && typeof S.snaps === 'object' ? S.snaps : {};
S.likesComments = S.likesComments && typeof S.likesComments === 'object' ? S.likesComments : {};
S.meta = S.meta && typeof S.meta === 'object' ? S.meta : {};

let apiCalls = 0;
let apiErrors = 0;

async function api(path, params) {
  apiCalls++;
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  params.key = API_KEY;
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);

  const res = await fetch(u);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    apiErrors++;
    const msg = (j.error && j.error.message) || `HTTP ${res.status}`;
    throw new Error(`${path}: ${msg}`);
  }
  return j;
}

async function resolveChannel(handle) {
  const clean = handle.trim();
  if (!clean) return null;
  const isId = /^UC[\w-]{22}$/.test(clean);
  const r = await api('channels', {
    part: 'contentDetails,snippet',
    ...(isId ? { id: clean } : { forHandle: clean.replace(/^@/, '') })
  });
  const c = r.items && r.items[0];
  if (!c) return null;
  return {
    id: c.id,
    title: c.snippet.title,
    up: c.contentDetails.relatedPlaylists.uploads
  };
}

async function main() {
  const itemSet = new Set(S.items);
  const newlyAdded = [];

  // 1. Seed manual IDs if any
  for (const id of VIDEOS) {
    if (id && !itemSet.has(id)) {
      itemSet.add(id);
      S.items.unshift(id);
      newlyAdded.push(id);
    }
  }

  // 2. Resolve missing channels (and repair any entry missing `up`)
  for (const handle of CHANNELS) {
    const clean = handle.trim();
    if (!clean) continue;
    const isId = /^UC[\w-]{22}$/.test(clean);
    const existing = isId
      ? S.channels.find(x => x.id === clean)
      : S.channels.find(x => x.title && clean.toLowerCase().includes(x.title.toLowerCase().replace(/\s+/g, '')));

    if (existing && existing.up) continue;

    try {
      const resolved = await resolveChannel(clean);
      if (resolved) {
        const idx = S.channels.findIndex(x => x.id === resolved.id);
        if (idx >= 0) S.channels[idx] = resolved;
        else S.channels.push(resolved);
      }
    } catch (e) {
      console.warn('Channel resolve error:', clean, e.message);
    }
  }

  // 3. Auto-discover latest uploads per channel & prepend new IDs
  for (const c of S.channels) {
    if (!c.up) continue;
    try {
      const r = await api('playlistItems', {
        part: 'contentDetails,snippet',
        playlistId: c.up,
        maxResults: 25
      });
      const entries = (r.items || [])
        .map(i => ({
          id: i.contentDetails && i.contentDetails.videoId,
          pub: i.snippet && i.snippet.publishedAt || ''
        }))
        .filter(x => x.id);

      // Process oldest-to-newest of the batch when unshifting so newest stays first
      for (const entry of entries.reverse()) {
        if (!itemSet.has(entry.id)) {
          itemSet.add(entry.id);
          S.items.unshift(entry.id);
          newlyAdded.push(`${c.title}:${entry.id}`);
        }
      }
    } catch (e) {
      console.warn(`Uploads fetch failed for ${c.title}:`, e.message);
    }
  }

  console.log(`New videos added (${newlyAdded.length}):`, newlyAdded);

  // 4. Snapshot stats in batches of 50 (skip failing batch instead of aborting)
  const now = Date.now();
  for (let i = 0; i < S.items.length; i += 50) {
    const chunk = S.items.slice(i, i + 50);
    if (!chunk.length) continue;
    try {
      const r = await api('videos', {
        part: 'snippet,statistics,liveStreamingDetails',
        id: chunk.join(',')
      });
      for (const v of (r.items || [])) {
        const s = v.statistics || {};
        const l = v.liveStreamingDetails;
        const thumbs = (v.snippet && v.snippet.thumbnails) || {};
        const views = +s.viewCount || 0;
        const likes = +s.likeCount || 0;
        const comments = +s.commentCount || 0;

        (S.snaps[v.id] = S.snaps[v.id] || []).push([now, views, likes, comments]);
        S.snaps[v.id].sort((a, b) => a[0] - b[0]);
        if (S.snaps[v.id].length > 2500) S.snaps[v.id].shift();

        (S.likesComments[v.id] = S.likesComments[v.id] || []).push([now, likes, comments]);
        S.likesComments[v.id].sort((a, b) => a[0] - b[0]);
        if (S.likesComments[v.id].length > 2500) S.likesComments[v.id].shift();

        S.meta[v.id] = {
          t: v.snippet.title,
          ch: v.snippet.channelTitle,
          cid: v.snippet.channelId,
          th: (thumbs.medium || thumbs.high || thumbs.default || {}).url || '',
          pub: v.snippet.publishedAt,
          ph: l ? (l.actualEndTime ? 'Was premiere' : l.actualStartTime ? 'Live now' : 'Upcoming premiere') : '',
          prem: l ? (l.actualStartTime || l.scheduledStartTime || null) : null,
          hid: s.likeCount === undefined
        };
      }
    } catch (e) {
      console.warn(`videos batch ${i} failed:`, e.message);
    }
  }

  // Only fail the workflow if ZERO API calls succeeded (e.g., quota/key dead)
  if (apiCalls > 0 && apiErrors >= apiCalls) {
    throw new Error('All YouTube API calls failed (check YT_API_KEY or daily quota).');
  }

  S.key = '';
  fs.writeFileSync(FILE, JSON.stringify(S, null, 2));
  console.log(`Saved ${S.items.length} videos at ${new Date(now).toISOString()}`);
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
