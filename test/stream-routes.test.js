const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');
const { proxyAudio } = require('../stream-proxy');

// Hosts that can be reached, as "host/IP version". Looking up any other one
// never finishes, like a server that doesn't answer.
let reachable, tried, youtube, app, port;

const lookup = (host, options, callback) => {
  tried.push(`${host}/${options.family}`);
  if (!reachable.has(`${host}/${options.family}`)) return;
  if (options.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
  else callback(null, '127.0.0.1', 4);
};
const MAIN = 'rr1---sn-main.googlevideo.com';
const BACKUP = 'rr4---sn-backup.googlevideo.com';

before(async () => {
  youtube = http.createServer((req, res) => {
    res.writeHead(206, { Connection: 'close', 'Content-Type': 'audio/mp4', 'Content-Length': 5, 'Content-Range': 'bytes 0-4/5' });
    res.end('audio');
  }).listen(0);
  const server = express();
  server.get('/', async (req, res) => {
    const sourceUrl = `http://${MAIN}:${youtube.address().port}/v?ip=${req.query.ip}&mn=sn-main,sn-backup&fvip=4`;
    const sent = await proxyAudio({ sourceUrl, headers: {} }, req, res, { lookup });
    if (!sent) res.sendStatus(502);
  });
  app = server.listen(0);
  await new Promise(resolve => app.once('listening', resolve));
  port = app.address().port;
});
after(() => {
  app.close();
  youtube.close();
});

async function play(ip, ...hosts) {
  tried = [];
  reachable = new Set(hosts);
  const res = await fetch(`http://127.0.0.1:${port}/?ip=${ip}`);
  return res.status === 200 ? res.text() : res.status;
}

describe('reaching YouTube audio servers', () => {
  it('uses the backup server when the main one does not answer', async () => {
    assert.equal(await play('2001:db8::1', `${BACKUP}/6`), 'audio');
    assert.deepEqual(tried, [`${MAIN}/6`, `${MAIN}/4`, `${BACKUP}/6`]);
  });

  it('gives up when nothing answers', async () => {
    assert.equal(await play('2001:db8::1'), 502);
    assert.equal(tried.length, 4);
  });

  it('switches to IPv4 when IPv6 does not connect, and remembers it', async () => {
    assert.equal(await play('2001:db8::1', `${MAIN}/4`), 'audio');
    assert.deepEqual(tried, [`${MAIN}/6`, `${MAIN}/4`]);
    assert.equal(await play('2001:db8::1', `${MAIN}/4`), 'audio');
    assert.deepEqual(tried, [`${MAIN}/4`]);
  });
});
