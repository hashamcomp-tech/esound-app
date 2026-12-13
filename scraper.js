const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const youtubedl = require('youtube-dl-exec');
const FormData = require('form-data');

// ANSI Colors
const colors = {
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
  bold: '\x1b[1m',
  reset: '\x1b[0m'
};

const print = {
  info: (msg) => console.log(`${colors.cyan}${msg}${colors.reset}`),
  success: (msg) => console.log(`${colors.green}${msg}${colors.reset}`),
  error: (msg) => console.error(`${colors.red}${msg}${colors.reset}`),
  warning: (msg) => console.log(`${colors.yellow}${msg}${colors.reset}`),
  dim: (msg) => console.log(`${colors.dim}${msg}${colors.reset}`)
};

function showHelp() {
  console.log(`
${colors.bold}eSound Scraper${colors.reset} — Download YouTube audio and upload to your eSound server

${colors.bold}Usage:${colors.reset}
  node scraper.js [options] <url1> [url2] ...

${colors.bold}Options:${colors.reset}
  -f, --file <path>     Read URLs from a text file (one per line)
  -s, --server <url>    Server address (default: http://localhost:3000)
  -h, --help            Show this help message

${colors.bold}Examples:${colors.reset}
  node scraper.js https://youtube.com/watch?v=dQw4w9WgXcQ
  node scraper.js --file my_playlist.txt
  node scraper.js -s http://192.168.1.5:3000 -f urls.txt
`);
}

function parseArgs() {
  const args = process.argv.slice(2);
  const options = {
    urls: [],
    file: null,
    server: 'http://localhost:3000'
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') {
      showHelp();
      process.exit(0);
    } else if (arg === '-f' || arg === '--file') {
      options.file = args[++i];
    } else if (arg === '-s' || arg === '--server') {
      options.server = args[++i];
    } else {
      options.urls.push(arg);
    }
  }

  return options;
}

function isValidYoutubeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.includes('youtube.com') || parsed.hostname.includes('youtu.be');
  } catch (e) {
    return false;
  }
}

async function getUrls(options) {
  let urls = [...options.urls];

  if (options.file) {
    try {
      const content = fs.readFileSync(options.file, 'utf8');
      const fileUrls = content.split('\n')
        .map(line => line.trim())
        .filter(line => line.length > 0 && !line.startsWith('#'));
      urls.push(...fileUrls);
    } catch (e) {
      print.error(`Failed to read file ${options.file}: ${e.message}`);
      process.exit(1);
    }
  }

  const validUrls = urls.filter(isValidYoutubeUrl);
  const invalidUrls = urls.filter(url => !isValidYoutubeUrl(url));

  if (invalidUrls.length > 0) {
    print.warning(`Warning: Skipped ${invalidUrls.length} invalid URLs (must be youtube.com or youtu.be)`);
  }

  return validUrls;
}

function uploadToServer(serverUrl, filePath, metadata) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('audio', fs.createReadStream(filePath));
    form.append('title', metadata.title || '');
    // Some youtube-dl versions might output uploader or artist.
    form.append('artist', metadata.artist || metadata.uploader || '');
    form.append('duration', String(metadata.duration || 0));
    form.append('thumbnail', metadata.thumbnail || '');
    form.append('youtubeId', metadata.id || '');
    
    let url;
    try {
      url = new URL('/api/upload', serverUrl);
    } catch (e) {
      return reject(new Error(`Invalid server URL: ${serverUrl}`));
    }
    
    const client = url.protocol === 'https:' ? https : http;
    
    const req = client.request(url, {
      method: 'POST',
      headers: form.getHeaders()
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(data));
          } catch(e) {
            resolve(data);
          }
        } else {
          reject(new Error(`Server returned ${res.statusCode}: ${data}`));
        }
      });
    });
    
    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED') {
        reject(new Error(`Connection refused. Is the server running at ${serverUrl}?`));
      } else {
        reject(err);
      }
    });
    
    form.pipe(req);
  });
}

async function checkYtDlp() {
  try {
    await youtubedl('--version');
    return true;
  } catch (e) {
    return false;
  }
}

async function main() {
  const options = parseArgs();
  const urls = await getUrls(options);

  if (urls.length === 0) {
    print.error('No valid YouTube URLs provided.');
    showHelp();
    process.exit(1);
  }

  const tempDir = path.join(os.tmpdir(), 'esound-scraper');
  if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
  }

  let successCount = 0;
  let failCount = 0;

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const prefix = `${colors.dim}[${i + 1}/${urls.length}]${colors.reset}`;
    
    console.log(`${prefix} ${colors.cyan}Fetching info:${colors.reset} ${url}`);
    
    let metadata;
    try {
      metadata = await youtubedl(url, {
        dumpSingleJson: true,
        noWarnings: true,
        noCheckCertificates: true,
        cookiesFromBrowser: 'brave',
        extractorArgs: 'youtube:player_client=ios,mweb,web',
        retries: 3
      });
    } catch (e) {
      if (e.message && e.message.includes('not found')) {
        print.error(`\nyt-dlp executable not found. Please make sure yt-dlp is installed and available in your PATH.`);
        process.exit(1);
      }
      console.log(`${prefix} ${colors.red}✗ Failed:${colors.reset} Error fetching metadata - ${e.message.split('\n')[0]}`);
      failCount++;
      continue;
    }

    console.log(`${prefix} ${colors.cyan}Downloading:${colors.reset} ${metadata.title}`);
    
    const tempFile = path.join(tempDir, `${metadata.id}.mp3`);
    
    try {
      await youtubedl(url, {
        extractAudio: true,
        audioFormat: 'mp3',
        output: tempFile,
        noWarnings: true,
        noCheckCertificates: true,
        cookiesFromBrowser: 'brave',
        extractorArgs: 'youtube:player_client=ios,mweb,web',
        retries: 3
      });
    } catch (e) {
      console.log(`${prefix} ${colors.red}✗ Failed:${colors.reset} Error downloading audio - ${e.message.split('\n')[0]}`);
      failCount++;
      continue;
    }

    console.log(`${prefix} ${colors.cyan}Uploading to server...${colors.reset}`);
    
    try {
      await uploadToServer(options.server, tempFile, metadata);
      console.log(`${prefix} ${colors.green}✓ Done:${colors.reset} ${metadata.title}`);
      successCount++;
    } catch (e) {
      console.log(`${prefix} ${colors.red}✗ Failed:${colors.reset} Upload error - ${e.message}`);
      failCount++;
    } finally {
      // Clean up temp file
      if (fs.existsSync(tempFile)) {
        fs.unlinkSync(tempFile);
      }
    }
  }

  console.log(`\n${colors.bold}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
  console.log(`${colors.bold}Scraping Complete${colors.reset}`);
  console.log(`${colors.green}✓ Succeeded:${colors.reset} ${successCount}`);
  if (failCount > 0) {
    console.log(`${colors.red}✗ Failed:${colors.reset} ${failCount}`);
  } else {
    console.log(`${colors.dim}✗ Failed: 0${colors.reset}`);
  }
  console.log(`${colors.bold}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${colors.reset}`);
}

main().catch(err => {
  print.error(`Unexpected error: ${err.message}`);
  process.exit(1);
});