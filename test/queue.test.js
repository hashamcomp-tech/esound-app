const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const PlayQueue = require('../public/queue');

const list = (...ids) => ids.map(id => ({ id }));
let queue;

// Moves on to the next song, as the player does, and returns its id.
function advance() {
  const song = queue.next();
  queue.moveTo(song);
  return song.id;
}

beforeEach(() => {
  queue = new PlayQueue();
});

describe('playing in order', () => {
  it('goes through the list and starts over', () => {
    assert.equal(queue.start('library', list('a', 'b', 'c'), 1).id, 'b');
    assert.deepEqual([advance(), advance(), advance()], ['c', 'a', 'b']);
  });

  it('goes back, wrapping to the end', () => {
    queue.start('library', list('a', 'b', 'c'), 1);
    assert.equal(queue.previous().id, 'a');
    queue.moveTo(queue.previous());
    assert.equal(queue.previous().id, 'c');
  });

  it('has nothing to play when empty', () => {
    assert.equal(queue.next(), undefined);
    assert.equal(queue.previous(), undefined);
  });
});

describe('when the list changes', () => {
  it('does not repeat the current song after one is added above it', () => {
    queue.start('library', list('a', 'b', 'c'), 1);
    queue.sync('library', list('new', 'a', 'b', 'c'));
    assert.equal(queue.next().id, 'c');
    assert.equal(queue.previous().id, 'a');
  });

  it('ignores lists it was not started from', () => {
    queue.start('playlist-1', list('a', 'b'), 0);
    queue.sync('library', list('x', 'y', 'z'));
    assert.equal(queue.next().id, 'b');
  });

  it('is not affected by changes to the array it was given', () => {
    const songs = list('a', 'b');
    queue.start('library', songs, 0);
    songs.length = 0;
    assert.equal(queue.next().id, 'b');
  });

  it('skips a removed song', () => {
    queue.start('library', list('a', 'b', 'c'), 0);
    queue.remove('b');
    assert.equal(queue.next().id, 'c');
  });

  it('carries on from the same place when the current song is removed', () => {
    queue.start('playlist-1', list('a', 'b', 'c'), 1);
    queue.sync('playlist-1', list('a', 'c'));
    assert.equal(queue.next().id, 'c');
    assert.equal(queue.previous().id, 'a');
  });
});

describe('adding songs to the end', () => {
  it('skips repeats and counts what is left to play', () => {
    queue.start('discover', list('a'), 0);
    assert.equal(queue.remaining(), 0);
    assert.equal(queue.append(list('a', 'b', 'c', 'b')), 2);
    assert.equal(queue.remaining(), 2);
    assert.equal(queue.last().id, 'c');
    assert.deepEqual([advance(), advance()], ['b', 'c']);
  });

  it('moves on from a song that is removed while it plays', () => {
    queue.start('foryou', list('a', 'b', 'c'), 1);
    queue.remove('b');
    assert.equal(queue.next().id, 'c');
    assert.equal(queue.previous().id, 'a');
  });
});

describe('shuffle', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);

  it('plays every song once before repeating, keeping the current one first', () => {
    queue.start('library', list(...ids), 7);
    queue.setShuffle(true);
    const played = ['s7', ...ids.slice(1).map(advance)];
    assert.deepEqual([...played].sort(), [...ids].sort());
    assert.notEqual(queue.next().id, played.at(-1));
  });

  it('gives the same next song until the queue changes', () => {
    queue.setShuffle(true);
    queue.start('library', list(...ids), 0);
    for (let i = 0; i < 50; i++) {
      const next = queue.next();
      assert.equal(queue.next(), next);
      queue.moveTo(next);
    }
  });

  it('still plays each song once when the library refreshes and a song is added', () => {
    queue.setShuffle(true);
    queue.start('library', list(...ids), 0);
    const played = ['s0', advance(), advance(), advance()];
    queue.sync('library', list('new', ...ids));
    while (played.length < ids.length + 1) played.push(advance());
    assert.deepEqual([...played].sort(), ['new', ...ids].sort());
  });

  it('continues in list order when turned off', () => {
    queue.start('library', list('a', 'b', 'c', 'd'), 0);
    queue.setShuffle(true);
    queue.moveTo({ id: 'c' });
    queue.setShuffle(false);
    assert.equal(queue.next().id, 'd');
  });
});
