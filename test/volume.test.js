// The wheel's volume on Now Playing. An iPhone keeps a song in a web view at
// full volume whatever the page sets, so turning the wheel while a song played
// did nothing there. PeerSky on an iPhone offers window.peerskyVolume, which
// moves the phone's own volume; everywhere else the song's volume moves.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

// A window that can carry PeerSky's peersky-volume event.
function makeWindow(phone) {
  const target = new EventTarget();
  const win = {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
  };
  if (phone) win.peerskyVolume = phone;
  return win;
}

const moved = (volume) => global.window.dispatchEvent(new CustomEvent("peersky-volume", { detail: { volume } }));

function loadPT(phone) {
  global.window = makeWindow(phone);
  for (const file of ["../js/library.js", "../js/player.js"]) {
    delete require.cache[require.resolve(file)];
    require(file);
  }
  return global.window.PT;
}

function makePlayer(phone) {
  const PT = loadPT(phone);
  const audio = { volume: 1, paused: false, addEventListener() {} };
  const player = new PT.Player(audio, {});
  let events = 0;
  player.addEventListener("volume", () => events++);
  return { player, audio, events: () => events };
}

// A phone whose answers come when the test lets them.
function slowPhone(start = 0.5) {
  let level = start;
  const asked = [];
  const waiting = [];
  return {
    asked,
    level: () => level,
    change(step) {
      asked.push(Math.round(step * 100) / 100);
      return new Promise((resolve) => waiting.push(() => {
        level = Math.min(1, Math.max(0, level + step));
        resolve({ volume: level });
      }));
    },
    async answer() {
      while (waiting.length) {
        waiting.shift()();
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
  };
}

test("without PeerSky's phone volume, the wheel moves the song's volume, as before", async () => {
  const { player, audio, events } = makePlayer(null);
  await player.stepVolume(-0.05);
  assert.equal(Math.round(audio.volume * 100), 95);
  assert.equal(player.volume, audio.volume);
  await player.stepVolume(2);
  assert.equal(audio.volume, 1);
  assert.equal(events(), 2);
  await player.refreshVolume();
  assert.equal(events(), 2);
});

test("on an iPhone the wheel moves the phone's volume and shows where it is", async () => {
  const phone = slowPhone(0.5);
  const { player, audio, events } = makePlayer(phone);
  const turned = player.stepVolume(-0.05);
  await phone.answer();
  await turned;
  assert.deepEqual(phone.asked, [-0.05]);
  assert.equal(Math.round(player.volume * 100), 45);
  // The song's own volume stays where iOS holds it.
  assert.equal(audio.volume, 1);
  assert.equal(events(), 1);
});

test("turns that come while the phone answers are added together, none lost", async () => {
  const phone = slowPhone(0.5);
  const { player } = makePlayer(phone);
  const first = player.stepVolume(0.05);
  player.stepVolume(0.05);
  player.stepVolume(0.05);
  await phone.answer();
  await first;
  assert.deepEqual(phone.asked, [0.05, 0.1]);
  assert.equal(Math.round(player.volume * 100), 65);
  assert.equal(Math.round(phone.level() * 100), 65);
});

test("a phone with no volume to give leaves the song's volume to the wheel", async () => {
  const answers = [null, {}, { volume: "0.4" }, { volume: NaN }].map((a) => () => Promise.resolve(a));
  answers.push(() => Promise.reject(new Error("no slider")));
  for (const answer of answers) {
    const phone = { change: answer };
    const { player, audio } = makePlayer(phone);
    await player.stepVolume(-0.1);
    assert.equal(Math.round(audio.volume * 100), 90);
    assert.equal(player.volume, audio.volume);
  }
});

test("Now Playing reads the phone's volume before the wheel turns, and keeps it between 0 and 1", async () => {
  const asked = [];
  const { player, events } = makePlayer({ change: (step) => { asked.push(step); return Promise.resolve({ volume: 1.4 }); } });
  await player.refreshVolume();
  assert.deepEqual(asked, [0]);
  assert.equal(player.volume, 1);
  assert.equal(events(), 1);
});

test("Now Playing turns the wheel through the player, and paints the bar from the volume it answers", () => {
  const ui = read("js/ui.js");
  assert.match(ui, /ui\.player\.stepVolume\(dir \* 0\.05\);\n\s+this\._showVolume\(\);/);
  assert.match(ui, /_showVolume\(\) \{\n\s+if \(this\.mode === "scrub" \|\| this\.mode === "shuffle"\) return;\n\s+this\.mode = "vol";\n\s+this\.np\.classList\.add\("volmode"\);\n\s+this\.paintVolume\(\);/);
  assert.match(ui, /paintVolume\(\) \{\n\s+this\.els\.vfill\.style\.width = `\$\{ui\.player\.volume \* 100\}%`;/);
  assert.match(ui, /ui\.player\.addEventListener\("volume", onVolume\);/);
  assert.match(ui, /ui\.player\.removeEventListener\("volume", onVolume\)/);
  assert.doesNotMatch(ui, /ui\.player\.audio\.volume/);
});

test("Now Playing follows the phone's volume while it is open, and shows a move the wheel did not make", () => {
  const ui = read("js/ui.js");
  assert.match(ui, /this\.paintVolume\(\);\n\s+ui\.player\.followVolume\(true\);\n\s+ui\.player\.refreshVolume\(\);/);
  assert.match(ui, /\(\) => ui\.player\.followVolume\(false\),/);
  assert.match(ui, /if \(e && e\.detail && e\.detail\.moved\) this\._showVolume\(\);/);
});

test("followVolume asks PeerSky on an iPhone, and does nothing anywhere else", () => {
  const calls = [];
  const { player } = makePlayer({ change: () => Promise.resolve({ volume: 0.5 }), follow: (on) => calls.push(on) });
  player.followVolume(true);
  player.followVolume(false);
  player.followVolume("yes");
  assert.deepEqual(calls, [true, false, false]);
  // An older PeerSky without follow, and the desktop without either.
  assert.doesNotThrow(() => makePlayer({ change: () => Promise.resolve(null) }).player.followVolume(true));
  assert.doesNotThrow(() => makePlayer(null).player.followVolume(true));
  const { player: broken } = makePlayer({ change: () => Promise.resolve(null), follow: () => { throw new Error("gone"); } });
  assert.doesNotThrow(() => broken.followVolume(true));
});

test("the side buttons move the bar: PeerSky's peersky-volume event sets the phone's volume", () => {
  const { player, audio } = makePlayer({ change: () => Promise.resolve({ volume: 0.5 }), follow() {} });
  const seen = [];
  player.addEventListener("volume", (e) => seen.push(e.detail && e.detail.moved));
  moved(0.3125);
  assert.equal(player.volume, 0.3125);
  assert.equal(audio.volume, 1);
  moved(4);
  assert.equal(player.volume, 1);
  for (const bad of ["0.2", NaN, null, undefined, Infinity]) moved(bad);
  assert.equal(player.volume, 1);
  // A hair's move repaints the bar without showing it.
  moved(0.996);
  assert.equal(player.volume, 0.996);
  assert.deepEqual(seen, [true, true, false]);
});

test("a move heard while a turn waits for its answer leaves the turn the last word", async () => {
  const phone = slowPhone(0.5);
  const { player } = makePlayer(phone);
  const turned = player.stepVolume(-0.05);
  moved(0.9);
  await phone.answer();
  await turned;
  assert.equal(Math.round(player.volume * 100), 45);
});

test("without PeerSky's phone volume a peersky-volume event changes nothing", () => {
  const { player, audio, events } = makePlayer(null);
  moved(0.2);
  assert.equal(player.volume, audio.volume);
  assert.equal(events(), 0);
});
