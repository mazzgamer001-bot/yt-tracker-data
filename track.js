const fs = require('fs');

const API_KEY = process.env.YT_API_KEY;
if (!API_KEY) {
  console.error('Missing YT_API_KEY secret');
  process.exit(1);
}

// ONLY UC... channel IDs (no @handles)
const CHANNEL_IDS = [
  'UCj9LqhHxYUOU6_J4Z3x7lKw',
  'UCprns1i7QwdOIeTIng_KxGw', // MCQUEEN HYPE
  'UCYxfI1V9g9eMXEucy7hCRkg', // GTA LEXVI NEW ONE
  'UCrfgwNVm6qjuRoD4SJS9OAA', // marina
  'UCT9yEeiwFlbJv22XF6g-MwQ', // gta tomik 2 one
  'UCFoHgeWS2TfEZsms6LHulGw', // gta chief
  'UCzz0lkU8xDWMWkDCdqwpzhg', // GTA BUDDY that guy
  'UCPGVL30Dz32ActO59HmX_nw', // NEW CHANNEL 1
  'UCz34XQUBs7XPOUztR6Jy4jA', // New channel2
  'UCVSGuWJwP6mTYnzArippetw', // @gtaheaven05
  'UCR7q5dW4-UJla14ru-aYxmg', // @numberoneson78
  'UCb1U2OyJhkTgDEZCDU4R7Pw', // @zumagtaaa
  'UCI-hrnXll6faF94EbBb_xUQ', // @gtaaura-j3n
  // Paste Wirtzz GTA's exact UC... ID here if it is not already in S.channels
];

const VIDEOS = [];
const FILE = 'yt-tracker-backup.json';
const MAX_SNAPS = 240; // ~40 hours at 10-min intervals
const MAX_ITEMS = 600; // Keep newest tracked videos to prevent file bloat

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

async function main() {
  const itemSet = new Set(S.items);
  const newlyAdded = [];

  // 1. Seed any manual video IDs at the front
  for (const id of VIDEOS) {
    const cleanId = String(id || '').trim();
    if (cleanId && !itemSet.has(cleanId)) {
      itemSet.add(cleanId);
      S.items.unshift(cleanId);
      newlyAdded.push(`MANUAL:${cleanId}`);
    }
  }

  // 2. Collect ALL UC... IDs (from CHANNEL_IDS + existing S.channels) and refresh uploads playlists
  const allIds = Array.from(new Set([
    ...CHANNEL_IDS.map(x => String(x || '').trim()).filter(x => /^UC[\w-]{22}$/.test(x)),
    ...S.channels.map(x => String((x && x.id) || '').trim()).filter(x => /^UC[\w-]{22}$/.test(x))
  ]));

  const refreshedChannels = [];
  for (let i = 0; i < allIds.length; i += 50) {
    const chunk = allIds.slice(i, i + 50);
    try {
      const r = await api('channels', {
        part: 'contentDetails,snippet',
        id: chunk.join(',')
      });
      for (const c of (r.items || [])) {
        const up = (c.contentDetails && c.contentDetails.relatedPlaylists && c.contentDetails.relatedPlaylists.uploads)
          || ('UU' + c.id.slice(2));
        refreshedChannels.push({
          id: c.id,
          title: (c.snippet && c.snippet.title) || c.id,
          up
        });
      }
    } catch (e) {
      console.warn('channels.list batch failed:', e.message);
    }
  }

  if (refreshedChannels.length) {
    const byId = new Map(S.channels.filter(x => x && x.id).map(x => [x.id, x]));
    for (const ch of refreshedChannels) byId.set(ch.id, ch);
    S.channels = Array.from(byId.values());
  }

  // 3. Pull latest 50 items from each channel's uploads playlist & prepend new IDs
  for (const c of S.channels) {
    const playlistId = c.up || (c.id && c.id.startsWith('UC') ? 'UU' + c.id.slice(2) : '');
    if (!playlistId) continue;
    try {
      const r = await api('playlistItems', {
        part: 'contentDetails,snippet',
        playlistId,
        maxResults: 50
      });
      const ids = (r.items || [])
        .map(i => i.contentDetails && i.contentDetails.videoId)
        .filter(Boolean);

      for (const id of ids.reverse()) {
        if (!itemSet.has(id)) {
          itemSet.add(id);
          S.items.unshift(id);
          newlyAdded.push(`${c.title}:${id}`);
        }
      }
    } catch (e) {
      console.warn(`playlistItems failed for ${c.title} (${playlistId}):`, e.message);
    }
  }

  console.log(`New videos added (${newlyAdded.length}):`, newlyAdded);

  // Cap tracked items & prune orphaned history so JSON stays well under GitHub's 100 MB limit
  if (S.items.length > MAX_ITEMS) {
    S.items = S.items.slice(0, MAX_ITEMS);
  }
  const activeSet = new Set(S.items);
  for (const k of Object.keys(S.snaps)) {
    if (!activeSet.has(k)) delete S.snaps[k];
  }
  for (const k of Object.keys(S.likesComments)) {
    if (!activeSet.has(k)) delete S.likesComments[k];
  }
  for (const k of Object.keys(S.meta)) {
    if (!activeSet.has(k)) delete S.meta[k];
  }

  // 4. Snapshot stats in batches of 50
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

        const snaps = Array.isArray(S.snaps[v.id]) ? S.snaps[v.id] : [];
        snaps.push([now, views, likes, comments]);
        snaps.sort((a, b) => a[0] - b[0]);
        S.snaps[v.id] = snaps.length > MAX_SNAPS ? snaps.slice(-MAX_SNAPS) : snaps;

        const lc = Array.isArray(S.likesComments[v.id]) ? S.likesComments[v.id] : [];
        lc.push([now, likes, comments]);
        lc.sort((a, b) => a[0] - b[0]);
        S.likesComments[v.id] = lc.length > MAX_SNAPS ? lc.slice(-MAX_SNAPS) : lc;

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

  if (apiCalls > 0 && apiErrors >= apiCalls) {
    throw new Error('All YouTube API calls failed (check YT_API_KEY or daily quota).');
  }

  S.key = '';
  fs.writeFileSync(FILE, JSON.stringify(S));
  console.log(`Saved ${S.items.length} videos at ${new Date(now).toISOString()}`);
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
