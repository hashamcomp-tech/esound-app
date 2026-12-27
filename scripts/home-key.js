// Prints the key a home computer needs to fetch blocked songs for this server,
// making one the first time. See home-fetch.js.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { dataDir } = require('../config');

const file = path.join(dataDir, '.home-key');
if (!fs.existsSync(file)) fs.writeFileSync(file, `${crypto.randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
process.stdout.write(fs.readFileSync(file, 'utf8'));
