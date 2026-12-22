/* Turbo Tumble GP — game loop, physics, rendering and screens.
 *
 * A pseudo-3D arcade kart racer on a single canvas. The road is the
 * segment list from track.js projected with a simple pinhole camera;
 * karts, scenery and items are drawn far-to-near inside the same pass so
 * hills occlude things correctly. Physics runs on a fixed 1/60 step.
 *
 * Controls: arrows / WASD drive, Shift drifts (release for a mini-boost),
 * Space uses the item in the slot, P pauses, R restarts, M mutes.
 * Mouse: click buttons, click the item slot to use it, or hold the left /
 * right of the screen to steer. Fully offline, zero network requests.
 */
(function () {
  'use strict';
  var TTG = window.TTG;
  var Track = TTG.Track;
  var Karts = TTG.Karts;
  var AudioSys = TTG.Audio;
  var clamp = Track.clamp;
  var COLORS = Track.COLORS;

  var W = 1280, H = 720;
  var SEG = Track.SEGMENT_LENGTH;
  var TRACK_WIDTH = Track.TRACK_WIDTH;
  var CAMERA_HEIGHT = 1050;
  var CAMERA_DEPTH = 0.84;
  var PLAYER_Z = CAMERA_HEIGHT * CAMERA_DEPTH;
  var DRAW_DISTANCE = 150;
  var MAX_SPEED = 12500; // world units per second
  var LAPS = 3;
  var STEP = 1 / 60;

  var canvas = document.getElementById('game');
  if (!canvas || !canvas.getContext) {
    document.body.className = 'no-canvas';
    return;
  }
  var ctx = canvas.getContext('2d');

  var track = Track.buildTrack();
  var segments = track.segments;
  var SEG_COUNT = segments.length;
  var TRACK_LENGTH = track.trackLength;
  var boxSegments = segments.filter(function (s) { return s.boxes.length > 0; });

  /* ---------------- state ---------------- */
  var state = 'title'; // title | countdown | racing | paused | finished
  var racers = [];
  var player = null;
  var peels = [];
  var particles = [];
  var buttons = [];
  var raceTime = 0;
  var countdownT = 0;
  var lastCountBeep = 9;
  var goFlashT = 0;
  var banner = null; // {text, sub, age, ttl}
  var shake = 0;
  var skyOffset = 0;
  var hillOffset = 0;
  var animT = 0; // wall-clock-ish animation time (frozen in shot mode)
  var playerPos = 8;
  var bestTotal = loadBest();
  var stats = null;
  var shotMode = null;
  var mouse = { x: -1, y: -1, down: false };

  var itemState = { held: null, rouletteT: 0, rouletteShown: null, tickT: 0 };
  var drift = { active: false, dir: 0, charge: 0 };
  var input = { up: false, down: false, left: false, right: false, drift: false };

  function loadBest() {
    try {
      var v = parseFloat(window.localStorage.getItem('ttgp_best_total'));
      return isFinite(v) && v > 0 ? v : 0;
    } catch (e) { return 0; }
  }
  function saveBest(v) {
    try { window.localStorage.setItem('ttgp_best_total', String(v)); } catch (e) { /* private mode */ }
  }

  /* ---------------- helpers ---------------- */
  function mod(n, m) { return ((n % m) + m) % m; }
  function segmentIndexAt(dist) {
    return Math.floor(mod(track.startZ + dist, TRACK_LENGTH) / SEG) % SEG_COUNT;
  }
  function segmentAt(dist) { return segments[segmentIndexAt(dist)]; }
  function curveAhead(dist, aheadSegs) {
    var idx = segmentIndexAt(dist);
    var sum = 0, weight = 0;
    for (var i = 2; i < aheadSegs; i++) {
      var wgt = 1 - i / (aheadSegs * 1.6);
      sum += segments[(idx + i) % SEG_COUNT].curve * wgt;
      weight += wgt;
    }
    return weight ? sum / weight : 0;
  }
  function ordinal(n) {
    return n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');
  }
  function fmtTime(sec) {
    if (!isFinite(sec) || sec <= 0) return '--:--.--';
    var m = Math.floor(sec / 60);
    var s = sec - m * 60;
    return m + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
  }
  function showBanner(text, sub, ttl) {
    banner = { text: text, sub: sub || '', age: 0, ttl: ttl || 1.9 };
  }
  function rankings() {
    return racers.slice().sort(function (a, b) {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.dist - a.dist;
    });
  }

  /* ---------------- race setup ---------------- */
  function resetRace() {
    racers = Karts.makeRacers();
    player = racers[0];
    // grid: quickest rivals at the front, player sixth of eight
    var aiBySkill = racers.slice(1).sort(function (a, b) { return b.skill - a.skill; });
    var slots = [aiBySkill[0], aiBySkill[1], aiBySkill[2], aiBySkill[3], aiBySkill[4], player, aiBySkill[5], aiBySkill[6]];
    slots.forEach(function (r, slot) {
      var row = Math.floor(slot / 2);
      r.dist = -(row * 1150 + 750);
      r.x = slot % 2 === 0 ? -0.42 : 0.42;
      r.speed = 0;
      r.reactT = 0.12 + (slot % 4) * 0.09;
    });
    peels = [];
    particles = [];
    boxSegments.forEach(function (s) {
      s.boxes.forEach(function (b) { b.taken = false; b.respawn = 0; });
    });
    raceTime = 0;
    goFlashT = 0;
    banner = null;
    shake = 0;
    skyOffset = 0;
    hillOffset = 0;
    itemState = { held: null, rouletteT: 0, rouletteShown: null, tickT: 0 };
    drift = { active: false, dir: 0, charge: 0 };
    stats = { boxes: 0, itemsUsed: 0, drifts: 0, topSpeed: 0, offroadT: 0, bumps: 0, slips: 0 };
    playerPos = 6;
  }

  function startRace() {
    resetRace();
    state = 'countdown';
    countdownT = 3.2;
    lastCountBeep = 9;
  }

  /* ---------------- particles ---------------- */
  function spawnParticle(p) {
    if (particles.length > 420) particles.shift();
    p.age = 0;
    particles.push(p);
  }
  function puff(x, y, color, size, vx, vy, ttl) {
    spawnParticle({
      x: x, y: y, vx: vx, vy: vy, size: size, color: color,
      ttl: ttl, gravity: -60, drag: 1.6, shape: 'circle', grow: 1.9,
    });
  }
  function sparkle(x, y, color) {
    spawnParticle({
      x: x, y: y,
      vx: (Math.random() - 0.5) * 130, vy: -40 - Math.random() * 110,
      size: 5 + Math.random() * 7, color: color,
      ttl: 0.45 + Math.random() * 0.3, gravity: 130, drag: 0.4, shape: 'star', grow: 0.4,
    });
  }
  function confettiBurst(n, rng) {
    var cols = ['#e33f4e', '#ffd23f', '#2e7fd6', '#2fa36b', '#ff6b9d', '#7b4fa6'];
    var rand = rng || Math.random;
    for (var i = 0; i < n; i++) {
      spawnParticle({
        x: rand() * W, y: -30 - rand() * H * 0.55,
        vx: (rand() - 0.5) * 90, vy: 90 + rand() * 170,
        size: 6 + rand() * 8, color: cols[i % cols.length],
        ttl: 3.2 + rand() * 1.6, gravity: 60, drag: 0.25,
        shape: 'rect', rot: rand() * Math.PI, vr: (rand() - 0.5) * 9, grow: 1,
      });
    }
  }
  function updateParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.age += dt;
      if (p.age >= p.ttl) { particles.splice(i, 1); continue; }
      p.vy += p.gravity * dt;
      var dragF = Math.max(0, 1 - p.drag * dt);
      p.vx *= dragF; p.vy *= dragF;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.vr) p.rot += p.vr * dt;
    }
  }
  function drawParticles() {
    particles.forEach(function (p) {
      var f = 1 - p.age / p.ttl;
      ctx.save();
      ctx.globalAlpha = Math.min(1, f * 1.6);
      ctx.fillStyle = p.color;
      var size = p.size * (p.grow === 1 ? 1 : 1 + (p.grow - 1) * (p.age / p.ttl));
      if (p.shape === 'rect') {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot || 0);
        ctx.fillRect(-size / 2, -size / 4, size, size / 2);
      } else if (p.shape === 'star') {
        Karts.drawStar(ctx, p.x, p.y, size, p.color, null);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, Math.max(0.6, size * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    });
  }

  /* ---------------- items ---------------- */
  function pickItem() {
    var roll = Math.random();
    if (playerPos <= 2) return roll < 0.5 ? 'banana' : roll < 0.9 ? 'chili' : 'star';
    if (playerPos <= 5) return roll < 0.5 ? 'chili' : roll < 0.75 ? 'banana' : 'star';
    return roll < 0.45 ? 'chili' : roll < 0.85 ? 'star' : 'banana';
  }
  function useItem() {
    if (state !== 'racing' || !itemState.held || itemState.rouletteT > 0) return;
    var id = itemState.held;
    itemState.held = null;
    stats.itemsUsed++;
    if (id === 'chili') {
      player.boostTimer = 2.0;
      AudioSys.sfx.boost();
      showBanner('CHILI BOOST!', '', 0.9);
    } else if (id === 'star') {
      player.starTimer = 6;
      AudioSys.sfx.star();
      showBanner('SPARKLE STAR!', 'untouchable for 6 seconds', 1.1);
    } else if (id === 'banana') {
      dropPeel(player);
      AudioSys.sfx.click();
    }
  }
  function dropPeel(owner) {
    peels.push({
      z: mod(track.startZ + owner.dist - 650, TRACK_LENGTH),
      x: owner.x,
      owner: owner,
      graceUntil: owner.dist + TRACK_LENGTH * 0.55,
      age: 0,
    });
    if (peels.length > 14) peels.shift();
  }
  function spinOut(racer) {
    racer.spinTimer = 1.25;
    racer.speed *= 0.32;
    if (racer.isPlayer) {
      drift.active = false;
      drift.charge = 0;
      shake = Math.max(shake, 7);
      AudioSys.sfx.slip();
      stats.slips++;
      showBanner('BANANA SLIP!', '', 1.0);
    }
  }

  /* ---------------- physics ---------------- */
  function effectiveMax(racer) {
    var mult = 1;
    if (racer.boostTimer > 0) mult = Math.max(mult, 1.42);
    if (racer.driftBoostT > 0) mult = Math.max(mult, 1.26);
    if (racer.starTimer > 0) mult = Math.max(mult, 1.22);
    return MAX_SPEED * mult;
  }

  function updatePlayer(dt) {
    var p = player;
    var speedRatio = p.speed / MAX_SPEED;
    var seg = segmentAt(p.dist + PLAYER_Z);
    var steerInput = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (mouse.down && state === 'racing') {
      if (mouse.x < W * 0.38) steerInput = -1;
      else if (mouse.x > W * 0.62) steerInput = 1;
    }
    var throttle = input.up || (mouse.down && state === 'racing');
    var braking = input.down;

    p.boostTimer = Math.max(0, p.boostTimer - dt);
    p.starTimer = Math.max(0, p.starTimer - dt);
    p.driftBoostT = Math.max(0, (p.driftBoostT || 0) - dt);
    p.bumpCooldown = Math.max(0, (p.bumpCooldown || 0) - dt);

    if (p.spinTimer > 0) {
      p.spinTimer -= dt;
      p.speed += (MAX_SPEED * 0.2 - p.speed) * Math.min(1, dt * 2.4);
      steerInput = 0;
    } else {
      // drift: hold Shift while steering at speed, release for mini-boost
      if (!drift.active && input.drift && steerInput !== 0 && speedRatio > 0.42) {
        drift.active = true;
        drift.dir = steerInput;
        drift.charge = 0;
        stats.drifts++;
      }
      if (drift.active) {
        if (!input.drift || speedRatio < 0.3) {
          if (drift.charge > 0.45) {
            p.driftBoostT = 0.55 + Math.min(0.65, drift.charge * 0.35);
            AudioSys.sfx.driftBoost();
          }
          drift.active = false;
          drift.charge = 0;
        } else {
          drift.charge = Math.min(2.2, drift.charge + dt * (0.75 + Math.abs(seg.curve) * 0.09));
          // smoke from the rear tyres
          var kartX = W / 2 + drift.dir * 26;
          puff(kartX - drift.dir * 95 + (Math.random() - 0.5) * 34, H - 46, 'rgba(235,240,245,0.5)',
            18 + Math.random() * 18, -drift.dir * (70 + Math.random() * 80), -22 - Math.random() * 26, 0.55);
          if (drift.charge > 0.45 && Math.random() < 0.5) {
            sparkle(kartX - drift.dir * 110, H - 52, drift.charge > 1.3 ? '#ff9a3d' : '#7fd4ff');
          }
        }
      }
      var steerRate = 2.55 * speedRatio * (drift.active ? 1.38 : 1);
      var dx = steerInput * steerRate * dt;
      if (drift.active) dx += drift.dir * 0.55 * speedRatio * dt;
      p.x += dx;
      // centrifugal push out of bends (drifting mostly cancels it)
      p.x -= seg.curve * speedRatio * speedRatio * 0.34 * dt * (drift.active ? 0.42 : 1);
      p.steerVis += ((drift.active ? drift.dir : steerInput) - p.steerVis) * Math.min(1, dt * 9);
    }
    p.x = clamp(p.x, -2.4, 2.4);

    var offroad = Math.abs(p.x) > 1.02;
    var maxSpeed = effectiveMax(p);
    if (offroad && p.starTimer <= 0) {
      maxSpeed = Math.min(maxSpeed, MAX_SPEED * 0.34);
      stats.offroadT += dt;
      if (speedRatio > 0.25) {
        shake = Math.max(shake, 2.2);
        if (Math.random() < 0.75) {
          puff(W / 2 + (Math.random() - 0.5) * 190, H - 40, 'rgba(146,110,66,0.65)',
            20 + Math.random() * 20, (Math.random() - 0.5) * 90, -50 - Math.random() * 60, 0.5);
        }
      }
    }
    if (throttle && p.spinTimer <= 0) {
      var accel = MAX_SPEED / 3.1 * (p.boostTimer > 0 || p.driftBoostT > 0 ? 1.7 : 1);
      p.speed += accel * dt * (1 - Math.max(0, p.speed / maxSpeed) * 0.55);
    } else if (braking) {
      p.speed -= MAX_SPEED * 0.95 * dt;
    } else {
      p.speed -= MAX_SPEED / 7 * dt;
    }
    if (p.speed > maxSpeed) p.speed += (maxSpeed - p.speed) * Math.min(1, dt * 1.7);
    p.speed = clamp(p.speed, 0, MAX_SPEED * 1.5);
    stats.topSpeed = Math.max(stats.topSpeed, p.speed);

    var prevDist = p.dist;
    p.dist += p.speed * dt;
    checkLapCrossing(p, prevDist);
    checkItemBoxes(p);
    if (p.starTimer > 0 && Math.random() < 0.85) {
      sparkle(W / 2 + (Math.random() - 0.5) * 260, H - 60 - Math.random() * 150,
        'hsl(' + Math.floor((animT * 320) % 360) + ',100%,72%)');
    }
    if (p.boostTimer > 0 && Math.random() < 0.8) {
      puff(W / 2 + (Math.random() - 0.5) * 130, H - 30, 'rgba(255,170,60,0.55)',
        30 + Math.random() * 26, (Math.random() - 0.5) * 60, 130 + Math.random() * 90, 0.34);
    }
  }

  function checkLapCrossing(racer, prevDist) {
    var prevLap = Math.floor(prevDist / TRACK_LENGTH);
    var lap = Math.floor(racer.dist / TRACK_LENGTH);
    if (lap > prevLap && lap >= 1 && !racer.finished) {
      var lapTime = raceTime - racer.lapStart;
      racer.lastLap = lapTime;
      if (racer.bestLap === 0 || lapTime < racer.bestLap) racer.bestLap = lapTime;
      racer.lapStart = raceTime;
      if (racer.isPlayer && state === 'racing') {
        if (lap === LAPS - 1) { showBanner('FINAL LAP!', 'make it count', 2.0); AudioSys.sfx.lap(); }
        else if (lap < LAPS) { showBanner('LAP ' + (lap + 1), 'last lap ' + fmtTime(lapTime), 1.7); AudioSys.sfx.lap(); }
      }
    }
    if (!racer.finished && racer.dist >= LAPS * TRACK_LENGTH) {
      racer.finished = true;
      racer.finishTime = raceTime;
      if (racer.isPlayer && state === 'racing') finishRace();
    }
  }

  function checkItemBoxes(p) {
    var seg = segmentAt(p.dist + PLAYER_Z * 0.4);
    if (!seg.boxes.length) return;
    for (var i = 0; i < seg.boxes.length; i++) {
      var box = seg.boxes[i];
      if (box.taken) continue;
      if (Math.abs(p.x - box.offset) < 0.36 && !itemState.held && itemState.rouletteT <= 0) {
        box.taken = true;
        box.respawn = 7;
        itemState.rouletteT = 0.85;
        itemState.tickT = 0;
        itemState.rouletteShown = Karts.ITEMS[0].id;
        stats.boxes++;
        AudioSys.sfx.pickup();
      }
    }
  }

  function updateAI(r, dt) {
    r.boostTimer = Math.max(0, r.boostTimer - dt);
    r.starTimer = Math.max(0, r.starTimer - dt);
    if (r.reactT > 0) { r.reactT -= dt; return; }
    var curve = curveAhead(r.dist, 16);
    var diff = player.dist - r.dist;
    var rubber = clamp(1 + diff / 110000, 0.962, 1.045);
    var targetRatio = clamp(1 - Math.max(0, Math.abs(curve) - 1.1) * 0.052, 0.6, 1);
    var targetSpeed = MAX_SPEED * r.skill * rubber * targetRatio;
    if (r.finished) targetSpeed = MAX_SPEED * 0.55;
    if (r.spinTimer > 0) {
      r.spinTimer -= dt;
      targetSpeed = MAX_SPEED * 0.2;
    }
    var accel = MAX_SPEED / 3.6;
    if (r.speed < targetSpeed) r.speed = Math.min(targetSpeed, r.speed + accel * dt);
    else r.speed = Math.max(targetSpeed, r.speed - MAX_SPEED * 0.8 * dt);

    // racing line: hug the inside, wander a little, dodge kart ahead
    var targetX = clamp(-curve * 0.085, -0.58, 0.58) + Math.sin(animT * 0.45 + r.wanderPhase) * 0.22;
    for (var i = 0; i < racers.length; i++) {
      var other = racers[i];
      if (other === r) continue;
      var rel = other.dist - r.dist;
      if (rel > 0 && rel < 1500 && Math.abs(other.x - r.x) < 0.34) {
        targetX = clamp(other.x + (r.x <= other.x ? -0.55 : 0.55), -0.85, 0.85);
      }
    }
    // dodge banana peels sometimes (not always — comedy needs victims)
    for (var j = 0; j < peels.length; j++) {
      var dz = mod(peels[j].z - mod(track.startZ + r.dist, TRACK_LENGTH) + TRACK_LENGTH / 2, TRACK_LENGTH) - TRACK_LENGTH / 2;
      if (dz > 300 && dz < 2600 && Math.abs(peels[j].x - r.x) < 0.3 && Math.sin(r.wanderPhase * 7) > -0.2) {
        targetX = clamp(peels[j].x + (r.x <= peels[j].x ? -0.6 : 0.6), -0.85, 0.85);
      }
    }
    var prevX = r.x;
    var maxMove = 1.05 * dt * Math.max(0.25, r.speed / MAX_SPEED);
    r.x += clamp(targetX - r.x, -maxMove, maxMove);
    r.x = clamp(r.x, -0.92, 0.92);
    r.steerVis = clamp((r.x - prevX) / Math.max(dt, 0.001) * 0.55, -1, 1);

    var prevDist = r.dist;
    r.dist += r.speed * dt;
    checkLapCrossing(r, prevDist);

    // cheeky peel drops when the player is closing in behind
    r.peelCooldown -= dt;
    var behind = r.dist - player.dist;
    if (r.peelCooldown <= 0 && behind > 900 && behind < 5600 && state === 'racing' && !r.finished) {
      dropPeel(r);
      r.peelCooldown = 15 + Math.random() * 9;
    }
  }

  function updateCollisions(dt) {
    var p = player;
    racers.forEach(function (r) {
      if (r.isPlayer) return;
      var rel = r.dist - p.dist;
      if (Math.abs(rel) < 540 && Math.abs(r.x - p.x) < 0.31) {
        if (p.starTimer > 0 && r.spinTimer <= 0) {
          spinOut(r);
          AudioSys.sfx.bump();
          showBanner('STAR POWER!', r.name + ' goes spinning', 0.9);
        } else if (rel > 60 && p.speed > r.speed && p.bumpCooldown <= 0) {
          p.speed = r.speed * 0.93;
          p.x += (p.x <= r.x ? -1 : 1) * 0.07;
          p.bumpCooldown = 0.45;
          shake = Math.max(shake, 5);
          stats.bumps++;
          AudioSys.sfx.bump();
        } else if (Math.abs(rel) <= 60) {
          var push = (p.x <= r.x ? -1 : 1) * dt * 0.85;
          p.x += push;
          r.x -= push * 0.6;
        }
      }
    });
    // banana peels vs everyone
    for (var i = peels.length - 1; i >= 0; i--) {
      var peel = peels[i];
      peel.age += dt;
      if (peel.age > 50) { peels.splice(i, 1); continue; }
      for (var j = 0; j < racers.length; j++) {
        var r = racers[j];
        if (r.spinTimer > 0 || r.starTimer > 0 || r.speed < MAX_SPEED * 0.18) continue;
        if (r === peel.owner && r.dist < peel.graceUntil) continue;
        var rz = mod(track.startZ + r.dist, TRACK_LENGTH);
        var dz = mod(rz - peel.z + TRACK_LENGTH / 2, TRACK_LENGTH) - TRACK_LENGTH / 2;
        if (Math.abs(dz) < 210 && Math.abs(r.x - peel.x) < 0.17) {
          spinOut(r);
          peels.splice(i, 1);
          break;
        }
      }
    }
  }

  function finishRace() {
    state = 'finished';
    var rank = rankings().indexOf(player) + 1;
    playerPos = rank;
    if (bestTotal === 0 || raceTime < bestTotal) {
      bestTotal = raceTime;
      saveBest(bestTotal);
    }
    confettiBurst(170);
    AudioSys.sfx.fanfare();
    AudioSys.engine(0, false, false);
  }

  function update(dt) {
    animT += dt;
    if (banner) {
      banner.age += dt;
      if (banner.age > banner.ttl) banner = null;
    }
    shake = Math.max(0, shake - dt * 26);
    updateParticles(dt);
    if (state === 'title') {
      // gentle parallax sway behind the logo
      skyOffset = Math.sin(animT * 0.13) * 38;
      hillOffset = Math.sin(animT * 0.13) * 80;
    }

    if (state === 'countdown') {
      countdownT -= dt;
      var n = Math.ceil(countdownT - 0.2);
      if (n !== lastCountBeep && n >= 1 && n <= 3) {
        lastCountBeep = n;
        AudioSys.sfx.countBeep(false);
      }
      if (countdownT <= 0.2) {
        state = 'racing';
        raceTime = 0;
        goFlashT = 0.85;
        racers.forEach(function (r) { r.lapStart = 0; });
        AudioSys.sfx.countBeep(true);
        showBanner('GO!', '', 0.8);
      }
      return;
    }
    if (state !== 'racing' && state !== 'finished') return;

    if (state === 'racing') raceTime += dt;
    goFlashT = Math.max(0, goFlashT - dt);

    // item roulette
    if (itemState.rouletteT > 0) {
      itemState.rouletteT -= dt;
      itemState.tickT -= dt;
      if (itemState.tickT <= 0) {
        itemState.tickT = 0.07;
        var idx = Math.floor(Math.random() * Karts.ITEMS.length);
        itemState.rouletteShown = Karts.ITEMS[idx].id;
        AudioSys.sfx.rouletteTick();
      }
      if (itemState.rouletteT <= 0) {
        itemState.held = pickItem();
        var item = Karts.ITEMS.filter(function (it) { return it.id === itemState.held; })[0];
        showBanner(item.name + '!', 'SPACE to use', 1.0);
      }
    }
    // item box respawns
    boxSegments.forEach(function (s) {
      s.boxes.forEach(function (b) {
        if (b.taken) {
          b.respawn -= dt;
          if (b.respawn <= 0) b.taken = false;
        }
      });
    });

    if (state === 'racing') updatePlayer(dt);
    else {
      // finished: coast to a gentle stop while rivals keep circulating
      player.speed = Math.max(MAX_SPEED * 0.32, player.speed - MAX_SPEED * 0.25 * dt);
      player.dist += player.speed * dt;
      player.steerVis *= 0.95;
    }
    racers.forEach(function (r) { if (!r.isPlayer) updateAI(r, dt); });
    if (state === 'racing') updateCollisions(dt);

    var rank = rankings();
    playerPos = rank.indexOf(player) + 1;

    var seg = segmentAt(player.dist + PLAYER_Z);
    var speedRatio = player.speed / MAX_SPEED;
    skyOffset += seg.curve * speedRatio * dt * 16;
    hillOffset += seg.curve * speedRatio * dt * 34;
  }

  /* ---------------- background ---------------- */
  var clouds = [];
  var ridgeFar = [];
  var ridgeNear = [];
  (function buildBackdrop() {
    var rng = Track.mulberry32(4242);
    for (var i = 0; i < 15; i++) {
      clouds.push({ x: rng() * 1600, y: 26 + rng() * 150, s: 0.55 + rng() * 1.15, drift: 2 + rng() * 5 });
    }
    var y = 0.5;
    for (var j = 0; j <= 48; j++) {
      y = clamp(y + (rng() - 0.5) * 0.55, 0.08, 0.95);
      ridgeFar.push(y);
    }
    y = 0.45;
    for (var k = 0; k <= 48; k++) {
      y = clamp(y + (rng() - 0.5) * 0.6, 0.05, 0.9);
      ridgeNear.push(y);
    }
  })();

  function drawRidge(points, baseY, amp, offset, color) {
    var tile = 1600;
    var startX = -mod(offset, tile);
    ctx.fillStyle = color;
    for (var rep = 0; rep < 2; rep++) {
      ctx.beginPath();
      ctx.moveTo(startX + rep * tile, baseY);
      for (var i = 0; i < points.length; i++) {
        ctx.lineTo(startX + rep * tile + (i / (points.length - 1)) * tile, baseY - points[i] * amp);
      }
      ctx.lineTo(startX + rep * tile + tile, baseY);
      ctx.closePath();
      ctx.fill();
    }
  }

  function drawBackground() {
    var grad = ctx.createLinearGradient(0, 0, 0, H * 0.62);
    grad.addColorStop(0, COLORS.skyTop);
    grad.addColorStop(0.55, COLORS.skyMid);
    grad.addColorStop(1, COLORS.skyLow);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // sun with a warm halo
    var sunX = W * 0.7 - mod(skyOffset * 0.35, 60);
    var sunY = 96;
    var halo = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, 150);
    halo.addColorStop(0, 'rgba(255,244,190,0.95)');
    halo.addColorStop(0.35, 'rgba(255,224,130,0.45)');
    halo.addColorStop(1, 'rgba(255,224,130,0)');
    ctx.fillStyle = halo;
    ctx.fillRect(sunX - 160, sunY - 160, 320, 320);
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath();
    ctx.arc(sunX, sunY, 34, 0, Math.PI * 2);
    ctx.fill();

    // clouds (two parallax speeds baked into drift)
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    clouds.forEach(function (c) {
      var cx = mod(c.x - skyOffset * 0.55 + animT * c.drift, 1600) - 160;
      var cy = c.y;
      var s = c.s;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 52 * s, 17 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx - 34 * s, cy + 6 * s, 34 * s, 13 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 36 * s, cy + 5 * s, 38 * s, 14 * s, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 4 * s, cy - 12 * s, 32 * s, 15 * s, 0, 0, Math.PI * 2);
      ctx.fill();
    });

    var horizon = H * 0.565;
    drawRidge(ridgeFar, horizon, 215, skyOffset * 1.4, '#7fa8cf');
    // snow caps on the far ridge
    drawRidge(ridgeNear, horizon + 6, 128, hillOffset * 1.15, '#4e8a63');

    // grass base the road sits on
    var grassGrad = ctx.createLinearGradient(0, horizon - 30, 0, H);
    grassGrad.addColorStop(0, Track.mixColor(COLORS.grass[0], COLORS.fog, 0.55));
    grassGrad.addColorStop(0.25, COLORS.grass[0]);
    grassGrad.addColorStop(1, COLORS.grass[1]);
    ctx.fillStyle = grassGrad;
    ctx.fillRect(0, horizon - 26, W, H - horizon + 26);
  }

  /* ---------------- road rendering ---------------- */
  function polygon(x1, y1, x2, y2, x3, y3, x4, y4, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.lineTo(x3, y3);
    ctx.lineTo(x4, y4);
    ctx.closePath();
    ctx.fill();
  }

  function renderSegment(seg) {
    var fog = seg.fog;
    var band = seg.band;
    var x1 = seg.p1x, y1 = seg.p1y, w1 = seg.p1s * TRACK_WIDTH * W / 2;
    var x2 = seg.p2x, y2 = seg.p2y, w2 = seg.p2s * TRACK_WIDTH * W / 2;
    // grass band
    ctx.fillStyle = Track.mixColor(COLORS.grass[band], COLORS.fog, fog);
    ctx.fillRect(0, y2, W, y1 - y2);
    var r1 = w1 * 0.16, r2 = w2 * 0.16;
    var rumble = Track.mixColor(COLORS.rumble[band], COLORS.fog, fog);
    polygon(x1 - w1 - r1, y1, x1 - w1, y1, x2 - w2, y2, x2 - w2 - r2, y2, rumble);
    polygon(x1 + w1 + r1, y1, x1 + w1, y1, x2 + w2, y2, x2 + w2 + r2, y2, rumble);
    if (seg.start) {
      // chequered start line across the road
      var cols = 8;
      for (var c = 0; c < cols; c++) {
        var f1 = -1 + (c * 2) / cols, f2 = -1 + ((c + 1) * 2) / cols;
        var col = (c + seg.index) % 2 ? COLORS.startDark : COLORS.startLight;
        polygon(x1 + f1 * w1, y1, x1 + f2 * w1, y1, x2 + f2 * w2, y2, x2 + f1 * w2, y2,
          Track.mixColor(col, COLORS.fog, fog));
      }
    } else {
      polygon(x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2,
        Track.mixColor(COLORS.road[band], COLORS.fog, fog));
      if (band === 0) {
        var laneCol = Track.mixColor(COLORS.lane, COLORS.fog, fog);
        var lw1 = Math.max(1, w1 * 0.014), lw2 = Math.max(1, w2 * 0.014);
        [-1 / 3, 1 / 3].forEach(function (off) {
          polygon(x1 + off * w1 - lw1, y1, x1 + off * w1 + lw1, y1,
            x2 + off * w2 + lw2, y2, x2 + off * w2 - lw2, y2, laneCol);
        });
      }
    }
  }

  function projectSegment(seg, cameraX, cameraY, cameraZ, looped) {
    var z1 = seg.index * SEG + (looped ? TRACK_LENGTH : 0);
    var z2 = z1 + SEG;
    var dz1 = z1 - cameraZ;
    var dz2 = z2 - cameraZ;
    seg.p1s = CAMERA_DEPTH / Math.max(1, dz1);
    seg.p2s = CAMERA_DEPTH / Math.max(1, dz2);
    seg.p1x = W / 2 + seg.p1s * (0 - cameraX) * W / 2;
    seg.p2x = W / 2 + seg.p2s * (0 - cameraX) * W / 2;
    seg.p1y = H / 2 - seg.p1s * (seg.y1 - cameraY) * H / 2;
    seg.p2y = H / 2 - seg.p2s * (seg.y2 - cameraY) * H / 2;
  }

  function renderWorld() {
    drawBackground();
    var p = player;
    // title screen: camera pulled back so the whole grid + gantry are in frame
    var camDist = p.dist - (state === 'title' ? 4300 : 0);
    var baseIndex = segmentIndexAt(camDist);
    var basePercent = mod(track.startZ + camDist, SEG) / SEG;
    var playerSeg = segmentAt(camDist + PLAYER_Z);
    var playerPercent = mod(track.startZ + camDist + PLAYER_Z, SEG) / SEG;
    var playerY = playerSeg.y1 + (playerSeg.y2 - playerSeg.y1) * playerPercent;

    var maxy = H;
    var x = 0;
    var dx = -(segments[baseIndex].curve * basePercent);
    var drawn = [];
    var n, seg;
    for (n = 0; n < DRAW_DISTANCE; n++) {
      seg = segments[(baseIndex + n) % SEG_COUNT];
      var looped = seg.index < baseIndex;
      var fogT = clamp((n / DRAW_DISTANCE - 0.52) / 0.48, 0, 1);
      seg.fog = Math.pow(fogT, 1.5) * 0.92;
      seg.clip = maxy;
      projectSegment(seg, p.x * TRACK_WIDTH - x, CAMERA_HEIGHT + playerY, mod(track.startZ + camDist, TRACK_LENGTH), looped);
      x += dx;
      dx += seg.curve;
      if (seg.p1y <= seg.p2y || seg.p2y >= maxy) {
        seg.hidden = true;
      } else {
        seg.hidden = false;
        maxy = seg.p1y;
        drawn.push(seg);
      }
    }

    // index karts / peels by segment for the far-to-near pass
    var kartsBySeg = {};
    racers.forEach(function (r) {
      if (r.isPlayer && state !== 'title') return;
      var rel = r.dist - camDist;
      if (rel < 120 || rel > DRAW_DISTANCE * SEG) return;
      var idx = segmentIndexAt(r.dist);
      (kartsBySeg[idx] = kartsBySeg[idx] || []).push(r);
    });
    var peelsBySeg = {};
    peels.forEach(function (peel) {
      var rel = mod(peel.z - mod(track.startZ + p.dist, TRACK_LENGTH) + TRACK_LENGTH, TRACK_LENGTH);
      if (rel > DRAW_DISTANCE * SEG) return;
      var idx = Math.floor(peel.z / SEG) % SEG_COUNT;
      (peelsBySeg[idx] = peelsBySeg[idx] || []).push(peel);
    });

    for (var i = drawn.length - 1; i >= 0; i--) {
      seg = drawn[i];
      renderSegment(seg);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, seg.clip);
      ctx.clip();
      // scenery
      seg.sprites.forEach(function (spr) {
        var scale = seg.p1s;
        var sx = seg.p1x + scale * spr.offset * TRACK_WIDTH * W / 2;
        var sy = seg.p1y;
        var sh = scale * Track.SPRITE_HEIGHTS[spr.type] * H / 2;
        if (sx < -sh * 2 || sx > W + sh * 2) return;
        Track.drawSprite(ctx, spr.type, sx, sy, sh, spr.seed, spr.flip);
      });
      // banana peels
      (peelsBySeg[seg.index] || []).forEach(function (peel) {
        var percent = mod(peel.z, SEG) / SEG;
        var scale = seg.p1s + (seg.p2s - seg.p1s) * percent;
        var sx = (seg.p1x + (seg.p2x - seg.p1x) * percent) + scale * peel.x * TRACK_WIDTH * W / 2;
        var sy = seg.p1y + (seg.p2y - seg.p1y) * percent;
        Karts.drawBananaPeel(ctx, sx, sy, scale * 380 * W / 2);
      });
      // item boxes
      seg.boxes.forEach(function (box) {
        if (box.taken) return;
        var scale = seg.p1s;
        var size = scale * 500 * W / 2;
        if (size < 5) return;
        var sx = seg.p1x + scale * box.offset * TRACK_WIDTH * W / 2;
        var sy = seg.p1y - size * 0.95;
        Karts.drawItemBox(ctx, sx, sy, size, animT, box.offset + seg.index * 0.01);
      });
      // rival karts
      (kartsBySeg[seg.index] || []).forEach(function (r) {
        var percent = mod(track.startZ + r.dist, SEG) / SEG;
        var scale = seg.p1s + (seg.p2s - seg.p1s) * percent;
        var sx = (seg.p1x + (seg.p2x - seg.p1x) * percent) + scale * r.x * TRACK_WIDTH * W / 2;
        var sy = seg.p1y + (seg.p2y - seg.p1y) * percent;
        var kw = scale * 545 * W / 2;
        if (kw < 4) return;
        var bounce = Math.sin(animT * 26 + r.wanderPhase * 4) * kw * 0.008 * (r.speed / MAX_SPEED);
        Karts.drawKart(ctx, sx, sy + bounce, kw, r.cfg, {
          steer: r.steerVis,
          lean: -r.steerVis * 0.05,
          yaw: r.steerVis * 0.3,
          flame: r.boostTimer > 0 ? 0.7 + 0.3 * Math.sin(animT * 43) : 0,
          spin: r.spinTimer > 0 ? (1.25 - r.spinTimer) * 9 : 0,
          dizzy: r.spinTimer > 0,
          dizzyPhase: animT,
        });
        if (kw > 74 && state !== 'title') {
          ctx.save();
          ctx.font = '700 13px "Trebuchet MS", sans-serif';
          var tw = ctx.measureText(r.name).width + 16;
          ctx.fillStyle = 'rgba(10,22,40,0.55)';
          roundRect(sx - tw / 2, sy - kw * 0.98 - 22, tw, 19, 9);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(r.name, sx, sy - kw * 0.98 - 12);
          ctx.restore();
        }
      });
      ctx.restore();
    }

    if (state !== 'title') drawPlayerKart();
  }

  function drawPlayerKart() {
    var p = player;
    var speedRatio = p.speed / MAX_SPEED;
    var bounce = Math.sin(animT * 30) * 1.6 * Math.min(1, speedRatio);
    if (Math.abs(p.x) > 1.02 && speedRatio > 0.2) bounce += Math.sin(animT * 61) * 3;
    var kartX = W / 2 + p.steerVis * 20 + (drift.active ? drift.dir * 30 : 0);
    var kartY = H - 34 + bounce;
    var kw = 336;
    var boosting = p.boostTimer > 0 || p.driftBoostT > 0;
    Karts.drawKart(ctx, kartX, kartY, kw, p.cfg, {
      steer: p.steerVis,
      lean: -p.steerVis * 0.055 - (drift.active ? drift.dir * 0.085 : 0),
      yaw: p.steerVis * 0.3 + (drift.active ? drift.dir * 0.85 : 0),
      flame: boosting ? 0.65 + 0.35 * Math.sin(animT * 47) : drift.active && drift.charge > 0.45 ? 0.22 : 0,
      starHue: p.starTimer > 0 ? (animT * 320) % 360 : null,
      spin: p.spinTimer > 0 ? (1.25 - p.spinTimer) * 9 : 0,
      dizzy: p.spinTimer > 0,
      dizzyPhase: animT,
    });
  }

  /* ---------------- HUD & screens ---------------- */
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function panel(x, y, w, h, r, alpha) {
    ctx.save();
    ctx.fillStyle = 'rgba(10,22,40,' + (alpha == null ? 0.58 : alpha) + ')';
    roundRect(x, y, w, h, r || 16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
  }
  function text(str, x, y, font, color, align) {
    ctx.save();
    ctx.font = font;
    ctx.textAlign = align || 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(6,14,28,0.55)';
    ctx.fillText(str, x + 2, y + 2);
    ctx.fillStyle = color || '#ffffff';
    ctx.fillText(str, x, y);
    ctx.restore();
  }

  function drawMinimap(x, y, w, h) {
    panel(x, y, w, h, 16);
    var pts = track.minimap.points;
    ctx.save();
    ctx.beginPath();
    pts.forEach(function (pt, i) {
      var px = x + pt.x * w, py = y + pt.y * h;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#3e7cb1';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    // start tick
    var startPt = track.minimap.pointAt(track.startIndex / SEG_COUNT);
    ctx.fillStyle = '#ffd23f';
    ctx.fillRect(x + startPt.x * w - 2, y + startPt.y * h - 7, 4, 14);
    racers.forEach(function (r) {
      var frac = mod(track.startZ + r.dist, TRACK_LENGTH) / TRACK_LENGTH;
      var pt = track.minimap.pointAt(frac);
      var px = x + pt.x * w, py = y + pt.y * h;
      ctx.beginPath();
      ctx.arc(px, py, r.isPlayer ? 6.5 : 4.6, 0, Math.PI * 2);
      ctx.fillStyle = r.cfg.body;
      ctx.fill();
      ctx.strokeStyle = r.isPlayer ? '#ffffff' : 'rgba(10,22,40,0.7)';
      ctx.lineWidth = r.isPlayer ? 2.4 : 1.2;
      ctx.stroke();
    });
    ctx.restore();
  }

  function drawHUD() {
    var p = player;
    // position + lap, top-left
    panel(22, 20, 196, 108, 18);
    text(ordinal(playerPos), 92, 66, '900 58px "Arial Black","Trebuchet MS",sans-serif', '#ffd23f');
    text('/ 8', 168, 80, '800 24px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.85)');
    var lap = clamp(Math.floor(p.dist / TRACK_LENGTH) + 1, 1, LAPS);
    text('LAP ' + lap + '/' + LAPS, 120, 112, '800 21px "Trebuchet MS",sans-serif', '#ffffff');

    // race clock, top-centre
    panel(W / 2 - 118, 20, 236, 74, 18);
    text(fmtTime(raceTime), W / 2, 50, '800 34px "Trebuchet MS",sans-serif', '#ffffff');
    var lapTimeNow = state === 'racing' ? raceTime - p.lapStart : 0;
    text('lap ' + fmtTime(lapTimeNow) + (p.bestLap ? '   best ' + fmtTime(p.bestLap) : ''),
      W / 2, 80, '700 15px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.85)');

    drawMinimap(W - 252, 20, 230, 150);

    // item slot, bottom-left (clickable)
    var slotX = 26, slotY = H - 138, slotS = 96;
    panel(slotX, slotY, slotS, slotS, 20);
    var shown = itemState.rouletteT > 0 ? itemState.rouletteShown : itemState.held;
    if (shown) {
      if (itemState.rouletteT <= 0) {
        var pulse = 1 + Math.sin(animT * 5) * 0.05;
        ctx.save();
        ctx.translate(slotX + slotS / 2, slotY + slotS / 2 - 4);
        ctx.scale(pulse, pulse);
        ctx.translate(-(slotX + slotS / 2), -(slotY + slotS / 2 - 4));
        Karts.drawItemIcon(ctx, shown, slotX + slotS / 2, slotY + slotS / 2 - 4, 66);
        ctx.restore();
      } else {
        Karts.drawItemIcon(ctx, shown, slotX + slotS / 2, slotY + slotS / 2 - 4, 66);
      }
      var label = itemState.rouletteT > 0 ? '···' :
        Karts.ITEMS.filter(function (it) { return it.id === shown; })[0].name;
      text(label, slotX + slotS / 2, slotY + slotS - 13, '800 13px "Trebuchet MS",sans-serif', '#ffd23f');
    } else {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.setLineDash([6, 6]);
      ctx.lineWidth = 2;
      roundRect(slotX + 12, slotY + 12, slotS - 24, slotS - 24, 14);
      ctx.stroke();
      ctx.restore();
      text('ITEM', slotX + slotS / 2, slotY + slotS / 2, '800 15px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.6)');
    }
    buttons.push({ id: 'item', x: slotX, y: slotY, w: slotS, h: slotS });

    // drift charge bar, bottom-centre-left
    if (drift.active) {
      var bw = 230, bx = 36, by = H - 196;
      panel(bx - 10, by - 26, bw + 20, 52, 14);
      text('DRIFT', bx + bw / 2, by - 12, '900 15px "Trebuchet MS",sans-serif', '#ffffff');
      ctx.fillStyle = 'rgba(255,255,255,0.22)';
      roundRect(bx, by, bw, 13, 7);
      ctx.fill();
      var f = clamp(drift.charge / 1.6, 0, 1);
      var grad = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      grad.addColorStop(0, '#7fd4ff');
      grad.addColorStop(0.55, '#ffd23f');
      grad.addColorStop(1, '#ff7a3d');
      ctx.fillStyle = grad;
      if (f > 0.01) {
        roundRect(bx, by, bw * f, 13, 7);
        ctx.fill();
      }
      if (drift.charge > 0.45) {
        text('release SHIFT!', bx + bw / 2, by + 22, '800 13px "Trebuchet MS",sans-serif', '#ffd23f');
      }
    }

    drawSpeedo();

    if (banner) {
      var age = banner.age;
      var scaleIn = age < 0.16 ? 0.6 + (age / 0.16) * 0.4 : 1;
      var alpha = banner.ttl - age < 0.3 ? (banner.ttl - age) / 0.3 : 1;
      ctx.save();
      ctx.globalAlpha = clamp(alpha, 0, 1);
      ctx.translate(W / 2, 196);
      ctx.scale(scaleIn, scaleIn);
      text(banner.text, 0, 0, '900 54px "Arial Black","Trebuchet MS",sans-serif', '#ffd23f');
      if (banner.sub) text(banner.sub, 0, 44, '800 21px "Trebuchet MS",sans-serif', '#ffffff');
      ctx.restore();
    }

    if (state === 'racing' && raceTime < 7) {
      text('↑ accelerate · ← → steer · SHIFT drift · SPACE item',
        W / 2, H - 22, '700 16px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.9)');
    }
  }

  function drawSpeedo() {
    var cx = W - 118, cy = H - 104, r = 84;
    panel(cx - r - 14, cy - r - 16, (r + 14) * 2, 188, 20);
    var kmh = Math.round((player.speed / MAX_SPEED) * 168);
    var ratio = clamp(player.speed / (MAX_SPEED * 1.45), 0, 1);
    var startA = Math.PI * 0.82, endA = Math.PI * 2.18;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.25)';
    ctx.lineWidth = 13;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 12, startA, endA);
    ctx.stroke();
    var grad = ctx.createLinearGradient(cx - r, cy, cx + r, cy);
    grad.addColorStop(0, '#2fa36b');
    grad.addColorStop(0.6, '#ffd23f');
    grad.addColorStop(1, '#e33f4e');
    ctx.strokeStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 12, startA, startA + (endA - startA) * ratio);
    ctx.stroke();
    // needle
    var na = startA + (endA - startA) * ratio;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(na) * (r - 26), cy + Math.sin(na) * (r - 26));
    ctx.stroke();
    ctx.fillStyle = '#ffd23f';
    ctx.beginPath();
    ctx.arc(cx, cy, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    text(String(kmh), cx, cy + 34, '900 34px "Trebuchet MS",sans-serif', '#ffffff');
    text('km/h', cx, cy + 58, '700 14px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.8)');
  }

  function drawButton(id, x, y, w, h, label, primary) {
    var hover = mouse.x >= x && mouse.x <= x + w && mouse.y >= y && mouse.y <= y + h;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = hover ? 18 : 10;
    ctx.shadowOffsetY = 5;
    var grad = ctx.createLinearGradient(0, y, 0, y + h);
    if (primary) {
      grad.addColorStop(0, hover ? '#ffdf6b' : '#ffd23f');
      grad.addColorStop(1, hover ? '#ffb52e' : '#f59e0b');
    } else {
      grad.addColorStop(0, hover ? '#3e6ea8' : '#2e5a88');
      grad.addColorStop(1, hover ? '#2e5a88' : '#1f4e79');
    }
    ctx.fillStyle = grad;
    roundRect(x, y, w, h, h / 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
    text(label, x + w / 2, y + h / 2 + 1, '900 ' + Math.round(h * 0.42) + 'px "Trebuchet MS",sans-serif',
      primary ? '#5c3a02' : '#ffffff');
    buttons.push({ id: id, x: x, y: y, w: w, h: h });
  }

  function drawTitle() {
    // soft vignette so the logo pops over the scene
    var grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(8,20,42,0.26)');
    grad.addColorStop(0.45, 'rgba(8,20,42,0.03)');
    grad.addColorStop(1, 'rgba(8,20,42,0.3)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // logo
    ctx.save();
    ctx.translate(W / 2, 130);
    ctx.rotate(-0.018);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 96px "Arial Black","Trebuchet MS",sans-serif';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#12325a';
    ctx.lineWidth = 18;
    ctx.strokeText('TURBO TUMBLE', 0, -34);
    var lg = ctx.createLinearGradient(0, -84, 0, 16);
    lg.addColorStop(0, '#fff3b0');
    lg.addColorStop(0.5, '#ffd23f');
    lg.addColorStop(1, '#ff8c42');
    ctx.fillStyle = lg;
    ctx.fillText('TURBO TUMBLE', 0, -34);
    ctx.font = '900 62px "Arial Black","Trebuchet MS",sans-serif';
    ctx.lineWidth = 14;
    ctx.strokeText('G P', 0, 44);
    var lg2 = ctx.createLinearGradient(0, 14, 0, 76);
    lg2.addColorStop(0, '#bfeaff');
    lg2.addColorStop(1, '#2e9be0');
    ctx.fillStyle = lg2;
    ctx.fillText('G P', 0, 44);
    ctx.restore();

    // chequered strip under the logo
    var stripW = 520, sq = 20;
    for (var i = 0; i < stripW / sq; i++) {
      for (var j = 0; j < 2; j++) {
        ctx.fillStyle = (i + j) % 2 ? '#23262d' : '#f7f7f2';
        ctx.fillRect(W / 2 - stripW / 2 + i * sq, 234 + j * sq, sq, sq);
      }
    }
    drawButton('start', W / 2 - 170, 356, 340, 64, 'START RACE', true);
    text('8 karts · 3 laps · drifts, chili boosts & banana trouble' +
      (bestTotal > 0 ? '   ·   your best ' + fmtTime(bestTotal) : ''),
      W / 2, 450, '800 22px "Trebuchet MS",sans-serif', '#ffffff');
    panel(W / 2 - 340, 478, 680, 126, 18, 0.66);
    text('↑ / W accelerate      ↓ / S brake      ← → / A D steer', W / 2, 512, '700 19px "Trebuchet MS",sans-serif', '#ffffff');
    text('SHIFT drift (release = mini-boost)      SPACE use item', W / 2, 546, '700 19px "Trebuchet MS",sans-serif', '#ffffff');
    text('P pause · R restart · M sound ' + (AudioSys.isMuted() ? 'off' : 'on') + ' · or hold mouse left/right to steer',
      W / 2, 578, '700 17px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.85)');
  }

  function drawCountdown() {
    var n = Math.ceil(countdownT - 0.2);
    // start lights
    panel(W / 2 - 150, 84, 300, 86, 20);
    for (var i = 0; i < 3; i++) {
      var lit = n <= 3 && i < 4 - n;
      ctx.save();
      ctx.beginPath();
      ctx.arc(W / 2 - 82 + i * 82, 127, 27, 0, Math.PI * 2);
      ctx.fillStyle = lit ? '#e33f4e' : 'rgba(255,255,255,0.22)';
      if (lit) { ctx.shadowColor = '#e33f4e'; ctx.shadowBlur = 24; }
      ctx.fill();
      ctx.restore();
    }
    if (n >= 1 && n <= 3) {
      var frac = (countdownT - 0.2) - Math.floor(countdownT - 0.2);
      var scale = 1 + frac * 0.35;
      ctx.save();
      ctx.translate(W / 2, 300);
      ctx.scale(scale, scale);
      text(String(n), 0, 0, '900 130px "Arial Black","Trebuchet MS",sans-serif', '#ffffff');
      ctx.restore();
    }
    text('get ready… hold ↑ to rev!', W / 2, H - 60, '800 21px "Trebuchet MS",sans-serif', '#ffffff');
  }

  function drawPause() {
    ctx.fillStyle = 'rgba(8,18,36,0.55)';
    ctx.fillRect(0, 0, W, H);
    panel(W / 2 - 230, 196, 460, 330, 24);
    text('PAUSED', W / 2, 262, '900 52px "Arial Black","Trebuchet MS",sans-serif', '#ffd23f');
    drawButton('resume', W / 2 - 150, 316, 300, 58, 'RESUME', true);
    drawButton('restart', W / 2 - 150, 390, 300, 58, 'RESTART RACE', false);
    drawButton('title', W / 2 - 150, 464, 300, 50, 'TITLE SCREEN', false);
  }

  function drawFinish() {
    ctx.fillStyle = 'rgba(8,18,36,0.34)';
    ctx.fillRect(0, 0, W, H);
    var rank = rankings();
    var pos = rank.indexOf(player) + 1;
    var pw = 560, ph = 596, px = W / 2 - pw / 2, py = 44;
    panel(px, py, pw, ph, 26, 0.84);
    Karts.drawStar(ctx, W / 2, py + 54, 38, '#ffd23f', '#d99a06');
    var headline = pos === 1 ? 'YOU WIN!' : 'YOU FINISHED ' + ordinal(pos).toUpperCase() + '!';
    text(headline, W / 2, py + 114, '900 46px "Arial Black","Trebuchet MS",sans-serif', '#ffd23f');
    text('total ' + fmtTime(player.finishTime) + '   ·   best lap ' + fmtTime(player.bestLap),
      W / 2, py + 154, '800 21px "Trebuchet MS",sans-serif', '#ffffff');
    if (bestTotal > 0) {
      text('all-time best ' + fmtTime(bestTotal), W / 2, py + 182, '700 16px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.8)');
    }
    // standings
    rank.forEach(function (r, i) {
      var ry = py + 226 + i * 35;
      if (r.isPlayer) {
        ctx.fillStyle = 'rgba(255,210,63,0.2)';
        roundRect(px + 34, ry - 16, pw - 68, 32, 10);
        ctx.fill();
      }
      text(ordinal(i + 1), px + 78, ry, '900 20px "Trebuchet MS",sans-serif', i < 3 ? '#ffd23f' : '#ffffff');
      ctx.fillStyle = r.cfg.body;
      ctx.beginPath();
      ctx.arc(px + 122, ry, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      text(r.name, px + 146, ry, '800 20px "Trebuchet MS",sans-serif', '#ffffff', 'left');
      var timeStr;
      if (r.finished) timeStr = fmtTime(r.finishTime);
      else {
        var gap = (LAPS * TRACK_LENGTH - r.dist) / (MAX_SPEED * 0.82);
        timeStr = '+' + gap.toFixed(1) + 's';
      }
      text(timeStr, px + pw - 52, ry, '700 19px "Trebuchet MS",sans-serif', 'rgba(255,255,255,0.92)', 'right');
    });
    drawButton('again', W / 2 - 268, py + ph - 74, 256, 56, 'RACE AGAIN', true);
    drawButton('title', W / 2 + 12, py + ph - 74, 256, 56, 'TITLE SCREEN', false);
  }

  /* Speed streaks + vignette: sells velocity when boosting or flat out. */
  function drawSpeedFx() {
    var vignette = ctx.createRadialGradient(W / 2, H / 2, H * 0.42, W / 2, H / 2, H * 0.95);
    vignette.addColorStop(0, 'rgba(10,20,40,0)');
    vignette.addColorStop(1, 'rgba(10,20,40,0.2)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);
    if (state !== 'racing') return;
    var speedRatio = player.speed / MAX_SPEED;
    var intensity = clamp((speedRatio - 0.88) * 2.2, 0, 1);
    if (player.boostTimer > 0 || player.driftBoostT > 0) intensity = Math.max(intensity, 0.75);
    if (intensity <= 0.03) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,' + (0.16 * intensity).toFixed(3) + ')';
    ctx.lineCap = 'round';
    for (var i = 0; i < 26; i++) {
      // deterministic pseudo-random streaks that stream outward over time
      var seed = Math.sin(i * 127.1) * 43758.5453;
      var frac = seed - Math.floor(seed);
      var ang = frac * Math.PI * 2;
      var phase = (animT * (0.9 + frac * 0.7) + frac * 7) % 1;
      var r0 = H * (0.34 + phase * 0.5);
      var len = 26 + phase * 90 * intensity;
      var cx = W / 2 + Math.cos(ang) * r0 * 1.55;
      var cy = H / 2 + Math.sin(ang) * r0;
      if (cx < -40 || cx > W + 40 || cy < -40 || cy > H + 40) continue;
      ctx.lineWidth = 1.5 + phase * 2.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang) * len * 1.55, cy + Math.sin(ang) * len);
      ctx.stroke();
    }
    ctx.restore();
  }

  function render() {
    buttons = [];
    ctx.save();
    if (shake > 0.2) {
      ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake);
    }
    renderWorld();
    drawParticles();
    ctx.restore();
    drawSpeedFx();
    if (state === 'title') drawTitle();
    else if (state === 'countdown') { drawHUD(); drawCountdown(); }
    else if (state === 'racing') drawHUD();
    else if (state === 'paused') { drawHUD(); drawPause(); }
    else if (state === 'finished') drawFinish();
  }

  /* ---------------- input ---------------- */
  var KEYMAP = {
    ArrowUp: 'up', KeyW: 'up',
    ArrowDown: 'down', KeyS: 'down',
    ArrowLeft: 'left', KeyA: 'left',
    ArrowRight: 'right', KeyD: 'right',
    ShiftLeft: 'drift', ShiftRight: 'drift',
  };
  window.addEventListener('keydown', function (e) {
    AudioSys.init();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].indexOf(e.code) >= 0) e.preventDefault();
    if (KEYMAP[e.code]) input[KEYMAP[e.code]] = true;
    if (e.repeat) return;
    if (e.code === 'Space') {
      if (state === 'title') startRace();
      else useItem();
    } else if (e.code === 'Enter') {
      if (state === 'title' || state === 'finished') startRace();
      else if (state === 'paused') state = 'racing';
    } else if (e.code === 'KeyP' || e.code === 'Escape') {
      if (state === 'racing') state = 'paused';
      else if (state === 'paused') state = 'racing';
    } else if (e.code === 'KeyR') {
      if (state === 'racing' || state === 'paused' || state === 'finished' || state === 'countdown') startRace();
    } else if (e.code === 'KeyM') {
      AudioSys.setMuted(!AudioSys.isMuted());
    }
  });
  window.addEventListener('keyup', function (e) {
    if (KEYMAP[e.code]) input[KEYMAP[e.code]] = false;
  });
  window.addEventListener('blur', function () {
    input = { up: false, down: false, left: false, right: false, drift: false };
    mouse.down = false;
    if (state === 'racing') state = 'paused';
  });

  function canvasPos(e) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (W / rect.width),
      y: (e.clientY - rect.top) * (H / rect.height),
    };
  }
  canvas.addEventListener('pointermove', function (e) {
    var pos = canvasPos(e);
    mouse.x = pos.x; mouse.y = pos.y;
  });
  canvas.addEventListener('pointerdown', function (e) {
    AudioSys.init();
    var pos = canvasPos(e);
    mouse.x = pos.x; mouse.y = pos.y;
    mouse.down = true;
    for (var i = buttons.length - 1; i >= 0; i--) {
      var b = buttons[i];
      if (pos.x >= b.x && pos.x <= b.x + b.w && pos.y >= b.y && pos.y <= b.y + b.h) {
        AudioSys.sfx.click();
        mouse.down = false;
        if (b.id === 'start' || b.id === 'again' || b.id === 'restart') startRace();
        else if (b.id === 'resume') state = 'racing';
        else if (b.id === 'title') { resetRace(); state = 'title'; }
        else if (b.id === 'item') useItem();
        break;
      }
    }
  });
  window.addEventListener('pointerup', function () { mouse.down = false; });

  /* ---------------- deterministic scenes for screenshots ---------------- */
  function setupShot(name) {
    shotMode = name;
    animT = 12.34;
    resetRace();
    var rng = Track.mulberry32(777);
    if (name === 'title') {
      state = 'title';
      bestTotal = 0; // deterministic cover shot
      // a few sparkles in the air for life
      for (var i = 0; i < 26; i++) {
        spawnParticle({
          x: rng() * W, y: 120 + rng() * 380, vx: 0, vy: 0,
          size: 4 + rng() * 6, color: 'rgba(255,236,160,0.9)',
          ttl: 99, gravity: 0, drag: 0, shape: 'star', grow: 1,
        });
      }
    } else if (name === 'race' || name === 'drift') {
      state = 'racing';
      var baseSeg = name === 'race' ? 492 : 545;
      player.dist = TRACK_LENGTH + baseSeg * SEG - track.startZ;
      player.x = name === 'race' ? 0.18 : -0.22;
      player.speed = MAX_SPEED * (name === 'race' ? 0.94 : 0.99);
      player.steerVis = name === 'race' ? 0.25 : 0.9;
      player.lapStart = 18.4;
      player.bestLap = 19.86;
      raceTime = 41.27;
      itemState.held = name === 'race' ? 'chili' : 'star';
      var offsets = [3900, 2900, 2100, -950, -2150, -3450, -5300];
      var xs = [-0.35, 0.42, -0.7, 0.5, -0.35, 0.15, -0.55];
      var ai = racers.filter(function (r) { return !r.isPlayer; });
      ai.forEach(function (r, i) {
        r.dist = player.dist + offsets[i];
        r.x = xs[i];
        r.speed = MAX_SPEED * r.skill * 0.95;
        r.steerVis = (i % 3 - 1) * 0.3;
      });
      if (name === 'drift') {
        drift.active = true;
        drift.dir = 1;
        drift.charge = 1.45;
        player.driftBoostT = 0.4;
        peels.push({ z: mod(track.startZ + player.dist + 1900, TRACK_LENGTH), x: 0.55, owner: ai[0], graceUntil: 0, age: 3 });
        for (var s = 0; s < 26; s++) {
          var trail = s / 26;
          puff(W / 2 - 105 - trail * 300 + (rng() - 0.5) * 36, H - 42 - trail * 34 - rng() * 14,
            'rgba(235,240,245,0.38)', 14 + trail * 26 + rng() * 10,
            -80 - rng() * 70, -16 - rng() * 22, 0.95);
          particles[particles.length - 1].age = trail * 0.5;
        }
        for (var k = 0; k < 12; k++) {
          sparkle(W / 2 - 130 - rng() * 120, H - 56 - rng() * 30, k % 2 ? '#ff9a3d' : '#ffd23f');
          particles[particles.length - 1].age = rng() * 0.3;
        }
      } else {
        for (var b = 0; b < 8; b++) {
          sparkle(W / 2 + (rng() - 0.5) * 300, H - 90 - rng() * 120, 'rgba(255,236,160,0.95)');
          particles[particles.length - 1].age = rng() * 0.3;
        }
      }
      playerPos = rankings().indexOf(player) + 1;
    } else if (name === 'finish') {
      state = 'finished';
      var finishDist = LAPS * TRACK_LENGTH;
      player.dist = finishDist + 2600;
      player.x = 0.1;
      player.speed = MAX_SPEED * 0.5;
      player.finished = true;
      player.finishTime = 58.42;
      player.bestLap = 18.97;
      raceTime = 58.42;
      bestTotal = 58.42;
      var times = [57.18, 59.05, 59.87, 60.44, 61.92, 63.3, 65.71];
      var aiF = racers.filter(function (r) { return !r.isPlayer; });
      aiF.forEach(function (r, i) {
        r.finished = true;
        r.finishTime = times[i];
        r.dist = finishDist + 2600 + (i === 0 ? 1500 : -900 * i);
        r.x = [-0.4, 0.45, -0.15, 0.3, -0.55, 0.55, -0.3][i];
        r.speed = MAX_SPEED * 0.5;
      });
      confettiBurst(230, rng);
      particles.forEach(function (p) {
        p.age = rng() * 1.4;
        p.y += rng() * H * 0.75;
      });
      playerPos = rankings().indexOf(player) + 1;
    }
    render();
  }

  /* ---------------- autopilot self-test (?test=1) ---------------- */
  function runSelfTest() {
    resetRace();
    state = 'racing';
    raceTime = 0;
    racers.forEach(function (r) { r.reactT = 0; r.lapStart = 0; });
    var steps = 0;
    var maxSteps = 60 * 180;
    var itemHoldT = 0;
    while (steps < maxSteps && state === 'racing') {
      var curve = curveAhead(player.dist, 18);
      var targetX = clamp(-curve * 0.09, -0.55, 0.55);
      input.up = true;
      input.down = Math.abs(curve) > 4.6 && player.speed > MAX_SPEED * 0.97 && !drift.active;
      var steer = clamp((targetX - player.x) * 2.4 - curve * 0.05, -1, 1);
      input.left = steer < -0.12;
      input.right = steer > 0.12;
      input.drift = Math.abs(curve) > 3.1 && player.speed > MAX_SPEED * 0.72 && steer * curve > 0;
      if (itemState.held) {
        itemHoldT += STEP;
        var aiBehind = racers.some(function (r) {
          return !r.isPlayer && player.dist - r.dist > 0 && player.dist - r.dist < 4200;
        });
        if (itemState.held !== 'banana' || aiBehind || itemHoldT > 4) {
          useItem();
          itemHoldT = 0;
        }
      }
      update(STEP);
      steps++;
    }
    input = { up: false, down: false, left: false, right: false, drift: false };
    var result = {
      finished: player.finished,
      state: state,
      raceTime: Math.round(raceTime * 100) / 100,
      position: rankings().indexOf(player) + 1,
      bestLap: Math.round(player.bestLap * 100) / 100,
      boxes: stats.boxes,
      itemsUsed: stats.itemsUsed,
      drifts: stats.drifts,
      bumps: stats.bumps,
      slips: stats.slips,
      topSpeedRatio: Math.round((stats.topSpeed / MAX_SPEED) * 100) / 100,
      offroadSeconds: Math.round(stats.offroadT * 10) / 10,
      segments: SEG_COUNT,
      nan: racers.some(function (r) { return !isFinite(r.dist) || !isFinite(r.x) || !isFinite(r.speed); }),
    };
    var div = document.createElement('div');
    div.id = 'test-result';
    div.textContent = JSON.stringify(result);
    document.body.appendChild(div);
    document.title = 'TEST ' + JSON.stringify(result);
    render();
  }

  /* ---------------- boot & loop ---------------- */
  resetRace();
  state = 'title';

  var params = new URLSearchParams(window.location.search);
  if (params.get('shot')) {
    setupShot(params.get('shot'));
    // render once more shortly after, in case fonts settle late
    window.setTimeout(render, 120);
  } else if (params.get('test')) {
    runSelfTest();
  } else {
    var last = performance.now();
    var acc = 0;
    var frame = function (now) {
      var dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      acc += dt;
      var guard = 0;
      while (acc >= STEP && guard < 5) {
        update(STEP);
        acc -= STEP;
        guard++;
      }
      if (guard === 5) acc = 0;
      render();
      if (state === 'racing' || state === 'countdown') {
        var rev = state === 'countdown' && input.up ? 0.55 : player.speed / MAX_SPEED;
        AudioSys.engine(rev, drift.active, true);
      } else {
        AudioSys.engine(0, false, false);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  // small handle for debugging / external checks
  TTG.Game = {
    getState: function () { return state; },
    rankings: rankings,
    track: track,
  };
})();
