// Delete Playlist sat under the last song, so a long playlist had to be
// scrolled to its end to find it. It is with the playlist's other actions now,
// above the songs, and still asks first.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const { fakeStorage, fakeIndexedDB } = require("./fake-storage.js");

function loadPT() {
  global.window = {};
  for (const file of ["../assets/icons.js", "../js/library.js", "../js/player.js", "../js/wheel.js", "../js/ui.js"]) {
    delete require.cache[require.resolve(file)];
    require(file);
  }
  return global.window.PT;
}

const SONGS = 300;

async function setup({ sourceUrl } = {}) {
  global.localStorage = fakeStorage();
  global.indexedDB = fakeIndexedDB();
  const PT = loadPT();
  const lib = new PT.Library();
  await lib.open();
  const mix = await lib.createPlaylist("Road Trip", { sourceUrl });
  for (let n = 1; n <= SONGS; n++) {
    await lib._saveTrack({ id: `s${n}`, kind: "file", title: `Song ${n}`, artist: "Band", album: "Record" }, null, null);
    await lib.addToPlaylist(mix.id, `s${n}`);
  }
  const wheel = { addEventListener() {}, tick() {} };
  const player = { addEventListener() {}, current: () => null };
  const ui = new PT.UI({ body: null, sbTitle: null, library: lib, player, wheel, settings: {}, saveSettings() {} });
  ui._renderTop = () => {};
  ui.dialogs = [];
  ui.dialog = (opts) => ui.dialogs.push(opts);
  ui.replaceAll({ name: "root" });
  const screen = ui.playlistScreen(mix.id);
  ui.push(screen);
  return { lib, ui, mix, screen };
}

const labels = (rows) => rows.map((r) => r.label);
const button = (opts, label) => opts.buttons.find((b) => b.label === label);

test("a long playlist has Delete Playlist with its actions, above the first song", async () => {
  const { screen } = await setup();
  const rows = screen.rows();
  assert.deepEqual(labels(rows.slice(0, screen.sel)),
    ["Shuffle", "Add Songs…", "Share This Playlist…", "Delete Playlist…"]);
  assert.equal(rows[screen.sel].label, "Song 1", "it still opens on the first song");
  assert.equal(rows.at(-1).label, `Song ${SONGS}`, "nothing comes after the last song");
  assert.equal(rows.filter((r) => r.label === "Delete Playlist…").length, 1);
});

test("Delete Playlist asks first, Cancel keeps it, Delete keeps the songs", async () => {
  const { lib, ui, mix, screen } = await setup();
  const del = screen.rows().find((r) => r.label === "Delete Playlist…");

  del.action();
  let ask = ui.dialogs.pop();
  assert.equal(ask.msg, "Delete Road Trip?");
  assert.equal(ask.sub, "The songs stay in your library.");
  assert.deepEqual(labels(ask.buttons), ["Delete", "Cancel"]);
  assert.equal(button(ask, "Cancel").action, undefined, "Cancel only closes the question");
  assert.ok(lib.playlist(mix.id));
  assert.equal(ui.top(), screen);

  del.action();
  ask = ui.dialogs.pop();
  await button(ask, "Delete").action();
  assert.equal(lib.playlist(mix.id), null);
  assert.equal(lib.tracks.size, SONGS, "the songs stay in the library");
  assert.equal(ui.top().name, "root", "the deleted playlist's page closes");
});

test("a shared playlist lists Keep On This Device before Delete Playlist", async () => {
  const { screen } = await setup({ sourceUrl: "hyper://key/road-trip/" });
  global.window.peerskyKeepOffline = async () => ({ ok: true, status: "downloading" });
  const rows = screen.rows();
  const firstSong = rows.findIndex((r) => r.label === "Song 1");
  assert.deepEqual(labels(rows.slice(firstSong - 2, firstSong)), ["Keep On This Device…", "Delete Playlist…"]);
});
