// Walking a folder of music: what happens when parts of a drive are slow.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const L = require("../js/library.js");

L.isAudioName = (name) => /\.(mp3|flac)$/i.test(name);
L.mapP2p = (url) => url;
const { _collectUrls, _listDir } = L.Library.prototype;

// A walk of a drive with a stand-in for its listings. looked counts the times
// the sync screen was told the drive is still being looked for.
function walker(listDir) {
  const lib = Object.create(L.Library.prototype);
  lib.calls = [];
  lib.looked = 0;
  lib._looking = () => { lib.looked++; };
  lib._listDir = async (url) => { lib.calls.push(url); return listDir(url, lib.calls.filter((c) => c === url).length); };
  return lib;
}

// Runs a walk with the clock under the test's hand: each pause it takes is
// gone through at once, and how long they came to is added up.
const clocked = new WeakSet();
async function walk(t, lib, url, state) {
  if (!clocked.has(t)) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    clocked.add(t);
  }
  let waited = 0;
  let done = false;
  const out = _collectUrls.call(lib, url, state).finally(() => { done = true; });
  while (!done) {
    await new Promise((resolve) => setImmediate(resolve));
    if (done) break;
    t.mock.timers.tick(250);
    waited += 250;
  }
  return { found: await out, waited };
}

// A drive nobody has read before can time out on a deep folder while its
// parent answers. Those songs used to go missing until a Rescan.
test("a subfolder that fails to list is tried again", async (t) => {
  const lib = walker((url, tries) => {
    if (url === "hyper://drive/") return ["intro.mp3", "albums/"];
    if (url === "hyper://drive/albums/") {
      if (tries < 2) throw new Error("listing 500");
      return ["song.flac"];
    }
    throw new Error("unexpected " + url);
  });
  const state = {};
  const { found } = await walk(t, lib, "hyper://drive/", state);
  assert.deepEqual(found, ["hyper://drive/intro.mp3", "hyper://drive/albums/song.flac"]);
  assert.equal(state.partial, undefined);
});

// Two goes a second apart were not enough for a big folder of a drive this
// device had just found: the first import said "No songs found" and the
// second one worked.
test("a subfolder that never answers is asked four more times, longer apart", async (t) => {
  const lib = walker((url) => {
    if (url === "hyper://drive/") return ["intro.mp3", "lost/"];
    throw new Error("listing 500");
  });
  const state = {};
  const { found, waited } = await walk(t, lib, "hyper://drive/", state);
  assert.deepEqual(found, ["hyper://drive/intro.mp3"]);
  assert.equal(lib.calls.filter((c) => c === "hyper://drive/lost/").length, 5);
  assert.ok(waited >= 15000, `waited ${waited} ms`);
  assert.equal(state.partial, true);
  assert.equal(state.rootError, undefined);
  // Each pause told the sync screen the drive is still being looked for.
  assert.equal(lib.looked, 4);
});

// The folders listed in the meantime count towards a retry's pause, so a big
// drive with one slow folder is not held up by it.
test("a retry waits only for what is left of its pause", async (t) => {
  const folders = Array.from({ length: 8 }, (_, i) => `d${i}/`);
  const lib = walker((url, tries) => {
    if (url === "hyper://drive/") return ["slow/", ...folders];
    if (url === "hyper://drive/slow/") {
      if (tries < 2) throw new Error("listing 500");
      return ["late.mp3"];
    }
    return [];
  });
  // Each folder takes half a second to list.
  const listDir = lib._listDir;
  lib._listDir = (url) => new Promise((resolve) => setTimeout(resolve, 500)).then(() => listDir(url));
  const { found, waited } = await walk(t, lib, "hyper://drive/", {});
  assert.deepEqual(found, ["hyper://drive/slow/late.mp3"]);
  assert.equal(lib.looked, 0);
  assert.ok(waited <= 6000, `waited ${waited} ms`);
});

test("a drive slow to answer is said to be looked for after five seconds", async (t) => {
  const lib = walker(() => ["a.mp3"]);
  const listDir = lib._listDir;
  lib._listDir = (url) => new Promise((resolve) => setTimeout(resolve, 12000)).then(() => listDir(url));
  const { found } = await walk(t, lib, "hyper://drive/", {});
  assert.deepEqual(found, ["hyper://drive/a.mp3"]);
  assert.equal(lib.looked, 1);

  const quick = walker(() => ["a.mp3"]);
  await walk(t, quick, "hyper://drive/", {});
  assert.equal(quick.looked, 0);
});

// A folder with an index.html or README.md in it answered with that file, so
// its songs were never seen.
test("hyper folders are listed with noResolve", async () => {
  const seen = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    seen.push(url);
    return new Response(JSON.stringify(["a.mp3"]), { headers: { "content-type": "application/json" } });
  };
  try {
    assert.deepEqual(await _listDir.call({}, "hyper://drive/music/"), ["a.mp3"]);
    assert.deepEqual(await _listDir.call({}, "http://host/music/"), ["a.mp3"]);
  } finally {
    global.fetch = original;
  }
  assert.deepEqual(seen, ["hyper://drive/music/?noResolve", "http://host/music/"]);
});

// Upload Files handed the dialog a bare count, which it read as nothing found:
// "No new songs found" came up for songs it had just added.
test("an upload says how many songs were new and how many it found", async () => {
  L.readTags = async () => ({ title: "t" });
  L.fileSource = (f) => f;
  const saved = [];
  const lib = {
    tracks: new Map(),
    _mkTrack: (id) => ({ id }),
    async _saveTrack(track) { saved.push(track.id); this.tracks.set(track.id, track); },
    _emitProgress() {},
    _invalidate() {},
  };
  const file = (name) => ({ name, size: 1, lastModified: 1 });

  const first = await L.Library.prototype.addFiles.call(lib, [file("a.mp3"), file("notes.txt")]);
  assert.deepEqual(first, { added: 1, found: 1 });

  const again = await L.Library.prototype.addFiles.call(lib, [file("a.mp3"), file("b.flac")]);
  assert.deepEqual(again, { added: 1, found: 2 });

  assert.deepEqual(await L.Library.prototype.addFiles.call(lib, [file("cover.jpg")]), { added: 0, found: 0 });
  assert.equal(saved.length, 2);
});

// An import of a link, with the walk and the reads stood in for.
function importer({ files = [], state = {}, imported = files } = {}) {
  const lib = Object.create(L.Library.prototype);
  lib.sources = [];
  lib.playlists = new Map();
  lib.made = [];
  lib.kept = [];
  lib.db = null;
  lib.resolveShared = async (url, out) => {
    Object.assign(out, state);
    const segs = url.split("/").filter(Boolean);
    return { url, name: decodeURIComponent(segs[segs.length - 1]), files };
  };
  lib._importUrls = async () => ({ added: imported.length, ids: imported.map((u) => "u" + u), unreachable: files.length - imported.length });
  lib._rememberSource = async (url) => { if (!lib.sources.some((s) => s.url === url)) lib.sources.push({ url }); };
  lib.markSourceKept = async (url) => { lib.kept.push(url); };
  lib.createPlaylist = async (name, opts) => {
    const pl = { id: "p" + lib.playlists.size, name, trackIds: [], ...opts };
    lib.playlists.set(pl.id, pl);
    lib.made.push(name);
    return pl;
  };
  lib._savePlaylist = async () => {};
  return lib;
}

// "No songs found" came up for a folder of 500 songs whose subfolders had
// not answered yet. Only a folder that answered with no songs says that.
test("a folder whose songs did not answer is unreachable, not empty", async () => {
  const lib = importer({ state: { partial: true } });
  await assert.rejects(lib.addUrl("hyper://drive/just%20again/"), (err) => err.code === "UNREACHABLE" && err.url === "hyper://drive/just%20again/");
  const root = importer({ state: { rootError: new Error("listing 404") } });
  await assert.rejects(root.addUrl("hyper://drive/"), { code: "UNREACHABLE" });
  const empty = importer();
  await assert.rejects(empty.addUrl("hyper://drive/notes/"), { code: "EMPTY" });
  const unread = importer({ files: ["hyper://drive/a.mp3"], imported: [] });
  await assert.rejects(unread.addUrl("hyper://drive/"), { code: "UNREACHABLE" });
});

// "Keep On This Device" lives on a playlist, and a hyper:// link from Open
// URL made none, so it was never offered for one.
test("a drive's folder goes under a playlist of its name, made once", async (t) => {
  t.after(() => { delete global.window; });
  global.window = {};
  const files = ["hyper://drive/just%20again/a.mp3", "hyper://drive/just%20again/b.mp3"];
  const lib = importer({ files });
  assert.deepEqual(await lib.addUrl("hyper://drive/just%20again/"), { added: 2, found: 2, partial: false });
  assert.deepEqual(lib.made, ["just again"]);
  const pl = [...lib.playlists.values()][0];
  assert.equal(pl.sourceUrl, "hyper://drive/just%20again/");
  assert.deepEqual(pl.trackIds, files.map((u) => "u" + u));

  // Again, and from Rescan: the same playlist, nothing made twice.
  await lib.addUrl("hyper://drive/just%20again/");
  await lib.addUrl("hyper://drive/just%20again/", { remember: false });
  assert.deepEqual(lib.made, ["just again"]);

  // A Rescan never brings back a playlist that was deleted.
  lib.playlists.clear();
  await lib.addUrl("hyper://drive/just%20again/", { remember: false });
  assert.deepEqual(lib.made, ["just again"]);

  // One song is not a folder, and an http folder cannot be kept.
  const one = importer({ files: ["hyper://drive/a.mp3"] });
  await one.addUrl("hyper://drive/a.mp3");
  const web = importer({ files: ["https://example.com/music/a.mp3"] });
  await web.addUrl("https://example.com/music/");
  assert.deepEqual([...one.made, ...web.made], []);
});

// The playlist an import makes is named after its folder, and a whole drive,
// which has no name but its key, gets the name a shared playlist gets.
test("a folder's playlist takes the folder's name, a drive's a plain one", async (t) => {
  const original = global.fetch;
  t.after(() => { global.fetch = original; });
  global.fetch = async () => new Response("", { status: 404 });
  const lib = Object.create(L.Library.prototype);
  lib._looking = () => {};
  lib._collectUrls = async () => ["x.mp3"];
  const name = async (url) => (await lib.resolveShared(url)).name;
  assert.equal(await name("hyper://ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u/just%20again/"), "just again");
  assert.equal(await name("hyper://drive/music/disc%202"), "disc 2");
  assert.equal(await name("hyper://ybndrfg8ejkmcpqxot1uwisza345h769ybndrfg8ejkmcpqxot1u/"), "Shared Playlist");
  assert.equal(await name("hyper://drive"), "Shared Playlist");
});

// PeerSky on a phone keeps every imported drive and lists it in its settings.
// On a desktop, where nothing lists it, a folder is kept when asked.
test("only a host that lists kept folders keeps an import on its own", async (t) => {
  t.after(() => { delete global.window; });
  const asked = [];
  const keep = async (url) => { asked.push(url); return { ok: true }; };
  global.window = { peerskyKeepOffline: keep, peerskyKeepSongs: async () => ({ ok: true }) };
  const desktop = importer({ files: ["hyper://drive/music/a.mp3"] });
  await desktop.addUrl("hyper://drive/music/");
  global.window = { peerskyKeepOffline: keep, peerskyKeptFolders: async () => ({ ok: true, kept: [] }) };
  const phone = importer({ files: ["hyper://drive/music/a.mp3"] });
  await phone.addUrl("hyper://drive/music/");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(asked, ["hyper://drive/music/"]);
  assert.deepEqual(phone.kept, ["hyper://drive/music/"]);
  assert.deepEqual(desktop.kept, []);
});

// A shared playlist whose drive did not answer said "No new songs found".
test("a shared playlist whose drive did not answer says so, as a link does", async () => {
  const lib = importer({ state: { rootError: new Error("listing 404") } });
  await assert.rejects(lib.importShared("hyper://drive/trip/"), { code: "UNREACHABLE", url: "hyper://drive/trip/" });
  const unread = importer({ files: ["hyper://drive/trip/a.mp3"], imported: [] });
  await assert.rejects(unread.importShared("hyper://drive/trip/"), { code: "UNREACHABLE" });
  const empty = importer();
  await assert.rejects(empty.importShared("hyper://drive/trip/"), { code: "EMPTY" });
  const fine = importer({ files: ["hyper://drive/trip/a.mp3"] });
  const res = await fine.importShared("hyper://drive/trip/");
  assert.equal(res.playlist.name, "trip");
  assert.deepEqual(fine.sources, [{ url: "hyper://drive/trip/" }]);
});
