/* Turbo Tumble GP — racers and everything drawn on wheels.
 *
 * Karts are drawn procedurally (rear three-quarter view) so the game needs
 * no image assets: chunky rear tyres, a wing, a seat, and a driver whose
 * helmet stripe matches the kart. Item icons (chili, banana, star) and the
 * floating item boxes live here too.
 */
(function () {
  'use strict';
  var TTG = (window.TTG = window.TTG || {});

  var RACERS = [
    { name: 'You', number: 1, body: '#e33f4e', accent: '#ffd23f', helmet: '#f7f7f2', suit: '#1f4e79', skill: 1.0 },
    { name: 'Pip', number: 7, body: '#2e7fd6', accent: '#ffffff', helmet: '#ffd23f', suit: '#16324f', skill: 0.965 },
    { name: 'Bruno', number: 3, body: '#2fa36b', accent: '#f7f7f2', helmet: '#1f6e43', suit: '#274435', skill: 0.945 },
    { name: 'Ziggy', number: 9, body: '#7b4fa6', accent: '#ff9ecb', helmet: '#ff9ecb', suit: '#3a2456', skill: 0.955 },
    { name: 'Momo', number: 5, body: '#ff6b9d', accent: '#ffffff', helmet: '#ffffff', suit: '#7c2d4e', skill: 0.925 },
    { name: 'Rex', number: 8, body: '#ff8c42', accent: '#23262d', helmet: '#23262d', suit: '#5c3317', skill: 0.975 },
    { name: 'Luna', number: 2, body: '#17b6b0', accent: '#e0fbff', helmet: '#e0fbff', suit: '#0d4f4c', skill: 0.935 },
    { name: 'Otis', number: 4, body: '#f2b705', accent: '#23262d', helmet: '#e33f4e', suit: '#5c4a08', skill: 0.905 },
  ];

  var ITEMS = [
    { id: 'chili', name: 'Chili Boost' },
    { id: 'banana', name: 'Banana Peel' },
    { id: 'star', name: 'Sparkle Star' },
  ];

  function makeRacers() {
    return RACERS.map(function (cfg, i) {
      return {
        cfg: cfg,
        name: cfg.name,
        isPlayer: i === 0,
        skill: cfg.skill,
        x: 0, // lateral offset, -1..1 = road edges
        dist: 0, // total race distance from the start line (can be < 0 on grid)
        speed: 0,
        steerVis: 0, // smoothed visual steering -1..1
        spinTimer: 0,
        boostTimer: 0,
        starTimer: 0,
        wanderPhase: i * 1.7,
        finished: false,
        finishTime: 0,
        lapStart: 0,
        bestLap: 0,
        lastLap: 0,
        peelCooldown: 6 + i * 3,
      };
    });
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

  function shade(hex, f) {
    var r = parseInt(hex.slice(1, 3), 16);
    var g = parseInt(hex.slice(3, 5), 16);
    var b = parseInt(hex.slice(5, 7), 16);
    r = Math.max(0, Math.min(255, Math.round(r * f)));
    g = Math.max(0, Math.min(255, Math.round(g * f)));
    b = Math.max(0, Math.min(255, Math.round(b * f)));
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* Draw one kart from behind.
     x: centre, y: bottom of the rear tyres, w: overall width in px.
     opts: { steer, lean, yaw, flame (0..1), starHue (null|degrees),
             spin (radians, 0 = none), dizzy (bool), alpha } */
  function drawKart(ctx, x, y, w, cfg, opts) {
    opts = opts || {};
    var steer = opts.steer || 0;
    var lean = opts.lean || 0;
    var yaw = opts.yaw || 0;
    ctx.save();
    if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
    ctx.translate(x, y);
    if (opts.spin) ctx.scale(Math.cos(opts.spin), 1);
    ctx.rotate(lean);
    var u = w; // unit: all measurements are fractions of width
    var bodyShift = yaw * 0.07 * u;

    // ground shadow
    ctx.fillStyle = 'rgba(15,25,15,0.3)';
    ctx.beginPath();
    ctx.ellipse(0, -0.015 * u, 0.52 * u, 0.075 * u, 0, 0, Math.PI * 2);
    ctx.fill();

    // sparkle-star aura behind everything
    if (opts.starHue != null) {
      var glow = ctx.createRadialGradient(0, -0.35 * u, 0.05 * u, 0, -0.35 * u, 0.72 * u);
      glow.addColorStop(0, 'hsla(' + opts.starHue + ',100%,70%,0.55)');
      glow.addColorStop(1, 'hsla(' + opts.starHue + ',100%,70%,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, -0.35 * u, 0.72 * u, 0, Math.PI * 2);
      ctx.fill();
    }

    function wheel(cx, cy, ww, hh, front) {
      ctx.fillStyle = '#22252c';
      rr(ctx, cx - ww / 2, cy - hh, ww, hh, ww * 0.32);
      ctx.fill();
      ctx.fillStyle = '#343945';
      rr(ctx, cx - ww * 0.36, cy - hh * 0.94, ww * 0.72, hh * 0.88, ww * 0.26);
      ctx.fill();
      // tread ticks
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = Math.max(1, u * 0.012);
      for (var i = 1; i <= 3; i++) {
        ctx.beginPath();
        ctx.moveTo(cx - ww * 0.34, cy - hh * i * 0.24);
        ctx.lineTo(cx + ww * 0.34, cy - hh * i * 0.24);
        ctx.stroke();
      }
      // hub
      ctx.fillStyle = cfg.accent;
      ctx.beginPath();
      ctx.arc(cx, cy - hh * 0.42, ww * (front ? 0.2 : 0.24), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#22252c';
      ctx.beginPath();
      ctx.arc(cx, cy - hh * 0.42, ww * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }

    // front wheels peek out ahead of the body, turned by steering
    wheel(-0.34 * u + steer * 0.02 * u, -0.035 * u, 0.15 * u, 0.24 * u, true);
    wheel(0.34 * u + steer * 0.02 * u, -0.035 * u, 0.15 * u, 0.24 * u, true);

    // rear wing: struts, main plane, endplates
    ctx.fillStyle = shade(cfg.body, 0.62);
    ctx.fillRect(bodyShift - 0.16 * u, -0.52 * u, 0.045 * u, 0.2 * u);
    ctx.fillRect(bodyShift + 0.115 * u, -0.52 * u, 0.045 * u, 0.2 * u);
    ctx.fillStyle = cfg.accent;
    rr(ctx, bodyShift - 0.44 * u, -0.585 * u, 0.88 * u, 0.085 * u, 0.035 * u);
    ctx.fill();
    ctx.fillStyle = shade(cfg.accent === '#ffffff' ? '#c9d4e0' : cfg.accent, 0.8);
    rr(ctx, bodyShift - 0.44 * u, -0.585 * u, 0.88 * u, 0.03 * u, 0.015 * u);
    ctx.fill();
    ctx.fillStyle = shade(cfg.body, 0.75);
    rr(ctx, bodyShift - 0.462 * u, -0.615 * u, 0.04 * u, 0.125 * u, 0.018 * u);
    ctx.fill();
    rr(ctx, bodyShift + 0.422 * u, -0.615 * u, 0.04 * u, 0.125 * u, 0.018 * u);
    ctx.fill();

    // main body shell
    var bodyGrad = ctx.createLinearGradient(0, -0.42 * u, 0, -0.05 * u);
    bodyGrad.addColorStop(0, shade(cfg.body, 1.18));
    bodyGrad.addColorStop(0.55, cfg.body);
    bodyGrad.addColorStop(1, shade(cfg.body, 0.72));
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(bodyShift - 0.34 * u, -0.06 * u);
    ctx.quadraticCurveTo(bodyShift - 0.38 * u, -0.3 * u, bodyShift - 0.27 * u, -0.38 * u);
    ctx.lineTo(bodyShift + 0.27 * u, -0.38 * u);
    ctx.quadraticCurveTo(bodyShift + 0.38 * u, -0.3 * u, bodyShift + 0.34 * u, -0.06 * u);
    ctx.quadraticCurveTo(bodyShift, 0.015 * u, bodyShift - 0.34 * u, -0.06 * u);
    ctx.closePath();
    ctx.fill();
    // centre stripe + side pods
    ctx.fillStyle = cfg.accent;
    ctx.beginPath();
    ctx.moveTo(bodyShift - 0.055 * u, -0.375 * u);
    ctx.lineTo(bodyShift + 0.055 * u, -0.375 * u);
    ctx.lineTo(bodyShift + 0.085 * u, -0.07 * u);
    ctx.lineTo(bodyShift - 0.085 * u, -0.07 * u);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = shade(cfg.body, 0.82);
    rr(ctx, bodyShift - 0.4 * u, -0.24 * u, 0.13 * u, 0.15 * u, 0.05 * u);
    ctx.fill();
    rr(ctx, bodyShift + 0.27 * u, -0.24 * u, 0.13 * u, 0.15 * u, 0.05 * u);
    ctx.fill();

    // seat back
    ctx.fillStyle = '#2b2e35';
    rr(ctx, bodyShift - 0.185 * u, -0.56 * u, 0.37 * u, 0.3 * u, 0.09 * u);
    ctx.fill();
    ctx.fillStyle = '#3a3f4a';
    rr(ctx, bodyShift - 0.15 * u, -0.53 * u, 0.3 * u, 0.24 * u, 0.07 * u);
    ctx.fill();

    // driver torso and arms
    ctx.fillStyle = cfg.suit;
    ctx.beginPath();
    ctx.moveTo(bodyShift - 0.17 * u, -0.3 * u);
    ctx.quadraticCurveTo(bodyShift - 0.19 * u, -0.52 * u, bodyShift - 0.1 * u, -0.58 * u);
    ctx.lineTo(bodyShift + 0.1 * u, -0.58 * u);
    ctx.quadraticCurveTo(bodyShift + 0.19 * u, -0.52 * u, bodyShift + 0.17 * u, -0.3 * u);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = cfg.suit;
    ctx.lineWidth = 0.075 * u;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bodyShift - 0.15 * u, -0.52 * u);
    ctx.quadraticCurveTo(bodyShift - 0.27 * u, -0.46 * u, bodyShift - 0.24 * u + steer * 0.03 * u, -0.36 * u);
    ctx.moveTo(bodyShift + 0.15 * u, -0.52 * u);
    ctx.quadraticCurveTo(bodyShift + 0.27 * u, -0.46 * u, bodyShift + 0.24 * u + steer * 0.03 * u, -0.36 * u);
    ctx.stroke();
    // gloves
    ctx.fillStyle = cfg.accent;
    ctx.beginPath();
    ctx.arc(bodyShift - 0.24 * u + steer * 0.03 * u, -0.36 * u, 0.045 * u, 0, Math.PI * 2);
    ctx.arc(bodyShift + 0.24 * u + steer * 0.03 * u, -0.36 * u, 0.045 * u, 0, Math.PI * 2);
    ctx.fill();

    // helmet (seen from behind: shell, centre stripe, lower trim)
    var hx = bodyShift + steer * 0.015 * u, hy = -0.7 * u, hr = 0.155 * u;
    ctx.fillStyle = cfg.helmet;
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = cfg.body;
    ctx.fillRect(hx - hr * 0.34, hy - hr, hr * 0.68, hr * 2);
    ctx.fillStyle = cfg.accent;
    ctx.fillRect(hx - hr * 0.12, hy - hr, hr * 0.24, hr * 2);
    var sheen = ctx.createLinearGradient(hx - hr, hy - hr, hx + hr, hy + hr);
    sheen.addColorStop(0, 'rgba(255,255,255,0.5)');
    sheen.addColorStop(0.45, 'rgba(255,255,255,0)');
    sheen.addColorStop(1, 'rgba(0,0,0,0.18)');
    ctx.fillStyle = sheen;
    ctx.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
    ctx.restore();
    ctx.strokeStyle = 'rgba(20,24,32,0.35)';
    ctx.lineWidth = Math.max(1, u * 0.008);
    ctx.beginPath();
    ctx.arc(hx, hy, hr, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = shade(cfg.helmet === '#ffffff' || cfg.helmet === '#f7f7f2' ? '#c9d4e0' : cfg.helmet, 0.85);
    rr(ctx, hx - hr * 0.95, hy + hr * 0.62, hr * 1.9, hr * 0.3, hr * 0.14);
    ctx.fill();

    // rear number plate
    if (u > 46) {
      ctx.fillStyle = '#f7f7f2';
      ctx.beginPath();
      ctx.arc(bodyShift, -0.185 * u, 0.085 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,24,32,0.4)';
      ctx.lineWidth = Math.max(1, u * 0.01);
      ctx.stroke();
      ctx.fillStyle = '#23262d';
      ctx.font = '900 ' + Math.round(0.105 * u) + 'px "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(cfg.number), bodyShift, -0.18 * u);
    }

    // exhausts + boost flames (flames point at the camera: down and out)
    [-1, 1].forEach(function (side) {
      var ex = bodyShift + side * 0.17 * u, ey = -0.075 * u;
      if (opts.flame > 0) {
        var fl = (0.3 + 0.26 * opts.flame) * u;
        var fg = ctx.createRadialGradient(ex, ey + fl * 0.3, 0.01 * u, ex, ey + fl * 0.3, fl * 0.4);
        fg.addColorStop(0, 'rgba(255,246,190,0.95)');
        fg.addColorStop(0.35, 'rgba(255,170,40,0.85)');
        fg.addColorStop(0.7, 'rgba(255,90,30,0.45)');
        fg.addColorStop(1, 'rgba(255,60,20,0)');
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.ellipse(ex + side * fl * 0.05, ey + fl * 0.3, fl * 0.16, fl * 0.34, side * 0.16, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(140,220,255,0.55)';
        ctx.beginPath();
        ctx.ellipse(ex, ey + fl * 0.09, fl * 0.065, fl * 0.14, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#9aa3b2';
      ctx.beginPath();
      ctx.arc(ex, ey, 0.042 * u, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#2b2e35';
      ctx.beginPath();
      ctx.arc(ex, ey, 0.026 * u, 0, Math.PI * 2);
      ctx.fill();
    });

    // rear tyres last so they overlap the body sides
    wheel(-0.4 * u, 0, 0.21 * u, 0.36 * u, false);
    wheel(0.4 * u, 0, 0.21 * u, 0.36 * u, false);

    // dizzy stars circling the helmet after a spin-out
    if (opts.dizzy) {
      var t = opts.dizzyPhase || 0;
      for (var si = 0; si < 3; si++) {
        var ang = t * 6 + si * (Math.PI * 2 / 3);
        drawStar(ctx, hx + Math.cos(ang) * hr * 1.25, hy - hr * 1.05 + Math.sin(ang) * hr * 0.3, hr * 0.34, '#ffd23f', '#d99a06');
      }
    }
    ctx.restore();
  }

  function drawStar(ctx, x, y, r, fill, edge) {
    ctx.save();
    ctx.beginPath();
    for (var i = 0; i < 10; i++) {
      var ang = -Math.PI / 2 + (i * Math.PI) / 5;
      var rad = i % 2 === 0 ? r : r * 0.48;
      var px = x + Math.cos(ang) * rad, py = y + Math.sin(ang) * rad;
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (edge) {
      ctx.strokeStyle = edge;
      ctx.lineWidth = Math.max(1, r * 0.09);
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.restore();
  }

  /* Item icons, centred on (x, y), roughly `size` px across. */
  function drawItemIcon(ctx, id, x, y, size) {
    ctx.save();
    ctx.translate(x, y);
    var s = size;
    if (id === 'chili') {
      // curved red pepper with a green stem and a cheeky shine
      ctx.rotate(-0.5);
      var grad = ctx.createLinearGradient(-s * 0.3, -s * 0.3, s * 0.3, s * 0.4);
      grad.addColorStop(0, '#ff7a59');
      grad.addColorStop(0.5, '#e83a2a');
      grad.addColorStop(1, '#b81f14');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(-s * 0.08, -s * 0.34);
      ctx.bezierCurveTo(s * 0.34, -s * 0.3, s * 0.4, s * 0.12, s * 0.16, s * 0.36);
      ctx.bezierCurveTo(s * 0.02, s * 0.5, -s * 0.2, s * 0.52, -s * 0.3, s * 0.44);
      ctx.bezierCurveTo(-s * 0.08, s * 0.3, -s * 0.02, s * 0.02, -s * 0.14, -s * 0.2);
      ctx.bezierCurveTo(-s * 0.18, -s * 0.3, -s * 0.14, -s * 0.34, -s * 0.08, -s * 0.34);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = s * 0.07;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(s * 0.08, -s * 0.18);
      ctx.quadraticCurveTo(s * 0.2, s * 0.02, s * 0.1, s * 0.2);
      ctx.stroke();
      ctx.fillStyle = '#2fa36b';
      ctx.beginPath();
      ctx.moveTo(-s * 0.22, -s * 0.32);
      ctx.quadraticCurveTo(0, -s * 0.5, s * 0.16, -s * 0.36);
      ctx.quadraticCurveTo(s * 0.02, -s * 0.24, -s * 0.1, -s * 0.24);
      ctx.quadraticCurveTo(-s * 0.2, -s * 0.24, -s * 0.22, -s * 0.32);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#1f6e43';
      ctx.lineWidth = s * 0.06;
      ctx.beginPath();
      ctx.moveTo(-s * 0.02, -s * 0.4);
      ctx.quadraticCurveTo(s * 0.06, -s * 0.56, s * 0.2, -s * 0.58);
      ctx.stroke();
    } else if (id === 'banana') {
      // crescent banana with peel ridges
      var bg = ctx.createLinearGradient(-s * 0.4, -s * 0.4, s * 0.4, s * 0.45);
      bg.addColorStop(0, '#ffe45e');
      bg.addColorStop(0.6, '#ffd23f');
      bg.addColorStop(1, '#f0a81c');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.moveTo(-s * 0.38, -s * 0.34);
      ctx.bezierCurveTo(-s * 0.42, s * 0.14, -s * 0.05, s * 0.46, s * 0.4, s * 0.4);
      ctx.bezierCurveTo(s * 0.46, s * 0.38, s * 0.46, s * 0.28, s * 0.38, s * 0.24);
      ctx.bezierCurveTo(s * 0.02, s * 0.24, -s * 0.2, -s * 0.02, -s * 0.24, -s * 0.36);
      ctx.bezierCurveTo(-s * 0.26, -s * 0.44, -s * 0.37, -s * 0.42, -s * 0.38, -s * 0.34);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = 'rgba(180,120,10,0.55)';
      ctx.lineWidth = s * 0.035;
      ctx.beginPath();
      ctx.moveTo(-s * 0.3, -s * 0.3);
      ctx.bezierCurveTo(-s * 0.3, s * 0.1, s * 0.02, s * 0.34, s * 0.34, s * 0.33);
      ctx.stroke();
      ctx.fillStyle = '#7a4a2b';
      rr(ctx, -s * 0.4, -s * 0.48, s * 0.13, s * 0.16, s * 0.04);
      ctx.fill();
    } else if (id === 'star') {
      drawStar(ctx, 0, s * 0.03, s * 0.52, '#ffd23f', '#d99a06');
      // cheerful face
      ctx.fillStyle = '#5c4303';
      ctx.beginPath();
      ctx.arc(-s * 0.13, -s * 0.02, s * 0.045, 0, Math.PI * 2);
      ctx.arc(s * 0.13, -s * 0.02, s * 0.045, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#5c4303';
      ctx.lineWidth = s * 0.04;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, s * 0.05, s * 0.13, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,140,170,0.8)';
      ctx.beginPath();
      ctx.arc(-s * 0.24, s * 0.1, s * 0.06, 0, Math.PI * 2);
      ctx.arc(s * 0.24, s * 0.1, s * 0.06, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /* Floating item box: glossy rounded cube with a star, bobbing and
     slowly rocking. (x, y) is the centre, size = width. */
  function drawItemBox(ctx, x, y, size, t, seed) {
    var bob = Math.sin(t * 3 + seed * 6.28) * size * 0.07;
    ctx.save();
    ctx.translate(x, y + bob);
    ctx.rotate(Math.sin(t * 1.6 + seed * 6.28) * 0.14);
    var s = size;
    var glow = ctx.createRadialGradient(0, 0, s * 0.1, 0, 0, s * 0.85);
    glow.addColorStop(0, 'rgba(120,220,255,0.5)');
    glow.addColorStop(1, 'rgba(120,220,255,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.85, 0, Math.PI * 2);
    ctx.fill();
    var grad = ctx.createLinearGradient(-s / 2, -s / 2, s / 2, s / 2);
    grad.addColorStop(0, '#7fe3ff');
    grad.addColorStop(0.5, '#3e9be0');
    grad.addColorStop(1, '#7b4fa6');
    ctx.fillStyle = grad;
    rr(ctx, -s / 2, -s / 2, s, s, s * 0.22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = Math.max(1, s * 0.045);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    rr(ctx, -s / 2 + s * 0.07, -s / 2 + s * 0.07, s * 0.86, s * 0.34, s * 0.16);
    ctx.fill();
    drawStar(ctx, 0, s * 0.04, s * 0.3, '#ffffff', null);
    ctx.restore();
  }

  /* A dropped banana peel sitting on the tarmac. (x, y) = ground centre. */
  function drawBananaPeel(ctx, x, y, w) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(15,25,15,0.25)';
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.55, w * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    var grad = ctx.createLinearGradient(0, -w * 0.5, 0, 0);
    grad.addColorStop(0, '#ffe45e');
    grad.addColorStop(1, '#f0a81c');
    ctx.fillStyle = grad;
    [-0.85, -0.3, 0.3, 0.85].forEach(function (lean) {
      ctx.beginPath();
      ctx.moveTo(0, -w * 0.06);
      ctx.quadraticCurveTo(lean * w * 0.42, -w * 0.34, lean * w * 0.58, -w * 0.05);
      ctx.quadraticCurveTo(lean * w * 0.3, -w * 0.1, 0, -w * 0.02);
      ctx.closePath();
      ctx.fill();
    });
    ctx.fillStyle = '#7a4a2b';
    rr(ctx, -w * 0.05, -w * 0.2, w * 0.1, w * 0.16, w * 0.04);
    ctx.fill();
    ctx.restore();
  }

  TTG.Karts = {
    RACERS: RACERS,
    ITEMS: ITEMS,
    makeRacers: makeRacers,
    drawKart: drawKart,
    drawItemIcon: drawItemIcon,
    drawItemBox: drawItemBox,
    drawBananaPeel: drawBananaPeel,
    drawStar: drawStar,
  };
})();
