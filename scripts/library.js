#!/usr/bin/env node
// Moves or backs up a whole eSound library: accounts, songs and playlists.
//
//   node scripts/library.js export <file.tar>   Safe while the server is running
//   node scripts/library.js import <file.tar>   Restart the server afterwards

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const { dataDir } = require('../config');

const DB_PATH = process.env.ESOUND_DB_PATH || path.join(dataDir, 'esound.db');
const DOWNLOADS_DIR = process.env.ESOUND_DOWNLOADS_DIR || path.join(dataDir, 'downloads');

function readLibrary(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const hasStatus = db.prepare('PRAGMA table_info(songs)').all().some(c => c.name === 'status');
    const count = table => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
    return {
      users: count('users'),
      songs: count('songs'),
      playlists: count('playlists'),
      // Songs that only a browser keeps have no file here
      filenames: db.prepare(`SELECT filename FROM songs ${hasStatus ? "WHERE status != 'browser'" : ''}`).all().map(r => r.filename)
    };
  } finally {
    db.close();
  }
}

function summary({ users, songs, playlists }) {
  return `${users} accounts, ${songs} songs, ${playlists} playlists`;
}

function reportMissing(filenames, dir) {
  const missing = filenames.filter(f => !fs.existsSync(path.join(dir, f)));
  if (missing.length) {
    console.warn(`WARNING: ${missing.length} songs have no audio file:\n  ${missing.join('\n  ')}`);
  }
  return new Set(missing);
}

async function exportLibrary(archive) {
  if (fs.existsSync(archive)) throw new Error(`${archive} already exists`);
  if (!fs.existsSync(DB_PATH)) throw new Error(`No library found at ${DB_PATH}`);

  // Work beside the archive, since /tmp may be too small for a big library.
  const work = fs.mkdtempSync(path.join(path.dirname(archive), '.esound-export-'));
  try {
    const db = new Database(DB_PATH, { readonly: true });
    await db.backup(path.join(work, 'esound.db'));
    db.close();

    const library = readLibrary(path.join(work, 'esound.db'));
    const missing = reportMissing(library.filenames, DOWNLOADS_DIR);
    fs.mkdirSync(path.join(work, 'downloads'));
    for (const name of library.filenames) {
      if (!missing.has(name)) fs.symlinkSync(path.resolve(DOWNLOADS_DIR, name), path.join(work, 'downloads', name));
    }
    // -h stores the songs themselves instead of the links to them.
    execFileSync('tar', ['-chf', archive, '-C', work, 'esound.db', 'downloads'], { stdio: 'inherit' });
    fs.chmodSync(archive, 0o600); // it holds password hashes
    console.log(`Exported ${summary(library)} to ${archive}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function importLibrary(archive) {
  if (!fs.existsSync(archive)) throw new Error(`${archive} not found`);
  fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

  const work = fs.mkdtempSync(path.join(path.dirname(DB_PATH), '.esound-import-'));
  try {
    execFileSync('tar', ['-xf', archive, '-C', work], { stdio: 'inherit' });
    const library = readLibrary(path.join(work, 'esound.db'));
    const songsDir = path.join(work, 'downloads');
    const missing = reportMissing(library.filenames, songsDir);
    for (const name of library.filenames) {
      if (!missing.has(name)) fs.renameSync(path.join(songsDir, name), path.join(DOWNLOADS_DIR, name));
    }

    // Keep the database being replaced, with its -wal and -shm companions,
    // so nothing is lost if this was run on the wrong server.
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(DB_PATH + suffix)) {
        fs.renameSync(DB_PATH + suffix, `${DB_PATH}.before-import-${stamp}${suffix}`);
      }
    }
    fs.renameSync(path.join(work, 'esound.db'), DB_PATH);
    console.log(`Imported ${summary(library)}. Restart eSound to use them.`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function main() {
  const [command, archive] = process.argv.slice(2);
  if (!archive || !['export', 'import'].includes(command)) {
    console.error('Usage: node scripts/library.js export|import <file.tar>');
    process.exit(1);
  }
  if (command === 'export') await exportLibrary(path.resolve(archive));
  else importLibrary(path.resolve(archive));
}

main().catch(err => {
  console.error(`Failed: ${err.message}`);
  process.exit(1);
});
