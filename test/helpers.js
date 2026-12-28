// Shared test setup: points the app at a throwaway database and downloads
// folder, then loads the Express app without starting the server.
const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'esound-test-'));
process.env.ESOUND_DB_PATH = path.join(tmpDir, 'test.db');
process.env.ESOUND_DOWNLOADS_DIR = path.join(tmpDir, 'downloads');
process.env.ESOUND_AVATARS_DIR = path.join(tmpDir, 'avatars');
process.env.JWT_SECRET = 'test-secret-that-is-at-least-32-characters-long';

const app = require('../server');
const db = require('../db');

let counter = 0;

async function setup() {
  await db.initialize();
  return { app, db, downloadsDir: process.env.ESOUND_DOWNLOADS_DIR };
}

function cleanup() {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// Creates a fresh user through the signup route and returns its token.
async function createUser(overrides = {}) {
  counter += 1;
  const body = {
    username: `user${counter}`,
    email: `user${counter}@example.com`,
    password: 'secret123',
    ...overrides,
  };
  const res = await request(app).post('/api/auth/signup').send(body);
  if (res.status !== 200) {
    throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return { ...res.body, password: body.password, auth: `Bearer ${res.body.token}` };
}

// Inserts a song row directly so tests don't depend on YouTube or yt-dlp.
function addSong(userId, fields = {}) {
  counter += 1;
  const id = fields.id || `song-${counter}`;
  const song = {
    id,
    user_id: userId,
    title: `Song ${counter}`,
    artist: 'Test Artist',
    duration: 180,
    filename: `${id}.mp3`,
    ...fields,
  };
  db.addSong(song);
  return db.getSongById(id, userId);
}

module.exports = { request, setup, cleanup, createUser, addSong };
