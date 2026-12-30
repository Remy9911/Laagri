/* Laagri Rally — phone controller (AirConsole controller.html) */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var ac = new AirConsole({ orientation: AirConsole.ORIENTATION_LANDSCAPE, translation: false });
  var views = { wait: $("vWait"), full: $("vFull"), lobby: $("vLobby"), race: $("vRace") };
  var st = { view: "wait", vote: -1, ready: false, last: null, inp: { l: 0, r: 0, b: 0, s: 0, h: 0 }, item: null, rally: false };

  function show(name) {
    Object.keys(views).forEach(function (k) { views[k].classList.toggle("hidden", k !== name); });
    if (name !== "race") releaseAll();
    st.view = name;
  }
  function buzz(ms) {
    try { if (ac.vibrate) { ac.vibrate(Math.min(ms, 600)); return; } } catch (e) {}
    try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
  }
  function setMe(d) {
    document.documentElement.style.setProperty("--me", d.color || "#3d8bff");
    document.documentElement.style.setProperty("--medark", d.dark || "#1f56b3");
  }
  function press(el) {
    // touchstart+pointerdown both fire on phones; use pointer events only
    return function (fn) { el.addEventListener("pointerdown", function (e) { e.preventDefault(); fn(e); }); };
  }

  // ---------------------------------------------------------------- lobby
  var tracksEl = $("tracks");
  LK.TRACKS.forEach(function (t, i) {
    var el = document.createElement("div");
    el.className = "trk";
    el.innerHTML = '<div class="check">✓</div><div class="sw" style="background:' + t.color + '"></div><div class="tt"><div class="tn">' + t.name + '</div><div class="td">' + t.short + '</div></div><div class="cnt">0</div>';
    el.addEventListener("click", function () { st.vote = i; ac.message(AirConsole.SCREEN, { t: "vote", track: i }); renderTracks(); buzz(15); });
    tracksEl.appendChild(el);
  });
  function renderTracks() {
    var d = st.last || {};
    for (var i = 0; i < tracksEl.children.length; i++) {
      var c = tracksEl.children[i];
      c.classList.toggle("mine", i === st.vote);
      c.style.borderColor = i === st.vote ? LK.TRACKS[i].color : "transparent";
      c.querySelector(".cnt").textContent = (d.counts && d.counts[i]) || 0;
      var tag = c.querySelector(".tag");
      if (i === d.next) { if (!tag) { tag = document.createElement("div"); tag.className = "tag"; tag.textContent = "NEXT"; c.appendChild(tag); } }
      else if (tag) tag.remove();
    }
  }
  function seg(el, labels, cur, key) {
    el.innerHTML = "";
    labels.forEach(function (lb, i) {
      var b = document.createElement("button"); b.type = "button"; b.textContent = lb; if (i === cur) b.className = "on";
      b.addEventListener("click", function () { var m = { t: "set" }; m[key] = i; ac.message(AirConsole.SCREEN, m); buzz(12); });
      el.appendChild(b);
    });
  }
  var readyBtn = $("readyBtn");
  function showLobby(d) {
    setMe(d);
    $("lCar").innerHTML = LK.carSvg(d.color, d.dark);
    $("lName").textContent = d.name + (d.host ? " · host" : "");
    if (typeof d.vote === "number") st.vote = d.vote;
    var title, sub;
    if (d.results) {
      title = d.title; sub = "Vote the next track and tap READY";
      $("resList").innerHTML = d.results.map(function (r, i) {
        return '<div class="rrow' + (r.me ? " me" : "") + '"><span class="pl">' + (i + 1) + '</span><span class="dot" style="background:' + r.c + '"></span><span class="nm">' + LK.escapeHtml(r.n) + (r.cpu ? " (CPU)" : "") + '</span><span class="w">' + r.w + "</span></div>";
      }).join("");
    } else {
      title = d.players < d.need ? "Waiting for drivers" : "Get ready!";
      sub = d.bw ? d.bw + " win" + (d.bw > 1 ? "s" : "") + " tonight" : "Pick a track and tap READY";
    }
    $("resWrap").classList.toggle("hidden", !d.results);
    $("lTitle").textContent = title;
    $("lTitle").classList.toggle("gold", !!d.won);
    $("lSub").textContent = sub;
    $("hostBox").classList.toggle("hidden", !d.host);
    if (d.host) {
      seg($("segMode"), d.can3d ? ["RALLY", "BATTLE"] : ["RALLY (no 3D)", "BATTLE"], d.mode, "mode");
      seg($("segLen"), d.mode === 0 ? ["1 lap", "2 laps", "3 laps"] : LK.LENGTHS.map(function (m) { return m + " min"; }), d.len, "len");
      seg($("segWx"), ["Surprise", "Summer", "Evening", "Night", "Winter"], d.wx || 0, "wx");
      seg($("segCpu"), ["No CPU", "CPU to 4", "CPU to 8"], d.cpu, "cpu");
    }
    $("setInfo").textContent = (d.mode === 0 ? "Rally " + (d.len + 1) + (d.len ? " laps" : " lap") : "Battle " + LK.LENGTHS[d.len] + " min") + " · " + LK.WX[d.wx || 0] + " · " + ["no CPU drivers", "CPU fills to 4 cars", "CPU fills to 8 cars"][d.cpu] + (d.host ? "" : " · host: " + d.hostName);
    st.ready = !!d.ready;
    readyBtn.classList.toggle("done", st.ready);
    readyBtn.querySelector("span").textContent = st.ready ? (d.players < d.need ? "Ready — need " + d.need + " drivers" : "Ready — waiting for others") : "READY";
    renderTracks();
    show("lobby");
  }
  press(readyBtn)(function () {
    if (st.ready) return;
    st.ready = true; ac.message(AirConsole.SCREEN, { t: "ready" });
    readyBtn.classList.add("done"); readyBtn.querySelector("span").textContent = "Ready — waiting for others";
    buzz(30);
  });

  // ---------------------------------------------------------------- driving
  var padL = $("padL"), padR = $("padR"), steer = $("steer"), btnBrake = $("btnBrake"), btnBoost = $("btnBoost");
  var steerPtrs = {}, brakePtrs = {};
  // rally: analogue steering, sent at most ~14 times a second (always sends the last position)
  var ana = 0, anaT = 0, anaTimer = null, handPtrs = {}, knob = $("knob"), wheelEl = $("wheel");
  function sendRally(force) {
    var s = keys.l || keys.r ? (keys.r ? 1 : 0) - (keys.l ? 1 : 0) : ana, b = Object.keys(brakePtrs).length || keys.b ? 1 : 0, h = Object.keys(handPtrs).length || keys.h ? 1 : 0, now = performance.now();
    knob.style.left = 50 + s * 34 + "%"; knob.style.transform = "rotate(" + s * 100 + "deg)"; btnBrake.classList.toggle("on", !!b); btnBoost.classList.toggle("on", !!h);
    s = Math.round(s * 20) / 20; var btn = b !== st.inp.b || h !== st.inp.h; if (s === st.inp.s && !btn) return;
    if (!force && !btn && now - anaT < 70) { if (!anaTimer) anaTimer = setTimeout(function () { anaTimer = null; sendRally(true); }, 72 - (now - anaT)); return; }
    anaT = now; st.inp = { l: s < -0.3 ? 1 : 0, r: s > 0.3 ? 1 : 0, b: b, s: s, h: h }; ac.message(AirConsole.SCREEN, { t: "in", l: st.inp.l, r: st.inp.r, b: b, s: s, h: h });
  }
  function anaAt(x) { var rc = wheelEl.getBoundingClientRect(), v = (x - rc.left - rc.width / 2) / (rc.width * 0.38); v = Math.max(-1, Math.min(1, v)); return Math.abs(v) < 0.04 ? 0 : (v < 0 ? -1 : 1) * Math.pow(Math.abs(v), 1.25); }
  function sendInput() {
    if (st.rally) { sendRally(); return; }
    var l = 0, r = 0, k;
    for (k in steerPtrs) { if (steerPtrs[k] === "l") l = 1; else r = 1; }
    var b = Object.keys(brakePtrs).length ? 1 : 0;
    if (keys.l) l = 1; if (keys.r) r = 1; if (keys.b) b = 1;
    padL.classList.toggle("on", !!l); padR.classList.toggle("on", !!r); btnBrake.classList.toggle("on", !!b);
    if (l !== st.inp.l || r !== st.inp.r || b !== st.inp.b) {
      st.inp = { l: l, r: r, b: b, s: r - l, h: 0 };
      ac.message(AirConsole.SCREEN, { t: "in", l: l, r: r, b: b });
    }
  }
  function sideAt(x) { var rc = steer.getBoundingClientRect(); return x < rc.left + rc.width / 2 ? "l" : "r"; }
  steer.addEventListener("pointerdown", function (e) {
    e.preventDefault(); try { steer.setPointerCapture(e.pointerId); } catch (er) {}
    if (st.rally) { ana = anaAt(e.clientX); steerPtrs[e.pointerId] = "a"; sendRally(); return; }
    steerPtrs[e.pointerId] = sideAt(e.clientX); sendInput(); buzz(8);
  });
  steer.addEventListener("pointermove", function (e) {
    if (!(e.pointerId in steerPtrs)) return;
    if (st.rally) { ana = anaAt(e.clientX); sendRally(); return; }
    var s = sideAt(e.clientX); if (s !== steerPtrs[e.pointerId]) { steerPtrs[e.pointerId] = s; sendInput(); }
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(function (n) {
    steer.addEventListener(n, function (e) { if (e.pointerId in steerPtrs) { delete steerPtrs[e.pointerId]; if (!Object.keys(steerPtrs).length) ana = 0; sendInput(); } });
    btnBoost.addEventListener(n, function (e) { if (e.pointerId in handPtrs) { delete handPtrs[e.pointerId]; sendInput(); } });
    btnBrake.addEventListener(n, function (e) { if (e.pointerId in brakePtrs) { delete brakePtrs[e.pointerId]; sendInput(); } });
  });
  btnBrake.addEventListener("pointerdown", function (e) {
    e.preventDefault(); try { btnBrake.setPointerCapture(e.pointerId); } catch (er) {}
    brakePtrs[e.pointerId] = 1; sendInput(); buzz(10);
  });
  $("camBtn").addEventListener("pointerdown", function (e) { e.preventDefault(); ac.message(AirConsole.SCREEN, { t: "cam" }); buzz(12); });
  btnBoost.addEventListener("pointerdown", function (e) {
    e.preventDefault();
    if (st.rally) { try { btnBoost.setPointerCapture(e.pointerId); } catch (er) {} handPtrs[e.pointerId] = 1; sendInput(); buzz(15); return; }
    if (!st.item) { buzz(5); return; }
    ac.message(AirConsole.SCREEN, { t: "use" });
    btnBoost.classList.add("on"); setTimeout(function () { btnBoost.classList.remove("on"); }, 120);
    buzz(25);
  });
  function releaseAll() { steerPtrs = {}; brakePtrs = {}; handPtrs = {}; ana = 0; keys = {}; knob.style.left = "50%"; knob.style.transform = ""; btnBoost.classList.remove("on"); if (st.inp.l || st.inp.r || st.inp.b || st.inp.s || st.inp.h) { st.inp = { l: 0, r: 0, b: 0, s: 0, h: 0 }; try { ac.message(AirConsole.SCREEN, { t: "in", l: 0, r: 0, b: 0, s: 0, h: 0 }); } catch (e) {} } padL.classList.remove("on"); padR.classList.remove("on"); btnBrake.classList.remove("on"); }
  window.addEventListener("blur", function () { if (st.view === "race") { steerPtrs = {}; brakePtrs = {}; handPtrs = {}; ana = 0; keys = {}; sendInput(); } });

  // keyboard for testing on a computer: arrows, space = brake, enter/up = boost
  var keys = {};
  window.addEventListener("keydown", function (e) {
    if (st.view !== "race") return;
    if (e.key === "ArrowLeft" || e.key === "a") keys.l = 1;
    else if (e.key === "ArrowRight" || e.key === "d") keys.r = 1;
    else if (e.key === " " || e.key === "ArrowDown" || e.key === "s") keys.b = 1;
    else if (st.rally && (e.key === "Shift" || e.key === "h")) keys.h = 1;
    else if ((e.key === "Enter" || e.key === "ArrowUp" || e.key === "w") && !e.repeat && st.item) ac.message(AirConsole.SCREEN, { t: "use" });
    else return;
    e.preventDefault(); sendInput();
  });
  window.addEventListener("keyup", function (e) {
    if (e.key === "ArrowLeft" || e.key === "a") delete keys.l;
    else if (e.key === "ArrowRight" || e.key === "d") delete keys.r;
    else if (e.key === " " || e.key === "ArrowDown" || e.key === "s") delete keys.b;
    else if (e.key === "Shift" || e.key === "h" || e.key === "H") delete keys.h;
    else return;
    sendInput();
  });

  function setItem(it) {
    st.item = it || null;
    var box = $("rItem"), info = it ? LK.ITEMS[it] : null;
    box.classList.toggle("has", !!info);
    box.style.setProperty("--ic", info ? info.color : "transparent");
    $("rItemIc").innerHTML = LK.ICONS[it || "none"];
    $("rItemName").textContent = info ? info.name : "NO ITEM";
    $("rHint").innerHTML = info ? "Tap <b>BOOST</b>: " + info.desc.toLowerCase() : "Grab a <b>?</b> box";
    $("boostIc").innerHTML = st.rally ? LK.ICONS.hand : LK.ICONS[it || "turbo"];
    $("boostTx").textContent = st.rally ? "HANDBRAKE" : "BOOST";
    btnBoost.classList.toggle("empty", !info && !st.rally);
  }
  function cover(big, sub, win) {
    var c = $("cover");
    if (!big) { c.classList.add("hidden"); return; }
    $("coverBig").textContent = big; $("coverSub").textContent = sub || "";
    c.classList.toggle("win", !!win); c.classList.remove("hidden");
  }
  function setPos(n, of) { $("rPos").innerHTML = n ? n + "<small>/" + of + "</small>" : ""; }
  function showRace(d) {
    setMe(d);
    if (st.rally !== (d.mode === 0)) { releaseAll(); st.rally = d.mode === 0; views.race.classList.toggle("rally", st.rally); }
    if (st.rally) {
      $("rName").textContent = d.name; $("rWins").textContent = "Lap " + (d.lap || 1) + " / " + d.laps; setPos(d.pos, d.of); setItem(null);
      if (d.waiting) cover("Next race", "You'll be on the grid when this race ends."); else if (d.fin) cover("Finished!", d.fin + " — watch the TV"); else cover(null);
      $("danger").classList.add("hidden"); show("race"); return;
    }
    $("rName").textContent = d.name;
    $("rWins").textContent = "Heat " + d.heat + " · " + d.wins + " heat win" + (d.wins === 1 ? "" : "s");
    setItem(d.item);
    if (d.waiting) cover("Next heat", "You'll be on the grid when this heat ends.");
    else if (d.heatend && d.wonHeat) cover("You win the heat!", d.wins + " heat win" + (d.wins === 1 ? "" : "s") + " — next heat starts soon", true);
    else if (d.heatend) cover("Heat over", (d.winnerName ? d.winnerName + " won the heat" : "Nobody survived") + " — next heat soon.");
    else if (d.out) cover("You're out!", "Watch the TV — next heat soon.");
    else cover(null);
    if (st.view !== "race") { $("danger").classList.add("hidden"); }
    show("race");
  }
  var hintTimer = null;
  function hint(text) {
    var h = $("rHint"), keep = h.innerHTML;
    h.innerHTML = "<b>" + LK.escapeHtml(text) + "</b>"; h.classList.add("alert");
    clearTimeout(hintTimer); hintTimer = setTimeout(function () { h.classList.remove("alert"); setItem(st.item); }, 1400);
  }
  var dangerTimer = null;
  function flash(color) { var f = $("flash"); f.style.background = color; f.classList.remove("go"); void f.offsetWidth; f.classList.add("go"); }
  function onEvent(d) {
    switch (d.e) {
      case "go": flash("rgba(93,240,154,0.7)"); buzz(60); break;
      case "item": setItem(d.item); flash(LK.ITEMS[d.item].color); buzz(40); break;
      case "used": setItem(null); break;
      case "hit": flash("rgba(255,80,80,0.75)"); buzz(220); if (d.what === "ped") hint("Don't touch the pedestrians!"); else if (d.what === "rocket") hint("Rocket hit!"); else if (d.what === "oil") hint("Oil slick!"); break;
      case "rescue": flash("rgba(40,180,255,0.6)"); buzz(80); hint("CATCH-UP BOOST!"); break;
      case "jump": buzz(40); break;
      case "pos": setPos(d.n, d.of); break;
      case "bump": buzz(Math.min(250, 40 + d.v * 14)); break;
      case "lap": flash("rgba(255,207,74,0.6)"); buzz(120); break;
      case "reset": buzz(60); hint("Back on the road"); break;
      case "finish": releaseAll(); cover(d.place === 1 ? "You win!" : "Finished " + d.place + (d.place === 2 ? "nd" : d.place === 3 ? "rd" : "th"), d.t, d.place === 1); flash("rgba(255,207,74,0.9)"); buzz(400); break;
      case "shieldsaved": flash("rgba(46,196,255,0.7)"); buzz(60); break;
      case "danger":
        $("danger").classList.remove("hidden"); buzz(90);
        clearTimeout(dangerTimer); dangerTimer = setTimeout(function () { $("danger").classList.add("hidden"); }, 1300); break;
      case "out": releaseAll(); $("danger").classList.add("hidden"); cover("You're out!", "Watch the TV — next heat soon."); buzz(350); break;
      case "heatwin": releaseAll(); cover("You win the heat!", d.wins + " heat win" + (d.wins === 1 ? "" : "s") + " — next heat starts soon", true); flash("rgba(255,207,74,0.8)"); buzz(300); break;
      case "heatlost": if (!$("cover").classList.contains("hidden") && $("coverBig").textContent === "You're out!") $("coverSub").textContent = d.name + " won the heat — next one soon."; break;
      case "champion": flash("rgba(255,207,74,0.9)"); buzz(500); break;
    }
  }

  ac.onMessage = function (from, d) {
    if (from !== AirConsole.SCREEN || !d) return;
    if (d.t === "view") {
      st.last = d;
      if (d.view === "full") show("full");
      else if (d.view === "lobby") showLobby(d);
      else if (d.view === "race") showRace(d);
    } else if (d.t === "ev") onEvent(d);
  };
  ac.onReady = function () { ac.message(AirConsole.SCREEN, { t: "hello" }); };
  setTimeout(function () { if (st.view === "wait") ac.message(AirConsole.SCREEN, { t: "hello" }); }, 1500);
  setTimeout(function () { if (st.view === "wait") ac.message(AirConsole.SCREEN, { t: "hello" }); }, 4000);
  setItem(null);
})();
