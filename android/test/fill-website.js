// Gives an account 460 songs that the server has: node fill-website.js <data folder> <username> <audio file>
const fs = require('fs');
const path = require('path');
const [dataDir, username, audio] = process.argv.slice(2);
process.env.ESOUND_DATA_DIR = dataDir;
const db = require('../../db');

(async () => {
  await db.initialize();
  const user = db.getUserByUsername(username);
  // The newest is listed first, so song 0 goes in last
  for (let i = 459; i >= 0; i--) {
    const id = `song-${i}`;
    fs.copyFileSync(audio, path.join(dataDir, 'downloads', `${id}.mp3`));
    db.addSong({ id, user_id: user.id, title: `Song ${i}`, artist: 'Someone', duration: 60, filename: `${id}.mp3`, youtube_id: `v${String(i).padStart(10, '0')}` });
  }
})();
