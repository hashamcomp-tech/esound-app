const YTMusic = require('ytmusic-api');
const ytmusic = new YTMusic();

async function test() {
  await ytmusic.initialize();
  const searchResults = await ytmusic.search('Lean On Major Lazer');
  console.log(JSON.stringify(searchResults.slice(0, 3), null, 2));
}
test();
