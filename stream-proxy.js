const http = require('http');
const https = require('https');

const FORWARDED_HEADERS = ['content-type', 'content-length', 'content-range', 'last-modified'];
const TIMEOUT_MS = 20000;

// The audio link only works from the address yt-dlp used, which YouTube records
// in its `ip` parameter. Connect over the same IP version so the two match.
function ipFamily(sourceUrl) {
  const ip = sourceUrl.searchParams.get('ip');
  if (!ip) return undefined;
  return ip.includes(':') ? 6 : 4;
}

// Sends the audio at info.sourceUrl to the client, supporting seeking.
// Resolves to true once a response has been sent, or false (with nothing sent)
// if the source refused, so the caller can retry with a new link.
function proxyAudio(info, req, res) {
  return new Promise((resolve, reject) => {
    const sourceUrl = new URL(info.sourceUrl);
    const client = sourceUrl.protocol === 'http:' ? http : https;
    const range = req.headers.range;

    const upstream = client.get(sourceUrl, {
      family: ipFamily(sourceUrl),
      // YouTube slows down requests that have no range, so always send one.
      headers: { ...info.headers, Range: range || 'bytes=0-', 'Accept-Encoding': 'identity' }
    }, (source) => {
      const { statusCode } = source;
      if (statusCode !== 200 && statusCode !== 206 && statusCode !== 416) {
        source.resume();
        return resolve(false);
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
      resolve(true);
    });

    // Stop downloading from YouTube when the listener skips or closes the app.
    res.on('close', () => upstream.destroy());
    upstream.setTimeout(TIMEOUT_MS, () => upstream.destroy(new Error('Audio source timed out')));
    upstream.on('error', (err) => {
      if (res.headersSent) res.destroy();
      reject(err);
    });
  });
}

module.exports = { proxyAudio };
