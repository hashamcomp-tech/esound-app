const http = require('http');
const https = require('https');
const net = require('net');

const FORWARDED_HEADERS = ['content-type', 'content-length', 'content-range', 'last-modified'];
const TIMEOUT_MS = Number(process.env.STREAM_TIMEOUT_MS) || 20000;
const CONNECT_TIMEOUT_MS = 1500;
const MAX_REDIRECTS = 3;

// YouTube records the address a link was made for in its `ip` parameter, so the
// same IP version is the first choice for fetching it.
function ipFamily(sourceUrl) {
  const ip = sourceUrl.searchParams.get('ip');
  if (!ip) return undefined;
  return ip.includes(':') ? 6 : 4;
}

// The second server YouTube lists for the same audio, or null.
function backupHost(sourceUrl) {
  if (!sourceUrl.hostname.endsWith('.googlevideo.com')) return null;
  const backup = (sourceUrl.searchParams.get('mn') || '').split(',')[1];
  const number = sourceUrl.searchParams.get('fvip');
  if (!/^sn-[\w-]+$/.test(backup || '') || !/^\d+$/.test(number || '')) return null;
  return `rr${number}---${backup}.googlevideo.com`;
}

// The IP version that last worked after the first choice didn't connect. Saves
// waiting for the broken one again on every request.
let workingFamily = { family: null, until: 0 };
const REMEMBER_MS = 10 * 60 * 1000;

// Ways to reach the audio, best first. Some networks can't reach some YouTube
// servers over IPv6 (or IPv4), so each server is tried both ways.
function routesTo(sourceUrl) {
  const family = ipFamily(sourceUrl);
  if (!family || net.isIP(sourceUrl.hostname)) return [{ url: sourceUrl, family, firstChoice: true }];

  const families = [family, family === 6 ? 4 : 6];
  if (Date.now() < workingFamily.until && workingFamily.family !== family) families.reverse();
  const urls = [sourceUrl];
  const backup = backupHost(sourceUrl);
  if (backup) {
    const url = new URL(sourceUrl);
    url.hostname = backup;
    urls.push(url);
  }
  return urls.flatMap(url => families.map(f => ({ url, family: f, firstChoice: url === sourceUrl && f === family })));
}

// YouTube sometimes sends us on to another of its own servers. Returns that
// address, or null. Redirects to any other site are not followed.
function redirectTarget(source, sourceUrl) {
  if (![301, 302, 303, 307, 308].includes(source.statusCode) || !source.headers.location) return null;
  const target = new URL(source.headers.location, sourceUrl);
  const trusted = target.hostname === sourceUrl.hostname
    || (target.protocol === 'https:' && target.hostname.endsWith('.googlevideo.com'));
  return trusted ? target.href : null;
}

// Sends the audio at info.sourceUrl to the client, supporting seeking.
// Resolves to true once a response has been sent, or false (with nothing sent)
// if the source refused or couldn't be reached, so the caller can retry with a
// new link. `lookup` replaces DNS in tests.
async function proxyAudio(info, req, res, { lookup } = {}, redirects = 0) {
  const sourceUrl = new URL(info.sourceUrl);
  for (const route of routesTo(sourceUrl)) {
    if (res.destroyed) return true; // The listener has gone
    let result;
    try {
      result = await tryRoute(route, info, req, res, lookup);
    } catch (err) {
      if (res.headersSent) throw err;
      console.warn(`Could not reach ${route.url.hostname} over IPv${route.family || '4/6'}: ${err.message}`);
      continue;
    }
    if (result.redirect && redirects < MAX_REDIRECTS) {
      return proxyAudio({ ...info, sourceUrl: result.redirect }, req, res, { lookup }, redirects + 1);
    }
    if (result.sent) {
      if (route.family && route.family !== ipFamily(sourceUrl)) {
        workingFamily = { family: route.family, until: Date.now() + REMEMBER_MS };
      }
      return true;
    }
    // Refused the way the link was meant to be used, so the link is no good
    if (route.firstChoice) return false;
  }
  return false;
}

// Resolves to { sent }, or { redirect } with where to go instead. Rejects if the
// server can't be reached.
function tryRoute({ url, family }, info, req, res, lookup) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'http:' ? http : https;
    const range = req.headers.range;

    const upstream = client.get(url, {
      family,
      lookup,
      // YouTube slows down requests that have no range, so always send one.
      headers: { ...info.headers, Range: range || 'bytes=0-', 'Accept-Encoding': 'identity' }
    }, (source) => {
      const { statusCode } = source;
      if (statusCode !== 200 && statusCode !== 206 && statusCode !== 416) {
        source.resume();
        res.off('close', stop);
        return resolve({ sent: false, redirect: redirectTarget(source, url) });
      }

      // The client asked for the whole file, so don't answer with a partial.
      const wholeFile = !range && statusCode === 206;
      res.status(wholeFile ? 200 : statusCode);
      for (const name of FORWARDED_HEADERS) {
        if (wholeFile && name === 'content-range') continue;
        if (source.headers[name]) res.setHeader(name, source.headers[name]);
      }
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-store');

      source.on('error', () => res.destroy());
      source.pipe(res);
      resolve({ sent: true });
    });

    // Move on quickly if the server can't be reached at all
    const connectTimer = setTimeout(() => upstream.destroy(new Error('no connection')), CONNECT_TIMEOUT_MS);
    upstream.on('socket', (socket) => {
      if (!socket.connecting) clearTimeout(connectTimer);
      else socket.once('connect', () => clearTimeout(connectTimer));
    });
    upstream.on('close', () => clearTimeout(connectTimer));

    // Stop downloading from YouTube when the listener skips or closes the app.
    const stop = () => upstream.destroy();
    res.on('close', stop);
    upstream.setTimeout(TIMEOUT_MS, () => {
      // A player that has buffered enough stops reading for a while. That is
      // not YouTube's fault, so only start counting again once it reads on.
      if (res.writableNeedDrain) res.once('drain', () => upstream.setTimeout(TIMEOUT_MS));
      else upstream.destroy(new Error('Audio source timed out'));
    });
    upstream.on('error', (err) => {
      if (res.headersSent) res.destroy();
      else res.off('close', stop);
      reject(err);
    });
  });
}

module.exports = { proxyAudio };
