/**
 * eSound - Play queue
 *
 * Holds the songs being played, separately from the lists on screen, so that
 * browsing, searching or adding songs never changes what plays next. Songs are
 * tracked by id, not by their place in a list.
 */
class PlayQueue {
    constructor() {
        this.source = null;    // Where the songs came from: 'library', 'foryou', 'discover' or a playlist id
        this.list = null;      // Changes whenever a new queue is started
        this.songs = [];       // In the order they were listed
        this.order = [];       // In the order they will play
        this.position = -1;    // Place in `order` of the last song played from it
        this.detached = false; // The song playing was removed from the queue
        this.shuffled = false;
    }

    // Starts a new queue from a list, at the given song.
    start(source, songs, index) {
        this.source = source;
        this.list = Symbol('queue');
        this.songs = [...songs];
        this.order = this.songs;
        this.position = index;
        this.detached = false;
        if (this.shuffled) this._shuffle();
        return this.order[this.position];
    }

    // Marks one of the queue's songs as the one playing.
    moveTo(song) {
        this.position = this.order.findIndex(s => s.id === song.id);
        this.detached = false;
    }

    // Adds songs to the end, leaving out ones already queued. Returns how many
    // were added.
    append(songs) {
        const known = new Set(this.songs.map(s => s.id));
        const added = songs.filter(s => !known.has(s.id) && known.add(s.id));
        this.songs = [...this.songs, ...added];
        this.order = [...this.order, ...added];
        return added.length;
    }

    last() {
        return this.order[this.order.length - 1];
    }

    // How many songs are still to come before the queue starts over.
    remaining() {
        return this.order.length - 1 - this.position;
    }

    // Takes over a fresh copy of the list the queue was started from, keeping
    // its place. Lists the queue didn't come from are ignored.
    sync(source, songs) {
        if (source !== this.source) return;
        const fresh = new Map(songs.map(s => [s.id, s]));
        const known = new Set(this.order.map(s => s.id));
        this.songs = [...songs];

        if (!this.shuffled) {
            this._setOrder(this.songs);
            return;
        }
        // Keep the shuffled order, and mix new songs into the part still to come
        this._setOrder(this.order.filter(s => fresh.has(s.id)).map(s => fresh.get(s.id)));
        for (const song of songs) {
            if (known.has(song.id)) continue;
            const first = this.position + 1;
            const at = first + Math.floor(Math.random() * (this.order.length - first + 1));
            this.order.splice(at, 0, song);
        }
    }

    remove(id) {
        this.songs = this.songs.filter(s => s.id !== id);
        this._setOrder(this.order.filter(s => s.id !== id));
    }

    setShuffle(on) {
        this.shuffled = on;
        if (on) this._shuffle();
        else this._setOrder(this.songs);
    }

    // The song that plays next, or undefined if the queue is empty. Gives the
    // same answer until the queue changes, so the song can be loaded ahead.
    next() {
        if (this.position + 1 >= this.order.length && this.shuffled) this._shuffle();
        return this.order[this.position + 1] ?? this.order[0];
    }

    previous() {
        const at = this.detached ? this.position : this.position - 1;
        return this.order[at] ?? this.order[this.order.length - 1];
    }

    // Changes the play order without losing the place in it.
    _setOrder(order) {
        const current = this.order[this.position];
        if (current) {
            let position = order.findIndex(s => s.id === current.id);
            if (position === -1) {
                // The song is gone: carry on with the one that came after it
                const left = new Set(order.map(s => s.id));
                position = this.order.slice(0, this.position).filter(s => left.has(s.id)).length - 1;
                this.detached = true;
            }
            this.position = position;
        }
        this.order = order;
    }

    // Shuffles everything after the current song, which moves to the front.
    _shuffle() {
        const current = this.order[this.position];
        const rest = this.songs.filter(s => !current || s.id !== current.id);
        for (let i = rest.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [rest[i], rest[j]] = [rest[j], rest[i]];
        }
        this.order = current ? [current, ...rest] : rest;
        this.position = current ? 0 : -1;
    }
}

// Lets the tests load this file in Node
if (typeof module !== 'undefined') module.exports = PlayQueue;
