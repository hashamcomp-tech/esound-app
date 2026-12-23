const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const { setup, cleanup, createUser, addSong } = require('./helpers');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'library.js');
let oldDownloads, root, archive;

// The new server's data folder, set through ESOUND_DATA_DIR alone.
function run(command, env = {}) {
  return execFileSync(process.execPath, [SCRIPT, command, archive], {
    env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  });
}

function asNewServer(dataDir) {
  return {
    ESOUND_DATA_DIR: dataDir,
    ESOUND_DB_PATH: path.join(dataDir, 'esound.db'),
    ESOUND_DOWNLOADS_DIR: path.join(dataDir, 'downloads')
  };
}

before(async () => {
  ({ downloadsDir: oldDownloads } = await setup());
  root = path.dirname(oldDownloads);
  archive = path.join(root, 'library.tar');
  const user = await createUser({ username: 'mover' });
  addSong(user.user.id, { id: 'moved', filename: 'moved.mp3' });
  addSong(user.user.id, { id: 'lost', filename: 'lost.mp3' });
  fs.writeFileSync(path.join(oldDownloads, 'moved.mp3'), 'audio');
  fs.writeFileSync(path.join(oldDownloads, 'leftover.webm'), 'junk');
  // The database stays open here, as it would with the server running.
  run('export');
});

after(cleanup);

describe('moving a library to another server', () => {
  it('carries accounts, songs and audio, and leaves out stray files', () => {
    const dataDir = path.join(root, 'new-server');
    fs.mkdirSync(dataDir);
    run('import', asNewServer(dataDir));

    const db = new Database(path.join(dataDir, 'esound.db'), { readonly: true });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'mover'").get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM songs').get().n, 2);
    db.close();
    assert.deepEqual(fs.readdirSync(path.join(dataDir, 'downloads')), ['moved.mp3']);
    assert.equal(fs.readFileSync(path.join(dataDir, 'downloads', 'moved.mp3'), 'utf8'), 'audio');
  });

  it('keeps the database it replaces', () => {
    const dataDir = path.join(root, 'used-server');
    fs.mkdirSync(dataDir);
    fs.writeFileSync(path.join(dataDir, 'esound.db'), 'previous');
    run('import', asNewServer(dataDir));
    const kept = fs.readdirSync(dataDir).find(f => f.startsWith('esound.db.before-import-'));
    assert.equal(fs.readFileSync(path.join(dataDir, kept), 'utf8'), 'previous');
  });

  it('keeps the archive private and never overwrites one', () => {
    assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
    assert.throws(() => run('export'), /already exists/);
  });
});
