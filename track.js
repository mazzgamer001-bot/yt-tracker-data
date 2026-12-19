const fs = require('fs');

const API_KEY = process.env.YT_API_KEY;
if (!API_KEY) {
  console.error('Missing YT_API_KEY secret');
  process.exit(1);
}

// Tracked channels (handles like '@wirtzzgta' or 'UC...' channel IDs) and 11-char video IDs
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
    S = Object.assign(S, JSON.parse(fs.readFileSync(FILE, 'utf8')));
    if (!S.likesComments) S.likesComments = {};
    if (!Array.isArray(S.items)) S.items = [];
    if (!Array.isArray(S.channels)) S.channels = [];
  } catch (e) {
    console.error('Could not parse existing backup, starting fresh:', e.message);
  }
}

async function api(path, params) {
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  params.key = API_KEY;
  for (const k in params) u.searchParams.set(k, params[k]);
  const res = await fetch(u);
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  return j;
}

async function main() {
  const existingSet = new Set(S.items);
  const addedIds = [];

  // 1. Ensure configured video IDs are in items
  for (const id of VIDEOS) {
    if (id && !existingSet.has(id)) {
      existingSet.add(id);
      S.items.push(id);
      addedIds.push(`CONFIG:${id}`);
    }
  }

  // 2. Only resolve channels that are NOT already in S.channels (saves API quota!)
  for (const handle of CHANNELS) {
    const clean = handle.trim();
    if (!clean) continue;
    const isId = /^UC[\w-]{22}$/.test(clean);
    if (isId && S.channels.find(x => x.id === clean)) continue;
    try {
      const r = await api('channels', {
        part: 'contentDetails,snippet',
        ...(isId ? { id: clean } : { forHandle: clean })
      });
      const c = r.items && r.items[0];
      if (c && !S.channels.find(x => x.id === c.id)) {
        S.channels.push({
          id: c.id,
          title: c.snippet.title,
          up: c.contentDetails.relatedPlaylists.uploads
        });
      }
    } catch (e) {
      console.warn(`Channel resolve failed for ${clean}:`, e.message);
    }
  }

  // 3. Pull latest 20 uploads from each channel (with logging & error isolation)
  for (const c of S.channels) {
    if (!c.up) {
      console.warn(`Missing uploads playlist for ${c.title} (${c.id})`);
      continue;
    }
    try {
      const r = await api('playlistItems', {
        part: 'contentDetails',
        playlistId: c.up,
        maxResults: 20
      });
      const ids = (r.items || [])
        .map(i => i.contentDetails && i.contentDetails.videoId)
        .filter(Boolean);

      for (const id of ids) {
        if (!existingSet.has(id)) {
          existingSet.add(id);
          S.items.push(id);
          addedIds.push(`${c.title}:${id}`);
        }
      }
    } catch (e) {
      console.warn(`playlistItems failed for ${c.title} (${c.up}):`, e.message);
    }
  }
  console.log(`Added ${addedIds.length} new videos:`, addedIds);

  // 4. Snapshot views, likes, comments (+ separate likesComments only)
  const now = Date.now();
  for (let i = 0; i < S.items.length; i += 50) {
    const chunk = S.items.slice(i, i + 50);
    const batch = chunk.join(',');
    if (!batch) continue;
    const r = await api('videos', { part: 'snippet,statistics,liveStreamingDetails', id: batch });
    const returned = new Set((r.items || []).map(v => v.id));
    const missing = chunk.filter(id => !returned.has(id));
    if (missing.length) console.warn('videos.list missing IDs:', missing);

    (r.items || []).forEach(v => {
      const s = v.statistics || {};
      const l = v.liveStreamingDetails;
      const thumbs = (v.snippet && v.snippet.thumbnails) || {};
      const views = +s.viewCount || 0;
      const likes = +s.likeCount || 0;
      const comments = +s.commentCount || 0;

      // Combined snapshot for your HTML tracker (views, likes, comments)
      (S.snaps[v.id] = S.snaps[v.id] || []).push([now, views, likes, comments]);
      S.snaps[v.id].sort((a, b) => a[0] - b[0]);
      if (S.snaps[v.id].length > 2500) S.snaps[v.id].shift();

      // Separate likes & comments only snapshot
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
    });
  }

  // Never save the API key into the JSON file
  S.key = '';
  fs.writeFileSync(FILE, JSON.stringify(S, null, 2));
  console.log(`Saved ${S.items.length} videos at ${new Date(now).toISOString()}`);
}

main().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
