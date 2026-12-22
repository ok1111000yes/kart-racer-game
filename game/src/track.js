/* Turbo Tumble GP — track definition and roadside scenery.
 *
 * The circuit is a list of short segments. Each segment knows how hard the
 * road bends (curve) and the height of its near/far edges (y1/y2); the
 * renderer in main.js projects them into a pseudo-3D view. Scenery sprites
 * and item boxes hang off individual segments. Everything here is pure data
 * plus canvas drawing helpers — no DOM, no assets, fully deterministic.
 */
(function () {
  'use strict';
  var TTG = (window.TTG = window.TTG || {});

  var SEGMENT_LENGTH = 200; // world units per segment
  var RUMBLE = 3; // segments per colour band
  var TRACK_WIDTH = 2000; // half-width of the road, world units
  var START_INDEX = 12; // segment holding the start/finish line

  /* Deterministic RNG so the circuit (and screenshots) look the same
     on every machine. */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function easeIn(a, b, t) { return a + (b - a) * t * t; }
  function easeInOut(a, b, t) { return a + (b - a) * (-Math.cos(t * Math.PI) / 2 + 0.5); }
  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  /* ---- colour helpers (fog blending in the renderer) ---- */
  var rgbCache = {};
  function parseHex(hex) {
    if (!rgbCache[hex]) {
      rgbCache[hex] = [
        parseInt(hex.slice(1, 3), 16),
        parseInt(hex.slice(3, 5), 16),
        parseInt(hex.slice(5, 7), 16),
      ];
    }
    return rgbCache[hex];
  }
  function mixColor(hexA, hexB, t) {
    if (t <= 0) return hexA;
    if (t >= 1) return hexB;
    var a = parseHex(hexA), b = parseHex(hexB);
    var r = Math.round(a[0] + (b[0] - a[0]) * t);
    var g = Math.round(a[1] + (b[1] - a[1]) * t);
    var bl = Math.round(a[2] + (b[2] - a[2]) * t);
    return 'rgb(' + r + ',' + g + ',' + bl + ')';
  }

  var COLORS = {
    skyTop: '#2e7fd6',
    skyMid: '#6db9ec',
    skyLow: '#cdeefb',
    fog: '#bfe3f5',
    grass: ['#63c74d', '#57b544'],
    road: ['#5d626e', '#565b66'],
    rumble: ['#e33f4e', '#f7f7f2'],
    lane: '#ffd94d',
    startDark: '#23262d',
    startLight: '#f7f7f2',
  };

  /* ---- circuit construction ---- */
  function buildTrack() {
    var segments = [];
    var rng = mulberry32(20261223);

    function lastY() {
      return segments.length === 0 ? 0 : segments[segments.length - 1].y2;
    }
    function addSegment(curve, y) {
      var n = segments.length;
      segments.push({
        index: n,
        curve: curve,
        y1: lastY(),
        y2: y,
        band: Math.floor(n / RUMBLE) % 2,
        sprites: [],
        boxes: [],
        start: false,
        // filled in by the renderer each frame:
        p1x: 0, p1y: 0, p1s: 0, p2x: 0, p2y: 0, p2s: 0, clip: 0, fog: 0,
      });
    }
    /* enter/hold/leave phase lengths, curve strength (sign = direction,
       positive bends right), dy = height change in segment units. */
    function addRoad(enter, hold, leave, curve, dy) {
      var startY = lastY();
      var endY = startY + dy * SEGMENT_LENGTH;
      var total = enter + hold + leave;
      var n;
      for (n = 0; n < enter; n++) {
        addSegment(easeIn(0, curve, n / enter), easeInOut(startY, endY, n / total));
      }
      for (n = 0; n < hold; n++) {
        addSegment(curve, easeInOut(startY, endY, (enter + n) / total));
      }
      for (n = 0; n < leave; n++) {
        addSegment(easeInOut(curve, 0, n / leave), easeInOut(startY, endY, (enter + hold + n) / total));
      }
    }

    /* "Tumblewood Circuit": start straight, sweeper, S-curves, a long back
       straight past the village, a hard right, a plunge, and a final
       sweeper back onto the start straight. Heights sum to zero so the
       loop joins smoothly. */
    addRoad(25, 25, 25, 0, 0); // start straight
    addRoad(25, 25, 25, 2, 12); // right sweeper, climbing
    addRoad(20, 20, 20, 0, -6); // short straight, easing down
    addRoad(25, 30, 25, -4, 0); // medium left
    addRoad(15, 15, 15, 3, 18); // right climb
    addRoad(20, 20, 20, -3, -18); // left descent (S-curves)
    addRoad(30, 30, 30, 0, 0); // back straight past the village
    addRoad(20, 25, 20, 6, 8); // hard right
    addRoad(15, 15, 15, -2, -8); // breather left
    addRoad(25, 25, 25, -5, 14); // hard left, uphill
    addRoad(20, 20, 20, 4, -20); // right-hand plunge
    addRoad(25, 25, 25, 0, 6); // rising straight
    addRoad(20, 20, 20, -6, 0); // hard left
    addRoad(25, 35, 25, 2, -6); // final sweeper onto the start straight

    var count = segments.length;

    /* Start/finish line + gantry. */
    segments[START_INDEX].start = true;
    segments[START_INDEX + 1].start = true;
    segments[START_INDEX].sprites.push({ type: 'gantry', offset: 0, seed: 0.5, flip: 1 });

    /* Item boxes: rows of three across the road, roughly every 110
       segments, never on the start straight where the grid sits. */
    for (var b = 95; b < count - 30; b += 110) {
      var seg = segments[b];
      [-0.55, 0, 0.55].forEach(function (off) {
        seg.boxes.push({ offset: off, taken: false, respawn: 0 });
      });
    }

    /* Roadside scenery. Grandstands hug the start straight, village houses
       line the back straight, tyre stacks guard the hard corners, and the
       rest is trees, pines, rocks, lamps and flower patches. */
    function nearStart(i) {
      var d = Math.min(Math.abs(i - START_INDEX), count - Math.abs(i - START_INDEX));
      return d < 26;
    }
    function onBackStraight(i) { return i > 430 && i < 520; }

    for (var i = 0; i < count; i++) {
      var s = segments[i];
      var hard = Math.abs(s.curve) >= 4.5;

      if (i % 8 === 0 && i >= START_INDEX - 4 && i <= START_INDEX + 36) {
        // grandstands only ahead of the grid, set well back from the road
        s.sprites.push({ type: 'grandstand', offset: -3.2, seed: rng(), flip: 1 });
        s.sprites.push({ type: 'grandstand', offset: 3.2, seed: rng(), flip: -1 });
        continue;
      }
      if (onBackStraight(i) && i % 6 === 0) {
        s.sprites.push({ type: 'building', offset: -2.1 - rng() * 0.7, seed: rng(), flip: 1 });
        s.sprites.push({ type: 'building', offset: 2.1 + rng() * 0.7, seed: rng(), flip: -1 });
        if (rng() < 0.6) s.sprites.push({ type: 'lamp', offset: rng() < 0.5 ? -1.25 : 1.25, seed: rng(), flip: 1 });
        continue;
      }
      if (hard && i % 4 === 0) {
        // tyre wall on the outside of the bend + chevron board
        var outside = s.curve > 0 ? -1.3 : 1.3;
        s.sprites.push({ type: 'tire', offset: outside, seed: rng(), flip: 1 });
        if (i % 12 === 0) {
          s.sprites.push({ type: 'chevron', offset: outside * 1.12, seed: rng(), flip: s.curve > 0 ? 1 : -1 });
        }
      }
      if (i % 9 === 0) {
        s.sprites.push({ type: 'lamp', offset: (i % 18 === 0 ? -1.22 : 1.22), seed: rng(), flip: 1 });
      }
      // scattered nature, both sides, never crowding the road edge
      for (var side = -1; side <= 1; side += 2) {
        var roll = rng();
        if (roll < 0.34) {
          var kind = roll < 0.16 ? 'pine' : roll < 0.27 ? 'tree' : roll < 0.31 ? 'rock' : 'flower';
          s.sprites.push({
            type: kind,
            offset: side * (1.7 + rng() * 3.1),
            seed: rng(),
            flip: side,
          });
        }
      }
      if (i % 113 === 40) {
        s.sprites.push({ type: 'balloon', offset: (rng() < 0.5 ? -1 : 1) * (4.4 + rng() * 2.2), seed: rng(), flip: 1 });
      }
      if (i % 61 === 20 && !nearStart(i)) {
        s.sprites.push({ type: 'sign', offset: (rng() < 0.5 ? -1.45 : 1.45), seed: rng(), flip: 1 });
      }
    }

    return {
      segments: segments,
      segmentLength: SEGMENT_LENGTH,
      trackWidth: TRACK_WIDTH,
      trackLength: count * SEGMENT_LENGTH,
      startIndex: START_INDEX,
      startZ: START_INDEX * SEGMENT_LENGTH,
      minimap: buildMinimap(),
    };
  }

  /* Stylised circuit outline for the HUD minimap: a closed, lobed loop
     sampled by arc length so racer dots move at an even pace. Points are
     normalised into a unit box; pointAt(fraction) interpolates. */
  function buildMinimap() {
    var pts = [];
    var N = 240;
    var i, t, r;
    for (i = 0; i < N; i++) {
      t = (i / N) * Math.PI * 2;
      r = 1 + 0.3 * Math.sin(3 * t + 0.7) + 0.16 * Math.sin(5 * t + 2.1) + 0.08 * Math.cos(2 * t);
      pts.push({ x: Math.cos(t) * r * 1.32, y: Math.sin(t) * r });
    }
    // normalise into [0,1]x[0,1] with a little padding
    var minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    pts.forEach(function (p) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    pts.forEach(function (p) {
      p.x = 0.08 + 0.84 * ((p.x - minX) / (maxX - minX));
      p.y = 0.1 + 0.8 * ((p.y - minY) / (maxY - minY));
    });
    var lengths = [0];
    var total = 0;
    for (i = 1; i <= N; i++) {
      var a = pts[i - 1], b = pts[i % N];
      total += Math.hypot(b.x - a.x, b.y - a.y);
      lengths.push(total);
    }
    function pointAt(fraction) {
      var target = (((fraction % 1) + 1) % 1) * total;
      var lo = 0, hi = N;
      while (lo < hi) {
        var mid = (lo + hi) >> 1;
        if (lengths[mid + 1] < target) lo = mid + 1; else hi = mid;
      }
      var segLen = lengths[lo + 1] - lengths[lo] || 1;
      var f = (target - lengths[lo]) / segLen;
      var p = pts[lo % N], q = pts[(lo + 1) % N];
      return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
    }
    return { points: pts, pointAt: pointAt };
  }

  /* ---- scenery drawing ----
     drawSprite(ctx, type, x, y, h, seed, flip): x = centre, y = ground
     line, h = height in pixels. World heights per type live in main.js. */
  function shadow(ctx, x, y, w) {
    ctx.fillStyle = 'rgba(20,40,20,0.22)';
    ctx.beginPath();
    ctx.ellipse(x, y, w * 0.5, Math.max(1.5, w * 0.09), 0, 0, Math.PI * 2);
    ctx.fill();
  }
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  var BUILDING_WALLS = ['#f6e3c5', '#f9d5c0', '#dceef7', '#f3e9b8', '#e8f3dc'];
  var BUILDING_ROOFS = ['#c94f42', '#8a5aa8', '#3e7cb1', '#d98a3d', '#5d8a5a'];
  var BALLOON_COLS = [['#e33f4e', '#ffd23f'], ['#3e7cb1', '#f7f7f2'], ['#7b4fa6', '#ff9ecb'], ['#2fa36b', '#ffd23f']];

  function drawSprite(ctx, type, x, y, h, seed, flip) {
    if (h < 3) return;
    var w;
    ctx.save();
    switch (type) {
      case 'pine': {
        w = h * 0.52;
        shadow(ctx, x, y, w);
        ctx.fillStyle = '#7a4a2b';
        ctx.fillRect(x - h * 0.035, y - h * 0.16, h * 0.07, h * 0.16);
        var greens = ['#1f6e43', '#27824f', '#2f9e5f'];
        for (var i = 0; i < 3; i++) {
          var tierW = w * (1 - i * 0.24);
          var tierY = y - h * (0.1 + i * 0.27);
          ctx.fillStyle = greens[i];
          ctx.beginPath();
          ctx.moveTo(x - tierW / 2, tierY);
          ctx.lineTo(x + tierW / 2, tierY);
          ctx.lineTo(x, tierY - h * 0.42);
          ctx.closePath();
          ctx.fill();
        }
        break;
      }
      case 'tree': {
        w = h * 0.78;
        shadow(ctx, x, y, w);
        ctx.fillStyle = '#8a5a33';
        ctx.beginPath();
        ctx.moveTo(x - h * 0.045, y);
        ctx.lineTo(x - h * 0.02, y - h * 0.42);
        ctx.lineTo(x + h * 0.02, y - h * 0.42);
        ctx.lineTo(x + h * 0.045, y);
        ctx.closePath();
        ctx.fill();
        var blobs = [
          [0, -0.72, 0.3, '#2f9e5f'],
          [-0.2, -0.56, 0.22, '#27824f'],
          [0.2, -0.56, 0.22, '#35b06a'],
          [0.02, -0.88, 0.2, '#3fbf72'],
        ];
        blobs.forEach(function (b) {
          ctx.fillStyle = b[3];
          ctx.beginPath();
          ctx.arc(x + b[0] * h, y + b[1] * h, b[2] * h, 0, Math.PI * 2);
          ctx.fill();
        });
        if (seed > 0.6 && h > 26) { // blossom / fruit dots on some trees
          ctx.fillStyle = seed > 0.8 ? '#ff9ecb' : '#ffd23f';
          var rng = mulberry32(Math.floor(seed * 100000));
          for (var d = 0; d < 9; d++) {
            ctx.beginPath();
            ctx.arc(x + (rng() - 0.5) * w * 0.8, y - h * (0.5 + rng() * 0.45), Math.max(1, h * 0.022), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        break;
      }
      case 'rock': {
        w = h * 1.5;
        shadow(ctx, x, y, w);
        ctx.fillStyle = '#8d94a0';
        ctx.beginPath();
        ctx.moveTo(x - w / 2, y);
        ctx.lineTo(x - w * 0.28, y - h * 0.75);
        ctx.lineTo(x + w * 0.05, y - h);
        ctx.lineTo(x + w * 0.38, y - h * 0.55);
        ctx.lineTo(x + w / 2, y);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#a7aeb9';
        ctx.beginPath();
        ctx.moveTo(x - w * 0.28, y - h * 0.75);
        ctx.lineTo(x + w * 0.05, y - h);
        ctx.lineTo(x + w * 0.12, y - h * 0.3);
        ctx.lineTo(x - w * 0.1, y - h * 0.25);
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'flower': {
        w = h * 2.4;
        ctx.fillStyle = '#4da33f';
        ctx.beginPath();
        ctx.ellipse(x, y - h * 0.18, w / 2, h * 0.3, 0, 0, Math.PI * 2);
        ctx.fill();
        var cols = ['#ff6b9d', '#ffd23f', '#ffffff', '#ff8c42'];
        var frng = mulberry32(Math.floor(seed * 100000) + 7);
        for (var f = 0; f < 12; f++) {
          ctx.fillStyle = cols[f % cols.length];
          ctx.beginPath();
          ctx.arc(x + (frng() - 0.5) * w * 0.85, y - h * (0.1 + frng() * 0.4), Math.max(1, h * 0.09), 0, Math.PI * 2);
          ctx.fill();
        }
        break;
      }
      case 'lamp': {
        shadow(ctx, x, y, h * 0.3);
        ctx.strokeStyle = '#3c4654';
        ctx.lineWidth = Math.max(1, h * 0.035);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x, y - h);
        ctx.quadraticCurveTo(x, y - h * 1.04, x - flip * h * 0.3, y - h * 1.0);
        ctx.stroke();
        ctx.fillStyle = '#fff3b0';
        ctx.beginPath();
        ctx.ellipse(x - flip * h * 0.32, y - h * 0.99, h * 0.09, h * 0.05, 0, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'tire': {
        w = h * 1.15;
        shadow(ctx, x, y, w);
        var bands = ['#e33f4e', '#f7f7f2', '#2e7fd6'];
        for (var ti = 0; ti < 3; ti++) {
          var ty = y - (ti + 1) * h * 0.33;
          ctx.fillStyle = '#2b2e35';
          rr(ctx, x - w / 2, ty, w, h * 0.34, h * 0.1);
          ctx.fill();
          ctx.fillStyle = bands[(ti + Math.floor(seed * 3)) % 3];
          ctx.fillRect(x - w / 2, ty + h * 0.11, w, h * 0.12);
        }
        break;
      }
      case 'chevron': {
        w = h * 1.7;
        shadow(ctx, x, y, w * 0.7);
        ctx.fillStyle = '#6b7280';
        ctx.fillRect(x - h * 0.05, y - h * 0.55, h * 0.1, h * 0.55);
        ctx.fillStyle = '#ffd23f';
        rr(ctx, x - w / 2, y - h, w, h * 0.52, h * 0.07);
        ctx.fill();
        ctx.strokeStyle = '#23262d';
        ctx.lineWidth = Math.max(1, h * 0.045);
        ctx.stroke();
        ctx.strokeStyle = '#23262d';
        ctx.lineWidth = Math.max(1.5, h * 0.11);
        ctx.lineCap = 'round';
        for (var ci = -1; ci <= 1; ci++) {
          var cx = x + ci * w * 0.28;
          ctx.beginPath();
          ctx.moveTo(cx - flip * h * 0.16, y - h * 0.9);
          ctx.lineTo(cx + flip * h * 0.16, y - h * 0.74);
          ctx.lineTo(cx - flip * h * 0.16, y - h * 0.58);
          ctx.stroke();
        }
        break;
      }
      case 'sign': {
        w = h * 1.25;
        shadow(ctx, x, y, w * 0.7);
        ctx.fillStyle = '#7a4a2b';
        ctx.fillRect(x - h * 0.05, y - h * 0.6, h * 0.1, h * 0.6);
        ctx.fillStyle = '#a06a3a';
        rr(ctx, x - w / 2, y - h, w, h * 0.48, h * 0.06);
        ctx.fill();
        ctx.strokeStyle = '#7a4a2b';
        ctx.lineWidth = Math.max(1, h * 0.04);
        ctx.stroke();
        // painted star
        ctx.fillStyle = '#ffd23f';
        ctx.beginPath();
        for (var si = 0; si < 10; si++) {
          var ang = -Math.PI / 2 + si * Math.PI / 5;
          var rad = (si % 2 === 0 ? 0.17 : 0.075) * h;
          var px = x + Math.cos(ang) * rad, py = y - h * 0.76 + Math.sin(ang) * rad;
          if (si === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        break;
      }
      case 'building': {
        w = h * 0.95;
        shadow(ctx, x, y, w * 1.15);
        var wall = BUILDING_WALLS[Math.floor(seed * BUILDING_WALLS.length) % BUILDING_WALLS.length];
        var roof = BUILDING_ROOFS[Math.floor(seed * 7 * BUILDING_ROOFS.length) % BUILDING_ROOFS.length];
        ctx.fillStyle = wall;
        ctx.fillRect(x - w / 2, y - h * 0.78, w, h * 0.78);
        ctx.fillStyle = roof;
        ctx.beginPath();
        ctx.moveTo(x - w * 0.58, y - h * 0.78);
        ctx.lineTo(x, y - h);
        ctx.lineTo(x + w * 0.58, y - h * 0.78);
        ctx.closePath();
        ctx.fill();
        // door + awning
        ctx.fillStyle = '#6b4a2f';
        ctx.fillRect(x - w * 0.11, y - h * 0.3, w * 0.22, h * 0.3);
        ctx.fillStyle = roof;
        ctx.beginPath();
        ctx.moveTo(x - w * 0.2, y - h * 0.32);
        ctx.lineTo(x + w * 0.2, y - h * 0.32);
        ctx.lineTo(x + w * 0.14, y - h * 0.42);
        ctx.lineTo(x - w * 0.14, y - h * 0.42);
        ctx.closePath();
        ctx.fill();
        if (h > 34) {
          ctx.fillStyle = '#bfe3f5';
          var colsN = 3, rowsN = 3;
          for (var wy = 0; wy < rowsN; wy++) {
            for (var wx = 0; wx < colsN; wx++) {
              if (wy === rowsN - 1 && wx === 1) continue; // door spot
              ctx.fillRect(
                x - w / 2 + w * (0.12 + wx * 0.3),
                y - h * (0.72 - wy * 0.2),
                w * 0.17, h * 0.12
              );
            }
          }
        }
        break;
      }
      case 'grandstand': {
        w = h * 2.5;
        shadow(ctx, x, y, w * 1.05);
        // stepped terraces
        var rows = 4;
        for (var ri = 0; ri < rows; ri++) {
          var ry = y - (ri + 1) * h * 0.17;
          ctx.fillStyle = ri % 2 ? '#d7dde6' : '#c3ccd8';
          ctx.fillRect(x - w / 2 + ri * w * 0.02, ry, w - ri * w * 0.04, h * 0.17);
        }
        // crowd dots
        if (h > 22) {
          var crng = mulberry32(Math.floor(seed * 100000) + 31);
          var crowdCols = ['#e33f4e', '#ffd23f', '#2e7fd6', '#f7f7f2', '#ff8c42', '#7b4fa6'];
          var dots = Math.min(90, Math.floor(w / 3));
          for (var cd = 0; cd < dots; cd++) {
            var row = Math.floor(crng() * rows);
            ctx.fillStyle = crowdCols[Math.floor(crng() * crowdCols.length)];
            ctx.beginPath();
            ctx.arc(
              x - w / 2 + crng() * w,
              y - row * h * 0.17 - h * 0.1,
              Math.min(4, Math.max(1, h * 0.028)), 0, Math.PI * 2
            );
            ctx.fill();
          }
        }
        // striped canopy roof on posts
        ctx.fillStyle = '#3c4654';
        ctx.fillRect(x - w * 0.46, y - h * 0.98, Math.max(1.5, h * 0.04), h * 0.34);
        ctx.fillRect(x + w * 0.42, y - h * 0.98, Math.max(1.5, h * 0.04), h * 0.34);
        var stripes = 8;
        for (var st = 0; st < stripes; st++) {
          ctx.fillStyle = st % 2 ? '#f7f7f2' : '#e33f4e';
          var sx = x - w * 0.55 + (st * w * 1.1) / stripes;
          ctx.beginPath();
          ctx.moveTo(sx, y - h * 0.82);
          ctx.lineTo(sx + (w * 1.1) / stripes, y - h * 0.82);
          ctx.lineTo(sx + (w * 1.1) / stripes - w * 0.03, y - h);
          ctx.lineTo(sx - w * 0.03, y - h);
          ctx.closePath();
          ctx.fill();
        }
        break;
      }
      case 'balloon': {
        // h spans ground -> top of envelope; the balloon floats high.
        var by = y - h * 0.78;
        var br = h * 0.21;
        var pair = BALLOON_COLS[Math.floor(seed * BALLOON_COLS.length) % BALLOON_COLS.length];
        ctx.strokeStyle = 'rgba(60,50,40,0.7)';
        ctx.lineWidth = Math.max(1, h * 0.008);
        ctx.beginPath();
        ctx.moveTo(x - br * 0.45, by + br * 0.85);
        ctx.lineTo(x - br * 0.22, by + br * 1.45);
        ctx.moveTo(x + br * 0.45, by + br * 0.85);
        ctx.lineTo(x + br * 0.22, by + br * 1.45);
        ctx.stroke();
        for (var bi = 0; bi < 6; bi++) {
          ctx.fillStyle = bi % 2 ? pair[0] : pair[1];
          ctx.beginPath();
          ctx.ellipse(x, by, br * (1 - Math.abs(bi - 2.5) * 0.0), br * 1.12, 0, 0, Math.PI * 2);
          // draw vertical gores by clipping slices
          ctx.save();
          ctx.beginPath();
          ctx.rect(x - br + (bi * br * 2) / 6, by - br * 1.2, (br * 2) / 6 + 1, br * 2.4);
          ctx.clip();
          ctx.beginPath();
          ctx.ellipse(x, by, br, br * 1.12, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = '#8a5a33';
        ctx.fillRect(x - br * 0.24, by + br * 1.45, br * 0.48, br * 0.36);
        break;
      }
      case 'gantry': {
        // x = road centre, h = height of the banner beam; width spans road.
        w = h * 3.4;
        var postW = Math.max(2, h * 0.07);
        ctx.fillStyle = '#3c4654';
        ctx.fillRect(x - w / 2, y - h, postW, h);
        ctx.fillRect(x + w / 2 - postW, y - h, postW, h);
        // banner with chequered trim
        var bh = h * 0.3;
        ctx.fillStyle = '#1f4e79';
        rr(ctx, x - w / 2 - postW * 0.4, y - h - bh * 0.15, w + postW * 0.8, bh, bh * 0.18);
        ctx.fill();
        var sq = bh * 0.34;
        for (var gx = 0; gx < Math.floor((w + postW) / sq); gx++) {
          ctx.fillStyle = gx % 2 ? '#f7f7f2' : '#23262d';
          ctx.fillRect(x - w / 2 + gx * sq, y - h - bh * 0.15, sq, sq * 0.8);
          ctx.fillStyle = gx % 2 ? '#23262d' : '#f7f7f2';
          ctx.fillRect(x - w / 2 + gx * sq, y - h + bh * 0.85 - sq * 0.8, sq, sq * 0.8);
        }
        if (h > 40) {
          ctx.fillStyle = '#ffffff';
          ctx.font = '900 ' + Math.round(bh * 0.52) + 'px "Trebuchet MS", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText('TURBO TUMBLE GP', x, y - h + bh * 0.36);
        }
        break;
      }
      default:
        break;
    }
    ctx.restore();
  }

  /* World heights (units) for each scenery type; the renderer converts
     with the segment scale. */
  var SPRITE_HEIGHTS = {
    pine: 3000, tree: 2600, rock: 900, flower: 420, lamp: 2150,
    tire: 950, chevron: 1250, sign: 1500, building: 3600,
    grandstand: 3000, balloon: 9200, gantry: 2600,
  };

  TTG.Track = {
    buildTrack: buildTrack,
    drawSprite: drawSprite,
    mulberry32: mulberry32,
    clamp: clamp,
    mixColor: mixColor,
    COLORS: COLORS,
    SPRITE_HEIGHTS: SPRITE_HEIGHTS,
    SEGMENT_LENGTH: SEGMENT_LENGTH,
    TRACK_WIDTH: TRACK_WIDTH,
    START_INDEX: START_INDEX,
  };
})();
