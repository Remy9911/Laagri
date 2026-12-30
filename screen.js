/* Laagri Rally — TV screen (AirConsole screen.html)
   Two modes on real Laagri (Saue vald) streets: RALLY (split-screen race, realistic handling) and BATTLE (last car on screen).
   3D world: view3d.js. If WebGL is missing, the battle still runs in the old top-down 2D view.
   Map: OpenStreetMap contributors (ODbL), see laagri-data.js. */
(function () {
  "use strict";

  // ------------------------------------------------------------------ settings
  var CFG = {
    // The map is 1:1 real Laagri. Road half-width comes from the real street class (see roadHalf), karts are ~3 m long.
    VERGE: 3.2,        // pavement / grass shoulder you can drive on slowly before the fence (m)
    vmax: 20,          // top speed m/s (72 km/h)
    accel: 12,
    brake: 30,
    turn: 2.75,        // rad/s at speed
    grip: 7,           // lateral velocity decay 1/s
    offroad: 0.55,     // speed factor on the shoulder
    carR: 1.6,         // collision radius
    KS: 0.9,           // kart drawing scale (~4 m kart, a bit larger than life for the TV)
    turbo: { t: 1.7, mul: 1.45 },
    mega: { t: 3.2, mul: 1.6 },
    pad: { t: 0.9, mul: 1.35 },
    rescue: { t: 1.4, mul: 1.38, cd: 3.5 },   // automatic catch-up boost near the screen edge
    shieldT: 5,
    spinT: 1.15,
    rocketSpeed: 44,
    oilLife: 28,
    boxEvery: 180,     // m between ? box rows
    boxRespawn: 3.5,
    viewH: 74,         // metres visible vertically at zoom 1
    squeezeFrom: 12,   // s into a heat when the widest allowed view starts shrinking
    squeezeOver: 33,
    viewMin: 52,       // closest view (m visible vertically)
    viewWide: 125,     // widest view early in a heat (whole pack visible)
    viewTight: 56,     // widest view allowed at the end of the squeeze
    heatMax: 60,       // after this many seconds the leader takes the heat

    behindMax: 125,    // m behind the leader = out, even if still on screen
    heatPause: 3.2,
    countdown: 3.0,
    regridCountdown: 2.2
  };
  // Rally handling (metres, seconds, radians)
  var RC = {
    g: 9.81, a: 1.22, b: 1.33, iz: 1.45,        // axle distances, yaw inertia / mass
    power: 235, amax: 9.2, drag: 0.0042, roll: 0.16,   // W/kg, launch limit, air and rolling drag  -> ~160 km/h flat out
    brake: 0.98, hbrake: 5.2,
    mu: [1.08, 1.06, 1.02, 0.60],                // grip by weather: summer, evening, night, winter
    muOff: [0.74, 0.74, 0.72, 0.50],             // on the grass / pavement
    B: 8.5, C: 1.45,                             // tyre curve
    lockLow: 0.60, lockHigh: 0.085,              // steering lock at walking pace / at 45 m/s
    finishWait: 45
  };
  var LAPS = [1, 2, 3];

  var TRACK_CFG = [
    { start: [180, -178] },   // Veskitammi Ring: grid on Veskitammi by Selver ABC, heading east
    { start: [-200, 163] },   // Express: grid on Hoiu, heading west
    { start: [-24, 250] }     // Kuuse Loop: grid on Vae, heading south
  ];

  var QS = (function () { var o = {}; location.search.replace(/[?&]([^=&]+)=?([^&]*)/g, function (m, k, v) { o[k] = decodeURIComponent(v || "1"); }); return o; })();
  var TEST = !!QS.test, AUTOPILOT = !!QS.autopilot, SIMSPEED = Math.max(1, Math.min(8, +QS.speed || 1));

  // ------------------------------------------------------------------ helpers
  var $ = function (id) { return document.getElementById(id); };
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function angNorm(a) { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function fmtTime(s) { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ":" + ("0" + (s % 60)).slice(-2); }
  var esc = LK.escapeHtml;

  // ------------------------------------------------------------------ map decode
  var RAW = window.LAAGRI_RAW;
  function dec(s) {
    var a = s.split(",").map(Number), x = a[0], y = a[1], p = [[x, y]];
    for (var i = 2; i + 1 < a.length; i += 2) { x += a[i]; y += a[i + 1]; p.push([x, y]); }
    return p;
  }
  function rows(block) { return block.split("\n").filter(function (l) { return l.trim(); }).map(function (l) { return l.split("|"); }); }
  function bboxOf(pts) {
    var b = [1e9, 1e9, -1e9, -1e9];
    pts.forEach(function (p) { if (p[0] < b[0]) b[0] = p[0]; if (p[1] < b[1]) b[1] = p[1]; if (p[0] > b[2]) b[2] = p[0]; if (p[1] > b[3]) b[3] = p[1]; });
    return b;
  }
  function pathOf(pts, close) {
    var p = new Path2D();
    pts.forEach(function (q, i) { if (i) p.lineTo(q[0], q[1]); else p.moveTo(q[0], q[1]); });
    if (close) p.closePath();
    return p;
  }

  var ROAD_W = { T: 14, P: 12, S: 10, t: 7.6, u: 6.8, r: 6.2, l: 5.6, s: 4.8, k: 6 };   // real carriageway widths (m)
  var MAP = {
    roads: rows(RAW.roads).map(function (r) { var pts = dec(r[2]); return { c: r[0], name: r[1], pts: pts, bb: bboxOf(pts), path: pathOf(pts), w: ROAD_W[r[0]] || 6 }; }),
    buildings: rows(RAW.buildings).map(function (r) {
      var pts = dec(r[1]); var cx = 0, cy = 0; pts.forEach(function (p) { cx += p[0]; cy += p[1]; });
      return { k: r[0][0], lv: +r[0].slice(1) || 1, pts: pts, c: [cx / pts.length, cy / pts.length], bb: bboxOf(pts), path: pathOf(pts, true) };
    }),
    areas: rows(RAW.areas).map(function (r) { var pts = dec(r[1]); return { k: r[0], pts: pts, bb: bboxOf(pts), path: pathOf(pts, true) }; }),
    lines: rows(RAW.lines).map(function (r) { var pts = dec(r[1]); return { k: r[0], pts: pts, bb: bboxOf(pts), path: pathOf(pts) }; }),
    pois: rows(RAW.pois).map(function (r) { var xy = r[2].split(",").map(Number); return { name: r[0], type: r[1], x: xy[0], y: xy[1] }; })
  };
  // de-duplicate POI names close to each other
  (function () {
    var keep = [];
    MAP.pois.forEach(function (p) {
      if (/parcel_locker|construction/.test(p.type)) return;
      if (keep.some(function (q) { return q.name === p.name && Math.hypot(q.x - p.x, q.y - p.y) < 120; })) return;
      keep.push(p);
    });
    MAP.pois = keep;
  })();

  // ------------------------------------------------------------------ track build
  var T = null;  // current track geometry
  var TRACKS_RAW = RAW.tracks.map(function (t) { return { key: t[0], name: t[1], streets: t[2], pts: dec(t[3]) }; });

  function resampleClosed(pts, step) {
    var out = [], n = pts.length, carry = 0;
    for (var i = 0; i < n; i++) {
      var a = pts[i], b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      var d = carry;
      while (d < len) { out.push([a[0] + dx * d / len, a[1] + dy * d / len]); d += step; }
      carry = d - len;
    }
    return out;
  }
  function smoothClosed(pts, k, passes) {
    var n = pts.length;
    for (var p = 0; p < passes; p++) {
      var out = new Array(n);
      for (var i = 0; i < n; i++) {
        var sx = 0, sy = 0;
        for (var j = -k; j <= k; j++) { var q = pts[(i + j + n) % n]; sx += q[0]; sy += q[1]; }
        out[i] = [sx / (2 * k + 1), sy / (2 * k + 1)];
      }
      pts = out;
    }
    return pts;
  }

  var TRACK_CACHE = {};
  function buildTrack(ti) {
    if (TRACK_CACHE[ti]) { T = TRACK_CACHE[ti]; return T; }
    var raw = TRACKS_RAW[ti];
    var pts = resampleClosed(raw.pts, 2);
    pts = smoothClosed(pts, 3, 2);
    pts = resampleClosed(pts, 2);
    // rotate so index 0 is the start
    var st = TRACK_CFG[ti].start, bi = 0, bd = 1e18;
    pts.forEach(function (p, i) { var d = (p[0] - st[0]) * (p[0] - st[0]) + (p[1] - st[1]) * (p[1] - st[1]); if (d < bd) { bd = d; bi = i; } });
    pts = pts.slice(bi).concat(pts.slice(0, bi));
    var n = pts.length, tx = [], ty = [], nx = [], ny = [], s = [0], ang = [];
    for (var i = 0; i < n; i++) {
      var a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      tx.push(dx / l); ty.push(dy / l); nx.push(dy / l); ny.push(-dx / l);  // n = right-hand normal in screen coords
      ang.push(Math.atan2(dy, dx));
      if (i > 0) s.push(s[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    }
    var L = s[n - 1] + Math.hypot(pts[0][0] - pts[n - 1][0], pts[0][1] - pts[n - 1][1]);
    // curvature: heading change over the next 30 m
    var curv = [];
    for (i = 0; i < n; i++) curv.push(angNorm(ang[(i + 15) % n] - ang[i]));
    // spatial grid of samples for global nearest lookups
    var G = 20, grid = {};
    pts.forEach(function (p, i) { var k = Math.floor(p[0] / G) + "," + Math.floor(p[1] / G); (grid[k] = grid[k] || []).push(i); });
    var tr = { ti: ti, name: raw.name, streets: raw.streets, pts: pts, n: n, tx: tx, ty: ty, nx: nx, ny: ny, s: s, L: L, ang: ang, curv: curv, grid: grid, G: G, bb: bboxOf(pts) };
    // real street under each sample -> name + half width
    var nm = [], hw = [];
    for (i = 0; i < n; i++) {
      var q = pts[i], best = null, bdist = 10;
      MAP.roads.forEach(function (rd) {
        if (rd.c === "s" || q[0] < rd.bb[0] - 10 || q[0] > rd.bb[2] + 10 || q[1] < rd.bb[1] - 10 || q[1] > rd.bb[3] + 10) return;
        for (var k = 0; k + 1 < rd.pts.length; k++) { var d = segDist(q[0], q[1], rd.pts[k], rd.pts[k + 1]); if (d < bdist) { bdist = d; best = rd; } }
      });
      nm.push(best && best.name ? best.name.replace(" — ", "–") : null);
      hw.push(best ? roadHalf(best.c) : 3.3);
    }
    for (i = 0; i < n; i++) if (!nm[i]) nm[i] = nm[(i - 1 + n) % n] || null;
    for (i = n - 1; i >= 0; i--) if (!nm[i]) nm[i] = nm[(i + 1) % n];
    // drop very short name flickers (< 16 m), e.g. at junctions
    var runs = [], rs = 0;
    for (i = 1; i <= n; i++) if (i === n || nm[i] !== nm[rs]) { runs.push([rs, i, nm[rs]]); rs = i; }
    runs.forEach(function (r, k) { if (r[1] - r[0] < 8 && runs.length > 2) { var prev = runs[(k - 1 + runs.length) % runs.length][2]; for (var j = r[0]; j < r[1]; j++) nm[j] = prev; } });
    var w = [];
    for (i = 0; i < n; i++) { var sum = 0; for (var k = -10; k <= 10; k++) sum += hw[(i + k + n) % n]; w.push(Math.max(3.3, sum / 21 + 0.4)); }
    tr.street = nm; tr.w = w; tr.verge = CFG.VERGE;
    T = tr;
    tr.near = function (x, y, r) { var o = T; T = tr; var q = nearestGlobal(x, y, r); T = o; return q; };
    // curvature (1/m), corner list for the pace notes, and the highest sensible speed at every metre for each weather
    var kap = [], k5; for (i = 0; i < n; i++) kap.push(angNorm(ang[(i + 3) % n] - ang[(i - 3 + n) % n]) / 12);
    tr.kap = kap.map(function (q, i) { k5 = 0; for (var j = -2; j <= 2; j++) k5 += kap[(i + j + n) % n]; return k5 / 5; });
    tr.vlim = RC.mu.map(function (mu) {
      var v = tr.kap.map(function (q, i) { return Math.min(46, Math.sqrt(mu * 0.86 * RC.g / Math.max(1e-4, Math.abs(q) * Math.max(0.55, 1 - tr.w[i] * 0.035)))); });
      for (var pass = 0; pass < 2; pass++) for (var i = n - 1; i >= 0; i--) { var nx = v[(i + 1) % n]; v[i] = Math.min(v[i], Math.sqrt(nx * nx + 2 * mu * 0.70 * RC.g * 2)); }
      return v;
    });
    tr.notes = [];
    for (i = 0; i < n; i++) {
      if (Math.abs(tr.kap[i]) < 0.011) continue;
      var sg0 = tr.kap[i] > 0 ? 1 : -1, j0 = i, tot = 0, mx = 0;
      while (j0 < n && tr.kap[j0] * sg0 > 0.008) { tot += Math.abs(tr.kap[j0]) * 2; mx = Math.max(mx, Math.abs(tr.kap[j0])); j0++; }
      if (tot > 0.30) { var rad = 1 / mx, sev = tot > 2.4 && rad < 16 ? 0 : rad < 14 ? 1 : rad < 20 ? 2 : rad < 30 ? 3 : rad < 48 ? 4 : rad < 80 ? 5 : 6; tr.notes.push({ s: s[i], e: s[Math.min(n - 1, j0)], dir: sg0, sev: sev, tot: tot }); }
      i = Math.max(i, j0);
    }
    decorateTrack(tr);
    TRACK_CACHE[ti] = tr;
    return tr;
  }

  // real carriageway half widths (m) by OSM road class
  function roadHalf(c) { return { T: 7, P: 6, S: 5, t: 3.8, u: 3.4, r: 3.1, l: 2.8, k: 3, s: 2.4 }[c] || 3.2; }
  function wallAt(i) { return T.w[i] + CFG.VERGE; }
  function nearestGlobal(x, y, maxR) {
    var G = T.G, gx = Math.floor(x / G), gy = Math.floor(y / G), r = Math.ceil((maxR || 40) / G), bi = -1, bd = 1e18;
    for (var i = -r; i <= r; i++) for (var j = -r; j <= r; j++) {
      var c = T.grid[(gx + i) + "," + (gy + j)]; if (!c) continue;
      for (var k = 0; k < c.length; k++) { var p = T.pts[c[k]], d = (p[0] - x) * (p[0] - x) + (p[1] - y) * (p[1] - y); if (d < bd) { bd = d; bi = c[k]; } }
    }
    return { i: bi, d: Math.sqrt(bd) };
  }
  function trackPoint(prog) {  // world point on the centre line at a progress value (m)
    var L = T.L, s = ((prog % L) + L) % L, i = Math.floor(s / 2) % T.n;
    while (i > 0 && T.s[i] > s) i--;
    while (i < T.n - 1 && T.s[i + 1] <= s) i++;
    var a = T.pts[i], b = T.pts[(i + 1) % T.n], seg = (i + 1 < T.n ? T.s[i + 1] : L) - T.s[i], f = seg > 0 ? (s - T.s[i]) / seg : 0;
    return { x: lerp(a[0], b[0], f), y: lerp(a[1], b[1], f), i: i, a: T.ang[i] };
  }

  // Everything that depends on the chosen track: hidden buildings, barriers, signs, boxes, pads, trees
  function decorateTrack(tr) {
    var wall = 7;  // typical fence distance, for decoration spacing
    tr.hidden = MAP.buildings.map(function (b) {
      var hide = false;
      var test = b.pts.concat([b.c]);
      for (var i = 0; i < test.length && !hide; i++) { var r = nearestGlobal(test[i][0], test[i][1], 40); if (r.i >= 0 && r.d < tr.w[r.i] + 1) hide = true; }
      return hide;
    });
    // barriers where side streets meet the fence
    tr.barriers = [];
    MAP.roads.forEach(function (rd) {
      var prev = null;
      for (var i = 0; i < rd.pts.length; i++) {
        var p = rd.pts[i], q = nearestGlobal(p[0], p[1], 60), d = q.i < 0 ? 999 : q.d - wallAt(q.i);
        if (prev && (prev.d > 0) !== (d > 0)) {
          // binary search for the crossing
          var a = prev.p, b = p, lo = 0, hi = 1;
          for (var it = 0; it < 14; it++) {
            var m = (lo + hi) / 2, x = lerp(a[0], b[0], m), y = lerp(a[1], b[1], m), dm = nearestGlobal(x, y, 60);
            var dd = dm.i < 0 ? 999 : dm.d - wallAt(dm.i);
            if ((prev.d > 0) === (dd > 0)) lo = m; else hi = m;
          }
          var mm = (lo + hi) / 2, cx = lerp(a[0], b[0], mm), cy = lerp(a[1], b[1], mm);
          var ok = tr.barriers.every(function (o) { return Math.hypot(o.x - cx, o.y - cy) > 6; });
          // skip when the side road runs along the track (it is the track itself)
          var segAng = Math.atan2(b[1] - a[1], b[0] - a[0]), ni = nearestGlobal(cx, cy, 60).i;
          var along = ni >= 0 ? Math.abs(Math.cos(segAng - tr.ang[ni])) : 0;
          if (ok && along < 0.85) tr.barriers.push({ x: cx, y: cy, a: segAng + Math.PI / 2, w: Math.max(4, roadHalf(rd.c) * 2 + 1.5) });
        }
        prev = { p: p, d: d };
      }
    });
    // street name signs along the track
    tr.signs = []; tr.paint = [];
    var lastName = "", lastS = -1e9, lastP = -1e9;
    for (var i = 0; i < tr.n; i += 2) {
      var p = tr.pts[i], best = tr.street[i];
      if (!best) continue;
      if (best !== lastName || tr.s[i] - lastS > 220) {
        var off = wallAt(i) + 2.2;
        tr.signs.push({ x: p[0] + tr.nx[i] * off, y: p[1] + tr.ny[i] * off, name: best });
        lastName = best; lastS = tr.s[i];
      }
      // street name painted on the asphalt on straight bits
      var straightHere = Math.abs(tr.curv[i]) < 0.12 && Math.abs(tr.curv[(i - 12 + tr.n) % tr.n]) < 0.12;
      if (straightHere && tr.s[i] - lastP > 140 && tr.s[i] > 40) {
        tr.paint.push({ x: p[0], y: p[1], a: tr.ang[i], name: best.toUpperCase(), w: tr.w[i] });
        lastP = tr.s[i];
      }
    }
    // ? box rows and boost pads
    tr.boxes = [];
    for (var sAt = 120; sAt < tr.L - 60; sAt += CFG.boxEvery) {
      var tp = trackPoint(sAt);
      if (Math.abs(tr.curv[tp.i]) > 0.5) { tp = trackPoint(sAt + 40); }
      [-0.72, -0.24, 0.24, 0.72].forEach(function (f) {
        var o = f * tr.w[tp.i];
        tr.boxes.push({ x: tp.x + tr.nx[tp.i] * o, y: tp.y + tr.ny[tp.i] * o, alive: true, t: 0, ph: Math.random() * 6 });
      });
    }
    tr.pads = [];
    // longest straight stretches get a boost pad
    var straights = [];
    var runStart = -1;
    for (i = 0; i < tr.n; i++) {
      var st = Math.abs(tr.curv[i]) < 0.12;
      if (st && runStart < 0) runStart = i;
      if ((!st || i === tr.n - 1) && runStart >= 0) { straights.push([runStart, i]); runStart = -1; }
    }
    straights.sort(function (a, b) { return (b[1] - b[0]) - (a[1] - a[0]); });
    straights.slice(0, tr.L > 3000 ? 3 : 2).forEach(function (r) {
      if (r[1] - r[0] < 40) return;
      var mid = Math.floor((r[0] + r[1]) / 2);
      tr.pads.push({ i: mid, lat: (Math.random() < 0.5 ? -1 : 1) * tr.w[mid] * 0.45, x: tr.pts[mid][0], y: tr.pts[mid][1], a: tr.ang[mid] });
    });
    // jump ramps on the next-longest straights (a third of the way in, away from pads)
    tr.ramps = [];
    straights.slice(0, tr.L > 3000 ? 4 : 3).forEach(function (r) {
      if (r[1] - r[0] < 35) return;
      var at = Math.floor(r[0] + (r[1] - r[0]) * 0.3);
      if (tr.s[at] < 60) return;
      var clash = tr.pads.some(function (pd) { return Math.abs(tr.s[pd.i] - tr.s[at]) < 25; });
      if (!clash) tr.ramps.push({ i: at, x: tr.pts[at][0], y: tr.pts[at][1], a: tr.ang[at], hw: tr.w[at] * 0.55 });
    });
    // pedestrian crossings at real side-street junctions (barrier spots), spread out along the lap
    tr.peds = []; tr.crossings = [];
    var lastC = -1e9;
    tr.barriers.slice().map(function (b) { var q = nearestGlobal(b.x, b.y, 40); return { b: b, i: q.i }; })
      .filter(function (o) { return o.i >= 0; })
      .sort(function (a, b) { return tr.s[a.i] - tr.s[b.i]; })
      .forEach(function (o) {
        var sv = tr.s[o.i];
        if (sv < 90 || sv > tr.L - 40 || sv - lastC < 230) return;
        if (tr.ramps.some(function (r) { return Math.abs(tr.s[r.i] - sv) < 30; })) return;
        if (Math.abs(tr.curv[o.i]) > 0.35) return;
        lastC = sv;
        var ci = Math.min(tr.n - 1, o.i + 3);
        tr.crossings.push({ i: ci, x: tr.pts[ci][0], y: tr.pts[ci][1], a: tr.ang[ci], w: tr.w[ci] });
        var nP = 1 + (tr.crossings.length % 2);
        for (var k = 0; k < nP; k++) {
          tr.peds.push({ ci: tr.crossings.length - 1, i: ci, lat: (k ? 1 : -1) * (tr.w[ci] + 1.6), dir: k ? -1 : 1, wait: 1 + k * 2.5 + Math.random() * 3,
            speed: 1.2 + Math.random() * 0.5, shirt: ["#e53935", "#1e88e5", "#43a047", "#fdd835", "#8e24aa", "#fb8c00", "#00acc1"][(tr.peds.length * 3) % 7],
            dodge: 0, ph: Math.random() * 6, alert: 0 });
        }
      });
    // trees inside forest/park areas near the track
    tr.trees = [];
    var seed = 12345 + tr.ti * 777;
    function srand() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
    MAP.areas.forEach(function (a) {
      if (a.k !== "f" && a.k !== "g") return;
      var bb = a.bb, step = a.k === "f" ? 6.5 : 16;
      if (bb[2] < tr.bb[0] - 150 || bb[0] > tr.bb[2] + 150 || bb[3] < tr.bb[1] - 150 || bb[1] > tr.bb[3] + 150) return;
      for (var x = bb[0]; x < bb[2]; x += step) for (var y = bb[1]; y < bb[3]; y += step) {
        var px = x + srand() * step, py = y + srand() * step;
        if (!pip(px, py, a.pts)) continue;
        var nn = nearestGlobal(px, py, 140);
        if (nn.i < 0 || nn.d < tr.w[nn.i] + CFG.VERGE + 3 || nn.d > 130) continue;
        if (a.k === "g" && srand() < 0.5) continue;
        tr.trees.push({ x: px, y: py, r: 2.4 + srand() * 2.2, s: srand() });
        if (tr.trees.length > 4500) return;
      }
    });
    // occasional street trees along the fence
    for (i = 0; i < tr.n; i += 9) {
      if (srand() < 0.45) continue;
      var side2 = srand() < 0.5 ? -1 : 1, o2 = tr.w[i] + CFG.VERGE + 2 + srand() * 3;
      var tx2 = tr.pts[i][0] + tr.nx[i] * o2 * side2, ty2 = tr.pts[i][1] + tr.ny[i] * o2 * side2;
      var hitB = MAP.buildings.some(function (b, bi) { return !tr.hidden[bi] && tx2 > b.bb[0] - 2 && tx2 < b.bb[2] + 2 && ty2 > b.bb[1] - 2 && ty2 < b.bb[3] + 2; });
      var onRoad = MAP.roads.some(function (rd) { if (tx2 < rd.bb[0] - 8 || tx2 > rd.bb[2] + 8 || ty2 < rd.bb[1] - 8 || ty2 > rd.bb[3] + 8) return false; for (var k = 0; k + 1 < rd.pts.length; k++) if (segDist(tx2, ty2, rd.pts[k], rd.pts[k + 1]) < rd.w / 2 + 2) return true; return false; });
      if (!hitB && !onRoad) tr.trees.push({ x: tx2, y: ty2, r: 2.2 + srand() * 1.6, s: srand() });
    }
    // tree grid for culling
    tr.treeGrid = {};
    tr.trees.forEach(function (t) { var k = Math.floor(t.x / 50) + "," + Math.floor(t.y / 50); (tr.treeGrid[k] = tr.treeGrid[k] || []).push(t); });
    // pre-built paths
    var off = function (sg, extra) { return tr.pts.map(function (p, i) { var d = sg * (tr.w[i] + extra); return [p[0] + tr.nx[i] * d, p[1] + tr.ny[i] * d]; }); };
    tr.center = pathOf(tr.pts, true);
    tr.edgeL = pathOf(off(-1, 0), true); tr.edgeR = pathOf(off(1, 0), true);
    tr.fenceL = pathOf(off(-1, CFG.VERGE), true); tr.fenceR = pathOf(off(1, CFG.VERGE), true);
    // centre line in short chunks so road and corridor can be stroked with the real, varying width
    tr.chunks = [];
    for (i = 0; i < tr.n; i += 6) {
      var cp = [], ws = 0;
      for (var k2 = 0; k2 <= 6; k2++) { var q2 = tr.pts[(i + k2) % tr.n]; cp.push(q2); ws += tr.w[(i + k2) % tr.n]; }
      tr.chunks.push({ path: pathOf(cp), w: ws / 7, bb: bboxOf(cp) });
    }
  }
  function segDist(x, y, a, b) {
    var vx = b[0] - a[0], vy = b[1] - a[1], l = vx * vx + vy * vy, t = l ? ((x - a[0]) * vx + (y - a[1]) * vy) / l : 0;
    t = clamp(t, 0, 1); return Math.hypot(x - a[0] - t * vx, y - a[1] - t * vy);
  }
  function pip(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  }

  // ------------------------------------------------------------------ state
  var S = {
    phase: "lobby",          // lobby | countdown | race | heatend | results
    trackIdx: 0,
    nextTrack: 0,
    lenIdx: LK.DEFAULT_LENGTH,
    cpuMode: 1,              // 0 off, 1 fill to 4, 2 fill to 8
    mode: 0,                 // 0 rally, 1 battle
    wx: 0,                   // host choice: 0 surprise, 1 summer, 2 evening, 3 night, 4 winter
    cond: 0,                 // weather of this race: 0 summer, 1 evening, 2 night, 3 winter
    laps: 2, raceT: 0, endT: 0, firstFin: 0,
    timeLeft: 0,
    heat: 0,
    heatTime: 0,
    phaseT: 0,
    finalHeat: false,
    lastWinner: null,
    results: null,
    battles: 0
  };
  var DBG = {};
  var players = [];          // humans + cpus (cpus only during a battle)
  var cars = [];             // players with a car in this heat
  var rockets = [], oils = [], parts = [], skids = [], toasts = [];
  var cam = { x: 0, y: 0, zoom: 1, viewH: 80, limit: 0 };
  var airCode = "";

  // ------------------------------------------------------------------ AirConsole
  var ac = new AirConsole({ translation: false, synchronize_time: false });
  ac.onReady = function (code) { airCode = code ? String(code) : ""; renderPanel(); };
  ac.onConnect = function (id) { onJoin(id); };
  ac.onDisconnect = function (id) { onLeave(id); };
  ac.onMessage = function (from, data) { onMessage(from, data); };
  ac.onDeviceProfileChange = function (id) { var p = byDevice(id); if (p) { p.name = nickname(id); renderPanel(); sync(p); } };

  function nickname(id) {
    var n = "";
    try { n = ac.getNickname(id); } catch (e) {}
    if (!n || /^Guest/i.test(n) && false) n = "";
    return String(n || ("Player " + id)).slice(0, 14);
  }
  function send(p, msg) { if (p && !p.cpu && p.device != null) { try { ac.message(p.device, msg); } catch (e) {} } }
  function byDevice(id) { for (var i = 0; i < players.length; i++) if (!players[i].cpu && players[i].device === id) return players[i]; return null; }
  function humans() { return players.filter(function (p) { return !p.cpu; }); }
  function hostOf() { var h = humans().slice().sort(function (a, b) { return a.joinedAt - b.joinedAt; }); return h[0] || null; }

  var joinCounter = 0, pending = {};   // pending: phones told "full", retried when a seat frees up
  function retryPending() { Object.keys(pending).forEach(function (id) { if (freeSlot() >= 0) onJoin(+id); }); }
  function freeSlot() {
    for (var s = 0; s < LK.MAX_PLAYERS; s++) if (!players.some(function (p) { return p.slot === s; })) return s;
    return -1;
  }
  function makePlayer(o) {
    var sl = LK.SLOTS[o.slot];
    return {
      device: o.device, cpu: !!o.cpu, slot: o.slot, name: o.name, color: sl.color, dark: sl.dark,
      ready: false, vote: -1, wins: 0, surv: 0, battleWins: o.battleWins || 0, joinedAt: joinCounter++, accent: sl.accent,
      inp: { l: 0, r: 0, b: 0, s: 0, h: 0 }, view: 0, cm: null, useQ: false, item: null, car: null, waiting: false
    };
  }

  function onJoin(id) {
    if (id === AirConsole.SCREEN) return;
    var p = byDevice(id);
    if (!p) {
      // a CPU gives its seat to a real player between battles only
      var slot = freeSlot();
      if (slot < 0 && S.phase === "lobby" || slot < 0 && S.phase === "results") {
        var cpu = players.filter(function (q) { return q.cpu; })[0];
        if (cpu) { removePlayer(cpu); slot = freeSlot(); }
      }
      if (slot < 0) { pending[id] = 1; try { ac.message(id, { t: "view", view: "full" }); } catch (e) {} return; }
      delete pending[id];
      p = makePlayer({ device: id, slot: slot, name: nickname(id) });
      players.push(p);
      if (S.phase !== "lobby" && S.phase !== "results") p.waiting = true;  // joins at the next heat
      sfx("join");
      toast(p.name + " joined", p.color);
    }
    renderPanel(); syncAll();
  }
  function removePlayer(p) {
    if (p.car) p.car.alive = false;
    players.splice(players.indexOf(p), 1);
    var ci = cars.indexOf(p); if (ci >= 0) cars.splice(ci, 1);
  }
  function onLeave(id) {
    delete pending[id];
    var p = byDevice(id); if (!p) return;
    removePlayer(p);
    toast(p.name + " left", "#8aa0b8");
    if (S.phase === "countdown" || S.phase === "race" || S.phase === "heatend") {
      if (!humans().length) { endBattle(true); return; }
      if (cars.length < 2 && !rally()) { endBattle(false); return; }
    }
    renderPanel(); syncAll();
    retryPending();
    maybeStart();
  }

  function onMessage(from, d) {
    var p = byDevice(from);
    if (!p && d && d.t === "hello") { onJoin(from); return; }
    if (!p || !d) return;
    switch (d.t) {
      case "hello": sync(p); break;
      case "vote":
        if (typeof d.track === "number" && d.track >= 0 && d.track < LK.TRACKS.length) { p.vote = d.track; computeNext(); renderPanel(); syncLobby(); }
        break;
      case "set":
        if (p !== hostOf()) break;
        if (typeof d.len === "number" && d.len >= 0 && d.len < LK.LENGTHS.length) S.lenIdx = d.len;
        if (typeof d.cpu === "number" && d.cpu >= 0 && d.cpu <= 2) S.cpuMode = d.cpu;
        if ((d.mode === 0 || d.mode === 1) && (V3.on || d.mode === 1)) S.mode = d.mode;
        if (typeof d.wx === "number" && d.wx >= 0 && d.wx <= 4) S.wx = d.wx | 0;
        renderPanel(); syncLobby(); maybeStart(); break;
      case "ready":
        if (S.phase === "lobby" || S.phase === "results") { p.ready = true; renderPanel(); syncLobby(); maybeStart(); }
        break;
      case "in":
        p.inp.l = d.l ? 1 : 0; p.inp.r = d.r ? 1 : 0; p.inp.b = d.b ? 1 : 0;
        p.inp.s = typeof d.s === "number" && isFinite(d.s) ? clamp(d.s, -1, 1) : (p.inp.r - p.inp.l); p.inp.h = d.h ? 1 : 0; break;
      case "use": p.useQ = true; break;
      case "cam": p.view = (p.view + 1) % 3; break;
    }
  }

  function computeNext() {
    var counts = LK.TRACKS.map(function () { return 0; });
    humans().forEach(function (p) { if (p.vote >= 0) counts[p.vote]++; });
    var best = -1, bi = S.nextTrack;
    counts.forEach(function (c, i) { if (c > best || (c === best && i === S.nextTrack)) { best = c; bi = i; } });
    if (best > 0) S.nextTrack = bi;
    return counts;
  }
  function minHumans() { return S.cpuMode > 0 || rally() ? 1 : 2; }
  function maybeStart() {
    if (S.phase !== "lobby" && S.phase !== "results") return;
    var hs = humans();
    if (hs.length < minHumans()) return;
    if (V3.state === "loading") { setTimeout(maybeStart, 400); return; }
    if (hs.every(function (p) { return p.ready; })) startBattle();
  }

  // ------------------------------------------------------------------ controller sync
  function lobbyMsg(p) {
    var counts = computeNext(), host = hostOf();
    var msg = {
      t: "view", view: "lobby", name: p.name, color: p.color, dark: p.dark, slot: p.slot, ready: p.ready,
      vote: p.vote, counts: counts, next: S.nextTrack, host: host === p, hostName: host ? host.name : "",
      len: S.lenIdx, cpu: S.cpuMode, bw: p.battleWins, need: minHumans(), players: humans().length,
      mode: S.mode, wx: S.wx, can3d: V3.on || V3.state === "loading"
    };
    if (S.phase === "results" && S.results) {
      msg.results = S.results.rows.map(function (r) { return { n: r.name, c: r.color, w: S.results.rally ? r.txt : r.wins, me: r.p === p, cpu: r.cpu }; });
      var mine = S.results.rows.filter(function (r) { return r.p === p; })[0];
      var someone = S.results.rows.length && (S.results.rally || S.results.rows[0].wins > 0);
      msg.title = !someone || !mine ? (S.results.rally ? "Race over" : "Battle over") : mine.place === 1 ? (S.results.rally ? "You won the rally!" : "You won the battle!") : "You finished #" + mine.place;
      msg.won = !!(someone && mine && mine.place === 1);
      msg.track = S.trackIdx;
    }
    return msg;
  }
  function raceMsg(p) {
    return {
      t: "view", view: "race", name: p.name, color: p.color, dark: p.dark, slot: p.slot, item: p.item,
      out: !!(p.car && !p.car.alive) || false, waiting: !!p.waiting, wins: p.wins, heat: S.heat, track: S.trackIdx,
      heatend: S.phase === "heatend", wonHeat: S.phase === "heatend" && S.lastWinner === p,
      winnerName: S.phase === "heatend" && S.lastWinner ? S.lastWinner.name : "",
      mode: S.mode, laps: S.laps, lap: p.car && rally() ? clamp(p.car.lap + 1, 1, S.laps) : 0, pos: p.car ? p.car.pos || 0 : 0, of: cars.length,
      fin: p.car && p.car.fin ? fmtMs(p.car.fin) : ""
    };
  }
  function sync(p) {
    if (!p || p.cpu) return;
    if (S.phase === "lobby" || S.phase === "results") send(p, lobbyMsg(p));
    else send(p, raceMsg(p));
  }
  function syncAll() { humans().forEach(sync); }
  function syncLobby() { if (S.phase === "lobby" || S.phase === "results") syncAll(); }
  function ev(p, e, extra) { var m = { t: "ev", e: e }; if (extra) for (var k in extra) m[k] = extra[k]; send(p, m); }

  // ------------------------------------------------------------------ battle flow
  function startBattle() {
    // remove previous CPUs, add fresh ones
    players.filter(function (p) { return p.cpu; }).forEach(removePlayer);
    var target = S.cpuMode === 1 ? 4 : S.cpuMode === 2 ? 8 : 0, k = 0;
    var names = LK.CPU_NAMES.slice().sort(function () { return Math.random() - 0.5; });
    while (players.length < target && freeSlot() >= 0) {
      var cp = makePlayer({ cpu: true, slot: freeSlot(), name: names[k++ % names.length] });
      cp.ai = { lane: rnd(-3, 3), laneT: 0, itemT: 0, skill: rnd(0.92, 0.985), err: 0 };
      players.push(cp);
    }
    S.trackIdx = S.nextTrack;
    buildTrack(S.trackIdx);
    if (!V3.on) { S.mode = 1; prefetchTrack(T); }
    S.cond = V3.on ? (S.wx ? S.wx - 1 : [0, 0, 1, 2, 3, 3][Math.floor(Math.random() * 6)]) : 0;
    if (V3.on) { set3dTrack(); LK3D.clearSkids(); }
    players.forEach(function (p) { p.wins = 0; p.surv = 0; p.ready = false; p.item = null; p.waiting = false; p.vote = -1; if (p.ai) p.ai.itemT = 0; });
    S.timeLeft = LK.LENGTHS[S.lenIdx] * 60;
    S.laps = LAPS[S.lenIdx]; S.raceT = 0; S.endT = 0; S.firstFin = 0;
    if (rally()) { startRally(); return; }
    leaveRallyHud();
    S.heat = 0; S.finalHeat = false; S.results = null; S.lastWinner = null;
    oils = []; rockets = []; parts = []; skids = [];
    gridAt(0, true);
    setPhase("countdown", CFG.countdown);
    hidePanel();
    $("hud").classList.remove("hidden");
    buildMinimap();
    banner(T.name, T.streets, 2.6);
    sfx("start");
    syncAll();
  }

  function gridAt(prog, first) {
    S.heat++; S.heatTime = 0;
    oils = []; rockets = [];
    T.boxes.forEach(function (b) { b.alive = true; });
    T.peds.forEach(function (pd) { pd.lat = (pd.dir > 0 ? -1 : 1) * (T.w[pd.i] + 1.6); pd.wait = 1 + Math.random() * 3; pd.dodge = 0; });
    var list = players.slice();
    players.forEach(function (p) { p.waiting = false; });
    // catch-up grid: fewest heat wins on pole, the last heat winner starts at the back
    list.sort(function (a, b) {
      if (a === S.lastWinner) return 1; if (b === S.lastWinner) return -1;
      return (a.wins - b.wins) || (a.slot - b.slot);
    });
    if (first) list.sort(function () { return Math.random() - 0.5; });
    cars = list;
    if (!rally()) prog = straightAt(prog);
    var gw = T.w[trackPoint(prog).i];
    var perRow = list.length > 4 && gw >= 3.6 ? 3 : 2;
    list.forEach(function (p, k) {
      var row = Math.floor(k / perRow), col = k % perRow;
      var rowD = rally() ? 7.5 : 5, tp = trackPoint(prog - 6 - row * rowD);
      var w = T.w[tp.i];
      var lat = perRow === 3 ? (col - 1) * w * 0.6 : (col ? 0.42 : -0.42) * w;
      if (row % 2) lat += perRow === 3 ? 0.6 : 0;
      p.car = {
        x: tp.x + T.nx[tp.i] * lat, y: tp.y + T.ny[tp.i] * lat, h: tp.a, vx: 0, vy: 0,
        idx: tp.i, lap: Math.floor((prog - 6 - row * rowD) / T.L), prog: 0, lat: lat,
        boostT: 0, boostMul: 1, shieldT: 0, spinT: 0, offT: 0, alive: true, dangerT: 0, steer: 0, hitT: 0
      };
      updateProgress(p.car, true);
      var want = prog - 6 - row * rowD, dl = Math.round((want - p.car.prog) / T.L);
      if (dl) { p.car.lap += dl; p.car.prog += dl * T.L; }
      p.useQ = false; p.item = null;
      if (p.ai) { p.ai.lane = lat / Math.max(1, w - 1.1); p.ai.laneT = rnd(2.5, 4); }
    });
    var cp = trackPoint(prog);
    cam.x = cp.x; cam.y = cp.y; cam.viewH = viewTarget(); cam.zoom = CFG.viewH / cam.viewH;
    cam.dir = null; players.forEach(function (p) { p.cm = null; });
  }

  function setPhase(ph, t) { S.phase = ph; S.phaseT = t || 0; }
  // move a grid anchor forward until the grid (30 m behind it) sits on a fairly straight piece of road
  function straightAt(prog) {
    for (var k = 0; k < 40; k++) {
      var pr = prog + k * 6, ok = true;
      for (var d = -30; d <= 12 && ok; d += 2) { var tp = trackPoint(pr + d); if (Math.abs(T.curv[tp.i]) > 0.3) ok = false; }
      if (ok) return pr;
    }
    return prog;
  }

  function eliminate(p, why) {
    var c = p.car; if (!c || !c.alive) return;
    c.alive = false; c.outAt = performance.now();
    if (TEST) { var Ld = leaderOf(); (DBG.elims = DBG.elims || []).push({ n: p.name, why: why, heat: S.heat, ht: +S.heatTime.toFixed(2), dx: Math.round(c.x - cam.x), dy: Math.round(c.y - cam.y), behind: Ld ? Math.round(Ld.car.prog - c.prog) : null, zoom: +cam.zoom.toFixed(2), spd: Math.round(Math.hypot(c.vx, c.vy)) }); }
    var alive = cars.filter(function (q) { return q.car && q.car.alive; }).length;
    p.surv += Math.max(0, cars.length - alive - 1);
    var s0 = scale(), hw0 = VW / 2 / s0 * 0.8, hh0 = VH / 2 / s0 * 0.75;
    var ex = clamp(c.x, cam.x - hw0, cam.x + hw0), ey = clamp(c.y, cam.y - hh0, cam.y + hh0);
    if (V3.on) { ex = lerp(c.x, cam.x, 0.12); ey = lerp(c.y, cam.y, 0.12); }
    burst(ex, ey, p.color, 30, 16); burst(ex, ey, "#ffffff", 12, 10); ring(ex, ey, p.color, 7, 0.5);
    popText(ex, ey, p.name + " OUT", p.color); shake(5);
    toast(p.name + (why === "behind" ? " fell too far behind" : " is out!"), p.color);
    sfx("out");
    ev(p, "out");
    sync(p);
  }

  function heatOver(winner) {
    if (winner) {
      winner.wins++;
      S.lastWinner = winner;
      banner(winner.name + " wins heat " + S.heat + "!", "+1 point", CFG.heatPause - 0.3, winner.color);
      sfx("heatwin");
      ev(winner, "heatwin", { wins: winner.wins });
      humans().forEach(function (p) { if (p !== winner) ev(p, "heatlost", { name: winner.name, color: winner.color }); });
    }
    setPhase("heatend", CFG.heatPause);
    syncAll();
  }

  function endBattle(aborted) {
    var rows = players.map(function (p) { return { p: p, name: p.name, color: p.color, wins: p.wins, surv: p.surv, cpu: p.cpu }; });
    rows.sort(function (a, b) { return (b.wins - a.wins) || (b.surv - a.surv); });
    rows.forEach(function (r, i) { r.place = i + 1; });
    if (!aborted && !rally() && rows.length && rows[0].wins > 0) { rows[0].p.battleWins++; }
    if (rally()) rows = rallyRows();
    S.results = { rows: rows, aborted: aborted, track: S.trackIdx, rally: rally(), laps: S.laps, cond: S.cond };
    S.battles++;
    // CPUs leave after the battle
    players.filter(function (p) { return p.cpu; }).forEach(removePlayer);
    players.forEach(function (p) { p.car = null; p.ready = false; p.item = null; p.waiting = false; });
    cars = [];
    setPhase(aborted ? "lobby" : "results", 0);
    $("hud").classList.add("hidden");
    hideBanner();
    if (!aborted) { sfx("champion"); humans().forEach(function (p) { ev(p, rows[0].p === p ? "champion" : "battleover"); }); }
    renderPanel();
    syncAll();
    retryPending();
  }

  // ------------------------------------------------------------------ physics
  function updateProgress(c, full) {
    var n = T.n, bi = c.idx, bd = 1e18, i, k;
    if (full) { var g = nearestGlobal(c.x, c.y, 80); if (g.i >= 0) bi = g.i; c.idx = bi; }
    for (k = -24; k <= 24; k++) {
      i = (c.idx + k + n) % n;
      var p = T.pts[i], d = (p[0] - c.x) * (p[0] - c.x) + (p[1] - c.y) * (p[1] - c.y);
      if (d < bd) { bd = d; bi = i; }
    }
    // lap wrap
    if (c.idx > n * 0.75 && bi < n * 0.25) c.lap++;
    else if (c.idx < n * 0.25 && bi > n * 0.75) c.lap--;
    c.idx = bi;
    var p0 = T.pts[bi];
    var along = (c.x - p0[0]) * T.tx[bi] + (c.y - p0[1]) * T.ty[bi];
    c.lat = (c.x - p0[0]) * T.nx[bi] + (c.y - p0[1]) * T.ny[bi];
    c.prog = c.lap * T.L + T.s[bi] + along;
  }

  function stepCar(p, dt) {
    var c = p.car; if (!c || !c.alive) return;
    var inp = p.inp;
    if (S.phase === "heatend") { inp = { l: 0, r: 0, b: 1 }; p.useQ = false; }
    else if (p.cpu || AUTOPILOT) inp = aiInput(p, dt);
    var steer = (inp.r ? 1 : 0) - (inp.l ? 1 : 0);
    c.steer = lerp(c.steer, steer, 1 - Math.exp(-14 * dt));
    var fx = Math.cos(c.h), fy = Math.sin(c.h), rx = -fy, ry = fx;
    var vf = c.vx * fx + c.vy * fy, vl = c.vx * rx + c.vy * ry;
    var spinning = c.spinT > 0;
    var air = c.air && c.air.t < c.air.dur;
    if (air) {
      // airborne: no steering, keep momentum
      c.air.t += dt; c.z = Math.sin(Math.PI * clamp(c.air.t / c.air.dur, 0, 1)) * c.air.h;
      if (c.air.t >= c.air.dur) { c.z = 0; c.air = null; land(p); }
    } else if (spinning) {
      c.spinT -= dt; c.h += 11 * dt;
      vf *= Math.exp(-2.2 * dt); vl *= Math.exp(-2.2 * dt);
    } else {
      var turnF = clamp(Math.abs(vf) / 5, 0.4, 1);
      c.h += c.steer * CFG.turn * turnF * (inp.b ? 1.18 : 1) * dt;
      var off = Math.abs(c.lat) > T.w[c.idx];
      var vmax = CFG.vmax * (p.ai ? p.ai.skill : 1) * (off ? CFG.offroad : 1);
      if (c.boostT > 0) { vmax *= c.boostMul; c.boostT -= dt; }
      if (inp.b) vf = Math.max(0, vf - CFG.brake * dt);
      else if (vf < vmax) vf = Math.min(vmax, vf + CFG.accel * (c.boostT > 0 ? 2.2 : 1) * (1 - 0.45 * vf / vmax) * dt);
      else vf -= (vf - vmax) * (off ? 3.5 : 1.6) * dt;
      vl *= Math.exp(-CFG.grip * dt);
      // skid marks when braking hard or drifting
      if ((inp.b && vf > 7) || Math.abs(vl) > 3) addSkid(c);
      if (off && vf > 5 && Math.random() < 0.35) puff(c.x - fx * 1.4, c.y - fy * 1.4, "rgba(150,120,80,0.55)", 1);
    }
    fx = Math.cos(c.h); fy = Math.sin(c.h); rx = -fy; ry = fx;
    c.vx = fx * vf + rx * vl; c.vy = fy * vf + ry * vl;
    c.x += c.vx * dt; c.y += c.vy * dt;
    if (c.shieldT > 0) c.shieldT -= dt;
    if (c.hitT > 0) c.hitT -= dt;
    if (c.boostT > 0 && Math.random() < 0.6) {
      var bx = c.x - Math.cos(c.h) * 1.9, by = c.y - Math.sin(c.h) * 1.9;
      parts.push({ x: bx, y: by, vx: -c.vx * 0.15 + rnd(-1, 1), vy: -c.vy * 0.15 + rnd(-1, 1), life: 0.35, max: 0.35, r: rnd(0.25, 0.45), col: c.rescueT > 0 ? "#6fd8ff" : "#ffb347", grow: -0.4 });
    }
    if (TEST && S.phase === "race") {
      var spd = Math.hypot(c.vx, c.vy);
      c.stuck = spd < 5 && !spinning ? (c.stuck || 0) + dt : 0;
      if (c.stuck > (DBG.maxStuck || 0)) { DBG.maxStuck = c.stuck; DBG.stuckAt = [Math.round(c.x), Math.round(c.y), T.ti, p.name]; }
      DBG.offFrac = (DBG.offFrac || 0) + (Math.abs(c.lat) > T.w[c.idx] ? dt : 0); DBG.drive = (DBG.drive || 0) + dt;
    }
    updateProgress(c);
    // fence
    var wall = wallAt(c.idx);
    if (Math.abs(c.lat) > wall) {
      var i = c.idx, sgn = c.lat > 0 ? 1 : -1, over = Math.abs(c.lat) - wall;
      c.x -= T.nx[i] * sgn * over; c.y -= T.ny[i] * sgn * over;
      var vn = c.vx * T.nx[i] + c.vy * T.ny[i];
      if (vn * sgn > 0) {
        c.vx -= T.nx[i] * vn * 1.35; c.vy -= T.ny[i] * vn * 1.35; c.vx *= 0.93; c.vy *= 0.93;
        if (Math.abs(vn) > 3) sparks(c.x + T.nx[i] * sgn * 1.2, c.y + T.ny[i] * sgn * 1.2, Math.abs(vn));
        if (Math.abs(vn) > 6) { sfx("bump"); puff(c.x, c.y, "rgba(255,255,255,0.7)", 3); }
      }
      c.lat = sgn * wall;
    }
    // jump ramps
    if (!c.air) T.ramps.forEach(function (rp) {
      var dx = c.x - rp.x, dy = c.y - rp.y, al = dx * T.tx[rp.i] + dy * T.ty[rp.i], la = dx * T.nx[rp.i] + dy * T.ny[rp.i];
      var sp = Math.hypot(c.vx, c.vy);
      if (al > -0.6 && al < 1.4 && Math.abs(la) < rp.hw && sp > 6) {
        var dur = clamp(0.3 + sp * 0.03, 0.5, 1.05);
        c.air = { t: 0, dur: dur, h: dur * 1.6 }; c.z = 0;
        sfx("jump"); ev(p, "jump");
        if (dur > 0.8) popText(c.x, c.y, "BIG AIR!", "#ffd23f");
      }
    });
    // pedestrians: you must not touch them — they jump aside and you spin
    if (!c.air) T.peds.forEach(function (pd) {
      if (pd.dodge > 0) return;
      var px = T.pts[pd.i][0] + T.nx[pd.i] * pd.lat, py = T.pts[pd.i][1] + T.ny[pd.i] * pd.lat;
      if (Math.abs(px - c.x) < 2 && Math.abs(py - c.y) < 2 && Math.hypot(px - c.x, py - c.y) < 1.75) {
        pd.dodge = 0.6; pd.dodgeDir = pd.lat > 0 ? 1 : -1; pd.alert = 1.2;
        if (c.shieldT <= 0) { popText(c.x, c.y, "WATCH OUT!", "#ff5252"); }
        hitCar(p, "ped");
      }
    });
    // boost pads
    T.pads.forEach(function (pd) {
      var dx = c.x - (pd.x + T.nx[pd.i] * pd.lat), dy = c.y - (pd.y + T.ny[pd.i] * pd.lat);
      if (Math.abs(dx * T.tx[pd.i] + dy * T.ty[pd.i]) < 2.8 && Math.abs(dx * T.nx[pd.i] + dy * T.ny[pd.i]) < 2) {
        if (c.boostT < CFG.pad.t * 0.6) { c.boostT = CFG.pad.t; c.boostMul = Math.max(CFG.pad.mul, c.boostT > 1.2 ? c.boostMul : 1); c.boostMul = CFG.pad.mul; sfx("pad"); if (TEST) DBG.pads = (DBG.pads || 0) + 1; }
      }
    });
    // ? boxes
    if (!p.item && !c.air) T.boxes.forEach(function (b) {
      if (b.alive && Math.abs(b.x - c.x) < 1.9 && Math.abs(b.y - c.y) < 1.9) {
        b.alive = false; b.t = CFG.boxRespawn;
        giveItem(p);
        burst(b.x, b.y, "#ffffff", 10, 7); burst(b.x, b.y, "#ffe14d", 8, 5);
        ring(b.x, b.y, "#ffffff", 3.5, 0.35);
        popText(b.x, b.y, LK.ITEMS[p.item].name + "!", LK.ITEMS[p.item].color);
      }
    });
    // oil
    for (var k = 0; k < oils.length; k++) {
      var o = oils[k];
      if ((o.owner === p && o.age < 1) || c.air) continue;
      if (Math.hypot(o.x - c.x, o.y - c.y) < o.r + 0.6) {
        oils.splice(k, 1); k--;
        hitCar(p, "oil");
      }
    }
    // item use
    if (p.useQ) { p.useQ = false; useItem(p); }
  }

  function hitCar(p, what) {
    var c = p.car;
    if (!c || !c.alive || c.hitT > 0) return;
    if (TEST) { DBG.hits = DBG.hits || {}; DBG.hits[what] = (DBG.hits[what] || 0) + 1; }
    if (c.shieldT > 0) { c.shieldT = 0; burst(c.x, c.y, "#2ec4ff", 14, 9); sfx("shieldpop"); ev(p, "shieldsaved"); return; }
    c.spinT = CFG.spinT; c.hitT = CFG.spinT + 0.6;
    c.vx *= 0.35; c.vy *= 0.35;
    burst(c.x, c.y, what === "oil" ? "#7a5cff" : what === "ped" ? "#ffffff" : "#ff9f1c", 18, 12);
    if (what === "rocket") { ring(c.x, c.y, "#ffcf4a", 6, 0.45); burst(c.x, c.y, "#ff3d00", 14, 16); shake(9); popText(c.x, c.y, "BOOM!", "#ff7043"); }
    else if (what === "oil") { popText(c.x, c.y, "SLIP!", "#b39dff"); shake(3); }
    else shake(4);
    sfx(what === "oil" ? "slip" : what === "ped" ? "bump" : "boom");
    ev(p, "hit", { what: what });
  }

  function collideCars() {
    for (var a = 0; a < cars.length; a++) {
      var A = cars[a].car; if (!A || !A.alive || A.air) continue;
      for (var b = a + 1; b < cars.length; b++) {
        var B = cars[b].car; if (!B || !B.alive || B.air) continue;
        var dx = B.x - A.x, dy = B.y - A.y, d2 = dx * dx + dy * dy, R = CFG.carR * 2;
        if (d2 >= R * R || d2 < 1e-6) continue;
        var d = Math.sqrt(d2), nx = dx / d, ny = dy / d, over = R - d;
        var mA = A.shieldT > 0 ? 3 : 1, mB = B.shieldT > 0 ? 3 : 1, tot = mA + mB;
        A.x -= nx * over * mB / tot; A.y -= ny * over * mB / tot;
        B.x += nx * over * mA / tot; B.y += ny * over * mA / tot;
        var rv = (B.vx - A.vx) * nx + (B.vy - A.vy) * ny;
        if (rv < 0) {
          var j = -(1 + 0.3) * rv / (1 / mA + 1 / mB);
          A.vx -= j * nx / mA; A.vy -= j * ny / mA; B.vx += j * nx / mB; B.vy += j * ny / mB;
          if (-rv > 5) { sfx("bump"); puff((A.x + B.x) / 2, (A.y + B.y) / 2, "rgba(255,240,200,0.8)", 3); }
          if (A.shieldT > 0 && B.shieldT <= 0 && -rv > 4) hitCar(cars[b], "shield");
          if (B.shieldT > 0 && A.shieldT <= 0 && -rv > 4) hitCar(cars[a], "shield");
        }
      }
    }
  }

  // ------------------------------------------------------------------ items
  function rankOf(p) {
    var alive = cars.filter(function (q) { return q.car && q.car.alive; }).sort(function (a, b) { return b.car.prog - a.car.prog; });
    var i = alive.indexOf(p);
    return { r: i, n: alive.length, list: alive };
  }
  function giveItem(p) {
    var rk = rankOf(p), f = rk.n > 1 ? rk.r / (rk.n - 1) : 0.5;
    var w = {
      turbo: lerp(34, 26, f), oil: lerp(32, 2, f), shield: lerp(26, 6, f), rocket: lerp(8, 34, f), mega: lerp(0, 32, f)
    };
    var tot = 0, k; for (k in w) tot += w[k];
    var r = Math.random() * tot;
    for (k in w) { r -= w[k]; if (r <= 0) break; }
    p.item = k;
    sfx("pickup");
    ev(p, "item", { item: k });
    sync(p);
    if (p.ai) p.ai.itemT = rnd(0.6, 2.6);
  }
  function useItem(p) {
    var c = p.car; if (!c || !c.alive || !p.item || c.spinT > 0) return;
    var it = p.item; p.item = null;
    var fx = Math.cos(c.h), fy = Math.sin(c.h);
    if (it === "turbo" || it === "mega") {
      var cfg = CFG[it]; c.boostT = cfg.t; c.boostMul = cfg.mul;
      var vf = c.vx * fx + c.vy * fy; c.vx += fx * 6; c.vy += fy * 6; void vf;
      sfx(it === "mega" ? "mega" : "turbo");
    } else if (it === "oil") {
      oils.push({ x: c.x - fx * 3, y: c.y - fy * 3, age: 0, owner: p, r: 1.7 });
      sfx("oil");
    } else if (it === "shield") {
      c.shieldT = CFG.shieldT; sfx("shield");
    } else if (it === "rocket") {
      var rk = rankOf(p), target = null;
      if (rk.r > 0) { var ahead = rk.list[rk.r - 1]; if (ahead.car.prog - c.prog < 120) target = ahead; }
      var sp = Math.max(CFG.rocketSpeed, Math.hypot(c.vx, c.vy) + 20);
      rockets.push({ x: c.x + fx * 2, y: c.y + fy * 2, h: c.h, v: sp, owner: p, target: target, life: 3.6 });
      sfx("rocket");
    }
    if (TEST) { DBG.used = DBG.used || {}; DBG.used[it] = (DBG.used[it] || 0) + 1; }
    ev(p, "used", { item: it });
    sync(p);
  }
  function stepRockets(dt) {
    for (var i = 0; i < rockets.length; i++) {
      var r = rockets[i];
      r.life -= dt;
      var tgt = r.target && r.target.car && r.target.car.alive ? r.target.car : null;
      if (tgt) {
        var want = Math.atan2(tgt.y - r.y, tgt.x - r.x), da = angNorm(want - r.h);
        r.h += clamp(da, -6 * dt, 6 * dt);
      } else {
        // follow the road when there is no target
        var g = nearestGlobal(r.x, r.y, 40);
        if (g.i >= 0) { var j = (g.i + 5) % T.n; var w2 = Math.atan2(T.pts[j][1] - r.y, T.pts[j][0] - r.x); r.h += clamp(angNorm(w2 - r.h), -4 * dt, 4 * dt); }
      }
      r.x += Math.cos(r.h) * r.v * dt; r.y += Math.sin(r.h) * r.v * dt;
      if (Math.random() < 0.8) puff(r.x - Math.cos(r.h) * 1.5, r.y - Math.sin(r.h) * 1.5, "rgba(220,220,220,0.55)", 1);
      var hit = false;
      for (var k = 0; k < cars.length && !hit; k++) {
        var q = cars[k]; if (q === r.owner && r.life > 3.2) continue;
        if (!q.car || !q.car.alive) continue;
        if (Math.hypot(q.car.x - r.x, q.car.y - r.y) < 1.8) { hitCar(q, "rocket"); hit = true; }
      }
      if (hit || r.life <= 0) { if (!hit) burst(r.x, r.y, "#ffb347", 8, 6); rockets.splice(i, 1); i--; }
    }
    stepPeds(dt);
    oils.forEach(function (o) { o.age += dt; });
    oils = oils.filter(function (o) { return o.age < CFG.oilLife; });
    T.boxes.forEach(function (b) { if (!b.alive) { b.t -= dt; if (b.t <= 0) b.alive = true; } });
  }

  // ------------------------------------------------------------------ CPU / autopilot
  function aiInput(p, dt) {
    var c = p.car, ai = p.ai || (p.ai = { lane: rnd(-3, 3), laneT: 0, itemT: 0, skill: 1, err: 0 });
    ai.laneT -= dt;
    if (ai.laneT <= 0) { ai.lane = rnd(-0.7, 0.7); ai.laneT = rnd(1.5, 4); }
    var sp = Math.hypot(c.vx, c.vy);
    var look = 6 + sp * 0.45, ti = (c.idx + Math.round(look / 2)) % T.n;
    var lane = clamp(ai.lane, -0.8, 0.8) * Math.max(0.5, T.w[ti] - 1.1);
    // dodge oil ahead
    oils.forEach(function (o) { var dx = o.x - c.x, dy = o.y - c.y; if (dx * dx + dy * dy < 225) lane = ((o.x - T.pts[ti][0]) * T.nx[ti] + (o.y - T.pts[ti][1]) * T.ny[ti] > 0 ? -0.6 : 0.6) * T.w[ti]; });
    T.peds.forEach(function (pd) {
      if (Math.abs(pd.lat) > T.w[pd.i] + 0.5) return;
      var ds = T.s[pd.i] - T.s[c.idx]; if (ds < 0) ds += T.L;
      if (ds < 4 || ds > 26) return;
      if (Math.abs(pd.lat - lane) < 2.2) lane = pd.lat > 0 ? pd.lat - 2.6 : pd.lat + 2.6;
      lane = clamp(lane, -T.w[ti] + 0.8, T.w[ti] - 0.8);
    });
    var tx = T.pts[ti][0] + T.nx[ti] * lane, ty = T.pts[ti][1] + T.ny[ti] * lane;
    var want = Math.atan2(ty - c.y, tx - c.x), da = angNorm(want - c.h);
    var out = { l: 0, r: 0, b: 0 };
    if (da > 0.05) out.r = 1; else if (da < -0.05) out.l = 1;
    var ahead = Math.abs(T.curv[(c.idx + Math.round((4 + sp * 0.5) / 2)) % T.n]);
    if (sp > 12 && ahead > 1.0) out.b = 1;
    if (Math.abs(da) > 1.1 && sp > 7) out.b = 1;
    if (p.item) {
      ai.itemT -= dt;
      if (ai.itemT <= 0) {
        if (p.item === "rocket") { var rk = rankOf(p); if (rk.r > 0) p.useQ = true; else ai.itemT = 0.5; if (rk.r === 0) { p.item = "rocket"; } }
        else p.useQ = true;
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ camera, elimination
  var canvas = $("game"), g = canvas.getContext("2d"), DPR = 1, VW = 0, VH = 0;
  // --- 3D view: on when WebGL works and the car model has loaded
  var V3 = { on: false, state: "off", dpr: 1, slow: 0, fast: 0, ft: 16, last: 0 };
  function use3d() { return V3.on; }
  function rally() { return S.mode === 0 && V3.on; }
  function init3d() {
    if (QS.view === "2d" || !window.LK3D || !window.LAAGRI_3D) { V3.state = "fail"; return; }
    V3.state = "loading";
    try {
      LK3D.init($("gl"), MAP).then(function () { V3.on = true; V3.state = "on"; $("gl").classList.remove("hidden"); resize(); renderPanel(); syncLobby(); }, function () { fail3d(); });
      $("gl").addEventListener("webglcontextlost", function (e) { e.preventDefault(); fail3d(); });
    } catch (e) { fail3d(); }
  }
  function fail3d() { V3.on = false; V3.state = "fail"; $("gl").classList.add("hidden"); if (S.mode === 0) { S.mode = 1; if (S.phase === "countdown" || S.phase === "race") endBattle(true); } renderPanel(); syncLobby(); }
  // sharper picture on fast computers, softer on slow ones: keeps the frame rate up
  function autoQuality(dt) {
    if (TEST && !QS.aq || document.hidden || dt > 0.25) return;
    V3.ft += (dt * 1000 - V3.ft) * 0.05; var max = Math.min(window.devicePixelRatio || 1, 1.5);
    if (V3.ft > 25) { V3.slow += dt; V3.fast = 0; } else if (V3.ft < 18) { V3.fast += dt; V3.slow = 0; } else { V3.slow = V3.fast = 0; }
    var key = S.phase + RV.length; if (key !== V3.key) { V3.key = key; V3.slow = V3.fast = 0; V3.probe = null; V3.lock = false; }
    // a lower resolution only stays if it really made the game faster (otherwise the processor is the limit, not the graphics)
    if (V3.probe) { V3.probe.t += dt; if (V3.probe.t > 2) { if (V3.ft > V3.probe.ft * 0.92) { V3.dpr = V3.probe.dpr; V3.lock = true; LK3D.resize(VW, VH, V3.dpr); } V3.probe = null; V3.slow = 0; } return; }
    if (!V3.lock && V3.slow > 1.5 && V3.dpr > 0.6) { V3.probe = { t: 0, ft: V3.ft, dpr: V3.dpr }; V3.dpr = Math.max(0.6, V3.dpr * 0.8); LK3D.resize(VW, VH, V3.dpr); }
    else if (V3.fast > 8 && V3.dpr < max) { V3.dpr = Math.min(max, V3.dpr * 1.15); V3.fast = 0; LK3D.resize(VW, VH, V3.dpr); }
  }
  function HGT(x, y) { return V3.on ? LK3D.height(x, y) : 0; }
  // camera maths shared by the elimination rule and the name tags. cam = {x,y,z,tx,ty,tz,fov}, z is up
  function projector(c, w, h, ox, oy) {
    var fx = c.tx - c.x, fy = c.ty - c.y, fz = c.tz - c.z, l = Math.hypot(fx, fy, fz); fx /= l; fy /= l; fz /= l;
    var rl = Math.hypot(fx, fy), rx = -fy / rl, ry = fx / rl, ux = -fz * fx / rl, uy = -fz * fy / rl, uz = rl;
    var f = 1 / Math.tan(c.fov * Math.PI / 360), as = w / h;
    return function (x, y, z) {
      var dx = x - c.x, dy = y - c.y, dz = z - c.z, d = dx * fx + dy * fy + dz * fz, r = dx * rx + dy * ry, u = dx * ux + dy * uy + dz * uz;
      var nx = r * f / as / Math.max(0.01, d), ny = u * f / Math.max(0.01, d);
      return { d: d, nx: nx, ny: ny, x: ox + (nx * 0.5 + 0.5) * w, y: oy + (0.5 - ny * 0.5) * h, s: f * h / 2 / Math.max(0.5, d), on: d > 0.5 && Math.abs(nx) <= 1 && Math.abs(ny) <= 1 };
    };
  }
  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 1.5);
    VW = window.innerWidth; VH = window.innerHeight;
    canvas.width = Math.round(VW * DPR); canvas.height = Math.round(VH * DPR);
    if (V3.on) { V3.dpr = V3.dpr0 ? Math.min(DPR, V3.dpr) : DPR; V3.dpr0 = 1; LK3D.resize(VW, VH, V3.dpr); }
  }
  window.addEventListener("resize", resize); resize();
  function scale() { return VH / cam.viewH; }  // px per metre
  function toScreen(x, y, up) { if (V3.on && cam.proj) return cam.proj(x, y, HGT(x, y) + (up || 0)); var s = scale(); return { x: (x - cam.x) * s + VW / 2, y: (y - cam.y) * s + VH / 2 }; }

  function leaderOf() {
    var best = null;
    cars.forEach(function (p) { if (p.car && p.car.alive && (!best || p.car.prog > best.car.prog)) best = p; });
    return best;
  }
  function packCentre() {
    var a = cars.filter(function (p) { return p.car && p.car.alive; });
    if (!a.length) return null;
    var lo = a.reduce(function (m, p) { return p.car.prog < m.car.prog ? p : m; }, a[0]);
    var hi = a.reduce(function (m, p) { return p.car.prog > m.car.prog ? p : m; }, a[0]);
    var mid = trackPoint((lo.car.prog + hi.car.prog) / 2 + 8);
    return { car: { x: mid.x, y: mid.y, vx: 0, vy: 0, idx: mid.i, prog: (lo.car.prog + hi.car.prog) / 2 } };
  }
  // How much road to show: a bit more for more drivers, enough to fit the pack, never more than the
  // (slowly shrinking) heat limit. Changes are eased so the zoom never jumps.
  function viewTarget() {
    var a = cars.filter(function (p) { return p.car && p.car.alive; });
    if (!a.length) return CFG.viewH;
    var hi = -1e9, lo = 1e9;
    a.forEach(function (p) { hi = Math.max(hi, p.car.prog); lo = Math.min(lo, p.car.prog); });
    var base = 60 + 4.5 * Math.min(8, a.length);
    var fit = (hi - lo) * 0.95 + 34;
    var maxV = CFG.viewWide; if (V3.on) { base = 44 + 2.6 * Math.min(8, a.length); fit = (hi - lo) * 1.75 + 24; }
    if (S.phase === "race" && cars.length > 1) maxV = lerp(CFG.viewWide, CFG.viewTight, clamp((S.heatTime - CFG.squeezeFrom) / CFG.squeezeOver, 0, 1));
    cam.limit = clamp((fit - maxV) / 25, 0, 1);       // >0 when the limit is what keeps the pack from fitting
    return clamp(Math.max(base, fit), CFG.viewMin, maxV);
  }
  function updateCamera(dt, snap) {
    if (S.peek) { cam.x = S.peek[0]; cam.y = S.peek[1]; cam.viewH = CFG.viewH / (S.peek[2] || 1); cam.zoom = S.peek[2] || 1; return; }
    var L = leaderOf(); if (!L) return;
    if (S.phase === "countdown") { L = packCentre() || L; }
    var vt = viewTarget();
    cam.viewH += (vt - cam.viewH) * (snap ? 1 : 1 - Math.exp(-(vt > cam.viewH ? 1.4 : 0.7) * dt));
    cam.zoom = CFG.viewH / cam.viewH;
    // leader sits ahead of the centre by ~12 % of the view; feed forward the smoothing lag so the leader still sees ahead
    var K = 4, i = L.car.idx, sp = Math.hypot(L.car.vx, L.car.vy);
    var lead = (snap ? 0 : sp / K) - cam.viewH * 0.12;
    var tx = L.car.x + T.tx[i] * lead, ty = L.car.y + T.ty[i] * lead;
    var k = snap ? 1 : 1 - Math.exp(-K * dt);
    cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k;
    if (V3.on) battleCam(L, dt, snap);
  }
  // 3D battle camera: above and behind the leader, looking along the road
  function battleCam(L, dt, snap) {
    var back = trackPoint(L.car.prog - clamp(cam.viewH * 0.45, 18, 60)), lx = L.car.x + T.tx[L.car.idx] * 14, ly = L.car.y + T.ty[L.car.idx] * 14;
    var want = Math.atan2(ly - back.y, lx - back.x);
    if (cam.dir == null || snap) cam.dir = want; else cam.dir += angNorm(want - cam.dir) * (1 - Math.exp(-1.7 * dt));
    var dx = Math.cos(cam.dir), dy = Math.sin(cam.dir), D = cam.viewH * 1.16, p = 0.90, fx = cam.x - dx * D * 0.02, fy = cam.y - dy * D * 0.02, h = HGT(fx, fy);
    cam.hz = cam.hz == null || snap ? h : cam.hz + (h - cam.hz) * (1 - Math.exp(-2 * dt));
    cam.c3 = { x: fx - dx * D * Math.cos(p), y: fy - dy * D * Math.cos(p), z: cam.hz + D * Math.sin(p), tx: fx, ty: fy, tz: cam.hz, fov: 44 };
    cam.proj = projector(cam.c3, VW, VH, 0, 0);
  }
  function checkElims(dt) {
    var L = leaderOf(); if (!L) return;
    var s = scale(), halfW = VW / 2 / s, halfH = VH / 2 / s;
    cars.forEach(function (p) {
      var c = p.car; if (!c || !c.alive) return;
      var dx = Math.abs(c.x - cam.x), dy = Math.abs(c.y - cam.y);
      var off = dx > halfW + 0.5 || dy > halfH + 0.5;
      var near = dx > halfW * 0.84 || dy > halfH * 0.8;
      if (V3.on && cam.proj) { var q3 = cam.proj(c.x, c.y, HGT(c.x, c.y) + 0.6); off = q3.d < 1 || Math.abs(q3.nx) > 1.01 || Math.abs(q3.ny) > 1.01; near = q3.d < 1 || Math.abs(q3.nx) > 0.86 || q3.ny < -0.74; }
      c.offT = off ? c.offT + dt : 0;
      if (near && !off) { c.dangerT += dt; if (c.dangerT > 0.25 && !c.warned) { c.warned = true; ev(p, "danger"); } } else { c.dangerT = 0; c.warned = false; }
      // catch-up boost: a kart about to drop off the back edge gets a short automatic burst
      c.rescueCD = Math.max(0, (c.rescueCD || 0) - dt);
      if ((near || off) && S.heatTime > 2.5 && c.rescueCD <= 0 && c.spinT <= 0 && L.car.prog - c.prog > 6) {
        c.rescueCD = CFG.rescue.cd; c.rescueT = CFG.rescue.t;
        c.boostT = Math.max(c.boostT, CFG.rescue.t); c.boostMul = Math.max(c.boostMul || 1, CFG.rescue.mul);
        sfx("pad"); ev(p, "rescue");
        if (TEST) DBG.rescues = (DBG.rescues || 0) + 1;
      }
      if (c.rescueT > 0) c.rescueT -= dt;
      if (S.heatTime < 2.5) c.offT = 0;   // grace period right after GO
      if (c.offT > 0.15) eliminate(p, "screen");
      else if (L.car.prog - c.prog > CFG.behindMax) eliminate(p, "behind");
    });
  }

  // ------------------------------------------------------------------ fx
  function addSkid(c) {
    if (V3.on) return;
    var fx = Math.cos(c.h), fy = Math.sin(c.h), rx = -fy, ry = fx;
    [-1, 1].forEach(function (s) { skids.push({ x: c.x - fx * 1.0 + rx * s * 0.6, y: c.y - fy * 1.0 + ry * s * 0.6, a: 1 }); });
    if (skids.length > 1600) skids.splice(0, skids.length - 1600);
  }
  function puff(x, y, col, n) {
    for (var i = 0; i < n; i++) parts.push({ x: x, y: y, vx: rnd(-2, 2), vy: rnd(-2, 2), life: rnd(0.4, 0.8), max: 0.8, r: rnd(0.6, 1.4), col: col, grow: 2.2 });
  }
  function burst(x, y, col, n, sp) {
    for (var i = 0; i < n; i++) { var a = Math.random() * 6.283, v = rnd(sp * 0.3, sp); parts.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(0.4, 0.9), max: 0.9, r: rnd(0.4, 1.0), col: col, grow: 0.6 }); }
  }
  var texts = [], rings = [], shakeAmt = 0;
  function popText(x, y, text, color) { texts.push({ x: x, y: y, text: text, color: color, t: 0 }); if (texts.length > 14) texts.shift(); }
  function ring(x, y, color, maxR, dur) { rings.push({ x: x, y: y, color: color, maxR: maxR, dur: dur, t: 0 }); }
  function shake(px) { shakeAmt = Math.max(shakeAmt, px); }
  function sparks(x, y, v) {
    for (var i = 0; i < Math.min(10, 2 + v); i++) { var a = Math.random() * 6.283, sp = rnd(4, 9); parts.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rnd(0.15, 0.35), max: 0.35, r: 0.12, col: Math.random() < 0.5 ? "#fff59d" : "#ffb300", grow: 0 }); }
  }
  function land(p) {
    var c = p.car; puff(c.x, c.y, "rgba(230,220,200,0.8)", 6); sfx("bump"); shake(2);
  }
  function stepPeds(dt) {
    T.peds.forEach(function (pd) {
      pd.ph += dt * 7;
      if (pd.alert > 0) pd.alert -= dt;
      if (pd.dodge > 0) { pd.dodge -= dt; pd.lat += pd.dodgeDir * 6 * dt; return; }
      var edge = T.w[pd.i] + 1.6;
      if (pd.wait > 0) { pd.wait -= dt; return; }
      pd.lat += pd.dir * pd.speed * dt;
      if (pd.lat * pd.dir >= edge) { pd.lat = pd.dir * edge; pd.dir = -pd.dir; pd.wait = 3 + Math.random() * 6; }
    });
  }
  function stepParts(dt) {
    shakeAmt *= Math.exp(-7 * dt); if (shakeAmt < 0.2) shakeAmt = 0;
    texts.forEach(function (t) { t.t += dt; }); texts = texts.filter(function (t) { return t.t < 1.3; });
    rings.forEach(function (r) { r.t += dt; }); rings = rings.filter(function (r) { return r.t < r.dur; });
    for (var i = 0; i < parts.length; i++) { var q = parts[i]; q.life -= dt; q.x += q.vx * dt; q.y += q.vy * dt; if (q.vz) { q.z += q.vz * dt; q.vz *= 0.985; if (q.z < 0.05) q.z = 0.05; } q.vx *= 0.94; q.vy *= 0.94; q.r += q.grow * dt; }
    parts = parts.filter(function (q) { return q.life > 0; });
    if (parts.length > 900) parts.splice(0, parts.length - 900);
  }

  // ------------------------------------------------------------------ aerial photo (Maa- ja Ruumiamet orthophoto tiles)
  // Web-Mercator tiles, zoom 18 (~0,3 m/px). Drawn under the game; if they cannot load the vector map is shown instead.
  var PHOTO = { on: QS.photo !== "0", z: 18, cache: {}, loading: 0, ok: 0, fail: 0, queue: [] };
  var LAT0 = 59.350, LON0 = 24.610, KY = 111320, KX = 111320 * Math.cos(LAT0 * Math.PI / 180);
  var TN = Math.pow(2, PHOTO.z);
  function lon2tx(lon) { return (lon + 180) / 360 * TN; }
  function lat2ty(lat) { var r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * TN; }
  function tx2lon(tx) { return tx / TN * 360 - 180; }
  function ty2lat(ty) { return Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / TN))) * 180 / Math.PI; }
  function tileAt(x, y) { return [Math.floor(lon2tx(LON0 + x / KX)), Math.floor(lat2ty(LAT0 - y / KY))]; }
  function tileRect(tx, ty) {
    return [(tx2lon(tx) - LON0) * KX, -(ty2lat(ty) - LAT0) * KY, (tx2lon(tx + 1) - LON0) * KX, -(ty2lat(ty + 1) - LAT0) * KY];
  }
  function tileUrl(tx, ty) { return "https://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/" + PHOTO.z + "/" + tx + "/" + (TN - 1 - ty) + ".jpg"; }
  function photoTile(tx, ty, request) {
    var k = tx + "/" + ty, t = PHOTO.cache[k];
    if (!t && request) {
      t = PHOTO.cache[k] = { img: null, state: 0, r: tileRect(tx, ty), tx: tx, ty: ty };
      PHOTO.queue.push(t); pumpPhoto();
    }
    return t;
  }
  function pumpPhoto() {
    while (PHOTO.loading < 8 && PHOTO.queue.length) {
      var t = PHOTO.queue.shift(); if (t.state !== 0) continue;
      t.state = 1; PHOTO.loading++;
      (function (t) {
        var im = new Image();
        im.decoding = "async";
        im.onload = function () { t.img = im; t.state = 2; PHOTO.loading--; PHOTO.ok++; pumpPhoto(); };
        im.onerror = function () { t.state = 3; PHOTO.loading--; PHOTO.fail++; pumpPhoto(); };
        im.src = tileUrl(t.tx, t.ty);
      })(t);
    }
  }
  // queue every tile within ~70 m of the track so the whole lap is ready
  function prefetchTrack(tr) {
    if (!PHOTO.on) return;
    var seen = {};
    for (var i = 0; i < tr.n; i += 10) {
      for (var ox = -70; ox <= 70; ox += 35) for (var oy = -70; oy <= 70; oy += 35) {
        var t = tileAt(tr.pts[i][0] + ox, tr.pts[i][1] + oy), k = t[0] + "/" + t[1];
        if (!seen[k]) { seen[k] = 1; photoTile(t[0], t[1], true); }
      }
    }
  }
  function photoUsable() { return PHOTO.on && !(PHOTO.fail > 6 && PHOTO.ok === 0); }

  // ------------------------------------------------------------------ canvas icons (24x24 SVG paths)
  var ICONP = {
    turbo: new Path2D("M13.5 2 5 13.4h5.6L9.2 22 19 9.9h-5.8z"),
    mega: new Path2D("M9.5 2 3 11.5h4.3L6 20l7.5-10H9.3zM17.5 4 12 12h3.6l-1.1 8L21 11h-4z"),
    rocket: new Path2D("M12 1.5c3.2 2.4 4.8 5.8 4.8 10.2v4.6l2.7 2.8v2.4l-4.4-1.6H8.9l-4.4 1.6v-2.4l2.7-2.8v-4.6C7.2 7.3 8.8 3.9 12 1.5z"),
    oil: new Path2D("M12 2.5s-6.5 7.4-6.5 12A6.5 6.5 0 0 0 18.5 14.5C18.5 9.9 12 2.5 12 2.5z"),
    shield: new Path2D("M12 2 20 5v6.4c0 5-3.4 8.9-8 10.6-4.6-1.7-8-5.6-8-10.6V5z")
  };
  function iconAt(k, x, y, size, col) { g.save(); g.translate(x - size / 2, y - size / 2); g.scale(size / 24, size / 24); g.fillStyle = col || "#fff"; g.fill(ICONP[k]); g.restore(); }

  // ------------------------------------------------------------------ rendering
  var COL = {
    grass: "#86c06c", grass2: "#7bb563", verge: "#9fcd7f", asphalt: "#4d535c", asphalt2: "#5a616b", side: "#666d77",
    line: "rgba(255,255,255,0.9)", fence: "#2f5d3a", forest: "#5f9c52", park: "#93cf74", water: "#58b5e8", parking: "#9aa1aa", pitch: "#5fb35a"
  };
  var ROOF = { h: ["#d9826b", "#c96f5c", "#a7b3bf", "#8d98a6", "#e0a271", "#b9866d"], a: ["#c7ccd3", "#b8bec6", "#d5d0c4"], c: ["#9aa6b4", "#b5bec9", "#8f99a6"], o: ["#8b8f96", "#a3958a"] };

  function inView(bb, pad) {
    var s = scale(), hw = VW / 2 / s + (pad || 0), hh = VH / 2 / s + (pad || 0);
    return !(bb[2] < cam.x - hw || bb[0] > cam.x + hw || bb[3] < cam.y - hh || bb[1] > cam.y + hh);
  }

  var dimC = document.createElement("canvas"), dimCtx = dimC.getContext("2d");
  function sizeDim() { if (dimC.width !== canvas.width || dimC.height !== canvas.height) { dimC.width = canvas.width; dimC.height = canvas.height; } }
  // vector fallback map (used when the aerial photo is off or still loading)
  function drawVectorBase(hw, hh) {
    g.fillStyle = COL.grass2;
    for (var gx = Math.floor((cam.x - hw) / 24) * 24; gx < cam.x + hw; gx += 48) g.fillRect(gx, cam.y - hh, 24, hh * 2);
    MAP.areas.forEach(function (a) {
      if (!inView(a.bb, 5)) return;
      g.fillStyle = a.k === "f" ? COL.forest : a.k === "w" ? COL.water : a.k === "k" ? COL.parking : a.k === "p" ? COL.pitch : a.k === "x" ? COL.grass : COL.park;
      g.fill(a.path);
    });
    MAP.lines.forEach(function (l) {
      if (!inView(l.bb, 10)) return;
      if (l.k === "R") { g.strokeStyle = "#8a7a6a"; g.lineWidth = 3.4; g.stroke(l.path); g.strokeStyle = "#c9ccd1"; g.lineWidth = 1.6; g.stroke(l.path); g.strokeStyle = "#6e5f52"; g.lineWidth = 1.1; g.stroke(l.path); }
      else { g.strokeStyle = COL.water; g.lineWidth = l.k === "V" ? 4 : 2; g.lineCap = "round"; g.stroke(l.path); g.lineCap = "butt"; }
    });
    g.lineCap = "round"; g.lineJoin = "round";
    MAP.roads.forEach(function (r) { if (!inView(r.bb, 10)) return; g.strokeStyle = "#d7d9db"; g.lineWidth = r.w + 3; g.stroke(r.path); });
    MAP.roads.forEach(function (r) { if (!inView(r.bb, 10)) return; g.strokeStyle = COL.side; g.lineWidth = r.w; g.stroke(r.path); });
    g.lineCap = "butt"; g.lineJoin = "miter";
  }
  function drawVectorTop(hw, hh) {
    var vis = MAP.buildings.filter(function (b, bi) { return !T.hidden[bi] && inView(b.bb, 8); });
    g.fillStyle = "rgba(20,40,20,0.28)";
    vis.forEach(function (b) { var o = 0.6 + b.lv * 0.6; g.save(); g.translate(o, o * 0.8); g.fill(b.path); g.restore(); });
    vis.forEach(function (b) {
      var pal = ROOF[b.k] || ROOF.h, col = pal[(Math.abs(Math.round(b.c[0] * 7 + b.c[1] * 3))) % pal.length];
      g.fillStyle = col; g.fill(b.path); g.strokeStyle = "rgba(0,0,0,0.25)"; g.lineWidth = 0.2; g.stroke(b.path);
    });
    var x0 = Math.floor((cam.x - hw - 10) / 50), x1 = Math.floor((cam.x + hw + 10) / 50), y0 = Math.floor((cam.y - hh - 10) / 50), y1 = Math.floor((cam.y + hh + 10) / 50);
    var cells = [];
    for (var ix = x0; ix <= x1; ix++) for (var iy = y0; iy <= y1; iy++) { var cell = T.treeGrid[ix + "," + iy]; if (cell) cells.push(cell); }
    var pass = function (col, dx, dy, rf, sel) {
      g.fillStyle = col; g.beginPath();
      for (var ci = 0; ci < cells.length; ci++) for (var ti = 0; ti < cells[ci].length; ti++) {
        var t = cells[ci][ti]; if (sel && !sel(t)) continue;
        var r = t.r * rf, x = t.x + dx * t.r, y = t.y + dy * t.r; g.moveTo(x + r, y); g.arc(x, y, r, 0, 6.283);
      }
      g.fill();
    };
    pass("rgba(20,50,20,0.3)", 0.45, 0.4, 1);
    pass("#3f7d3a", 0, 0, 1, function (t) { return t.s < 0.5; });
    pass("#4b8d40", 0, 0, 1, function (t) { return t.s >= 0.5; });
    pass("rgba(255,255,255,0.12)", -0.3, -0.3, 0.5);
  }
  function render(now) {
    if (V3.on) { render3d(now); return; }
    sizeDim();
    var t0 = TEST ? performance.now() : 0;
    renderInner(now);
    if (TEST) { var ms = performance.now() - t0; DBG.rN = (DBG.rN || 0) + 1; DBG.rMs = (DBG.rMs || 0) + ms; DBG.rMax = Math.max(DBG.rMax || 0, ms); }
  }
  function renderInner(now) {
    var s = scale();
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    g.fillStyle = COL.grass; g.fillRect(0, 0, VW, VH);
    if (!T) return;
    var shx = shakeAmt ? (Math.random() - 0.5) * 2 * shakeAmt : 0, shy = shakeAmt ? (Math.random() - 0.5) * 2 * shakeAmt : 0;
    g.setTransform(DPR * s, 0, 0, DPR * s, DPR * (VW / 2 - cam.x * s + shx), DPR * (VH / 2 - cam.y * s + shy));
    var hw = VW / 2 / s, hh = VH / 2 / s;
    // which photo tiles are visible, and are they all loaded?
    var tiles = [], allPhoto = false;
    if (photoUsable()) {
      var a0 = tileAt(cam.x - hw - 2, cam.y - hh - 2), a1 = tileAt(cam.x + hw + 2, cam.y + hh + 2);
      allPhoto = true;
      for (var ttx = a0[0]; ttx <= a1[0]; ttx++) for (var tty = a0[1]; tty <= a1[1]; tty++) {
        var tl = photoTile(ttx, tty, true); tiles.push(tl); if (tl.state !== 2) allPhoto = false;
      }
      // look-ahead ring so tiles are ready before they scroll in
      var b0 = tileAt(cam.x - hw - 60, cam.y - hh - 60), b1 = tileAt(cam.x + hw + 60, cam.y + hh + 60);
      for (ttx = b0[0]; ttx <= b1[0]; ttx++) for (tty = b0[1]; tty <= b1[1]; tty++) photoTile(ttx, tty, true);
    }
    if (!allPhoto) drawVectorBase(hw, hh);
    if (tiles.length) {
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
      tiles.forEach(function (t) { if (t.state === 2) { var r = t.r; g.drawImage(t.img, r[0] - 0.08, r[1] - 0.08, r[2] - r[0] + 0.16, r[3] - r[1] + 0.16); } });
    }
    var photoMode = allPhoto || tiles.some(function (t) { return t.state === 2; });
    var visChunks = T.chunks.filter(function (c) { return inView(c.bb, 12); });
    g.lineCap = "round"; g.lineJoin = "round";
    if (photoMode) {
      // dim everything outside the race corridor so the route reads clearly on the photo
      dimCtx.setTransform(1, 0, 0, 1, 0, 0);
      dimCtx.clearRect(0, 0, dimC.width, dimC.height);
      dimCtx.fillStyle = "rgba(10,20,30,0.38)"; dimCtx.fillRect(0, 0, dimC.width, dimC.height);
      dimCtx.setTransform(DPR * s, 0, 0, DPR * s, DPR * (VW / 2 - cam.x * s), DPR * (VH / 2 - cam.y * s));
      dimCtx.globalCompositeOperation = "destination-out"; dimCtx.lineCap = "round"; dimCtx.lineJoin = "round";
      dimCtx.strokeStyle = "#000";
      visChunks.forEach(function (c) { dimCtx.lineWidth = (c.w + CFG.VERGE) * 2; dimCtx.stroke(c.path); });
      dimCtx.globalCompositeOperation = "source-over";
      g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(dimC, 0, 0); g.restore();
    } else {
      g.strokeStyle = COL.verge; visChunks.forEach(function (c) { g.lineWidth = (c.w + CFG.VERGE) * 2; g.stroke(c.path); });
      g.strokeStyle = "#d9dcdf"; visChunks.forEach(function (c) { g.lineWidth = c.w * 2 + 1.6; g.stroke(c.path); });
      g.strokeStyle = COL.asphalt; visChunks.forEach(function (c) { g.lineWidth = c.w * 2; g.stroke(c.path); });
      g.lineCap = "butt";
      g.strokeStyle = "rgba(255,255,255,0.8)"; g.lineWidth = 0.15; g.setLineDash([3, 6]); g.stroke(T.center); g.setLineDash([]);
    }
    g.lineCap = "butt";
    // fence: red/white tape along the corridor edge
    g.strokeStyle = "#ffffff"; g.lineWidth = 0.45; g.stroke(T.fenceL); g.stroke(T.fenceR);
    g.strokeStyle = "#e53935"; g.setLineDash([1.2, 1.2]); g.stroke(T.fenceL); g.stroke(T.fenceR); g.setLineDash([]);
    g.lineJoin = "miter";
    // street names painted on the asphalt
    T.paint.forEach(function (pt) {
      if (Math.abs(pt.x - cam.x) > hw + 30 || Math.abs(pt.y - cam.y) > hh + 30) return;
      g.save(); g.translate(pt.x, pt.y);
      var ang = pt.a; if (Math.cos(ang) < -0.2) ang += Math.PI;   // keep text readable
      g.rotate(ang);
      var fsz = Math.min(2.4, pt.w * 0.7);
      g.font = "700 " + fsz + "px Fredoka, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.lineWidth = fsz * 0.14; g.strokeStyle = "rgba(20,25,30,0.55)"; g.strokeText(pt.name, 0, 0);
      g.fillStyle = "rgba(255,255,255,0.85)"; g.fillText(pt.name, 0, 0);
      g.restore();
    });
    // zebra crossings and ramps (on the road surface)
    T.crossings.forEach(function (cr) { if (Math.abs(cr.x - cam.x) < hw + 15 && Math.abs(cr.y - cam.y) < hh + 15) drawCrossing(cr); });
    T.ramps.forEach(function (rp) { if (Math.abs(rp.x - cam.x) < hw + 15 && Math.abs(rp.y - cam.y) < hh + 15) drawRamp(rp, now); });
    // start line
    drawStart();
    // pads
    T.pads.forEach(function (pd) { if (Math.abs(pd.x - cam.x) < hw + 20 && Math.abs(pd.y - cam.y) < hh + 20) drawPad(pd, now); });
    // skids
    g.fillStyle = "rgba(25,25,28,0.32)";
    skids.forEach(function (k) { if (Math.abs(k.x - cam.x) < hw && Math.abs(k.y - cam.y) < hh) { g.globalAlpha = clamp(k.a, 0, 1); g.fillRect(k.x - 0.18, k.y - 0.18, 0.36, 0.36); } });
    g.globalAlpha = 1;
    // oil
    oils.forEach(function (o) { drawOil(o, now); });
    // barriers
    T.barriers.forEach(function (b) { if (Math.abs(b.x - cam.x) < hw + 10 && Math.abs(b.y - cam.y) < hh + 10) drawBarrier(b); });
    if (!photoMode) drawVectorTop(hw, hh);
    // boxes
    T.boxes.forEach(function (b) { if (b.alive && Math.abs(b.x - cam.x) < hw + 4 && Math.abs(b.y - cam.y) < hh + 4) drawBox(b, now); });
    // rockets
    rockets.forEach(function (r) { drawRocket(r, now); });
    // pedestrians
    T.peds.forEach(function (pd) { drawPed(pd, now, hw, hh); });
    // karts: ground first, airborne on top
    cars.forEach(function (p) { if (p.car && p.car.alive && !p.car.air) drawCar(p, now); });
    cars.forEach(function (p) { if (p.car && p.car.alive && p.car.air) drawCar(p, now); });
    // shockwave rings
    rings.forEach(function (r) {
      var f = r.t / r.dur;
      g.strokeStyle = r.color; g.globalAlpha = 1 - f; g.lineWidth = 0.5 * (1 - f) + 0.1;
      g.beginPath(); g.arc(r.x, r.y, r.maxR * (0.2 + 0.8 * Math.sqrt(f)), 0, 6.283); g.stroke();
    });
    g.globalAlpha = 1;
    // particles
    parts.forEach(function (q) { g.globalAlpha = clamp(q.life / q.max, 0, 1); g.fillStyle = q.col; g.beginPath(); g.arc(q.x, q.y, q.r, 0, 6.283); g.fill(); });
    g.globalAlpha = 1;

    // ---- screen-space overlays
    g.setTransform(DPR, 0, 0, DPR, 0, 0);
    // POI and street signs
    var fs = clamp(VH / 58, 12, 22);
    g.font = "600 " + fs + "px Fredoka, system-ui, sans-serif"; g.textBaseline = "middle";
    tagBoxes = [];
    T.signs.forEach(function (sg) { if (Math.abs(sg.x - cam.x) < hw + 20 && Math.abs(sg.y - cam.y) < hh + 10) { var q = toScreen(sg.x, sg.y); tag(q.x, q.y, sg.name, "#1e5fb4", "#fff", fs * 1.1, true, false, true); } });
    MAP.pois.forEach(function (p) { if (Math.abs(p.x - cam.x) < hw + 20 && Math.abs(p.y - cam.y) < hh + 10) { var q = toScreen(p.x, p.y); landmark(q.x, q.y, p, fs); } });
    overlays(now, s);
  }
  // name tags, item badges, floating texts and the red squeeze edge (2D and 3D battle)
  function overlays(now, s) {
    // name pills above cars + danger rings
    cars.forEach(function (p) {
      var c = p.car; if (!c || !c.alive) return;
      var q = toScreen(c.x, c.y, 0.8 + (c.z || 0));
      if (V3.on) { if (!q.on) return; s = q.s; }
      var fs2 = clamp(VH / 52, 13, 24);
      g.font = "700 " + fs2 + "px Fredoka, system-ui, sans-serif";
      var py = q.y - s * 2.4 - fs2 * 0.7;
      var tw = tag(q.x, py, p.name, p.color, "#fff", fs2, false, true);
      if (p.item) {
        var ic = LK.ITEMS[p.item], ix = q.x + tw / 2 + fs2 * 0.8, R2 = fs2 * 0.72;
        g.fillStyle = "#fff"; g.beginPath(); g.arc(ix, py, R2, 0, 6.283); g.fill();
        g.fillStyle = ic.color; g.beginPath(); g.arc(ix, py, R2 * 0.84, 0, 6.283); g.fill();
        iconAt(p.item, ix, py, R2 * 1.2, "#fff");
      }
      if (c.rescueT > 0) {
        g.globalAlpha = clamp(c.rescueT / 0.4, 0, 1);
        g.font = "700 " + Math.round(fs2 * 0.78) + "px Fredoka, system-ui, sans-serif";
        tag(q.x, py - fs2 * 1.55, "CATCH-UP BOOST!", "#13a8ff", "#fff", fs2 * 0.78, false, true);
        g.globalAlpha = 1;
      }
      if (c.dangerT > 0 && S.phase === "race") {
        var pulse = 0.5 + 0.5 * Math.sin(now / 90);
        g.strokeStyle = "rgba(255,60,60," + (0.5 + 0.5 * pulse) + ")"; g.lineWidth = 4;
        g.beginPath(); g.arc(q.x, q.y, s * 2.4 + pulse * 6, 0, 6.283); g.stroke();
      }
    });
    // floating texts
    texts.forEach(function (t) {
      var q = toScreen(t.x, t.y, 1), f = t.t / 1.3, sz = clamp(VH / (V3.on ? 40 : 30), 16, 40) * (t.t < 0.15 ? 0.6 + t.t / 0.15 * 0.6 : 1.2 - f * 0.2);
      g.globalAlpha = f < 0.7 ? 1 : (1 - f) / 0.3;
      g.font = "700 " + Math.round(sz) + "px Fredoka, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      if (V3.on) { if (q.d < 1) return; s = q.s; }
      var yy = q.y - s * 3.5 - f * sz * 1.6;
      g.lineWidth = sz * 0.16; g.strokeStyle = "rgba(10,15,25,0.85)"; g.strokeText(t.text, q.x, yy);
      g.fillStyle = t.color; g.fillText(t.text, q.x, yy);
    });
    g.globalAlpha = 1;
    // edge vignette when the camera squeezes
    if (S.phase === "race" && cam.limit > 0.02) {
      var a = cam.limit;
      var grd = g.createRadialGradient(VW / 2, VH / 2, Math.min(VW, VH) * 0.35, VW / 2, VH / 2, Math.max(VW, VH) * 0.7);
      grd.addColorStop(0, "rgba(255,40,60,0)"); grd.addColorStop(1, "rgba(255,40,60," + (0.35 * a) + ")");
      g.fillStyle = grd; g.fillRect(0, 0, VW, VH);
    }
    }

  var tagBoxes = [];
  function tag(x, y, text, bg, fg, fs, sign, pill, avoid) {
    var w = g.measureText(text).width + fs * (pill ? 1.0 : 0.9), h = fs * 1.55;
    if (avoid) {
      for (var i = 0; i < tagBoxes.length; i++) { var b = tagBoxes[i]; if (Math.abs(b[0] - x) < (b[2] + w) / 2 + 4 && Math.abs(b[1] - y) < (b[3] + h) / 2 + 3) return w; }
      tagBoxes.push([x, y, w, h]);
    }
    g.fillStyle = "rgba(0,0,0,0.25)"; rr(x - w / 2 + 2, y - h / 2 + 3, w, h, h * (pill ? 0.5 : 0.25)); g.fill();
    g.fillStyle = bg; rr(x - w / 2, y - h / 2, w, h, h * (pill ? 0.5 : 0.25)); g.fill();
    if (sign) { g.strokeStyle = "#fff"; g.lineWidth = 2; rr(x - w / 2 + 2.5, y - h / 2 + 2.5, w - 5, h - 5, h * 0.18); g.stroke(); }
    g.fillStyle = fg; g.textAlign = "center"; g.fillText(text, x, y + 1);
    return w;
  }
  var LM = [
    [/supermarket|convenience|bakery|wine|florist|hardware|bicycle|retail|hairdresser/, "#ff8a3d", "shop"],
    [/school|kindergarten|library/, "#3d8bff", "school"],
    [/pharmacy|doctors/, "#2ed573", "health"],
    [/fuel/, "#ffd23f", "fuel"],
    [/pitch|sports|recreation|park/, "#7bd65a", "sport"],
    [/restaurant|cafe/, "#ff5d8f", "food"]
  ];
  function landmark(x, y, p, fs) {
    var col = "#a0a8b4", kind = "dot";
    if (/korsten/i.test(p.name)) { col = "#c0392b"; kind = "chimney"; }
    else for (var i = 0; i < LM.length; i++) if (LM[i][0].test(p.type) || LM[i][0].test(p.name.toLowerCase())) { col = LM[i][1]; kind = LM[i][2]; break; }
    var w = g.measureText(p.name).width + fs * 2.4, h = fs * 1.7;
    for (var k = 0; k < tagBoxes.length; k++) { var b = tagBoxes[k]; if (Math.abs(b[0] - x) < (b[2] + w) / 2 + 4 && Math.abs(b[1] - y) < (b[3] + h) / 2 + 3) return; }
    tagBoxes.push([x, y, w, h]);
    // pin + label
    g.fillStyle = "rgba(0,0,0,0.3)"; rr(x - w / 2 + 2, y - h / 2 + 3, w, h, h / 2); g.fill();
    g.fillStyle = "rgba(255,255,255,0.95)"; rr(x - w / 2, y - h / 2, w, h, h / 2); g.fill();
    var cx = x - w / 2 + h / 2, cy = y, r = h * 0.38;
    g.fillStyle = col; g.beginPath(); g.arc(cx, cy, r, 0, 6.283); g.fill();
    g.fillStyle = "#fff"; g.strokeStyle = "#fff"; g.lineWidth = 1.6;
    if (kind === "shop") { g.fillRect(cx - r * 0.5, cy - r * 0.2, r, r * 0.6); g.beginPath(); g.arc(cx, cy - r * 0.2, r * 0.32, Math.PI, 0); g.stroke(); }
    else if (kind === "school") { g.beginPath(); g.moveTo(cx - r * 0.6, cy - r * 0.1); g.lineTo(cx, cy - r * 0.55); g.lineTo(cx + r * 0.6, cy - r * 0.1); g.fill(); g.fillRect(cx - r * 0.45, cy - r * 0.1, r * 0.9, r * 0.55); }
    else if (kind === "health") { g.fillRect(cx - r * 0.15, cy - r * 0.55, r * 0.3, r * 1.1); g.fillRect(cx - r * 0.55, cy - r * 0.15, r * 1.1, r * 0.3); }
    else if (kind === "fuel") { g.fillRect(cx - r * 0.4, cy - r * 0.5, r * 0.55, r); g.fillRect(cx + r * 0.2, cy - r * 0.2, r * 0.2, r * 0.6); }
    else if (kind === "chimney") { g.fillRect(cx - r * 0.18, cy - r * 0.6, r * 0.36, r * 1.15); g.beginPath(); g.arc(cx + r * 0.25, cy - r * 0.65, r * 0.22, 0, 6.283); g.fill(); }
    else if (kind === "sport") { g.beginPath(); g.arc(cx, cy, r * 0.5, 0, 6.283); g.stroke(); }
    else if (kind === "food") { g.fillRect(cx - r * 0.35, cy - r * 0.5, r * 0.15, r); g.fillRect(cx + r * 0.2, cy - r * 0.5, r * 0.15, r); }
    else { g.beginPath(); g.arc(cx, cy, r * 0.35, 0, 6.283); g.fill(); }
    g.fillStyle = "#1d2733"; g.textAlign = "left"; g.fillText(p.name, cx + r + fs * 0.4, y + 1);
  }
  function rr(x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

  function drawStart() {
    var i = 0, p = T.pts[i];
    g.save(); g.translate(p[0], p[1]); g.rotate(T.ang[i]);
    var W0 = T.w[0], sq = 0.9, rowsN = 2, cols = Math.round(W0 * 2 / sq);
    for (var r = 0; r < rowsN; r++) for (var k = 0; k < cols; k++) { g.fillStyle = (r + k) % 2 ? "#111" : "#fff"; g.fillRect(-sq + r * sq, -W0 + k * sq, sq, sq); }
    g.restore();
  }
  function drawPad(pd, now) {
    g.save(); g.translate(pd.x + T.nx[pd.i] * pd.lat, pd.y + T.ny[pd.i] * pd.lat); g.rotate(pd.a);
    var gl = g.createRadialGradient(0, 0, 0.5, 0, 0, 4);
    gl.addColorStop(0, "rgba(255,190,40,0.55)"); gl.addColorStop(1, "rgba(255,190,40,0)");
    g.fillStyle = gl; g.beginPath(); g.arc(0, 0, 4, 0, 6.283); g.fill();
    var pg = g.createLinearGradient(-2.6, 0, 2.6, 0); pg.addColorStop(0, "#ff8f00"); pg.addColorStop(1, "#ffd54f");
    g.fillStyle = pg; rr(-2.6, -1.5, 5.2, 3, 0.6); g.fill();
    g.strokeStyle = "rgba(255,255,255,0.8)"; g.lineWidth = 0.12; g.stroke();
    var ph = (now / 260) % 1;
    for (var k = 0; k < 3; k++) {
      var x = -1.9 + k * 1.45 + ph * 0.5;
      g.fillStyle = "rgba(255,255,255," + (0.55 + 0.45 * ((k + ph) % 1)) + ")";
      g.beginPath(); g.moveTo(x, -1.0); g.lineTo(x + 0.8, 0); g.lineTo(x, 1.0); g.lineTo(x - 0.45, 1.0); g.lineTo(x + 0.35, 0); g.lineTo(x - 0.45, -1.0); g.closePath(); g.fill();
    }
    g.restore();
  }
  function drawBarrier(b) {
    g.save(); g.translate(b.x, b.y); g.rotate(b.a);
    var w = b.w;
    g.fillStyle = "rgba(0,0,0,0.3)"; g.fillRect(-w / 2 + 0.2, -0.3, w, 0.75);
    g.fillStyle = "#fff"; g.fillRect(-w / 2, -0.4, w, 0.7);
    g.fillStyle = "#e53935";
    for (var x = -w / 2; x < w / 2; x += 1.1) g.fillRect(x, -0.4, 0.55, 0.7);
    g.fillStyle = "#ff7a00";
    [-w / 2 - 0.4, w / 2 + 0.4].forEach(function (x) { g.beginPath(); g.arc(x, 0, 0.42, 0, 6.283); g.fill(); });
    g.restore();
  }
  function drawBox(b, now) {
    var t = now / 1000 + b.ph, bob = Math.sin(t * 3.2) * 0.18, S2 = 1.15;
    var minPx = 30 / scale(); S2 = Math.max(S2, minPx / 2);       // never smaller than ~30 px on screen
    g.save(); g.translate(b.x, b.y);
    // glow halo
    var gl = g.createRadialGradient(0, 0, 0, 0, 0, S2 * 2.3);
    gl.addColorStop(0, "rgba(255,240,150,0.55)"); gl.addColorStop(1, "rgba(255,240,150,0)");
    g.fillStyle = gl; g.beginPath(); g.arc(0, 0, S2 * 2.3, 0, 6.283); g.fill();
    // shadow on the ground
    g.fillStyle = "rgba(0,0,0,0.35)"; g.beginPath(); g.ellipse(0.25, 0.45, S2 * 0.95, S2 * 0.6, 0, 0, 6.283); g.fill();
    g.translate(0, -0.35 + bob * 0.4);
    g.rotate(Math.sin(t * 1.3) * 0.25);
    // rainbow rim
    var hue = (t * 90) % 360;
    var rim = g.createLinearGradient(-S2, -S2, S2, S2);
    rim.addColorStop(0, "hsl(" + hue + ",95%,60%)"); rim.addColorStop(0.5, "hsl(" + ((hue + 120) % 360) + ",95%,60%)"); rim.addColorStop(1, "hsl(" + ((hue + 240) % 360) + ",95%,60%)");
    g.fillStyle = rim; rr(-S2, -S2, S2 * 2, S2 * 2, S2 * 0.38); g.fill();
    // glossy face
    var face = g.createLinearGradient(0, -S2, 0, S2);
    face.addColorStop(0, "rgba(255,255,255,0.95)"); face.addColorStop(1, "rgba(215,230,255,0.9)");
    g.fillStyle = face; rr(-S2 * 0.78, -S2 * 0.78, S2 * 1.56, S2 * 1.56, S2 * 0.28); g.fill();
    g.fillStyle = "rgba(255,255,255,0.6)"; rr(-S2 * 0.7, -S2 * 0.72, S2 * 1.4, S2 * 0.45, S2 * 0.2); g.fill();
    g.fillStyle = "hsl(" + ((hue + 200) % 360) + ",80%,45%)";
    g.font = "700 " + (S2 * 1.55).toFixed(2) + "px Fredoka, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText("?", 0, S2 * 0.08);
    g.restore();
  }
  function drawCar(p, now) {
    var c = p.car, z = c.z || 0;
    if (z > 0) {   // shadow stays on the ground while the kart flies
      g.save(); g.translate(c.x + z * 0.9, c.y + z * 1.1); g.rotate(c.h); g.scale(CFG.KS, CFG.KS);
      g.fillStyle = "rgba(0,0,0," + (0.35 - z * 0.08) + ")"; g.beginPath(); g.ellipse(0, 0, 2.4, 1.35, 0, 0, 6.283); g.fill();
      g.restore();
    }
    g.save(); g.translate(c.x, c.y); g.rotate(c.h); g.scale(CFG.KS * (1 + z * 0.22), CFG.KS * (1 + z * 0.22));
    var spin = c.spinT > 0;
    // soft shadow
    if (z <= 0) {
      g.fillStyle = "rgba(0,0,0,0.22)"; g.beginPath(); g.ellipse(0.35, 0.5, 2.6, 1.55, 0, 0, 6.283); g.fill();
      g.fillStyle = "rgba(0,0,0,0.25)"; g.beginPath(); g.ellipse(0.3, 0.4, 2.25, 1.25, 0, 0, 6.283); g.fill();
    }
    // boost flame (blue for the catch-up boost)
    if (c.boostT > 0) {
      var big = c.boostMul > 1.5, blue = c.rescueT > 0, fl = (big ? 2.6 : 1.7) + Math.random() * 1.2;
      var fg = g.createLinearGradient(-2.2, 0, -2.2 - fl, 0);
      fg.addColorStop(0, blue ? "rgba(200,245,255,1)" : "rgba(255,250,200,1)");
      fg.addColorStop(0.35, blue ? "rgba(40,170,255,0.95)" : "rgba(255,170,30,0.95)");
      fg.addColorStop(1, blue ? "rgba(40,120,255,0)" : "rgba(255,60,0,0)");
      g.fillStyle = fg;
      [-0.55, 0.55].forEach(function (yy) { g.beginPath(); g.moveTo(-2.15, yy - 0.32); g.quadraticCurveTo(-2.2 - fl, yy, -2.15, yy + 0.32); g.fill(); });
    }
    // tyres
    var tyre = function (x, y, w, h, rot) {
      g.save(); g.translate(x, y); if (rot) g.rotate(rot);
      g.fillStyle = "#121417"; rr(-w / 2, -h / 2, w, h, 0.18); g.fill();
      g.strokeStyle = "rgba(255,255,255,0.13)"; g.lineWidth = 0.07;
      for (var k = -w / 2 + 0.15; k < w / 2; k += 0.22) { g.beginPath(); g.moveTo(k, -h / 2 + 0.05); g.lineTo(k, h / 2 - 0.05); g.stroke(); }
      g.fillStyle = "#6b7280"; g.beginPath(); g.arc(0, 0, h * 0.18, 0, 6.283); g.fill();
      g.restore();
    };
    tyre(-1.35, -1.2, 1.15, 0.72); tyre(-1.35, 1.2, 1.15, 0.72);
    tyre(1.35, -1.1, 0.95, 0.58, c.steer * 0.45); tyre(1.35, 1.1, 0.95, 0.58, c.steer * 0.45);
    // chassis rails
    g.fillStyle = "#2b2f36"; rr(-1.7, -0.95, 3.4, 1.9, 0.3); g.fill();
    // body: side pods + nose, team colour with highlight
    var body = new Path2D();
    body.moveTo(2.35, 0);
    body.quadraticCurveTo(2.25, -0.55, 1.6, -0.7);
    body.lineTo(0.6, -0.78); body.lineTo(0.2, -1.02); body.lineTo(-1.35, -1.0);
    body.quadraticCurveTo(-1.9, -0.95, -1.95, -0.55); body.lineTo(-1.95, 0.55);
    body.quadraticCurveTo(-1.9, 0.95, -1.35, 1.0); body.lineTo(0.2, 1.02); body.lineTo(0.6, 0.78); body.lineTo(1.6, 0.7);
    body.quadraticCurveTo(2.25, 0.55, 2.35, 0); body.closePath();
    var bg2 = g.createLinearGradient(0, -1.05, 0, 1.05);
    bg2.addColorStop(0, shade(p.color, 40)); bg2.addColorStop(0.45, p.color); bg2.addColorStop(1, p.dark);
    g.fillStyle = bg2; g.fill(body);
    g.lineWidth = 0.09; g.strokeStyle = "rgba(0,0,0,0.55)"; g.stroke(body);
    // racing stripe
    g.fillStyle = "rgba(255,255,255,0.85)"; g.fillRect(0.45, -0.13, 1.75, 0.26);
    // front wing and rear spoiler
    g.fillStyle = "#1d2127"; rr(2.15, -1.25, 0.32, 2.5, 0.1); g.fill();
    g.fillStyle = p.color; rr(2.17, -1.25, 0.28, 0.32, 0.06); g.fill(); rr(2.17, 0.93, 0.28, 0.32, 0.06); g.fill();
    g.fillStyle = "#1d2127"; rr(-2.35, -1.15, 0.45, 2.3, 0.12); g.fill();
    g.fillStyle = p.dark; rr(-2.3, -1.08, 0.35, 2.16, 0.1); g.fill();
    // number disc on the nose
    g.fillStyle = "#fff"; g.beginPath(); g.arc(1.25, 0, 0.36, 0, 6.283); g.fill();
    g.fillStyle = "#111"; g.font = "700 0.5px Fredoka, system-ui, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
    g.fillText(String(p.slot + 1), 1.25, 0.03);
    // seat + driver helmet with visor
    g.fillStyle = "#1a1d22"; rr(-0.95, -0.55, 1.1, 1.1, 0.35); g.fill();
    var hg = g.createRadialGradient(-0.5, -0.18, 0.05, -0.4, 0, 0.55);
    hg.addColorStop(0, "#ffffff"); hg.addColorStop(0.5, shade(p.color, 55)); hg.addColorStop(1, p.dark);
    g.fillStyle = hg; g.beginPath(); g.arc(-0.4, 0, 0.5, 0, 6.283); g.fill();
    g.fillStyle = "rgba(20,30,50,0.9)"; g.beginPath(); g.ellipse(-0.08, 0, 0.16, 0.36, 0, 0, 6.283); g.fill();
    g.fillStyle = "rgba(255,255,255,0.7)"; g.beginPath(); g.arc(-0.58, -0.2, 0.12, 0, 6.283); g.fill();
    // shield bubble
    if (c.shieldT > 0) {
      var pulse = 0.5 + 0.5 * Math.sin(now / 110);
      var sg = g.createRadialGradient(0, 0, 1.2, 0, 0, 3.2);
      sg.addColorStop(0, "rgba(90,210,255,0.05)"); sg.addColorStop(0.8, "rgba(90,210,255,0.25)"); sg.addColorStop(1, "rgba(160,235,255," + (0.55 + 0.35 * pulse) + ")");
      g.fillStyle = sg; g.beginPath(); g.arc(0, 0, 3.2, 0, 6.283); g.fill();
      g.strokeStyle = "rgba(220,250,255," + (0.6 + 0.4 * pulse) + ")"; g.lineWidth = 0.18; g.stroke();
      g.fillStyle = "rgba(255,255,255,0.5)"; g.beginPath(); g.ellipse(-1.2, -1.4, 0.9, 0.35, -0.6, 0, 6.283); g.fill();
    }
    g.restore();
    // dizzy stars while spinning
    if (spin) {
      for (var k = 0; k < 3; k++) {
        var a = now / 180 + k * 2.094, sx = c.x + Math.cos(a) * 1.9, sy = c.y + Math.sin(a) * 1.9;
        g.save(); g.translate(sx, sy); g.rotate(a * 2);
        g.fillStyle = "#ffe14d"; g.beginPath();
        for (var q = 0; q < 10; q++) { var rr2 = q % 2 ? 0.18 : 0.45, aa = q * 0.628; g.lineTo(Math.cos(aa) * rr2, Math.sin(aa) * rr2); }
        g.closePath(); g.fill(); g.restore();
      }
    }
  }
  function drawRamp(rp, now) {
    g.save(); g.translate(rp.x, rp.y); g.rotate(rp.a);
    var hwid = rp.hw, len = 2.4;
    g.fillStyle = "rgba(0,0,0,0.35)"; g.fillRect(-0.6 + 0.3, -hwid + 0.3, len, hwid * 2);
    var rg = g.createLinearGradient(-0.6, 0, -0.6 + len, 0);
    rg.addColorStop(0, "#5d4037"); rg.addColorStop(1, "#d7a86e");
    g.fillStyle = rg; g.fillRect(-0.6, -hwid, len, hwid * 2);
    // planks
    g.strokeStyle = "rgba(60,30,10,0.45)"; g.lineWidth = 0.06;
    for (var x = -0.6 + 0.4; x < len - 0.6; x += 0.4) { g.beginPath(); g.moveTo(x, -hwid); g.lineTo(x, hwid); g.stroke(); }
    // hazard lip
    for (var y = -hwid, k = 0; y < hwid; y += 0.5, k++) { g.fillStyle = k % 2 ? "#111" : "#ffd600"; g.fillRect(len - 0.6 - 0.35, y, 0.35, Math.min(0.5, hwid - y)); }
    g.strokeStyle = "#fff"; g.lineWidth = 0.1; g.strokeRect(-0.6, -hwid, len, hwid * 2);
    // arrow
    g.fillStyle = "rgba(255,255,255,0.85)"; g.beginPath(); g.moveTo(0.9, 0); g.lineTo(0.2, -0.45); g.lineTo(0.2, 0.45); g.closePath(); g.fill();
    g.restore();
  }
  function drawCrossing(cr) {
    g.save(); g.translate(cr.x, cr.y); g.rotate(cr.a);
    g.fillStyle = "rgba(255,255,255,0.82)";
    for (var y = -cr.w + 0.2; y < cr.w - 0.2; y += 1.0) g.fillRect(-1.5, y, 3.0, 0.5);
    g.restore();
  }
  function drawPed(pd, now, hw, hh) {
    var x = T.pts[pd.i][0] + T.nx[pd.i] * pd.lat, y = T.pts[pd.i][1] + T.ny[pd.i] * pd.lat;
    if (Math.abs(x - cam.x) > hw + 5 || Math.abs(y - cam.y) > hh + 5) return;
    var onRoad = Math.abs(pd.lat) < T.w[pd.i] + 0.3, walking = pd.wait <= 0 && pd.dodge <= 0;
    var face = T.ang[pd.i] + (pd.dodge > 0 ? (pd.dodgeDir > 0 ? Math.PI / 2 : -Math.PI / 2) : (pd.dir > 0 ? Math.PI / 2 : -Math.PI / 2));
    g.save(); g.translate(x, y);
    // warning ring while on the road
    if (onRoad) {
      var pulse = 0.5 + 0.5 * Math.sin(now / 120);
      g.fillStyle = "rgba(255,214,0," + (0.18 + 0.15 * pulse) + ")"; g.beginPath(); g.arc(0, 0, 2.0, 0, 6.283); g.fill();
      g.strokeStyle = "rgba(255,214,0,0.9)"; g.lineWidth = 0.12; g.stroke();
    }
    g.rotate(face);
    var sw = walking ? Math.sin(pd.ph) * 0.28 : 0, sc = 1.9;
    g.scale(sc, sc);
    g.fillStyle = "rgba(0,0,0,0.3)"; g.beginPath(); g.ellipse(0.12, 0.12, 0.34, 0.42, 0, 0, 6.283); g.fill();
    // legs/feet
    g.fillStyle = "#263238"; g.beginPath(); g.ellipse(sw, -0.14, 0.13, 0.08, 0, 0, 6.283); g.fill(); g.beginPath(); g.ellipse(-sw, 0.14, 0.13, 0.08, 0, 0, 6.283); g.fill();
    // body + arms
    g.fillStyle = pd.shirt; g.beginPath(); g.ellipse(0, 0, 0.2, 0.36, 0, 0, 6.283); g.fill();
    g.beginPath(); g.ellipse(-sw * 0.8, -0.36, 0.11, 0.08, 0, 0, 6.283); g.fill(); g.beginPath(); g.ellipse(sw * 0.8, 0.36, 0.11, 0.08, 0, 0, 6.283); g.fill();
    // head
    g.fillStyle = "#f2c9a0"; g.beginPath(); g.arc(0, 0, 0.16, 0, 6.283); g.fill();
    g.fillStyle = "#4e342e"; g.beginPath(); g.arc(-0.04, 0, 0.13, Math.PI * 0.5, Math.PI * 1.5); g.fill();
    g.restore();
    if (pd.alert > 0) {   // "!" bubble after a near miss
      var q = toScreen(x, y);
      g.save(); g.setTransform(DPR, 0, 0, DPR, 0, 0);
      var r = clamp(VH / 70, 9, 16);
      g.fillStyle = "#ffd600"; g.beginPath(); g.arc(q.x, q.y - r * 2.4, r, 0, 6.283); g.fill();
      g.fillStyle = "#111"; g.font = "700 " + Math.round(r * 1.5) + "px Fredoka, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText("!", q.x, q.y - r * 2.3);
      g.restore();
    }
  }
  function shade(hex, amt) {
    var n = parseInt(hex.slice(1), 16), r = (n >> 16) + amt, gg = ((n >> 8) & 255) + amt, b = (n & 255) + amt;
    return "rgb(" + clamp(r, 0, 255) + "," + clamp(gg, 0, 255) + "," + clamp(b, 0, 255) + ")";
  }
  function drawOil(o, now) {
    var a = clamp((CFG.oilLife - o.age) / 2, 0, 1);
    g.save(); g.translate(o.x, o.y); g.globalAlpha = a;
    var og = g.createRadialGradient(-0.3, -0.3, 0.1, 0, 0, o.r * 1.2);
    og.addColorStop(0, "#3a2a5c"); og.addColorStop(0.6, "#120c1c"); og.addColorStop(1, "rgba(10,6,16,0.85)");
    g.fillStyle = og;
    g.beginPath();
    for (var k = 0; k <= 12; k++) { var aa = k / 12 * 6.283, rr2 = o.r * (1 + 0.18 * Math.sin(aa * 3 + o.x)); g.lineTo(Math.cos(aa) * rr2 * 1.2, Math.sin(aa) * rr2 * 0.9); }
    g.closePath(); g.fill();
    // rainbow sheen
    var hue = (now / 20) % 360;
    g.strokeStyle = "hsla(" + hue + ",90%,65%,0.45)"; g.lineWidth = 0.18;
    g.beginPath(); g.ellipse(-0.2, -0.15, o.r * 0.6, o.r * 0.35, 0.5, 0, 6.283); g.stroke();
    g.fillStyle = "rgba(255,255,255,0.35)"; g.beginPath(); g.ellipse(-o.r * 0.4, -o.r * 0.35, 0.35, 0.15, 0.5, 0, 6.283); g.fill();
    g.restore();
  }
  function drawRocket(r, now) {
    g.save(); g.translate(r.x, r.y); g.rotate(r.h);
    // flame
    var fl = 1.2 + Math.random() * 0.8, fg = g.createLinearGradient(-0.9, 0, -0.9 - fl, 0);
    fg.addColorStop(0, "rgba(255,250,200,1)"); fg.addColorStop(0.4, "rgba(255,150,30,0.9)"); fg.addColorStop(1, "rgba(255,60,0,0)");
    g.fillStyle = fg; g.beginPath(); g.moveTo(-0.9, -0.28); g.quadraticCurveTo(-0.9 - fl, 0, -0.9, 0.28); g.fill();
    // fins
    g.fillStyle = "#b71c1c"; g.beginPath(); g.moveTo(-0.9, -0.25); g.lineTo(-1.15, -0.6); g.lineTo(-0.45, -0.25); g.fill();
    g.beginPath(); g.moveTo(-0.9, 0.25); g.lineTo(-1.15, 0.6); g.lineTo(-0.45, 0.25); g.fill();
    // body + nose
    var bg3 = g.createLinearGradient(0, -0.3, 0, 0.3); bg3.addColorStop(0, "#ff8a80"); bg3.addColorStop(1, "#c62828");
    g.fillStyle = bg3; rr(-0.95, -0.27, 1.5, 0.54, 0.2); g.fill();
    g.fillStyle = "#eceff1"; g.beginPath(); g.moveTo(0.5, -0.27); g.quadraticCurveTo(1.25, 0, 0.5, 0.27); g.fill();
    g.fillStyle = "#ffeb3b"; g.fillRect(-0.3, -0.27, 0.18, 0.54);
    g.restore();
    // target marker on the victim
    if (r.target && r.target.car && r.target.car.alive) {
      var tc = r.target.car, pulse = 0.5 + 0.5 * Math.sin(now / 80);
      g.strokeStyle = "rgba(255,50,50," + (0.5 + 0.5 * pulse) + ")"; g.lineWidth = 0.22;
      g.beginPath(); g.arc(tc.x, tc.y, 2.4 + pulse * 0.4, 0, 6.283); g.stroke();
      g.beginPath(); g.moveTo(tc.x - 3.2, tc.y); g.lineTo(tc.x - 1.6, tc.y); g.moveTo(tc.x + 1.6, tc.y); g.lineTo(tc.x + 3.2, tc.y);
      g.moveTo(tc.x, tc.y - 3.2); g.lineTo(tc.x, tc.y - 1.6); g.moveTo(tc.x, tc.y + 1.6); g.lineTo(tc.x, tc.y + 3.2); g.stroke();
    }
  }

  // ================================================================== RALLY MODE
  function fmtMs(t) { if (t == null) return "–"; var m = Math.floor(t / 60), s = t - m * 60; return m + ":" + (s < 10 ? "0" : "") + s.toFixed(2).replace(".", ","); }
  var REC = {}; try { REC = JSON.parse(localStorage.getItem("laagri.rally.records") || "{}") || {}; } catch (e) { REC = {}; }
  var RV = [];   // views of this frame: {x,y,w,h,p,cam}
  function ord(n) { return n + (n === 1 ? "st" : n === 2 ? "nd" : n === 3 ? "rd" : "th"); }

  function set3dTrack() { LK3D.setTrack(T, S.mode === 0 ? "rally" : "battle", hidden3d); }
  // real buildings that would stand inside the race corridor are left out
  function hidden3d(b) {
    var t = b.pts.concat([b.c]);
    for (var i = 0; i < t.length; i++) { var r = nearestGlobal(t[i][0], t[i][1], 40); if (r.i >= 0 && r.d < T.w[r.i] + CFG.VERGE + 0.25) return true; }
    return false;
  }
  function startRally() {
    S.heat = 0; S.finalHeat = false; S.results = null; S.lastWinner = null;
    oils = []; rockets = []; parts = []; skids = [];
    gridAt(0, true);
    cars.forEach(function (p) {
      var c = p.car; c.r = 0; c.lapT0 = 0; c.best = null; c.fin = null; c.stuckT = 0; c.wrongT = 0; c.gas = 0; c.steerA = 0; c.pos = 0;
      if (p.ai) { p.ai.skill = rnd(0.86, 0.985); p.ai.lane = 0; }
    });
    setPhase("countdown", 3.6);
    hidePanel(); $("hud").classList.remove("hidden"); buildMinimap();
    banner(T.name, S.laps + (S.laps > 1 ? " laps · " : " lap · ") + LK.CONDS[S.cond].name, 2.4);
    sfx("start"); if (window.LKSound) LKSound.music(false);
    syncAll();
  }
  function rallyIdle(dt) { cars.forEach(function (p) { if (p.car) { p.car.gas += (0.55 - p.car.gas) * 3 * dt; p.car.r = 0; } }); }

  // Bicycle model with a tyre curve per axle and a shared grip budget: it understeers when you arrive too fast,
  // the tail steps out with the handbrake, and wet grass or snow has less grip.
  function stepRally(p, dt) {
    var c = p.car; if (!c) return; var inp = p.inp, auto = p.cpu || AUTOPILOT || c.fin != null;
    if (auto) inp = aiRally(p, dt);
    var fx = Math.cos(c.h), fy = Math.sin(c.h), rx = -fy, ry = fx, vf = c.vx * fx + c.vy * fy, vl = c.vx * rx + c.vy * ry, v = Math.hypot(vf, vl);
    var off = Math.abs(c.lat) > T.w[c.idx], mu = off ? RC.muOff[S.cond] : RC.mu[S.cond];
    // steering: less lock the faster you go, quick but not instant
    var lock = Math.max(RC.lockHigh, RC.lockLow / (1 + Math.pow(Math.max(0, vf) / 11.5, 1.55)));
    var beta = v > 5 ? Math.atan2(vl, Math.abs(vf)) : 0;
    var want = clamp(inp.s || 0, -1, 1) * lock;
    if (!auto && Math.abs(beta) > 0.12) want += clamp(beta * 0.55, -0.3, 0.3);          // light counter-steer help in a slide
    if (inp.h) want *= 1.25;
    c.steerA += clamp(want - c.steerA, -3.6 * dt, 3.6 * dt); c.steer = c.steerA / 0.42;
    // engine and brakes
    var lim = T.vlim[S.cond][(c.idx + 4) % T.n], gas = inp.g != null ? inp.g : 1;
    if (!auto && vf > lim * 1.55) gas = 0.25;                                             // lifts for you when hopelessly fast
    if (inp.b || inp.h) gas = 0;
    c.gas += (gas - c.gas) * (1 - Math.exp(-9 * dt));
    var Fmax = mu * RC.g, ax = Math.min(RC.amax * Math.min(1, mu / 0.95), RC.power / Math.max(6, Math.abs(vf))) * c.gas;
    var bk = inp.b ? (vf > 0.4 ? RC.brake * Fmax : 0) : 0; if (inp.h && vf > 0.4) bk = Math.max(bk, RC.hbrake * Math.min(1, mu));
    var lon = ax - bk;
    // tyre forces per axle (per unit mass)
    var af = Math.atan2(vl + RC.a * c.r, Math.max(2.2, Math.abs(vf))) - c.steerA, ar = Math.atan2(vl - RC.b * c.r, Math.max(2.2, Math.abs(vf)));
    var useF = clamp(Math.abs(lon) * 0.55 / (Fmax * 0.5), 0, 0.93), useR = clamp(Math.abs(lon) * 0.45 / (Fmax * 0.5), 0, 0.93);
    var capF = Fmax * 0.52 * Math.sqrt(1 - useF * useF * 0.8), capR = Fmax * 0.50 * Math.sqrt(1 - useR * useR * 0.8) * (inp.h ? 0.30 : 1.0);
    var Ff = -capF * Math.sin(RC.C * Math.atan(RC.B * af)), Fr = -capR * Math.sin(RC.C * Math.atan(RC.B * 1.18 * ar));
    var low = clamp(v / 4, 0, 1);
    var axT = lon - Ff * Math.sin(c.steerA) * low - (RC.drag * vf * Math.abs(vf) + RC.roll * (off ? 7 : 1) * Math.sign(vf) * Math.min(1, Math.abs(vf)));
    var ayT = Ff * Math.cos(c.steerA) + Fr;
    vf += (axT + vl * c.r) * dt; vl += (ayT - vf * c.r) * dt;
    c.r += (RC.a * Ff * Math.cos(c.steerA) - RC.b * Fr) / RC.iz * dt;
    c.r *= Math.exp(-(inp.h ? 0.5 : 1.7) * dt);
    if (Math.abs(beta) > 0.75 && v > 6) c.r *= Math.exp(-3.5 * dt);                        // no endless spins
    if (low < 1) { var rk = vf * Math.tan(c.steerA) / (RC.a + RC.b); c.r = lerp(rk, c.r, low); vl *= Math.exp(-(1 - low) * 12 * dt); }
    if (vf < 0 && !inp.b) vf += 6 * dt;
    c.h += c.r * dt; fx = Math.cos(c.h); fy = Math.sin(c.h); rx = -fy; ry = fx;
    c.vx = fx * vf + rx * vl; c.vy = fy * vf + ry * vl; c.x += c.vx * dt; c.y += c.vy * dt;
    c.slip = Math.max(Math.abs(ar), Math.abs(af) * 0.7) * clamp(v / 8, 0, 1); c.brk = !!inp.b; c.hb = !!inp.h;
    c.lonA = lerp(c.lonA || 0, axT, 0.08); c.latA = lerp(c.latA || 0, ayT, 0.08); c.off = off; c.spd = v;
    if (c.hitT > 0) c.hitT -= dt;
    updateProgress(c);
    // tape fence and hay bales: scrape along, lose speed, nose is pushed back towards the road
    var wall = wallAt(c.idx) - 0.75;
    if (Math.abs(c.lat) > wall) {
      var i = c.idx, sg = c.lat > 0 ? 1 : -1, ov = Math.abs(c.lat) - wall; c.x -= T.nx[i] * sg * ov; c.y -= T.ny[i] * sg * ov; c.lat = sg * wall;
      var vn = (c.vx * T.nx[i] + c.vy * T.ny[i]) * sg, vt = c.vx * T.tx[i] + c.vy * T.ty[i];
      if (vn > 0) {
        c.vx -= T.nx[i] * sg * vn * 1.22; c.vy -= T.ny[i] * sg * vn * 1.22; var loss = 1 - clamp(vn * 0.018, 0.0, 0.35); c.vx *= loss; c.vy *= loss;
        if (vn > 2.5) { sparks3(c.x + T.nx[i] * sg * 0.9, c.y + T.ny[i] * sg * 0.9, vn); }
        if (vn > 4 && !(c.hitT > 0)) { c.hitT = 0.4; sfx("bump"); c.jolt = Math.min(1, vn / 14); ev(p, "bump", { v: Math.round(vn) }); }
      }
      c.vx *= Math.exp(-0.9 * dt); c.vy *= Math.exp(-0.9 * dt);
      var da = angNorm(T.ang[i] + (vt < -1 ? Math.PI : 0) - c.h); c.r += da * 5.5 * dt; c.h += da * 1.4 * dt;
    }
    // wheels: smoke, dust, snow and black lines
    wheelFx(c, dt, v, fx, fy, rx, ry, off);
    // stuck or driving the wrong way -> back on the road
    var fwd = c.vx * T.tx[c.idx] + c.vy * T.ty[c.idx], face = Math.cos(c.h - T.ang[c.idx]);
    c.stuckT = v < 1.6 && !inp.b ? c.stuckT + dt : 0; c.wrongT = face < -0.25 && fwd < 2 ? c.wrongT + dt : 0;
    if (S.raceT > 2 && (c.stuckT > 1.8 || c.wrongT > 2.4)) resetCar(p);
    if (TEST) { DBG.stuckN = (DBG.stuckN || 0); DBG.vmaxR = Math.max(DBG.vmaxR || 0, v); if (off) DBG.offT = (DBG.offT || 0) + dt; DBG.drvT = (DBG.drvT || 0) + dt; }
    // laps
    if (c.fin == null) {
      var done = Math.floor(c.prog / T.L); if (c.lapN == null) c.lapN = 0;
      if (c.prog >= 0 && done > c.lapN) {
        c.lapN = done; var lt = S.raceT - c.lapT0; c.lapT0 = S.raceT; if (c.best == null || lt < c.best) c.best = lt; c.lastLap = lt; c.lapShow = 3.5;
        if (done >= S.laps) finishCar(p);
        else { ev(p, "lap", { n: done + 1, of: S.laps, t: fmtMs(lt) }); sync(p); if (done === S.laps - 1 && !p.cpu) sfx("final"); }
      }
    }
    if (c.lapShow > 0) c.lapShow -= dt;
  }
  function resetCar(p) {
    var c = p.car, tp = trackPoint(c.prog + 3); c.x = tp.x; c.y = tp.y; c.h = tp.a; c.vx = Math.cos(tp.a) * 5; c.vy = Math.sin(tp.a) * 5; c.r = 0; c.steerA = 0; c.stuckT = c.wrongT = 0; c.ghost = 1.6; updateProgress(c); p.cm = null; c.sk = null;
    if (TEST) DBG.stuckN = (DBG.stuckN || 0) + 1; ev(p, "reset");
  }
  function wheelFx(c, dt, v, fx, fy, rx, ry, off) {
    var sl = c.slip > 0.17 && v > 5; c.bkT = c.brk && v > 8 ? (c.bkT || 0) + dt : 0; var bw = c.bkT > 0.22; if (sl || bw || c.hb && v > 4) c.skOn = 0.22; else c.skOn = (c.skOn || 0) - dt;
    if (c.skOn > 0 && !off && S.cond !== 3) {
      var now = []; [[-1.28, 0.79], [-1.28, -0.79]].forEach(function (o) { now.push(c.x + fx * o[0] + rx * o[1], c.y + fy * o[0] + ry * o[1]); });
      if (c.sk) { if (Math.hypot(now[0] - c.sk[0], now[1] - c.sk[1]) > 0.55) { LK3D.skid(c.sk[0], c.sk[1], now[0], now[1], 0.11); LK3D.skid(c.sk[2], c.sk[3], now[2], now[3], 0.11); c.sk = now; } } else c.sk = now;
    } else c.sk = null;
    c.fxT = (c.fxT || 0) + dt; if (c.fxT < 0.028) return; c.fxT = 0;
    var dust = off && v > 4, snow = S.cond === 3 && v > 6; if (!(dust || snow || sl || c.hb && v > 5)) return;
    var col = S.cond === 3 ? "rgba(240,246,255,0.30)" : off ? "rgba(150,128,92,0.34)" : "rgba(205,208,212,0.24)";
    [0.79, -0.79].forEach(function (o) {
      if (Math.random() < 0.35) return;
      parts.push({ x: c.x - fx * 1.5 + rx * o, y: c.y - fy * 1.5 + ry * o, vx: c.vx * 0.22 + rnd(-1, 1), vy: c.vy * 0.22 + rnd(-1, 1), z: 0.25, vz: rnd(0.5, 1.3), life: rnd(0.7, 1.3), max: 1.3, r: rnd(0.35, 0.6), col: col, grow: 1.5 });
    });
  }
  function sparks3(x, y, v) { for (var i = 0; i < Math.min(8, 2 + v * 0.6); i++) { var a = Math.random() * 6.283, sp = rnd(2, 7); parts.push({ x: x, y: y, z: rnd(0.3, 0.8), vz: rnd(0, 3), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: rnd(0.15, 0.4), max: 0.4, r: 0.07, col: Math.random() < 0.5 ? "#fff59d" : "#ffb300", grow: 0, glow: 1 }); } }

  function aiRally(p, dt) {
    var c = p.car, ai = p.ai || (p.ai = { lane: 0, laneT: 0, skill: 0.95 }), v = Math.hypot(c.vx, c.vy);
    ai.laneT -= dt; if (ai.laneT <= 0) { ai.off = rnd(-0.35, 0.35); ai.laneT = rnd(1.5, 4); }
    // racing line: wide in, clip the inside
    var la = 5 + v * 0.46, ti = (c.idx + Math.round(la / 2)) % T.n, k1 = T.kap[ti], k2 = T.kap[(ti + Math.round(10 + v * 0.5)) % T.n];
    var lane = clamp((k1 * 22 - k2 * 9), -0.72, 0.72) + (ai.off || 0) * 0.5;       // right-hand corner = positive curvature = inside on +n
    // overtake: move over when somebody slower is right in front
    cars.forEach(function (q) { if (q === p || !q.car) return; var d = q.car.prog - c.prog; if (d > 0 && d < 14 && q.car.spd < v + 1 && Math.abs(q.car.lat - c.lat) < 2.2) lane += q.car.lat > 0 ? -0.8 : 0.8; if (d > 0 && d < 5 + v * 0.22 && Math.abs(q.car.lat - c.lat) < 1.9 && q.car.spd < v - 0.5) ai.lift = 0.12; });
    lane = clamp(lane, -0.85, 0.85) * Math.max(0.5, T.w[ti] - 1.0);
    var tx = T.pts[ti][0] + T.nx[ti] * lane, ty = T.pts[ti][1] + T.ny[ti] * lane, da = angNorm(Math.atan2(ty - c.y, tx - c.x) - c.h);
    var beta = v > 5 ? Math.atan2(-c.vx * Math.sin(c.h) + c.vy * Math.cos(c.h), Math.abs(c.vx * Math.cos(c.h) + c.vy * Math.sin(c.h))) : 0;
    var lock = Math.max(RC.lockHigh, RC.lockLow / (1 + Math.pow(v / 11.5, 1.55)));
    var s = clamp((2 * (RC.a + RC.b) * Math.sin(da) / la + beta * 0.5) / lock * 1.15, -1, 1);
    // rubber band: gentle, so a good human can win and nobody is alone for long
    var hs = cars.filter(function (q) { return !q.cpu && q.car && q.car.fin == null; }), band = 1;
    if (p.cpu && hs.length) { var lead = hs.reduce(function (m, q) { return Math.max(m, q.car.prog); }, -1e9), d = c.prog - lead; band = clamp(1 - d * 0.0011, 0.80, 1.05); }
    var lim = T.vlim[S.cond][(c.idx + Math.round(2 + v * 0.06)) % T.n] * ai.skill * band; if (c.fin != null) lim = Math.min(lim, 13);
    if (ai.lift > 0) ai.lift -= dt; return { s: s, b: v > lim * 1.05 + (ai.bk ? 0.05 : 0.9) ? (ai.bk = 1) : (ai.bk = 0), h: 0, g: v > lim || ai.lift > 0 ? 0 : clamp((lim - v) * 0.6 + 0.15, 0, 1) };
  }
  function collideRally() {
    for (var a = 0; a < cars.length; a++) for (var b = a + 1; b < cars.length; b++) {
      var A = cars[a].car, B = cars[b].car; if (!A || !B || A.ghost > 0 || B.ghost > 0) continue;
      if (Math.abs(A.x - B.x) > 5 || Math.abs(A.y - B.y) > 5) continue;
      // two circles per car (front and rear half)
      for (var i = -1; i <= 1; i += 2) for (var j = -1; j <= 1; j += 2) {
        var ax = A.x + Math.cos(A.h) * i, ay = A.y + Math.sin(A.h) * i, bx = B.x + Math.cos(B.h) * j, by = B.y + Math.sin(B.h) * j, dx = bx - ax, dy = by - ay, d = Math.hypot(dx, dy), R = 1.92;
        if (d >= R || d < 1e-4) continue; var nx = dx / d, ny = dy / d, o = (R - d) / 2; A.x -= nx * o; A.y -= ny * o; B.x += nx * o; B.y += ny * o;
        var rv = (B.vx - A.vx) * nx + (B.vy - A.vy) * ny; if (rv >= 0) continue; var J = -1.18 * rv / 2; A.vx -= nx * J; A.vy -= ny * J; B.vx += nx * J; B.vy += ny * J;
        A.r += (Math.cos(A.h) * i * -ny * J - Math.sin(A.h) * i * -nx * J) * 0.22; B.r += (Math.cos(B.h) * j * ny * J - Math.sin(B.h) * j * nx * J) * 0.22;
        if (-rv > 3) { sfx("bump"); sparks3((ax + bx) / 2, (ay + by) / 2, -rv); [cars[a], cars[b]].forEach(function (q) { q.car.jolt = Math.min(1, -rv / 14); if (!(q.car.hitT > 0)) { q.car.hitT = 0.4; ev(q, "bump", { v: Math.round(-rv) }); } }); }
      }
    }
  }
  function order() { return cars.slice().sort(function (a, b) { var A = a.car, B = b.car; if (A.fin != null || B.fin != null) return (A.fin == null ? 1e9 : A.fin) - (B.fin == null ? 1e9 : B.fin); return B.prog - A.prog; }); }
  function finishCar(p) {
    var c = p.car; c.fin = S.raceT; c.place = cars.filter(function (q) { return q.car.fin != null; }).length;
    if (!S.firstFin) S.firstFin = S.raceT;
    if (c.place === 1) p.battleWins++;
    toast(p.name + " finishes " + ord(c.place) + " · " + fmtMs(c.fin), p.color); sfx(c.place === 1 ? "champion" : "heatwin");
    ev(p, "finish", { place: c.place, t: fmtMs(c.fin) }); sync(p);
    // lap record per track (kept on this computer)
    var key = LK.TRACKS[S.trackIdx].key; if (!p.cpu && c.best != null && !AUTOPILOT && (!REC[key] || c.best < REC[key].t)) { REC[key] = { t: +c.best.toFixed(2), n: p.name }; S.newRec = "New lap record: " + fmtMs(c.best) + " by " + p.name; try { localStorage.setItem("laagri.rally.records", JSON.stringify(REC)); } catch (e) {} }
  }
  function rallyRows() {
    var o = order(), win = o.length && o[0].car ? o[0].car.fin : null;
    return o.map(function (p, i) { var c = p.car, t = c.fin != null ? (i === 0 ? fmtMs(c.fin) : "+" + (c.fin - win).toFixed(2).replace(".", ",") + " s") : Math.max(1, Math.round(S.laps * T.L - c.prog)) + " m to go"; return { p: p, name: p.name, color: p.color, cpu: p.cpu, wins: 0, surv: 0, place: i + 1, txt: t, best: c.best }; });
  }
  function tickRally(dt) {
    S.raceT += dt; S.heatTime += dt;
    cars.forEach(function (p) { if (p.car.ghost > 0) p.car.ghost -= dt; stepRally(p, dt); });
    collideRally(); stepParts(dt);
    S.posT = (S.posT || 0) - dt;
    if (S.posT <= 0) { S.posT = 0.25; order().forEach(function (p, i) { var c = p.car; if (c.pos !== i + 1) { c.pos = i + 1; if (!p.cpu && S.raceT > 1) ev(p, "pos", { n: c.pos, of: cars.length }); } }); }
    // the end: every human home, or time out after the first finisher
    var hs = cars.filter(function (p) { return !p.cpu; }), open = (hs.length ? hs : cars).filter(function (p) { return p.car.fin == null; });
    if (!open.length) { S.endT += dt; if (S.endT > (hs.length ? 4 : 2)) finishRace(); }
    else if (S.firstFin) { var left = Math.max(RC.finishWait, S.firstFin * 0.35) - (S.raceT - S.firstFin); S.cd = left; if (left <= 0) finishRace(); }
  }
  function finishRace() { S.newRec = S.newRec || null; var r = S.newRec; endBattle(false); if (S.results) S.results.record = r; S.newRec = null; S.cd = null; if (window.LKSound) { LKSound.music(true); LKSound.engines([]); } renderPanel(); }

  // ------------------------------------------------------------------ cameras
  function layout(n) { return n <= 1 ? [1, 1] : n === 2 ? [1, 2] : n <= 4 ? [2, 2] : n <= 6 ? [3, 2] : [4, 2]; }
  function chaseCam(p, dt, aspect) {
    var c = p.car, m = p.cm, v = Math.hypot(c.vx, c.vy), vd = v > 3 ? Math.atan2(c.vy, c.vx) : c.h, want = c.h + clamp(angNorm(vd - c.h), -0.7, 0.7) * 0.55;
    if (Math.cos(vd - c.h) < 0) want = c.h;
    var h0 = HGT(c.x, c.y) + (c.z || 0);
    if (!m) m = p.cm = { a: c.h, z: h0, sh: 0, f: 0 };
    m.a += angNorm(want - m.a) * (1 - Math.exp(-(p.view === 2 ? 30 : 6.5) * dt)); m.z += (h0 - m.z) * (1 - Math.exp(-9 * dt)); m.f += (v - m.f) * (1 - Math.exp(-2.5 * dt));
    if (c.jolt) { m.sh = Math.max(m.sh, c.jolt); c.jolt = 0; } m.sh *= Math.exp(-6 * dt);
    var j = m.sh * 0.22 + (c.off ? 0.018 : 0.004) * Math.min(1, v / 20), sx = rnd(-j, j), sz = rnd(-j, j), wide = clamp((1.7 - aspect) * 0.9, -0.6, 0.9), fov = (p.view === 2 ? 70 : 60) + clamp(m.f / 42, 0, 1) * 13 - (aspect > 2.4 ? 10 : 0);
    if (p.view === 2) { var a2 = c.h, bx = c.x + Math.cos(a2) * 0.55, by = c.y + Math.sin(a2) * 0.55; return { x: bx, y: by, z: h0 + 1.42 + sz, tx: bx + Math.cos(a2) * 10, ty: by + Math.sin(a2) * 10, tz: HGT(c.x + Math.cos(a2) * 10, c.y + Math.sin(a2) * 10) + 0.9, fov: fov }; }
    var D = (p.view === 1 ? 9.6 : 6.6) + m.f * 0.028 + wide, H = p.view === 1 ? 3.9 : 2.35, dx = Math.cos(m.a), dy = Math.sin(m.a), x = c.x - dx * D, y = c.y - dy * D, z = Math.max(m.z + H, HGT(x, y) + 1.1);
    return { x: x - dy * sx, y: y + dx * sx, z: z + sz, tx: c.x + dx * 5, ty: c.y + dy * 5, tz: lerp(m.z, HGT(c.x + dx * 12, c.y + dy * 12), 0.5) + 1.15, fov: fov };
  }
  // roadside TV camera for the demo and for the spare tile
  function tvCam(p, now) {
    var c = p.car, seg = Math.floor(c.prog / 85), k = trackPoint(seg * 85 + 62), sg = seg % 2 ? 1 : -1, o = sg * (T.w[k.i] + CFG.VERGE - 0.6), x = k.x + T.nx[k.i] * o, y = k.y + T.ny[k.i] * o, d = Math.hypot(c.x - x, c.y - y);
    return { x: x, y: y, z: HGT(x, y) + (seg % 3 ? 1.7 : 4.6), tx: c.x, ty: c.y, tz: HGT(c.x, c.y) + 0.8, fov: clamp(2 * Math.atan(5.2 / Math.max(4, d)) * 180 / Math.PI, 13, 62) };
  }
  var demoSw = 0;
  function rallyViews(now, dt) {
    var hs = cars.filter(function (p) { return !p.cpu && p.car; }), out = [], o = order();
    if (!hs.length) { var ld = o[0]; demoSw = Math.floor(now / 9000) % 3; var q = o[Math.min(o.length - 1, demoSw)]; return [{ x: 0, y: 0, w: 1, h: 1, p: q, cam: Math.floor(now / 9000) % 2 ? tvCam(q, now) : chaseCam(q, dt, VW / VH) }]; }
    hs.sort(function (a, b) { return a.slot - b.slot; });
    var L = layout(hs.length), w = 1 / L[0], h = 1 / L[1], as = VW * w / (VH * h);
    hs.forEach(function (p, i) { out.push({ x: (i % L[0]) * w, y: Math.floor(i / L[0]) * h, w: w, h: h, p: p, me: p.car.fin != null && S.raceT - p.car.fin > 1.5 ? null : p.slot, cam: p.car.fin != null && S.raceT - p.car.fin > 1.5 ? tvCam(p, now) : chaseCam(p, dt, as) }); });
    if (L[0] * L[1] > hs.length) { var t = o.filter(function (p) { return p.car.fin == null; })[0] || o[0]; out.push({ x: (hs.length % L[0]) * w, y: Math.floor(hs.length / L[0]) * h, w: w, h: h, p: t, tv: true, cam: tvCam(t, now) }); }
    return out;
  }
  function motionStats(c, dt) {   // body roll / pitch for the battle cars
    if (S.mode === 0 || dt <= 0) return; var v = Math.hypot(c.vx, c.vy), dh = angNorm(c.h - (c.hp == null ? c.h : c.hp)) / dt; c.hp = c.h; c.latA = clamp(dh, -3, 3) * v * 0.32; c.lonA = clamp((v - (c.vp || v)) / dt, -12, 12); c.vp = v; c.rw = T.w[c.idx];
  }
  function render3d(now) {
    var dt = Math.min(0.1, V3.dt || 0.016); if (!T) return; set3dTrack();
    var isR = S.mode === 0 && S.phase !== "lobby" && S.phase !== "results", views;
    if (V3.peek) views = [{ x: 0, y: 0, w: 1, h: 1, cam: V3.peek }];
    else if (V3.idle) views = [{ x: 0, y: 0, w: 1, h: 1, cam: V3.idle }];
    else if (isR) views = rallyViews(now, dt);
    else { if (!cam.c3) updateCamera(0, true); var c3 = cam.c3 || { x: 0, y: 50, z: 80, tx: 0, ty: 0, tz: 0, fov: 44 }, k = shakeAmt * 0.018; views = [{ x: 0, y: 0, w: 1, h: 1, cam: k ? { x: c3.x + rnd(-k, k), y: c3.y + rnd(-k, k), z: c3.z, tx: c3.tx + rnd(-k, k), ty: c3.ty + rnd(-k, k), tz: c3.tz, fov: c3.fov } : c3 }]; }
    RV = views;
    var list = []; cars.forEach(function (p) { var c = p.car; if (!c || !c.alive) return; motionStats(c, dt); c.rw = T.w[c.idx]; list.push({ p: p, c: c, brake: isR ? c.brk || S.phase === "countdown" : p.inp.b && !p.cpu }); });
    var hide = null; if (isR && views.length === 1 && views[0].p && views[0].p.view === 2 && !views[0].p.cpu) hide = views[0].p;
    if (hide) list = list.filter(function (o) { return o.p !== hide; });
    LK3D.frame({ T: T, mode: isR ? "rally" : "battle", cond: S.phase === "lobby" || S.phase === "results" ? (S.phase === "results" ? S.cond : S.wx ? S.wx - 1 : 0) : S.cond, cars: list, parts: parts, rockets: rockets, oils: oils, views: views, now: now, dt: dt, W: VW, H: VH });
    g.setTransform(DPR, 0, 0, DPR, 0, 0); g.clearRect(0, 0, VW, VH);
    if (V3.idle || V3.peek) return;
    if (isR) { views.forEach(function (v) { drawRallyHud(v, now); }); drawSplits(views); engineSound(views); }
    else overlays(now, 10);
  }
  function engineSound(views) {
    if (!window.LKSound || !LKSound.engines) return; if (S.phase !== "race" && S.phase !== "countdown") { LKSound.engines([]); return; }
    LKSound.engines(views.filter(function (v) { return v.p && !v.tv; }).slice(0, 4).map(function (v) { var c = v.p.car, q = gearOf(c.spd || 0); return { rpm: S.phase === "countdown" ? 0.30 + 0.16 * Math.sin(performance.now() / 160) : q.rpm, gas: c.gas || 0, slip: c.off ? 0 : clamp(((c.slip || 0) - 0.13) * 4, 0, 1), rough: c.off ? Math.min(1, (c.spd || 0) / 20) : 0, x: (v.x + v.w / 2) * 2 - 1 }; }));
  }
  var GEARS = [0, 11, 18.5, 26, 33.5, 41, 52];
  function gearOf(v) { var g1 = 1; while (g1 < 6 && v > GEARS[g1]) g1++; var lo = g1 === 1 ? 0 : GEARS[g1 - 1] * 0.62, r = (v - lo) / (GEARS[g1] - lo); return { g: g1, rpm: clamp(0.26 + 0.74 * r, 0.2, 1) }; }

  // Lobby background: slow helicopter flight over the voted track
  function idle3d(now) {
    var p = trackPoint(idleT * 11), q = trackPoint(idleT * 11 + 55), i = V3.idleC, z = HGT(p.x, p.y) + 26, t = { x: p.x - T.nx[p.i] * 10, y: p.y - T.ny[p.i] * 10, z: z, tx: q.x, ty: q.y, tz: HGT(q.x, q.y) + 2, fov: 52 };
    if (!i || V3.idleTi !== T.ti || Math.hypot(i.x - t.x, i.y - t.y) > 200) { i = V3.idleC = t; V3.idleTi = T.ti; } else for (var k in t) i[k] += (t[k] - i[k]) * 0.03;
    V3.idle = i; render3d(now); V3.idle = null;
  }

  // ------------------------------------------------------------------ per-driver HUD
  function font(px, w) { g.font = (w || 700) + " " + Math.round(px) + "px Fredoka, system-ui, sans-serif"; }
  function glassBox(x, y, w, h, r) { g.fillStyle = "rgba(10,18,30,0.62)"; rr(x, y, w, h, r); g.fill(); }
  function noteColor(s) { return ["#ff3b4e", "#ff5a3c", "#ff8a2b", "#ffb52b", "#ffe04a", "#a8e65a", "#5df09a"][s]; }
  function drawNote(x, y, sz, n, dist) {
    glassBox(x - sz * 0.9, y, sz * 1.8, sz * 1.72, sz * 0.24); g.save(); g.translate(x, y + sz * 0.62); g.scale(n.dir, 1); g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = noteColor(n.sev); g.lineWidth = sz * 0.15;
    var s = sz * 0.4, bend = [1, 0.95, 0.85, 0.7, 0.5, 0.36, 0.22][n.sev]; g.beginPath();
    if (n.sev === 0) { g.moveTo(-s * 0.7, s); g.lineTo(-s * 0.7, -s * 0.2); g.arc(0, -s * 0.2, s * 0.7, Math.PI, 0); g.lineTo(s * 0.7, s * 0.6); g.stroke(); arrowHead(s * 0.7, s * 0.75, Math.PI / 2, s * 0.55); }
    else { var ex = s * (0.35 + bend * 0.65), ey = -s * (1.05 - bend * 0.75), a = Math.atan2(ey + s * 0.1, ex); g.moveTo(-s * 0.45, s); g.quadraticCurveTo(-s * 0.45, -s * 0.35 * (1.3 - bend * 0.4), ex, ey); g.stroke(); arrowHead(ex + Math.cos(a) * s * 0.12, ey + Math.sin(a) * s * 0.12, lerp(-Math.PI / 2, 0, bend), s * 0.6); }
    g.restore(); g.lineCap = "butt"; g.textAlign = "center"; g.textBaseline = "middle"; font(sz * 0.42); g.fillStyle = noteColor(n.sev); g.fillText(n.sev === 0 ? "HAIRPIN" : (n.dir > 0 ? "R" : "L") + n.sev, x, y + sz * 1.24); font(sz * 0.26, 600); g.fillStyle = "#fff"; g.fillText(dist > 8 ? Math.round(dist / 10) * 10 + " m" : "NOW", x, y + sz * 1.54);
  }
  function arrowHead(x, y, a, s) { g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = g.strokeStyle; g.beginPath(); g.moveTo(s, 0); g.lineTo(-s * 0.25, -s * 0.68); g.lineTo(-s * 0.25, s * 0.68); g.closePath(); g.fill(); g.restore(); }
  var said = {};
  function drawRallyHud(v, now) {
    var X = v.x * VW, Y = v.y * VH, W = v.w * VW, H = v.h * VH, p = v.p, c = p.car, u = Math.min(H / 100, W / 130), pr = projector(v.cam, W, H, X, Y); if (!c) return;
    g.save(); g.beginPath(); g.rect(X, Y, W, H); g.clip();
    // names over the other cars
    cars.forEach(function (q) { if (q === p && !v.tv || !q.car) return; var d = pr(q.car.x, q.car.y, HGT(q.car.x, q.car.y) + 2.0); if (!d.on || d.d > 95 || d.d < 3) return; var f = clamp(u * 2.7 * (1.25 - d.d / 140), 9, 26); font(f); g.globalAlpha = clamp((95 - d.d) / 30, 0, 0.95); g.textBaseline = "middle"; tag(d.x, d.y - f, q.name, q.color, "#fff", f, false, true); g.globalAlpha = 1; });
    var pad = u * 2.4, split = v.w < 0.99, mir = split && v.x > 0.01, bx = mir ? X + W - pad - u * 34 : X + pad;
    // position + name
    var pos = c.pos || 1; glassBox(bx, Y + pad, u * 34, u * 15, u * 2.6); g.fillStyle = p.color; rr(bx, Y + pad, u * 1.6, u * 15, u * 0.8); g.fill();
    g.textAlign = "left"; g.textBaseline = "alphabetic"; font(u * 11); g.fillStyle = pos === 1 ? "#ffcf4a" : "#fff"; g.fillText(pos, bx + u * 3.4, Y + pad + u * 11.4); var pw = g.measureText(String(pos)).width; font(u * 3.6, 600); g.fillStyle = "rgba(225,235,248,.8)"; g.fillText("/" + cars.length, bx + u * 4 + pw, Y + pad + u * 11.4);
    font(u * 3.5); g.fillStyle = "#fff"; g.save(); g.beginPath(); g.rect(bx + u * 15.5, Y, u * 18, H); g.clip(); g.fillText(v.tv ? "TV · " + p.name : p.name, bx + u * 15.8, Y + pad + u * 6); g.restore(); font(u * 3.1, 600); g.fillStyle = "rgba(225,235,248,.8)"; g.fillText(c.fin != null ? "FINISHED" : "LAP " + clamp(c.lapN + 1 || 1, 1, S.laps) + "/" + S.laps, bx + u * 15.8, Y + pad + u * 11.2);
    // lap time
    var cur = c.fin != null ? c.fin : S.raceT; var tx0 = split ? (mir ? X + W - pad : X + pad) : X + W - pad, ty0 = split ? Y + pad + u * 23.5 : Y + pad; g.textAlign = split && !mir ? "left" : "right"; font(u * 5.4); g.textBaseline = "alphabetic"; g.lineWidth = u * 0.9; g.strokeStyle = "rgba(8,14,24,.65)"; g.lineJoin = "round"; var tt = fmtMs(cur); g.strokeText(tt, tx0, ty0 + u * 5.4); g.fillStyle = "#fff"; g.fillText(tt, tx0, ty0 + u * 5.4);
    if (c.best != null) { font(u * 2.9, 600); var bt = "Best lap " + fmtMs(c.best); g.strokeText(bt, tx0, ty0 + u * 9.6); g.fillStyle = "#ffcf4a"; g.fillText(bt, tx0, ty0 + u * 9.6); }
    // street sign
    var st = T.street[c.idx]; if (st) { font(u * 3); g.textAlign = "left"; g.textBaseline = "middle"; var sw = g.measureText(st).width + u * 4, sx = mir ? X + W - pad - sw : X + pad; g.fillStyle = "#1259b8"; rr(sx, Y + pad + u * 16.6, sw, u * 5.4, u * 1); g.fill(); g.strokeStyle = "#fff"; g.lineWidth = u * 0.35; rr(sx + u * 0.5, Y + pad + u * 17.1, sw - u, u * 4.4, u * 0.7); g.stroke(); g.fillStyle = "#fff"; g.fillText(st, sx + u * 2, Y + pad + u * 19.5); }
    if (!v.tv && c.fin == null) {
      // speed and gear
      var sp = Math.round((c.spd || 0) * 3.6), q = gearOf(c.spd || 0), cx = split && !mir ? X + pad + u * 12 : X + W - pad - u * 12, cy = Y + H - pad - u * 11.5, R0 = u * 11.5; g.fillStyle = "rgba(10,18,30,0.6)"; g.beginPath(); g.arc(cx, cy, R0 * 1.06, 0, 6.283); g.fill();
      g.lineWidth = u * 1.5; g.strokeStyle = "rgba(255,255,255,.16)"; g.beginPath(); g.arc(cx, cy, R0 * 0.86, 2.36, 7.07); g.stroke(); var rp = S.phase === "countdown" ? 0.3 : q.rpm; g.strokeStyle = rp > 0.93 ? "#ff3b4e" : "#ffcf4a"; g.beginPath(); g.arc(cx, cy, R0 * 0.86, 2.36, 2.36 + 4.71 * rp); g.stroke();
      g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = "#fff"; font(u * 8.4); g.fillText(sp, cx, cy - u * 0.6); font(u * 2.5, 600); g.fillStyle = "rgba(225,235,248,.75)"; g.fillText("km/h", cx, cy + u * 4.6); font(u * 3.8); g.fillStyle = "#ffcf4a"; g.fillText(q.g, cx, cy + u * 8.4);
      // pace note
      var s = ((c.prog % T.L) + T.L) % T.L, best = null, bd = 1e9; T.notes.forEach(function (n) { var d = n.s - s; if (d < -T.L / 2) d += T.L; var inside = s >= n.s && s < n.s + (n.e - n.s) * 0.5; if (inside) { best = n; bd = 0; } else if (d > 0 && d < bd) { bd = d; best = n; } });
      if (best && bd < 60 + (c.spd || 0) * 3.4) drawNote(X + W / 2, Y + (cars.length && v.y === 0 && v.w > 0.6 ? pad : pad), u * (v.w > 0.6 ? 11 : 10), best, bd), speak(p, best, bd);
      // wrong way / big messages
      if (c.wrongT > 0.6) big("WRONG WAY", "#ff3b4e"); else if (c.lapShow > 0 && c.lastLap) big("Lap " + c.lapN + "  " + fmtMs(c.lastLap), "#ffcf4a");
    }
    if (c.fin != null && !v.tv) { big(ord(c.place) + " · " + fmtMs(c.fin), c.place === 1 ? "#ffcf4a" : "#fff"); }
    else if (S.firstFin && S.cd != null && !v.tv) { g.textAlign = "center"; g.textBaseline = "middle"; font(u * 4); var ct = "Finish within " + Math.max(0, Math.ceil(S.cd)) + " s"; g.lineWidth = u; g.strokeStyle = "rgba(8,14,24,.7)"; g.strokeText(ct, X + W / 2, Y + H - pad - u * 3); g.fillStyle = "#ff8a80"; g.fillText(ct, X + W / 2, Y + H - pad - u * 3); }
    g.restore();
    function big(t, col) { g.textAlign = "center"; g.textBaseline = "middle"; font(u * 9); g.lineWidth = u * 1.6; g.lineJoin = "round"; g.strokeStyle = "rgba(8,14,24,.75)"; g.strokeText(t, X + W / 2, Y + H * 0.36); g.fillStyle = col; g.fillText(t, X + W / 2, Y + H * 0.36); }
  }
  // co-driver voice, only when one person is driving (several would talk over each other)
  function speak(p, n, d) {
    if (p.cpu || TEST || !window.speechSynthesis || humans().length !== 1 || !(window.LKSound && LKSound.on && LKSound.on())) return; var c = p.car, key = c.lapN + ":" + n.s; if (said.k === key || d > 25 + (c.spd || 0) * 2.6 || d < 5) return; said.k = key;
    try { var m = new SpeechSynthesisUtterance((n.sev === 0 ? "hairpin " : "") + (n.dir > 0 ? "right " : "left ") + (n.sev ? ["", "one", "two", "three", "four", "five", "six"][n.sev] : "")); m.lang = "en-GB"; m.rate = 1.35; m.volume = 0.9; speechSynthesis.cancel(); speechSynthesis.speak(m); } catch (e) {}
  }
  function drawSplits(vs) { if (vs.length < 2) return; g.fillStyle = "#0a111c"; vs.forEach(function (v) { if (v.x > 0) g.fillRect(v.x * VW - 2, v.y * VH, 4, v.h * VH); if (v.y > 0) g.fillRect(v.x * VW, v.y * VH - 2, v.w * VW, 4); }); }
  var rhLast = "";
  function renderRallyHud() {
    var n = RV.filter(function (v) { return !v.tv; }).length, one = n <= 1, key = "R" + n; if (key !== rhLast) { rhLast = key; $("clockBox").classList.add("hidden"); $("street").classList.add("hidden"); $("standings").classList.toggle("hidden", !one); $("standings").classList.toggle("one", one); $("minimap").classList.toggle("mid", n > 2); $("minimap").classList.toggle("hidden", n > 4); hudLast = ""; streetLast = ""; }
    if (!one) return; var o = order(), ld = o[0].car.prog, h = '<div class="shead">STANDINGS</div>' + o.map(function (p, i) { var c = p.car, gap = c.fin != null ? fmtMs(c.fin) : i === 0 ? "leader" : "+" + Math.max(0, Math.round(ld - c.prog)) + " m"; return '<div class="srow"><span class="swins pl">' + (i + 1) + '</span><span class="sdot" style="background:' + p.color + '"></span><span class="sname">' + esc(p.name) + '</span><span class="sgap">' + gap + "</span></div>"; }).join("");
    if (h !== hudLast) { hudLast = h; $("standings").innerHTML = h; }
  }
  function leaveRallyHud() { rhLast = ""; hudLast = ""; ["clockBox", "standings", "minimap"].forEach(function (i) { $(i).classList.remove("hidden", "mid", "one"); }); }

  // ------------------------------------------------------------------ minimap
  var mini = $("minimap"), mg = mini.getContext("2d"), miniT = null;
  function buildMinimap() {
    var w = 240, h = 240, d = Math.min(DPR, 2);
    mini.width = w * d; mini.height = h * d;
    var bb = T.bb, sw = bb[2] - bb[0], sh = bb[3] - bb[1], sc = Math.min((w - 24) / sw, (h - 24) / sh);
    miniT = { sc: sc, ox: (w - sw * sc) / 2 - bb[0] * sc, oy: (h - sh * sc) / 2 - bb[1] * sc, d: d, w: w, h: h };
  }
  function drawMinimap() {
    if (!miniT || !T) return;
    var m = miniT;
    mg.setTransform(m.d, 0, 0, m.d, 0, 0);
    mg.clearRect(0, 0, m.w, m.h);
    mg.setTransform(m.d * m.sc, 0, 0, m.d * m.sc, m.d * m.ox, m.d * m.oy);
    mg.lineJoin = "round"; mg.lineCap = "round";
    mg.strokeStyle = "rgba(255,255,255,0.22)"; mg.lineWidth = 3 / m.sc;
    MAP.roads.forEach(function (r) { if (r.c !== "s") mg.stroke(r.path); });
    mg.strokeStyle = "rgba(255,255,255,0.9)"; mg.lineWidth = 14 / m.sc * 0.55; mg.stroke(T.center);
    mg.strokeStyle = "#4d535c"; mg.lineWidth = 9 / m.sc * 0.55; mg.stroke(T.center);
    // camera box
    var s = scale(), hw = VW / 2 / s, hh = VH / 2 / s;
    if (!V3.on) { mg.strokeStyle = "rgba(255,207,74,0.9)"; mg.lineWidth = 2 / m.sc; mg.strokeRect(cam.x - hw, cam.y - hh, hw * 2, hh * 2); }
    var p0 = T.pts[0];
    mg.fillStyle = "#fff"; mg.beginPath(); mg.arc(p0[0], p0[1], 5 / m.sc, 0, 6.283); mg.fill();
    cars.forEach(function (p) {
      if (!p.car || !p.car.alive) return;
      mg.fillStyle = p.color; mg.strokeStyle = "#fff"; mg.lineWidth = 1.5 / m.sc;
      mg.beginPath(); mg.arc(p.car.x, p.car.y, 5.5 / m.sc, 0, 6.283); mg.fill(); mg.stroke();
    });
  }

  // ------------------------------------------------------------------ HUD / DOM
  var bannerTimer = null;
  function banner(top, main, sec, color) {
    var b = $("banner");
    $("bannerTop").textContent = top || "";
    $("bannerMain").textContent = main || "";
    b.style.setProperty("--bc", color || "#ffcf4a");
    b.classList.remove("show"); void b.offsetWidth; b.classList.add("show");
    clearTimeout(bannerTimer);
    if (sec) bannerTimer = setTimeout(hideBanner, sec * 1000);
  }
  function hideBanner() { $("banner").classList.remove("show"); }
  var countEl = $("count");
  function showCount(txt, go) {
    countEl.textContent = txt; countEl.classList.toggle("go", !!go);
    countEl.classList.remove("pop"); void countEl.offsetWidth; countEl.classList.add("pop");
  }
  function toast(text, color) {
    var box = $("toasts"), el = document.createElement("div");
    el.className = "toast"; el.style.setProperty("--tc", color || "#fff");
    el.innerHTML = '<span class="dot"></span>' + esc(text);
    box.appendChild(el);
    setTimeout(function () { el.classList.add("off"); }, 2600);
    setTimeout(function () { el.remove(); }, 3100);
    while (box.children.length > 5) box.firstChild.remove();
  }

  var hudLast = "", streetLast = "";
  function renderStreet() {
    var L = leaderOf(), nm = L && T ? T.street[L.car.idx] : (T ? T.street[0] : "");
    if (!nm || nm === streetLast) return;
    streetLast = nm;
    var el = $("street");
    $("streetName").textContent = nm;
    el.classList.remove("hidden", "flip"); void el.offsetWidth; el.classList.add("flip");
  }
  function renderHud() {
    if (rally()) { renderRallyHud(); return; }
    renderStreet();
    var timeTxt = S.phase === "race" || S.phase === "heatend" || S.phase === "countdown" ? (S.timeLeft > 0 ? fmtTime(S.timeLeft) : "FINAL HEAT") : "";
    var rowsH = cars.slice().sort(function (a, b) { return (b.wins - a.wins) || (a.slot - b.slot); }).map(function (p) {
      var st = p.car && p.car.alive ? "" : " out";
      return '<div class="srow' + st + '"><span class="sdot" style="background:' + p.color + '"></span><span class="sname">' + esc(p.name) + '</span><span class="swins">' + p.wins + '</span></div>';
    }).join("");
    var waiting = players.filter(function (p) { return p.waiting; }).map(function (p) { return esc(p.name); });
    var key = timeTxt + "|" + S.heat + "|" + rowsH + "|" + waiting.join(",") + "|" + (S.timeLeft <= 0);
    if (key === hudLast) return;
    hudLast = key;
    $("clock").textContent = timeTxt;
    $("clock").classList.toggle("final", S.timeLeft <= 0);
    $("heatNo").textContent = "HEAT " + S.heat + " · " + (T ? T.name : "");
    
    $("standings").innerHTML = '<div class="shead">HEAT WINS</div>' + rowsH + (waiting.length ? '<div class="swait">Next heat: ' + waiting.join(", ") + "</div>" : "");
  }

  function hidePanel() { $("overlay").classList.add("off"); }
  function renderPanel() {
    var ov = $("overlay");
    if (S.phase !== "lobby" && S.phase !== "results") { ov.classList.add("off"); return; }
    ov.classList.remove("off");
    var hs = humans(), host = hostOf(), counts = computeNext();
    var h = "";
    h += '<div class="ptop"><div class="logo"><div class="lt">LAAGRI<span>RALLY</span></div><div class="ls">3D RALLY ON THE REAL STREETS OF LAAGRI · SAUE VALD</div></div>';
    h += '<div class="join"><div class="lbl">Join on your phone</div><div class="url">airconsole.com</div><div class="code">' + (airCode ? esc(airCode.replace(/(\d{3})(\d{3})(\d*)/, "$1 $2 $3").trim()) : "…") + "</div></div></div>";
    if (S.phase === "results" && S.results) {
      var rws = S.results.rows, w0 = rws[0];
      var hasW = w0 && (S.results.rally || w0.wins > 0), rr3 = S.results.rally;
      h += '<div class="results"><div class="champ">' + LK.ICONS.trophy + '<div><div class="ct">' + (hasW ? esc(w0.name) + (rr3 ? " wins the rally!" : " wins the battle!") : "Battle over") + '</div><div class="cs">' + esc(LK.TRACKS[S.results.track].name) + (rr3 ? " · " + S.results.laps + (S.results.laps > 1 ? " laps · " : " lap · ") + LK.CONDS[S.results.cond].name + (S.results.record ? "<br><b>" + esc(S.results.record) + "</b>" : "") : hasW ? " · " + w0.wins + " heat win" + (w0.wins > 1 ? "s" : "") : " · no heat was finished") + "</div></div></div>";
      var tie = !rr3 && rws.length > 1 && rws[0].wins === rws[1].wins && rws[0].wins > 0;
      if (tie) h = h.replace(/<\/div><\/div><\/div>$/, " · tie broken by cars outlasted</div></div></div>");
      h += '<div class="rlist">' + rws.map(function (r) {
        var tied = rws.some(function (q) { return q !== r && q.wins === r.wins; });
        return '<div class="rrow' + (r.place === 1 ? " first" : "") + '"><div class="rpl">' + r.place + '</div><div class="rcar">' + LK.carSvg(r.color, "#00000055") + '</div><div class="rname">' + esc(r.name) + (r.cpu ? ' <span class="cpu">CPU</span>' : "") + '</div><div class="rw">' + (rr3 ? r.txt : r.wins) + (tied && !rr3 ? '<span class="rs"> · ' + r.surv + "</span>" : "") + "</div></div>";
      }).join("") + "</div></div>";
    }
    h += '<div class="lobby"><div class="col players"><div class="lbl">Drivers ' + hs.length + "/" + LK.MAX_PLAYERS + "</div><div class=\"pgrid" + (hs.length > 4 ? " dense" : "") + "\">";
    for (var i = 0; i < Math.max(4, hs.length); i++) {
      var p = hs[i];
      if (p) h += '<div class="pcard' + (p.ready ? " ready" : "") + '" style="--pc:' + p.color + '"><div class="pcar">' + LK.carSvg(p.color, p.dark) + '</div><div class="pinfo"><div class="pname">' + esc(p.name) + (p === host ? ' <span class="crown">HOST</span>' : "") + '</div><div class="pstat">' + (p.ready ? "READY" : "not ready") + (p.battleWins ? " · " + p.battleWins + " win" + (p.battleWins > 1 ? "s" : "") : "") + "</div></div></div>";
      else h += '<div class="pcard empty"><div class="pinfo"><div class="pname">Waiting…</div><div class="pstat">join with your phone</div></div></div>';
    }
    h += "</div></div>";
    h += '<div class="col tracks"><div class="lbl">Track vote</div>';
    LK.TRACKS.forEach(function (t, i) {
      h += '<div class="tcard' + (i === S.nextTrack ? " next" : "") + '" style="--tc:' + t.color + '"><canvas class="tprev" data-i="' + i + '" width="160" height="110"></canvas><div class="tinfo"><div class="tname">' + esc(t.name) + '</div><div class="tdesc">' + esc(t.short) + (S.mode === 0 && REC[t.key] ? ' <span class="rec">Lap record ' + fmtMs(REC[t.key].t) + " · " + esc(REC[t.key].n) + "</span>" : "") + '</div></div><div class="tvotes">' + counts[i] + "</div>" + (i === S.nextTrack ? '<div class="tnext">NEXT</div>' : "") + "</div>";
    });
    var cpuTxt = ["CPU drivers off", "CPU drivers fill to 4", "CPU drivers fill to 8"][S.cpuMode];
    h += '<div class="modes2"><div class="m2' + (S.mode === 0 ? " on" : "") + '"><b>RALLY</b>Split screen, laps, real handling</div><div class="m2' + (S.mode === 1 ? " on" : "") + '"><b>BATTLE</b>Items, last car on screen wins</div></div><div class="settings">' + (S.mode === 0 ? LAPS[S.lenIdx] + (LAPS[S.lenIdx] > 1 ? " laps" : " lap") : "Battle " + LK.LENGTHS[S.lenIdx] + " min") + " · " + LK.WX[S.wx] + " · " + cpuTxt + (host ? ' <span class="muted">(host ' + esc(host.name) + " can change)</span>" : "") + "</div></div></div>";
    var need = minHumans();
    var msg = V3.state === "loading" ? "Loading the 3D town…" : hs.length < need ? "Need at least " + need + " drivers — or let the host turn on CPU drivers" : (hs.every(function (q) { return q.ready; }) ? "Starting…" : "Everyone taps READY on the phone to start");
    h += '<div class="pfoot"><div class="how">' + (S.mode === 0 ? "<b>Rally:</b> the car accelerates by itself. Slide your thumb to steer, <b>BRAKE</b> before the corner, <b>HANDBRAKE</b> to swing the tail round. Follow the pace notes: 1 = very tight, 6 = nearly flat." : "<b>Battle:</b> steer, BRAKE for tight corners, BOOST fires your item from the <b>?</b> boxes. Fall off the TV and you are out. Last car on screen wins the heat.") + '</div><div class="msg">' + msg + "</div></div>";
    h += '<div class="osm">Aerial photo, terrain, buildings and tree heights: Maa- ja Ruumiamet open data (2026) · Streets &amp; places © OpenStreetMap contributors (ODbL)</div>';
    $("panel").innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll(".tprev"), function (cv) { drawTrackPreview(cv, +cv.getAttribute("data-i")); });
  }
  var previewCache = {};
  function drawTrackPreview(cv, i) {
    var c = cv.getContext("2d"), pts = previewCache[i];
    if (!pts) { pts = previewCache[i] = smoothClosed(resampleClosed(TRACKS_RAW[i].pts, 6), 2, 2); }
    var bb = bboxOf(pts), w = cv.width, h = cv.height, sc = Math.min((w - 16) / (bb[2] - bb[0]), (h - 16) / (bb[3] - bb[1]));
    var ox = (w - (bb[2] - bb[0]) * sc) / 2 - bb[0] * sc, oy = (h - (bb[3] - bb[1]) * sc) / 2 - bb[1] * sc;
    c.clearRect(0, 0, w, h);
    c.lineJoin = "round"; c.lineCap = "round";
    c.beginPath(); pts.forEach(function (p, k) { var x = p[0] * sc + ox, y = p[1] * sc + oy; if (k) c.lineTo(x, y); else c.moveTo(x, y); }); c.closePath();
    c.strokeStyle = "rgba(255,255,255,0.95)"; c.lineWidth = 7; c.stroke();
    c.strokeStyle = LK.TRACKS[i].color; c.lineWidth = 4; c.stroke();
  }

  var soundBtn = $("soundBtn");
  function sfx(name) { try { if (window.LKSound) LKSound.play(name); } catch (e) {} }
  if (window.LKSound) {
    LKSound.onState(function (on) { soundBtn.classList.toggle("hidden", on); });
    var unlock = function () { LKSound.start(); };
    soundBtn.addEventListener("click", unlock);
    document.addEventListener("pointerdown", unlock);
    document.addEventListener("keydown", unlock);
    LKSound.start().then(function (ok) { if (!ok) soundBtn.classList.remove("hidden"); });
  }

  // ------------------------------------------------------------------ main loop
  var last = performance.now(), acc = 0, DT = 1 / 120, lastCount = -1;
  function frame(now) {
    var dt = Math.min(0.1, (now - last) / 1000); last = now;
    var steps = 0;
    autoQuality(dt);
    acc += dt * SIMSPEED;
    while (acc >= DT && steps < (TEST ? 200 : 40)) { tick(DT); acc -= DT; steps++; }
    if (steps >= (TEST ? 200 : 40)) acc = 0;
    V3.dt = dt;
    if (T && (S.phase === "countdown" || S.phase === "race" || S.phase === "heatend")) {
      render(now); drawMinimap(); renderHud();
    } else {
      renderIdle(now);
    }
    requestAnimationFrame(frame);
  }

  function tick(dt) {
    if (S.phase === "countdown") {
      S.phaseT -= dt;
      var n = Math.ceil(S.phaseT);
      if (n !== lastCount && n > 0) { lastCount = n; showCount(String(n)); sfx("beep"); }
      cars.forEach(function (p) { if (p.car) { p.car.vx = 0; p.car.vy = 0; } });
      if (rally()) { rallyIdle(dt); } else updateCamera(dt, false);
      if (S.phaseT <= 0) {
        lastCount = -1;
        setPhase("race", 0);
        showCount("GO!", true); sfx("go");
        humans().forEach(function (p) { ev(p, "go"); });
        syncAll();
      }
    } else if (S.phase === "race" && rally()) {
      tickRally(dt);
    } else if (S.phase === "race") {
      S.heatTime += dt;
      if (S.timeLeft > 0) {
        S.timeLeft -= dt;
        if (S.timeLeft <= 0) { S.timeLeft = 0; S.finalHeat = true; banner("Time is up", "FINAL HEAT", 2.4, "#ff5d6c"); sfx("final"); }
      }
      cars.forEach(function (p) { stepCar(p, dt); });
      collideCars();
      stepRockets(dt);
      stepParts(dt);
      updateCamera(dt, false);
      checkElims(dt);
      var alive = cars.filter(function (p) { return p.car && p.car.alive; });
      if (cars.length > 1 && alive.length <= 1) heatOver(alive[0] || lastOut());
      else if (cars.length > 1 && S.heatTime > CFG.heatMax) { var ld = leaderOf(); cars.forEach(function (q) { if (q !== ld && q.car && q.car.alive) eliminate(q, "time"); }); heatOver(ld); }
      else if (cars.length === 1 && S.timeLeft <= 0) endBattle(false);
      else if (!alive.length) heatOver(null);
    } else if (S.phase === "heatend") {
      S.phaseT -= dt;
      cars.forEach(function (p) { if (p.car && p.car.alive) stepCar(p, dt); });
      stepParts(dt);
      updateCamera(dt, false);
      if (S.phaseT <= 0) {
        if (S.finalHeat || S.timeLeft <= 0) { endBattle(false); return; }
        var w = S.lastWinner && S.lastWinner.car ? S.lastWinner.car.prog : (leaderOf() ? leaderOf().car.prog : 0);
        gridAt(w + 20, false);
        setPhase("countdown", CFG.regridCountdown);
        syncAll();
      }
    }
    if (skids.length) { skids.forEach(function (k) { k.a -= dt * 0.05; }); if (skids[0].a <= 0) skids = skids.filter(function (k) { return k.a > 0; }); }
  }
  function lastOut() {
    var best = null;
    cars.forEach(function (p) { if (p.car && (!best || p.car.outAt > best.car.outAt || (p.car.outAt === best.car.outAt && p.car.prog > best.car.prog))) best = p; });
    return best;
  }

  // Lobby background: slow flyover of the voted track
  var idleT = 0;
  function renderIdle(now) {
    var ti = S.phase === "results" && S.results ? S.results.track : S.nextTrack;
    if (!T || T.ti !== ti) { buildTrack(ti); if (!V3.on) prefetchTrack(T); }
    idleT += Math.min(0.05, V3.dt || 1 / 60);
    if (V3.on && !S.peek) { idle3d(now); return; }
    if (S.peek) { if (!T || T.ti !== (S.peek[3] || 0)) { buildTrack(S.peek[3] || 0); prefetchTrack(T); } cam.x = S.peek[0]; cam.y = S.peek[1]; cam.zoom = S.peek[2] || 1; cam.viewH = CFG.viewH / cam.zoom; render(now); return; }
    var p = trackPoint(idleT * 14);
    cam.x += (p.x - cam.x) * 0.05; cam.y += (p.y - cam.y) * 0.05; cam.viewH = 95; cam.zoom = CFG.viewH / cam.viewH;
    if (Math.hypot(p.x - cam.x, p.y - cam.y) > 300) { cam.x = p.x; cam.y = p.y; }
    render(now);
  }

  // ------------------------------------------------------------------ boot
  init3d();
  renderPanel();
  // ?demo=1 : CPU-only attract mode (no phones needed)
  if (QS.demo && QS.demo !== "0") {
    if (QS.mode) S.mode = QS.mode === "battle" ? 1 : 0; if (QS.wx) S.wx = clamp(+QS.wx || 0, 0, 4);
    var demoStart = function () { if (humans().length) return; if (V3.state === "loading") { setTimeout(demoStart, 300); return; } S.cpuMode = 2; S.lenIdx = 0; S.nextTrack = (+QS.track || 0) % LK.TRACKS.length; startBattle(); };
    setTimeout(demoStart, 1500);
    setInterval(function () { if (S.phase === "results" && !humans().length) { S.nextTrack = (S.trackIdx + 1) % LK.TRACKS.length; demoStart(); } }, 8000);
  }
  requestAnimationFrame(frame);

  if (TEST) {
    window.__lk = {
      S: S, CFG: CFG, players: players, DBG: DBG, get cars() { return cars; }, get T() { return T; }, cam: cam, V3: V3, RC: RC, rally: rally, projector: projector, views: function () { return RV; }, setPeek3: function (c) { V3.peek = c; }, tick: tick, startBattle: startBattle, onMessage: onMessage, order: order,
      buildTrack: buildTrack, trackPoint: trackPoint, MAP: MAP, peek: function (x, y, z, ti) { S.peek = x == null ? null : [x, y, z, ti]; }, giveItem: function (i, k) { var p = players[i]; p.item = k; sync(p); ev(p, "item", { item: k }); },
      fps: function () { return 0; }
    };
  }
})();
