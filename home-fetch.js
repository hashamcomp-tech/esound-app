// Lets a computer at home fetch the songs YouTube won't give this server.
// YouTube often refuses cloud servers. When it does, the song is put on a list
// here. home-worker.js, running at home, asks for work over HTTPS, fetches the
// song and sends the audio back, so nothing at home is open to the internet.
//
// Off until a key exists (`node scripts/home-key.js`). The worker sends that key.

const crypto = require('crypto');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');

const AUDIO_TYPES = { m4a: 'audio/mp4', mp4: 'audio/mp4', webm: 'audio/webm' };
const MAX_BYTES = 95 * 1024 * 1024; // Cloudflare refuses uploads over 100 MB
const OFFLINE = 'YouTube blocked this song on the server, and the home computer that fetches blocked songs is off';

const digest = text => crypto.createHash('sha256').update(text).digest();

//   keyFile    where the shared key is kept
//   audioDir   folder for the audio that arrives; the caller deletes the files
//   waitMs     how long a worker's request for work is held open
//   pickUpMs   how long to wait for a worker when none has been seen lately
//   timeoutMs  how long a song may take in all
function createHomeFetcher({ keyFile, audioDir, waitMs = 25000, pickUpMs = 8000, timeoutMs = 90000 }) {
  const jobs = new Map(); // id -> { id, videoId, taken, promise, resolve, reject }
  const waiting = new Set(); // Workers' requests for work that are being held
  let lastSeen = 0;

  function readKey() {
    try {
      return fs.readFileSync(keyFile, 'utf8').trim() || null;
    } catch {
      return null;
    }
  }

  const online = () => waiting.size > 0 || Date.now() - lastSeen < pickUpMs || [...jobs.values()].some(job => job.taken);

  function handOut() {
    for (const job of jobs.values()) {
      if (job.taken) continue;
      const [send] = waiting;
      if (!send) return;
      job.taken = true;
      send(job);
    }
  }

  // Resolves to { file, type, title, artist, duration, thumbnail }
  function fetchSong(videoId) {
    for (const job of jobs.values()) if (job.videoId === videoId) return job.promise;

    const job = { id: crypto.randomUUID(), videoId, taken: false };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    const pickUp = setTimeout(() => {
      if (!job.taken && !online()) job.reject(new Error(OFFLINE));
    }, pickUpMs);
    const giveUp = setTimeout(() => job.reject(new Error('The home computer took too long to fetch this song')), timeoutMs);
    jobs.set(job.id, job);
    handOut();
    job.promise = job.promise.finally(() => {
      clearTimeout(pickUp);
      clearTimeout(giveUp);
      jobs.delete(job.id);
    });
    return job.promise;
  }

  const router = express.Router();

  router.use((req, res, next) => {
    const key = readKey();
    if (!key) return res.status(404).json({ error: 'Not set up' });
    const sent = String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (!crypto.timingSafeEqual(digest(sent), digest(key))) return res.status(401).json({ error: 'Wrong key' });
    lastSeen = Date.now();
    next();
  });

  router.get('/jobs', (req, res) => {
    const stop = () => {
      clearTimeout(timer);
      waiting.delete(send);
      lastSeen = Date.now();
    };
    const send = job => {
      stop();
      res.json({ id: job.id, videoId: job.videoId });
    };
    const timer = setTimeout(() => {
      stop();
      res.sendStatus(204);
    }, waitMs);
    res.on('close', stop);
    waiting.add(send);
    handOut();
  });

  function findJob(req, res, next) {
    req.job = jobs.get(req.params.id);
    if (!req.job) return res.status(404).json({ error: 'This song is no longer wanted' });
    next();
  }

  router.post('/jobs/:id/audio', findJob, async (req, res) => {
    const file = path.join(audioDir, req.job.id);
    try {
      const { ext, title, artist, duration, thumbnail } = JSON.parse(decodeURIComponent(req.headers['x-song'] || ''));
      if (!Object.hasOwn(AUDIO_TYPES, ext)) throw new Error('Unknown kind of audio');
      let size = 0;
      const limit = new Transform({
        transform(chunk, encoding, done) {
          size += chunk.length;
          done(size > MAX_BYTES ? new Error('The audio is too big') : null, chunk);
        }
      });
      await pipeline(req, limit, fs.createWriteStream(file));
      if (!size) throw new Error('The audio is empty');
      if (!jobs.has(req.job.id)) throw new Error('This song arrived too late');
      req.job.resolve({ file, type: AUDIO_TYPES[ext], title, artist, duration, thumbnail });
      res.sendStatus(204);
    } catch (error) {
      fs.rmSync(file, { force: true });
      req.job.reject(error);
      if (!res.headersSent && !res.destroyed) res.status(400).json({ error: error.message });
    }
  });

  router.post('/jobs/:id/failed', findJob, (req, res) => {
    const reason = typeof req.body?.error === 'string' ? req.body.error.slice(0, 500) : 'unknown error';
    req.job.reject(new Error(`The home computer could not fetch this song: ${reason}`));
    res.sendStatus(204);
  });

  return { enabled: () => readKey() !== null, fetchSong, router };
}

module.exports = { createHomeFetcher };
