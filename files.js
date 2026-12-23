// The game's pictures and sounds. They lie in packs of a few MB (web/pack/packs.py), in the order in
// which a night asks for them. A pack is fetched when one of its files is first asked for, and tried again for as long
// as the connection fails. It stays in the browser's own store (kept, keep): its name says what is in it, so when the
// site has changed, a player who comes back fetches only what is new.
var cursedFiles = (function () {
    var PATIENCE = 20000;               // this long without a single byte (ms): the request is given up and made again
    var AHEAD = 2;                      // packs fetched ahead at the same time
    var packs = [], waiting = [], under = 0, asked = [], failing = new Set();
    var showTitle, titleShown = new Promise(function (done) { showTitle = done; });
    var store = Promise.resolve().then(function () { return caches.open('cursed-night'); })
        .catch(function () { return null; });           // (a private window may not allow it)
    var index = whole('packs/index.json').then(function (blob) { return blob.text(); }).then(JSON.parse).then(current);
    index.then(tidy);

    function pause(ms) {
        return new Promise(function (done) { setTimeout(done, ms); });
    }

    // The browser may show a page it kept for some minutes while the site has a newer one, and the new game may need that:
    // then the page is loaded again, once.
    function current(list) {
        try {
            if (!list.page || list.page === window.cursedNight.page
                || sessionStorage.getItem('cursed-night-page') === list.page) { return list; }
            sessionStorage.setItem('cursed-night-page', list.page);
        } catch (problem) {
            return list;
        }
        location.reload();
        return new Promise(function () { });
    }

    async function kept(url, size) {
        try {
            var found = await (await store).match(url), blob = await found.blob();
            if (blob.size === size && await same(url, blob)) { return blob; }
            (await store).delete(url);
            return null;
        } catch (problem) {
            return null;
        }
    }
    async function keep(url, blob) {
        try { await (await store).put(url, new Response(blob)); } catch (full) { }
    }
    // the packs of an older version leave the store
    async function tidy(list) {
        try {
            var box = await store, names = JSON.stringify(list);
            (await box.keys()).forEach(function (one) {
                if (names.indexOf('"' + one.url.split('/').pop() + '"') < 0) { box.delete(one); }
            });
        } catch (problem) { }
    }
    // a pack's name is a sum of its bytes: did it arrive as it was sent?
    async function same(url, blob) {
        if (!window.crypto || !crypto.subtle) { return true; }
        var sum = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
        return url.indexOf(Array.from(sum.subarray(0, 8), function (byte) {
            return byte.toString(16).padStart(2, '0');
        }).join('')) >= 0;
    }

    // a pack is gone: has the site been built again, with other packs?
    async function renewed(url) {
        try {
            var answer = await fetch('packs/index.json', { cache: 'no-cache' });
            var list = answer.ok ? await answer.text() : '';
            return list.indexOf('packs') >= 0 && list.indexOf('"' + url.replace('packs/', '') + '"') < 0;
        } catch (problem) {
            return false;
        }
    }

    // one file of the site, however long it takes; seen(share) hears how much of it is there
    async function whole(url, size, seen, quiet) {
        var old = size && await kept(url, size);
        if (old) { return old; }
        for (var tries = 0; ; tries++) {
            var stop = new AbortController(), clock = 0;
            var alive = function () {
                clearTimeout(clock);
                clock = setTimeout(function () { stop.abort(); }, PATIENCE);
            };
            try {
                alive();
                var answer = await fetch(url, { signal: stop.signal, priority: quiet ? 'low' : 'high',
                                                cache: tries ? 'reload' : size ? 'default' : 'no-cache' });
                if (answer.status === 404 && size && await renewed(url)) {
                    window.cursedNight.stop('There is a newer version of the game.');
                    return new Promise(function () { });
                }
                if (!answer.ok) { throw new Error(url + ' ' + answer.status); }
                var reader = answer.body.getReader(), parts = [], blob, bytes = 0;
                for (var part = await reader.read(); !part.done; part = await reader.read()) {
                    parts.push(part.value);
                    bytes += part.value.length;
                    if (seen && size) { seen(Math.min(1, bytes / size)); }
                    alive();
                }
                blob = new Blob(parts);
                if (size && blob.size !== size) { throw new Error(url + ' is ' + blob.size + ' bytes, not ' + size); }
                if (size && !await same(url, blob)) { throw new Error(url + ' was damaged on its way'); }
                if (size) { keep(url, blob); }
                failing.delete(url);
                window.cursedNight.lost(failing.size > 0);
                return blob;
            } catch (problem) {
                console.log('again: ' + url + ' ' + problem);
                if (tries > 0) { failing.add(url); window.cursedNight.lost(true); }
                await pause(Math.min(8000, 500 * Math.pow(2, tries)));
            } finally {
                clearTimeout(clock);
            }
        }
    }

    function pack(list, number, quiet) {
        if (!packs[number]) { packs[number] = whole('packs/' + list.packs[number][0], list.packs[number][1], null, quiet); }
        return packs[number];
    }

    function bytes(blob) {
        return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    }

    // what is there before the first picture: the game's code ("game" or "trial") and its tables
    async function unpacked(what) {
        var list = await index, from = what === 'tables' ? .5 : 0;
        return new Int8Array(await bytes(await whole('packs/' + list[what][0], list[what][1], function (share) {
            window.cursedNight.loading((from + share / 2) * .5);
        })));
    }

    async function get(file) {
        asked.push([file, window.cursedNight.note, window.cursedNight.now ? window.cursedNight.now.time : -1]);
        var list = await index, place = list.files[file];
        if (!place) { throw new Error('no file ' + file); }
        if (list.parts.sounds.indexOf(place[0]) >= 0) { await titleShown; }      // the title needs its picture first
        return (await pack(list, place[0])).slice(place[1], place[1] + place[2]);
    }

    // a part of the night that comes soon: its packs are fetched quietly, in order
    async function ahead(part) {
        var list = await index;
        showTitle();
        waiting = waiting.concat(list.parts[part] || []);
        more(list);
    }
    function more(list) {
        while (under < AHEAD && waiting.length) {
            under++;
            pack(list, waiting.shift(), true).then(function () { under--; more(list); });
        }
    }

    // the points as the graphics card wants them: not mixed with their see-through part, colours untouched
    async function picture(file) {
        var blob = new Blob([await get(file)], { type: 'image/webp' });
        var way = { premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
        for (var tries = 0; ; tries++) {
            try {
                return await createImageBitmap(blob, way);
            } catch (problem) {         // short of memory for a moment
                console.log('again: ' + file + ' ' + problem);
                if (tries === 6) {
                    window.cursedNight.stop('The computer is short of memory.');
                    throw problem;
                }
                await pause(200 * Math.pow(2, tries));
            }
        }
    }

    // a file of the gunner's link drawings (combat/GunnerSkin): web/pack/packs.py has put all first bytes of its
    // numbers together, then all second bytes and so on, because that packs twice as well; here they go back
    async function links(file) {
        var from = new Uint8Array(await bytes(await get(file)));
        var number = function (at) { return from[at] * 256 + from[at + 1]; };
        var frames = number(8), head = 12 + 4 * number(10);
        var counts = head + 34 * frames, points = 0, inks = 0, frame, row;
        for (frame = 0; frame < frames; frame++) {
            points += number(head + 34 * frame);
            for (row = 0; row < 16; row++) { inks += number(head + 34 * frame + 2 + 2 * row); }
        }
        var to = new Int8Array(head + frames * (2 + 16 * 4) + 6 * points + 5 * inks);
        to.set(from.subarray(0, head));
        var at = head, point = counts, ink = counts + 6 * points;
        var weave = function (start, many, all, width) {     // many numbers of this many bytes, one after the other
            for (var i = 0; i < many; i++) {
                for (var j = 0; j < width; j++) { to[at++] = from[start + j * all + i]; }
            }
        };
        for (frame = 0; frame < frames; frame++) {
            var many = number(head + 34 * frame);
            to[at++] = many >> 8; to[at++] = many;
            weave(point, many, points, 6);
            point += many;
            for (row = 0; row < 16; row++) {
                var count = number(head + 34 * frame + 2 + 2 * row);
                to[at++] = count >> 8; to[at++] = count;
                to[at++] = 5 * count >> 8; to[at++] = 5 * count;
                weave(ink, count, inks, 5);
                ink += count;
            }
        }
        return to;
    }

    return { whole: whole, get: get, unpacked: unpacked, ahead: ahead, picture: picture, links: links, asked: asked, packs: packs };
})();
