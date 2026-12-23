// "For You" recommendations. For a few songs the user has saved, asks YouTube
// Music for the radio queue that follows each one, then drops songs the user
// already has.

const GROUPS = 4;              // Saved songs to base recommendations on
const SONGS_PER_GROUP = 8;
const RESULT_TTL_MS = 30 * 60 * 1000;     // How long a user keeps the same picks
const QUEUE_TTL_MS = 6 * 60 * 60 * 1000;  // How long a song's radio queue is reused
const MIN_REFRESH_MS = 30 * 1000;         // Shortest time between forced refreshes

function shuffled(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

// Starts from the newest saved song, so the page follows what the user is into
// now, and fills the rest from anywhere in the library.
function orderSeeds(songs) {
  const seen = new Set();
  const usable = songs.filter(s => {
    if (!s.youtube_id || seen.has(s.youtube_id)) return false;
    seen.add(s.youtube_id);
    return true;
  });
  return [...usable.slice(0, 1), ...shuffled(usable.slice(1))];
}

// The same song often has several video IDs, so also compare names.
function songKey(title, artist) {
  return `${title}|${artist}`.toLowerCase().replace(/\s+/g, ' ').trim();
}

function toItem(song) {
  const thumbnails = [...(song.thumbnails || [])].sort((a, b) => a.width - b.width);
  const thumbnail = thumbnails.find(t => t.width >= 320) || thumbnails.at(-1);
  return {
    id: song.videoId,
    title: song.name,
    channel: song.artist?.name || 'Unknown Artist',
    durationSeconds: song.duration || 0,
    thumbnail: thumbnail ? thumbnail.url : null,
    url: `https://youtube.com/watch?v=${song.videoId}`
  };
}

// getUpNexts(videoId) resolves to the songs that follow a video.
function createRecommender({ getUpNexts, now = Date.now }) {
  const queues = new Map();  // videoId -> { items, expiresAt }
  const results = new Map(); // userId -> { groups, createdAt }

  function sweep() {
    for (const [id, q] of queues) if (now() >= q.expiresAt) queues.delete(id);
    for (const [id, r] of results) if (now() >= r.createdAt + RESULT_TTL_MS) results.delete(id);
  }

  async function getQueue(videoId) {
    const saved = queues.get(videoId);
    if (saved) return saved.items;
    const items = (await getUpNexts(videoId)).filter(s => s.videoId && s.name && s.videoId !== videoId).map(toItem);
    queues.set(videoId, { items, expiresAt: now() + QUEUE_TTL_MS });
    return items;
  }

  async function build(songs) {
    const seeds = orderSeeds(songs);
    const groups = [];
    const used = new Set();
    let lastError = null;

    // Some videos have no radio queue, so allow a few spare tries.
    for (let i = 0; i < seeds.length && i < GROUPS * 2 && groups.length < GROUPS; i += GROUPS) {
      const batch = seeds.slice(i, i + GROUPS);
      const found = await Promise.allSettled(batch.map(s => getQueue(s.youtube_id)));
      found.forEach((result, n) => {
        if (result.status === 'rejected') {
          lastError = result.reason;
          return;
        }
        if (groups.length >= GROUPS) return;
        const items = [];
        for (const item of withoutOwned(shuffled(result.value), songs)) {
          const key = songKey(item.title, item.channel);
          if (used.has(item.id) || used.has(key)) continue;
          used.add(item.id).add(key);
          items.push(item);
          if (items.length === SONGS_PER_GROUP) break;
        }
        if (items.length) groups.push({ basedOn: { id: batch[n].id, title: batch[n].title }, items });
      });
    }

    if (!groups.length && lastError) throw lastError;
    return groups;
  }

  function withoutOwned(items, songs) {
    const ids = new Set(songs.map(s => s.youtube_id).filter(Boolean));
    const keys = new Set(songs.map(s => songKey(s.title, s.artist)));
    return items.filter(i => !ids.has(i.id) && !keys.has(songKey(i.title, i.channel)));
  }

  // songs: the user's library, newest first.
  async function recommend(userId, songs, { refresh = false } = {}) {
    sweep();
    const saved = results.get(userId);
    if (saved && (!refresh || now() - saved.createdAt < MIN_REFRESH_MS)) {
      // The library may have changed since these were picked.
      const seedIds = new Set(songs.map(s => s.id));
      const groups = saved.groups
        .filter(g => seedIds.has(g.basedOn.id))
        .map(g => ({ ...g, items: withoutOwned(g.items, songs) }))
        .filter(g => g.items.length);
      if (groups.length) return groups;
    }
    const groups = await build(songs);
    if (groups.length) results.set(userId, { groups, createdAt: now() });
    return groups;
  }

  // upNext(videoId) resolves to the songs YouTube Music would play after one.
  return { recommend, upNext: getQueue };
}

module.exports = { createRecommender };
