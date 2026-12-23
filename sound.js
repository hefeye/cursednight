// The page's sound player: short sounds (many at once) and pieces of music (each with its own clock).
var cursedSound = (function () {
    var context = new (window.AudioContext || window.webkitAudioContext)();
    var out = context.createDynamicsCompressor();
    out.threshold.value = -3; out.ratio.value = 12; out.attack.value = 0.002; out.release.value = 0.12;
    out.connect(context.destination);
    var sounds = [], playing = new Map(), next = 1, pieces = [];
    var MOST = 48;                       // sounds at once; the oldest one stops for a new one

    // a browser plays nothing before the first key or click
    ['keydown', 'pointerdown'].forEach(function (kind) {
        window.addEventListener(kind, function () { if (context.state !== 'running') { context.resume(); } }, true);
    });
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { context.suspend(); } else { context.resume(); }
    });

    function read(file) {
        return cursedFiles.get(file).then(function (blob) { return blob.arrayBuffer(); })
            .then(function (bytes) { return context.decodeAudioData(bytes); });
    }

    function end(id) {
        var one = playing.get(id);
        if (!one) { return; }
        playing.delete(id);
        one.source.onended = null;
        try { one.source.stop(); } catch (over) { }
        one.gain.disconnect();
    }

    // --- music: position = (clock - began), so a piece that is still being read begins where it should be by then
    function now(piece) {
        var at = piece.on ? context.currentTime - piece.began : piece.held;
        if (piece.buffer && piece.loop && at > piece.buffer.duration) { at = at % piece.buffer.duration; }
        return at;
    }
    function silence(piece) {
        if (piece.source) {
            piece.source.onended = null;
            try { piece.source.stop(); } catch (over) { }
            piece.source.disconnect();
            piece.source = null;
        }
    }
    function sound(piece) {
        silence(piece);
        if (!piece.on || !piece.buffer) { return; }
        var at = now(piece);
        if (at >= piece.buffer.duration) { piece.on = false; piece.held = 0; return; }
        piece.source = context.createBufferSource();
        piece.source.buffer = piece.buffer;
        piece.source.loop = piece.loop;
        piece.source.connect(piece.gain);
        piece.source.onended = function () { piece.on = false; piece.held = 0; piece.source = null; };
        piece.source.start(0, Math.max(0, at));
    }

    return {
        context: context, out: out, playing: playing, pieces: pieces, started: 0,
        addSound: function (file) {
            var one = { buffer: null };
            sounds.push(one);
            read(file).then(function (buffer) { one.buffer = buffer; }, function () { console.log('no sound ' + file); });
            return sounds.length - 1;
        },
        start: function (number, volume, pitch, pan, loop) {
            var buffer = sounds[number].buffer;
            if (!buffer || context.state !== 'running') { return -1; }
            if (playing.size >= MOST) { end(playing.keys().next().value); }
            var id = next++;
            var source = context.createBufferSource();
            source.buffer = buffer;
            source.playbackRate.value = pitch;
            source.loop = loop;
            var gain = context.createGain();
            gain.gain.value = volume;
            source.connect(gain);
            var one = { source: source, gain: gain, number: number, pan: null };
            if (pan) {
                one.pan = context.createStereoPanner();
                one.pan.pan.value = pan;
                gain.connect(one.pan);
                one.pan.connect(out);
            } else {
                gain.connect(out);
            }
            source.onended = function () { playing.delete(id); gain.disconnect(); };
            source.start();
            playing.set(id, one);
            this.started++;
            return id;
        },
        stopAll: function (number) {
            Array.from(playing.keys()).forEach(function (id) {
                if (playing.get(id).number === number) { end(id); }
            });
        },
        set: function (id, what, value) {
            var one = playing.get(id);
            if (!one) { return; }
            if (what === 'stop') { end(id); }
            if (what === 'volume') { one.gain.gain.value = value; }
            if (what === 'pitch') { one.source.playbackRate.value = value; }
            if (what === 'loop') { one.source.loop = value > 0; }
            if (what === 'pan' && one.pan) { one.pan.pan.value = value; }
        },
        addMusic: function (file) {
            var piece = { file: file, buffer: null, reading: false, on: false, loop: false, began: 0, held: 0,
                          source: null, gain: context.createGain() };
            piece.gain.connect(out);
            pieces.push(piece);
            return pieces.length - 1;
        },
        tell: function (number, what, value) {
            var piece = pieces[number];
            if (what === 'volume') { piece.gain.gain.value = value; }
            if (what === 'loop') { piece.loop = value > 0; if (piece.source) { piece.source.loop = piece.loop; } }
            if (what === 'position') { piece.held = value; piece.began = context.currentTime - value; sound(piece); }
            if (what === 'pause' && piece.on) { piece.held = now(piece); piece.on = false; silence(piece); }
            if (what === 'stop') { piece.on = false; piece.held = 0; silence(piece); piece.buffer = null; }
            if (what === 'play' && !piece.on) {
                piece.on = true;
                piece.began = context.currentTime - piece.held;
                if (piece.buffer) { sound(piece); return; }
                if (piece.reading) { return; }
                piece.reading = true;
                read(piece.file).then(function (buffer) {
                    piece.reading = false;
                    if (piece.on) { piece.buffer = buffer; sound(piece); }
                }, function () { piece.reading = false; console.log('no music ' + piece.file); });
            }
        },
        ask: function (number, what) {
            var piece = pieces[number];
            if (what === 'playing') { return piece.on ? 1 : 0; }
            return now(piece);
        }
    };
})();
