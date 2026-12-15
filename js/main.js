// Boot. Wires the library, player, wheel and screens together.

(function () {
  "use strict";

  const PT = window.PT;
  const $ = (id) => document.getElementById(id);
  const { t, tp } = PT.i18n;

  // PeerSky may set its language after js/i18n.js ran and before this did.
  if (window.peerskyTunes) PT.i18n.setup(window.peerskyTunes);

  let stored = {};
  try { stored = JSON.parse(localStorage.getItem("peertunes-settings") || "{}"); } catch {}
  const settings = Object.assign(
    { clicker: true, haptics: true, shell: "silver", shuffle: false, repeat: "off", dim: true },
    stored,
  );
  const saveSettings = () => {
    try { localStorage.setItem("peertunes-settings", JSON.stringify(settings)); } catch {}
  };

  // shell swap also flips the page backdrop (white for silver, dark for black)
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  PT.applyShell = (black) => {
    document.body.classList.toggle("shell-black", black);
    if (metaTheme) metaTheme.setAttribute("content", black ? "#0b0c0f" : "#eef0f3");
  };
  PT.applyShell(settings.shell === "black");

  const library = new PT.Library();
  const player = new PT.Player($("audio"), library);
  const wheel = new PT.Wheel($("wheel"), $("wheel-center"));

  player.shuffle = settings.shuffle;
  player.repeat = settings.repeat;
  wheel.clicker = settings.clicker;
  wheel.haptics = settings.haptics;

  const ui = new PT.UI({
    body: $("screen-body"),
    sbTitle: $("sb-title"),
    library,
    player,
    wheel,
    settings,
    saveSettings,
  });

  // ---------- mount the shared glyphs from assets/icons.js ----------

  $("sb-play").innerHTML = PT.icons.play;
  $("sb-pause").innerHTML = PT.icons.pause;
  $("sb-bt").innerHTML = PT.icons.bt;
  $("sb-shuffle").innerHTML = PT.icons.shuffle;
  document.querySelector(".wz-menu").innerHTML = PT.icons.menu;
  document.querySelector(".wz-prev").innerHTML = PT.icons.prev;
  document.querySelector(".wz-next").innerHTML = PT.icons.next;
  document.querySelector(".wz-play").innerHTML = PT.icons.playpause;

  // ---------- language ----------

  // The language for fonts and screen readers, the way the screen reads
  // (right to left for some, while the wheel stays put), and the few words
  // written in index.html.
  function applyLanguage() {
    document.documentElement.lang = PT.i18n.language();
    $("screen").dir = PT.i18n.direction();
    $("wheel").setAttribute("aria-label", t("Wheel"));
    $("wheel-center").setAttribute("aria-label", t("Select"));
    $("drop-hint").firstElementChild.textContent = t("Drop music to sync");
  }
  applyLanguage();

  // PeerSky on a phone hands over another language while the page is open.
  // Every page is drawn again where it is, and the song plays on.
  PT.setLanguage = (config) => {
    PT.i18n.setup(config);
    applyLanguage();
    ui.retranslate();
  };

  // ---------- scale units: --u/--w are 1% of the element's height/width ----------

  function scaleUnits(el) {
    const apply = () => {
      const r = el.getBoundingClientRect();
      if (!r.height) return;
      el.style.setProperty("--u", r.height / 100 + "px");
      el.style.setProperty("--w", r.width / 100 + "px");
    };
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(apply).observe(el);
    else window.addEventListener("resize", apply);
    apply();
  }
  scaleUnits($("screen"));
  scaleUnits($("wheel"));

  // ---------- status bar ----------

  // Background tabs throttle timers, so the clock also resyncs on wake.
  let clockTimer = null;
  function tickClock() {
    const now = new Date();
    $("sb-clock").textContent = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    clearTimeout(clockTimer);
    const msToNextMinute = 60000 - (now.getSeconds() * 1000 + now.getMilliseconds());
    clockTimer = setTimeout(tickClock, Math.max(1000, msToNextMinute));
  }
  tickClock();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) tickClock();
  });
  window.addEventListener("focus", tickClock);
  window.addEventListener("pageshow", tickClock);

  // svg elements ignore the .hidden property, so toggle the attribute
  const show = (el, on) => { if (on) el.removeAttribute("hidden"); else el.setAttribute("hidden", ""); };

  // Shuffle shows in the status bar, next to Bluetooth, while it is on. Every
  // way of turning it on or off (Settings, Now Playing, a Shuffle row, Shuffle
  // Songs) ends in a state event.
  const showShuffle = () => show($("sb-shuffle"), player.shuffle);

  player.addEventListener("state", () => {
    show($("sb-play"), player.playing);
    show($("sb-pause"), player.current() && !player.playing);
    showShuffle();
  });
  showShuffle();

  // Show the bluetooth mark whenever sound is routed somewhere external. A host
  // that can see the route, like PeerSky on a phone, says so in
  // window.peerskyAudioRoute, because a WebView cannot list the outputs.
  async function updateBluetooth() {
    const el = $("sb-bt");
    const route = window.peerskyAudioRoute;
    if (route && typeof route.external === "boolean") {
      show(el, route.external);
      return;
    }
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
        show(el, false);
        return;
      }
      const devices = await navigator.mediaDevices.enumerateDevices();
      show(el, devices.some(PT.looksExternalAudioOutput));
    } catch {
      show(el, false);
    }
  }

  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener("devicechange", updateBluetooth);
  }
  window.addEventListener("peersky-audio-route", updateBluetooth);
  player.addEventListener("state", updateBluetooth);
  updateBluetooth();

  // ---------- the song you were on ----------

  // Kept apart: the queue changes now and then and can be long, the place in
  // the song changes every few seconds.
  const QUEUE_KEY = "peertunes-queue";
  const PLACE_KEY = "peertunes-place";
  const PLACE_EVERY_MS = 5000;
  const readSaved = (key) => {
    try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
  };
  // Nothing loaded yet, at start, is not a reason to forget the last song.
  const writeSaved = (key, value) => {
    if (!value) return;
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  };
  let placeSavedAt = 0;
  const savePlace = () => {
    placeSavedAt = performance.now();
    writeSaved(PLACE_KEY, player.savedPlace());
  };
  player.addEventListener("queuechange", () => writeSaved(QUEUE_KEY, player.savedQueue()));
  // An emptied library takes the song that was on with it, and it is not put
  // back after a restart either.
  library.addEventListener("cleared", () => {
    player.forget();
    try {
      localStorage.removeItem(QUEUE_KEY);
      localStorage.removeItem(PLACE_KEY);
    } catch {}
  });
  player.addEventListener("trackchange", savePlace);
  player.addEventListener("state", savePlace);
  player.addEventListener("time", () => {
    if (performance.now() - placeSavedAt > PLACE_EVERY_MS) savePlace();
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) savePlace(); });
  window.addEventListener("pagehide", savePlace);

  // Paused on the same song, at the same place, ready to play on.
  function restorePlayer() {
    try {
      player.restore(readSaved(QUEUE_KEY), readSaved(PLACE_KEY), (id) => library.tracks.get(id));
    } catch (err) {
      console.warn("could not put the last song back", err);
    }
  }

  // ---------- backlight dim ----------

  let dimTimer = null;
  function pokeBacklight() {
    $("screen").classList.remove("dim");
    clearTimeout(dimTimer);
    if (settings.dim) dimTimer = setTimeout(() => $("screen").classList.add("dim"), 25000);
  }
  ["pointerdown", "keydown", "wheel"].forEach((ev) => window.addEventListener(ev, pokeBacklight, { passive: true }));
  wheel.addEventListener("press", () => player.unlock());
  pokeBacklight();

  // ---------- imports ----------

  $("file-dir").addEventListener("change", (e) => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    if (files.length) ui.runImport(() => library.addFiles(files));
  });
  $("file-flat").addEventListener("change", (e) => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    if (files.length) ui.runImport(() => library.addFiles(files));
  });

  // drag a folder or files anywhere onto the page
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    document.body.classList.add("dropping");
  });
  window.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove("dropping"); }
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("dropping");
    const items = Array.from((e.dataTransfer && e.dataTransfer.items) || []);
    const files = await collectDropped(items, Array.from((e.dataTransfer && e.dataTransfer.files) || []));
    if (files.length) ui.runImport(() => library.addFiles(files));
  });

  async function collectDropped(items, fallbackFiles) {
    const out = [];
    const walkers = items
      .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
      .filter(Boolean)
      .map((entry) => walkEntry(entry, out));
    if (!walkers.length) return fallbackFiles;
    await Promise.all(walkers);
    return out;
  }

  function walkEntry(entry, out) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file((f) => { out.push(f); resolve(); }, resolve);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () => reader.readEntries(async (entries) => {
          if (!entries.length) return resolve();
          await Promise.all(entries.map((e2) => walkEntry(e2, out)));
          readBatch(); // readers return results in batches of 100
        }, resolve);
        readBatch();
      } else resolve();
    });
  }

  // ---------- shared links: peersky://p2p/peertunes/#playlist=<url> ----------

  function sharedSources() {
    const out = [];
    const re = /[#?&](?:playlist|src)=([^&]+)/g;
    for (const s of [location.hash, location.search]) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(s || ""))) {
        try {
          const u = decodeURIComponent(m[1]);
          if (PT.SOURCE_SCHEME.test(u) && !out.includes(u)) out.push(u);
        } catch {}
      }
    }
    return out;
  }

  // the recipient decides: keep it, listen once, or ignore it
  async function offerShared(urls, savedRoutes) {
    const openPlaylist = (pl) => {
      ui.push(ui.playlistsScreen());
      if (pl) ui.push(ui.playlistScreen(pl.id));
    };
    const existing = urls
      .map((u) => library.getPlaylists().find((p) => p.sourceUrl === u))
      .filter(Boolean);
    if (existing.length === urls.length) {
      // this share is already in the library, just open it
      openPlaylist(existing[0]);
      return;
    }
    ui.dialog({
      msg: t("Someone shared a playlist"),
      sub: urls.length > 1 ? `${urls[0]}  ${tp({ one: "(+{count} more)", other: "(+{count} more)" }, urls.length - 1)}` : urls[0],
      buttons: [
        {
          label: t("Import"), action: async () => {
            let first = null;
            await ui.runImport(async () => {
              let added = 0, found = 0, failed = null;
              for (const u of urls) {
                try {
                  const res = await library.importShared(u);
                  added += res.added;
                  found += res.found;
                  if (!first) first = res.playlist;
                } catch (err) {
                  console.warn(err);
                  failed = failed || err;
                }
              }
              // Nothing came in: say why, a drive not found yet included, as
              // an import of one link does, rather than "No new songs found".
              if (!added && !found && failed) throw failed;
              return { added, found };
            }, t("Syncing"));
            if (first) openPlaylist(first);
          },
        },
        {
          label: t("Play Only"), action: async () => {
            try {
              const tracks = [];
              await ui.runTask(async () => {
                for (const u of urls) {
                  try { tracks.push(...(await library.loadRemote(u)).tracks); } catch (err) { console.warn(err); }
                }
              }, t("Loading"));
              if (!tracks.length) throw new Error("empty");
              player.playContext(tracks, 0);
              ui.openNowPlaying();
            } catch {
              ui.dialog({ msg: t("Could not load playlist"), sub: t("Check the link and try again."), buttons: [{ label: t("OK") }] });
            }
          },
        },
        { label: t("Cancel"), action: () => ui.restoreRoutes(savedRoutes) },
      ],
      defaultSel: 1,
    });
  }

  // ---------- boot ----------

  // A host asking for a screen waits until the saved page is back.
  let bootDone = null;
  const booted = new Promise((resolve) => { bootDone = resolve; });

  async function boot() {
    const splash = document.createElement("div");
    splash.className = "splash";
    splash.innerHTML = `<div class="sp-in"><img src="${PT.DEFAULT_COVER}" alt=""><div class="name">PeerTunes</div></div>`;
    $("screen-body").appendChild(splash);

    // read the saved page before replaceAll wipes it
    const savedRoutes = ui.loadSavedRoutes();

    try {
      await library.open();
    } catch (err) {
      console.error("library failed to open", err);
    }
    // before the menu is drawn, so it offers Now Playing
    restorePlayer();
    ui.replaceAll(ui.rootScreen());
    // Folders removed from the device while PeerTunes was closed take their
    // songs with them. Not awaited: the host may take a moment to answer.
    PT.syncKeptFolders();

    setTimeout(() => {
      splash.classList.add("bye");
      setTimeout(() => splash.remove(), 520);
    }, 650);

    // A first visit hears what this is and how the wheel works before anything else.
    if (!PT.welcomeSeen()) await PT.showWelcome();

    const shared = sharedSources();
    if (shared.length) {
      await offerShared(shared, savedRoutes);
    } else {
      // ordinary refresh: go back to whatever page they were on
      ui.restoreRoutes(savedRoutes);
    }
  }
  // The host calls this after folders are removed on the device, so their
  // songs leave a library that is already open.
  PT.syncKeptFolders = () => library.syncKeptSources().catch((err) => {
    console.warn("could not check kept folders", err);
    return 0;
  });

  boot().catch((err) => console.error("boot failed", err)).finally(() => bootDone());

  // console + testing hooks, also handy for other p2p apps to script
  window.PeerTunes = {
    library, player, ui, wheel, settings,
    addFiles: (files) => ui.runImport(() => library.addFiles(files)),
    addUrl: (url) => ui.runImport(() => library.addUrl(url)),
    importShared: (url) => library.importShared(url),
    loadRemote: (url) => library.loadRemote(url),
    // Now Playing with this song ready, by its id. PeerSky's home screen
    // widget asks for the song it shows.
    openNowPlaying: (songId) => booted.then(() => ui.showSong(typeof songId === "string" ? songId : "")),
  };
})();
