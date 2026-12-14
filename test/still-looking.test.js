// A drive nobody has read yet can take a minute to answer. The first import of
// a big folder said "No songs found" and the second one worked. Now the sync
// screen says the drive is still being looked for, and the dialog says so in
// PeerSky's words and offers to try again.
const { test } = require("node:test");
const assert = require("node:assert/strict");

function loadPT() {
  global.window = {};
  for (const file of ["../assets/icons.js", "../js/library.js", "../js/player.js", "../js/ui.js"]) {
    delete require.cache[require.resolve(file)];
    require(file);
  }
  return global.window.PT;
}

// Just enough of an element for the sync screen: each part it looks up is
// made the first time and the same one after.
function fakeEl() {
  const parts = new Map();
  return {
    textContent: "",
    innerHTML: "",
    children: [],
    appendChild(child) { this.children.push(child); },
    querySelector(selector) {
      if (!parts.has(selector)) parts.set(selector, fakeEl());
      return parts.get(selector);
    },
  };
}

function setup(t, protocol = "peersky:") {
  const PT = loadPT();
  global.document = { createElement: () => fakeEl(), addEventListener() {}, hidden: false };
  global.location = { protocol };
  t.after(() => {
    delete global.document;
    delete global.location;
    delete global.window;
  });
  const lib = new PT.Library();
  const audio = { paused: true, currentTime: 0, volume: 1, addEventListener() {}, play: async () => {}, pause() {} };
  const player = new PT.Player(audio, { trackAudioUrl: async () => "blob:x", trackCover: async () => null });
  const wheel = new EventTarget();
  wheel.tick = () => {};
  const ui = new PT.UI({ body: null, sbTitle: null, library: lib, player, wheel, settings: {}, saveSettings: () => {} });
  ui._renderTop = () => {};
  const dialogs = [];
  ui.dialog = (opts) => dialogs.push(opts);
  ui.replaceAll({ name: "root" });
  return { ui, lib, dialogs };
}

const unreachable = (url) => Object.assign(new Error("url unreachable"), { code: "UNREACHABLE", url });
const STILL_LOOKING = "Still looking for this drive. New drives can take a minute to show up, so try again shortly.";

test("the sync screen says the drive is still being looked for", (t) => {
  const { ui, lib } = setup(t);
  const screen = ui.syncScreen("Syncing");
  const page = fakeEl();
  screen.render(page);
  const count = page.children[0].querySelector(".count");
  assert.equal(count.textContent, "Connecting…");
  lib.dispatchEvent(new CustomEvent("looking"));
  assert.equal(count.textContent, "Still looking for someone who has this drive.");
  lib.dispatchEvent(new CustomEvent("progress", { detail: { done: 1, total: 435 } }));
  assert.equal(count.textContent, "1 of 435");
  screen.destroy();
  lib.dispatchEvent(new CustomEvent("looking"));
  assert.equal(count.textContent, "1 of 435");
});

test("a drive that did not answer says so, and Try again runs the same import", async (t) => {
  const { ui, dialogs } = setup(t);
  let runs = 0;
  const importIt = async () => {
    runs++;
    if (runs === 1) throw unreachable("hyper://key/just%20again/");
    return { added: 435, found: 435 };
  };
  await ui.runImport(importIt, "Syncing");
  assert.equal(dialogs[0].msg, "Can't reach that URL");
  assert.equal(dialogs[0].sub, STILL_LOOKING);
  assert.deepEqual(dialogs[0].buttons.map((b) => b.label), ["Try again", "OK"]);
  await dialogs[0].buttons[0].action();
  assert.equal(runs, 2);
  assert.equal(dialogs[1].msg, "Added 435 songs");
  assert.equal(ui.top().name, "root");
});

test("an empty folder, other links and other browsers keep their own words", async (t) => {
  const { ui, dialogs } = setup(t);
  await ui.runImport(async () => { throw Object.assign(new Error("no audio found"), { code: "EMPTY", url: "hyper://key/notes/" }); });
  assert.equal(dialogs[0].msg, "No songs found");
  assert.deepEqual(dialogs[0].buttons.map((b) => b.label), ["OK"]);

  await ui.runImport(async () => { throw unreachable("ipfs://bafy/music/"); });
  assert.match(dialogs[1].sub, /^Nothing answered on ipfs:\/\//);
  assert.deepEqual(dialogs[1].buttons.map((b) => b.label), ["Try again", "OK"]);

  const outside = setup(t, "https:");
  await outside.ui.runImport(async () => { throw unreachable("hyper://key/music/"); });
  assert.match(outside.dialogs[0].sub, /^This browser does not speak hyper:\/\//);
  assert.deepEqual(outside.dialogs[0].buttons.map((b) => b.label), ["OK"]);
});
