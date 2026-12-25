const fs = require('fs');
const path = require('path');

// Shown for a pasted link until YouTube tells us what the song is called.
const PLACEHOLDER_TITLE = 'Adding song…';
const MAX_DOWNLOADS = 2;

// What the browser already knows about a song it wants to save. Anything that
// is missing or unusable is left out, and looked up later.
function cleanDetails({ title, artist, duration, thumbnail } = {}) {
  const text = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : null);
  let image = null;
  try {
    const url = new URL(thumbnail);
    if (url.protocol === 'https:') image = url.href;
  } catch { /* no usable picture */ }
  return {
    title: text(title),
    artist: text(artist),
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    thumbnail: image
  };
}

// Makes the server's own copy of songs that are already in someone's library.
//   getDetails(videoId)        resolves to { title, artist, duration, thumbnail }
//   download(videoId, output)  writes an MP3, where output is a yt-dlp template
function createSongSaver({ db, downloadsDir, getDetails, download }) {
  const jobs = new Set(); // Ids of songs being saved
  const waiting = [];
  let running = 0;

  const current = song => db.getSongById(song.id, song.user_id);

  // False once the song is deleted, or its user turned cloud sync off
  const wantsCopy = song => current(song)?.status === 'saving';

  async function inTurn(task) {
    if (running >= MAX_DOWNLOADS) await new Promise(resolve => waiting.push(resolve));
    else running += 1;
    try {
      return await task();
    } finally {
      // Hand the place straight to the next in line
      if (waiting.length) waiting.shift()();
      else running -= 1;
    }
  }

  async function fillInDetails(song) {
    const info = await getDetails(song.youtube_id);
    const row = current(song);
    if (!row) return;
    const missing = {};
    if (row.title === PLACEHOLDER_TITLE) {
      if (info.title) missing.title = info.title;
      if (info.artist) missing.artist = info.artist;
    }
    if (!row.duration && info.duration) missing.duration = info.duration;
    if (!row.thumbnail && info.thumbnail) missing.thumbnail = info.thumbnail;
    db.updateSong(song.id, missing);
  }

  async function makeCopy(song) {
    if (!wantsCopy(song)) return; // Changed while it waited
    // Written under another name, so a half-finished file is never played
    const prefix = `${song.id}.saving`;
    try {
      await download(song.youtube_id, path.join(downloadsDir, `${prefix}.%(ext)s`));
      if (!wantsCopy(song)) return;
      const file = path.join(downloadsDir, song.filename);
      fs.renameSync(path.join(downloadsDir, `${prefix}.mp3`), file);
      db.updateSong(song.id, { status: 'ready', filesize: fs.statSync(file).size });
    } finally {
      for (const name of fs.readdirSync(downloadsDir)) {
        if (name.startsWith(prefix)) fs.rmSync(path.join(downloadsDir, name), { force: true });
      }
    }
  }

  // Saves a song. One with the status 'browser' only gets its details looked
  // up: its audio is kept by the browser that saved it and never stored here.
  async function start(song) {
    if (jobs.has(song.id)) return;
    jobs.add(song.id);
    let copying = false;
    try {
      await fillInDetails(song);
      copying = current(song)?.status !== 'browser';
      if (copying) await inTurn(() => makeCopy(song));
    } catch (error) {
      console.error(`Could not save ${song.youtube_id}:`, error.message);
      // A copy that is no longer wanted can't fail
      if (!copying || wantsCopy(song)) db.updateSong(song.id, { status: 'failed' });
    } finally {
      jobs.delete(song.id);
    }
  }

  // status is 'saving' for a copy on the server, or 'browser' for none
  function retry(song, status = 'saving') {
    db.updateSong(song.id, { status });
    start(song);
    return current(song);
  }

  // Works through a list one song at a time, so that a long one doesn't start
  // hundreds of lookups at once or hold up songs people save meanwhile.
  async function resume(songs) {
    for (const song of songs) {
      // Skip any that changed while they waited, such as by turning sync off
      if (current(song)?.status === song.status) await start(song);
    }
  }

  // Makes server copies of the songs an account so far only has in its browser
  function copyBrowserSongs(userId) {
    const songs = db.getBrowserSongs(userId);
    songs.forEach(song => db.updateSong(song.id, { status: 'saving' }));
    return resume(songs.map(current));
  }

  return { start, retry, resume, copyBrowserSongs };
}

module.exports = { createSongSaver, cleanDetails, PLACEHOLDER_TITLE };
