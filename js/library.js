// Music library. Keeps tracks, covers, playlists and uploaded audio blobs in
// IndexedDB so the library stays put between visits. Also handles publishing
// a share to a hyper:// drive and loading someone else's share.

(function (PT) {
  "use strict";

  // Names for what has none, in the language picked. Songs are often called
  // t here, so the words go through msg and tKey.
  const { msg, tKey, language } = PT.i18n || require("./i18n.js").i18n;
  const SHARED_PLAYLIST = msg("Shared Playlist");
  const SHARED_SONG = msg("Shared Song");
  const NEW_PLAYLIST = msg("New Playlist");
  const UNKNOWN_ALBUM = msg("Unknown Album");
  const UNKNOWN_ARTIST = msg("Unknown Artist");
  const UNKNOWN_GENRE = msg("Unknown Genre");

  const DB_NAME = "peertunes";
  const DB_VER = 2; // v2 adds the playlists store
  const MANIFEST_NAME = "playlist.json";

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36) + s.length.toString(36);
  }

  function idb(db, store, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const out = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve(out && "result" in out ? out.result : undefined);
      tx.onerror = () => reject(tx.error);
    });
  }

  const norm = (s) => (s || "").toLowerCase().trim();
  const sortName = (s) => norm(s).replace(/^the\s+/, "");

  // A search finds a song when every word typed is in its title, artist or
  // album, whatever the case and with or without accents: "beyonce" finds
  // Beyoncé. Only Latin accents go; marks other scripts need to spell a word
  // stay, so a word in Hindi still has to be that word.
  const searchText = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  function songMatches(track, query) {
    const words = searchText(query).split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const text = searchText([track && track.title, track && track.artist, track && track.album].join("\n"));
    return words.every((word) => text.includes(word));
  }
  const decodeSafe = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

  // ---------- share manifest (pure helpers, covered by tests) ----------

  // How many files are read at once while importing from a URL.
  const IMPORT_CONCURRENCY = 8;
  // How often a subfolder that failed to list is tried again: after 1, 2, 4
  // and 8 seconds, while the rest of the walk goes on. A folder deep in a
  // drive nobody has read yet can take that long to answer.
  const SUBFOLDER_RETRIES = 4;
  const SUBFOLDER_RETRY_MS = 1000;
  // A drive that has not answered by then is said to be looked for, which a
  // new one can take a minute to be.
  const LOOKING_AFTER_MS = 5000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // Nothing to import: a folder with no songs in it, or a drive that did not
  // answer, all of it or the folders its songs are in. Those are told apart,
  // since only the second is worth trying again.
  function importError(url, state) {
    const unanswered = Boolean(state && (state.rootError || state.partial));
    const err = new Error(unanswered ? "url unreachable" : "no audio found");
    err.code = unanswered ? "UNREACHABLE" : "EMPTY";
    err.url = url;
    return err;
  }

  // A folder of a drive, as opposed to one song in it: what can be filed
  // under a playlist and kept on the device.
  const isDriveFolder = (url) => /^hyper:\/\//i.test(url || "") && !PT.isAudioName(String(url).split(/[?#]/)[0]);

  function buildManifest(name, entries) {
    return {
      app: "peertunes",
      version: 1,
      name: (name || "").trim() || tKey(SHARED_PLAYLIST),
      files: entries.map((e) => ({
        file: e.file,
        title: e.title || "",
        artist: e.artist || "",
        album: e.album || "",
      })),
    };
  }

  function parseManifest(data) {
    if (!data || typeof data !== "object" || !Array.isArray(data.files)) return null;
    const files = data.files
      .filter((f) => f && typeof f.file === "string" && f.file.trim())
      .slice(0, 5000)
      .map((f) => ({
        file: f.file.trim(),
        title: typeof f.title === "string" ? f.title : "",
        artist: typeof f.artist === "string" ? f.artist : "",
        album: typeof f.album === "string" ? f.album : "",
      }));
    if (!files.length) return null;
    const name = typeof data.name === "string" && data.name.trim() ? data.name.trim().slice(0, 80) : tKey(SHARED_PLAYLIST);
    return { name, files };
  }

  // manifest entries are either absolute urls or names inside the folder
  // Returns the urls, and what the manifest says about each one. The names are
  // the whole point: with them there is nothing to read off the drive before a
  // playlist can be listed.
  function resolveManifestFiles(base, manifest) {
    const out = [];
    const meta = new Map();
    for (const f of manifest.files) {
      const p = f.file;
      let url;
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p)) {
        url = p;
      } else {
        const clean = p.replace(/^\.\//, "");
        if (clean.startsWith("/") || clean.split("/").some((seg) => seg === "..")) continue;
        url = base + clean.split("/").map(encodeURIComponent).join("/");
      }
      out.push(url);
      if (f.title) meta.set(url, { title: f.title, artist: f.artist || "", album: f.album || "" });
    }
    return { files: out, meta };
  }

  // pull direct children out of an html directory listing. Handles relative
  // names, Chrome-style absolute paths, and full urls, on any url scheme.
  function parseListingHtml(html, baseUrl) {
    let base;
    try { base = new URL(baseUrl); } catch { return []; }
    const basePath = base.pathname.endsWith("/") ? base.pathname : base.pathname + "/";
    const out = [];
    const seen = new Set();
    const re = /<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
    let m;
    while ((m = re.exec(html))) {
      const href = (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3] || "").trim();
      if (!href || href.startsWith("#") || href.startsWith("?")) continue;
      let u;
      try { u = new URL(href, base); } catch { continue; }
      // origin is "null" for p2p schemes, so compare protocol and host directly
      if (u.protocol !== base.protocol || u.host !== base.host || u.search) continue;
      let rest = u.pathname;
      if (!rest.startsWith(basePath) || rest === basePath) continue;
      rest = rest.slice(basePath.length);
      const dir = rest.endsWith("/");
      if (dir) rest = rest.slice(0, -1);
      if (!rest || rest.includes("/")) continue; // only direct children
      const name = decodeSafe(rest) + (dir ? "/" : "");
      if (!seen.has(name)) { seen.add(name); out.push(name); }
    }
    return out;
  }

  // The p2p schemes this page can read. A host that reads fewer says so in
  // window.peerskyProtocols: PeerSky Mobile reads hyper:// only.
  const P2P_SCHEMES = (() => {
    const host = typeof window !== "undefined" ? window.peerskyProtocols : null;
    const list = Array.isArray(host) ? host.filter((s) => /^(hyper|ipfs|ipns)$/.test(s)) : [];
    return list.length ? list : ["hyper", "ipfs", "ipns"];
  })();

  // What a scanned QR code may legitimately contain: a music source, or a
  // PeerTunes share link carrying one. Anything else is rejected rather than
  // handed to fetch, since a QR code is untrusted input.
  const SCANNABLE_SCHEME = new RegExp(`^(${P2P_SCHEMES.join("|")}|https?):\\/\\/`, "i");
  const MAX_SCANNED_URL_LENGTH = 4096;

  function readScannedUrl(text) {
    const raw = String(text || "").trim();
    if (!raw || raw.length > MAX_SCANNED_URL_LENGTH) return "";
    if (/[\s<>"'`\\]/.test(raw)) return "";

    // A share link wraps the real source in ?playlist= / #src=
    const wrapped = /[#?&](?:playlist|src)=([^&]+)/.exec(raw);
    if (wrapped) {
      let inner = "";
      try { inner = decodeURIComponent(wrapped[1]); } catch { return ""; }
      return SCANNABLE_SCHEME.test(inner) ? inner : "";
    }

    return SCANNABLE_SCHEME.test(raw) ? raw : "";
  }

  // ---- songs kept on the device (pure, covered by tests) ----

  // Only a song in a hyper:// drive can be kept by the host. One added from
  // this device's own files is here already.
  const keepableSong = (t) => !!t && t.kind === "url" && /^hyper:\/\//i.test(t.url || "");

  // How far a kept list has got, from what the host says about each song:
  // saved (all of it is on the device), saving (part of it is here and more
  // is coming) or waiting (nobody who has it is online). A song it said
  // nothing about is still to come. `known` holds songs already found saved,
  // which are not asked about again.
  function keepState(tracks, answer, known) {
    const saved = new Set(known || []);
    for (const url of (answer && answer.saved) || []) saved.add(url);
    const saving = new Set((answer && answer.saving) || []);
    const waiting = new Set((answer && answer.waiting) || []);
    const here = new Set();
    const missing = new Set();
    let current = null, next = null, stuck = 0, cannot = 0;
    for (const t of tracks) {
      if (t.kind === "file" || (keepableSong(t) && saved.has(t.url))) { here.add(t.id); continue; }
      missing.add(t.id);
      if (!keepableSong(t)) cannot++;
      else if (waiting.has(t.url)) stuck++;
      else if (saving.has(t.url)) { if (!current) current = t; }
      else if (!next) next = t;
    }
    return {
      total: tracks.length,
      saved: here.size,
      here, // ids of the songs on the device
      missing, // ids of the songs that are not, yet
      current: current || next, // the song coming in now, or the next one
      stuck, // missing songs that nobody who has them is online for
      cannot, // songs from the web rather than a drive, which cannot be kept
      complete: missing.size === 0,
      savedUrls: saved,
    };
  }

  function slug(s) {
    const out = (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    return out || "playlist";
  }

  // whether this library has published a playlist, so its drive is opened
  // again when the app starts
  const PUBLISHED_KEY = "peertunes.published";

  function published() {
    try { return localStorage.getItem(PUBLISHED_KEY) === "1"; } catch { return false; }
  }

  function markPublished() {
    try { localStorage.setItem(PUBLISHED_KEY, "1"); } catch {}
  }

  // PeerSky on a phone gives the page a new id each time its P2P data is
  // cleared. Songs kept under an older one were here before that and go with
  // the rest of it, the drive this library published included. The first id
  // a library sees is only noted.
  const HOST_RESET_KEY = "peertunes.host-reset";

  function hostReset() {
    const id = typeof window.peerskyResetId === "string" ? window.peerskyResetId : "";
    if (!id) return null;
    let seen = null;
    try { seen = localStorage.getItem(HOST_RESET_KEY); } catch {}
    return { id, changed: seen !== null && seen !== id, noted: seen === id };
  }

  function sanitizeFileName(s) {
    return (s || "track").replace(/[\/\\?%*:|"<>\u0000-\u001f]/g, "-").trim().slice(0, 80) || "track";
  }

  function extOf(name) {
    const m = /\.([a-z0-9]{2,5})(?:$|\?)/i.exec(name || "");
    return m ? "." + m[1].toLowerCase() : "";
  }

  // A file's picture, and whether the file could be read at all: a read that
  // fails partway through looks like a file with no picture otherwise.
  async function readPicture(url) {
    let failed = false;
    try {
      const src = await PT.urlSource(url);
      if (src && typeof src === "object" && typeof src.read === "function") {
        const read = src.read;
        src.read = async (off, len) => {
          try { return await read(off, len); } catch (err) { failed = true; throw err; }
        };
      }
      const tags = await PT.readTags(src);
      return { reached: !failed, picture: failed ? null : (tags && tags.picture) || null };
    } catch {
      return { reached: false, picture: null };
    }
  }

  class Library extends EventTarget {
    constructor() {
      super();
      this.db = null;
      this.tracks = new Map();
      this.playlists = new Map();
      this.sources = [];
      this._coverUrls = new Map();
      this._groups = null;
      this.busy = false;
      // Bumped whenever the library is emptied, so artwork still arriving for
      // songs that no longer exist is dropped instead of writing them back.
      this._generation = 0;
    }

    async open() {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VER);
        req.onupgradeneeded = () => {
          const d = req.result;
          if (!d.objectStoreNames.contains("tracks")) d.createObjectStore("tracks", { keyPath: "id" });
          if (!d.objectStoreNames.contains("blobs")) d.createObjectStore("blobs");
          if (!d.objectStoreNames.contains("covers")) d.createObjectStore("covers");
          if (!d.objectStoreNames.contains("sources")) d.createObjectStore("sources", { keyPath: "url" });
          if (!d.objectStoreNames.contains("playlists")) d.createObjectStore("playlists", { keyPath: "id" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const reset = hostReset();
      if (reset && reset.changed) {
        await this.clear();
        try { localStorage.removeItem(PUBLISHED_KEY); } catch {}
      }
      if (reset && !reset.noted) {
        try { localStorage.setItem(HOST_RESET_KEY, reset.id); } catch {}
      }
      const all = await idb(this.db, "tracks", "readonly", (s) => s.getAll());
      for (const t of all || []) this.tracks.set(t.id, t);
      const pls = await idb(this.db, "playlists", "readonly", (s) => s.getAll());
      for (const p of pls || []) this.playlists.set(p.id, p);
      this.sources = (await idb(this.db, "sources", "readonly", (s) => s.getAll())) || [];
      this._invalidate();
      // Covers that had not arrived, often because whoever shared the songs
      // was offline at the time, are asked for again each time the app opens.
      this._catchUpCovers().catch(() => {});
      // a drive published from here is shared only while it is open, so it
      // is opened again with the app, for the links already given out
      if (published()) this._publishDrive().catch(() => {});
    }

    _invalidate() {
      this._groups = null;
      this.dispatchEvent(new CustomEvent("changed"));
    }

    _emitProgress(done, total, label) {
      this.dispatchEvent(new CustomEvent("progress", { detail: { done, total, label } }));
    }

    albumKeyOf(tags) {
      return hash(norm(tags.albumArtist || tags.artist || "unknown") + "|" + norm(tags.album || "unknown"));
    }

    // The cover a song shows. Songs on one album share it, so a song without
    // a picture of its own shows its album's. A song with no album keeps its
    // own: songs without an album tag by one artist all showed the first one's.
    coverKeyOf(tags, id) {
      return tags.album ? this.albumKeyOf(tags) : "c" + hash(String(id));
    }

    async _saveTrack(track, file, picture) {
      if (picture) {
        const have = await idb(this.db, "covers", "readonly", (s) => s.getKey(track.coverId)).catch(() => null);
        if (!have) {
          await idb(this.db, "covers", "readwrite", (s) => s.put(new Blob([picture.data], { type: picture.mime }), track.coverId));
          this._coverUrls.delete(track.coverId);
        }
      } else if (!track.album) {
        track.coverId = null;
      }
      if (file) await idb(this.db, "blobs", "readwrite", (s) => s.put(file, track.id));
      await idb(this.db, "tracks", "readwrite", (s) => s.put(track));
      this.tracks.set(track.id, track);
    }

    // `path` is the file's url or relative path: when the file carries no
    // album tag, the folder holding it is a far better guess than "Unknown".
    _mkTrack(id, kind, tags, extra, path) {
      const album = tags.album || PT.albumFromPath(path) || "";
      return Object.assign({
        id,
        kind, // "file" | "url"
        title: tags.title || "Unknown",
        artist: tags.artist || "",
        album,
        albumArtist: tags.albumArtist || "",
        year: tags.year || null,
        genre: tags.genre || "",
        track: tags.track || null,
        disc: tags.disc || null,
        coverId: this.coverKeyOf({ ...tags, album }, id),
        added: Date.now(),
      }, extra);
    }

    // ---- import: local files ----

    // Says how many songs were new and how many it found, as a sync does: the
    // dialog after an upload read a bare count as nothing found, and said "No
    // new songs found" for songs it had just added.
    async addFiles(files) {
      const list = Array.from(files).filter((f) => PT.isAudioName(f.name) || (f.type || "").startsWith("audio/"));
      if (!list.length) return { added: 0, found: 0 };
      this.busy = true;
      let added = 0;
      const total = list.length;
      let done = 0;
      const workers = Array.from({ length: 4 }, async () => {
        while (list.length) {
          const f = list.shift();
          const id = "f" + hash(`${f.name}:${f.size}:${f.lastModified}`);
          try {
            if (!this.tracks.has(id)) {
              const tags = await PT.readTags(PT.fileSource(f));
              const track = this._mkTrack(id, "file", tags, { fileName: f.name, size: f.size }, f.webkitRelativePath || f.name);
              await this._saveTrack(track, f, tags.picture);
              added++;
            }
          } catch (err) {
            console.warn("import failed:", f.name, err);
          }
          this._emitProgress(++done, total, f.name);
        }
      });
      await Promise.all(workers);
      this.busy = false;
      if (added) {
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
        this._invalidate();
      }
      return { added, found: total };
    }

    // ---- import: hyper:// or http(s) urls ----

    // shared by addUrl and importShared: pulls tags for every file url and
    // saves the tracks. Returns how many were new plus the ids in order.
    async _importUrls(fileUrls, meta = null) {
      const total = fileUrls.length;
      let done = 0;
      let added = 0;
      let unreachable = 0;
      const ids = new Array(total).fill(null);
      // Files the manifest already named, so their artwork can be fetched
      // afterwards rather than holding up the whole import.
      const artLater = [];
      const jobs = fileUrls.map((url, i) => ({ url, i }));
      // Each job is one ranged read of a file's first 128KB, so the time goes
      // on waiting rather than on the device. Three at a time meant a playlist
      // of eighteen took six rounds of that wait.
      const workers = Array.from({ length: IMPORT_CONCURRENCY }, async () => {
        while (jobs.length) {
          const job = jobs.shift();
          const id = "u" + hash(job.url);
          try {
            if (!this.tracks.has(id)) {
              let tags = meta && meta.get(job.url);
              if (tags) {
                // The manifest names it, so nothing has to be read off the
                // drive to list it. Reading 128KB of every file for tags we
                // already had is what made a shared playlist take minutes.
                const track = this._mkTrack(id, "url", tags, { url: job.url });
                await this._saveTrack(track, null, null);
                artLater.push({ id, url: job.url, tags });
                added++;
                if (this.tracks.has(id)) ids[job.i] = id;
                this._emitProgress(++done, total, tags.title || "");
                continue;
              }
              try {
                tags = await PT.readTags(await PT.urlSource(job.url));
              } catch (err) {
                // a p2p url we cannot even probe will not play either, so
                // do not fake-add it. http stays lenient: fetch can be
                // cors-blocked while the audio element still plays fine.
                if (/^(hyper|ipfs|ipns):\/\//i.test(job.url)) {
                  unreachable++;
                  console.warn("url unreachable:", job.url, err);
                  this._emitProgress(++done, total, decodeSafe(job.url.split("/").pop() || ""));
                  continue;
                }
                tags = await PT.readTags({ name: decodeSafe(job.url.split("/").pop() || ""), size: 0, read: async () => new Uint8Array(0) });
              }
              const track = this._mkTrack(id, "url", tags, { url: job.url }, job.url);
              await this._saveTrack(track, null, tags.picture);
              added++;
            }
            if (this.tracks.has(id)) ids[job.i] = id;
          } catch (err) {
            console.warn("url import failed:", job.url, err);
          }
          this._emitProgress(++done, total, decodeSafe(job.url.split("/").pop() || ""));
        }
      });
      await Promise.all(workers);
      if (added) this._invalidate();
      // One probe per album rather than per track, and not waited on: the
      // playlist is already listed and playable while the covers arrive.
      if (artLater.length) this._coversForLibrary(artLater);
      return { added, ids: ids.filter(Boolean), unreachable };
    }

    /**
     * Artwork, after the fact.
     *
     * A cover belongs to an album rather than to a track, so one file per
     * album is read and the rest of that album takes the same picture. For a
     * playlist off one record that is a single read instead of eighteen.
     *
     * Nothing waits on this and nothing depends on it finishing: the songs are
     * already listed and playable, and a library cleared underneath it stops it.
     */
    async _coversForAlbums(entries, apply, noArt = null) {
      const generation = this._generation;
      const albums = new Map();
      for (const entry of entries) {
        const id = entry.id || (entry.track && entry.track.id) || entry.url;
        const key = this.coverKeyOf(entry.tags, id);
        if (!albums.has(key)) albums.set(key, { key, entries: [] });
        albums.get(key).entries.push(entry);
      }

      let changed = false;
      for (const album of albums.values()) {
        if (generation !== this._generation) return;
        let picture = null;
        let reached = false;
        // One file speaks for the record. When it has no picture, the next
        // two are asked: one bare file used to leave the whole album without
        // a cover. When it cannot be reached, neither can the rest of its
        // drive, so they wait for the next try.
        for (const entry of album.entries.slice(0, 3)) {
          const read = await readPicture(entry.url);
          if (!read.reached) break;
          reached = true;
          picture = read.picture;
          if (picture || generation !== this._generation) break;
        }
        if (generation !== this._generation) return;
        if (!picture) {
          if (reached && noArt) await noArt(album.entries).catch(() => {});
          continue;
        }
        try {
          if (await apply(album.key, picture, album.entries)) changed = true;
        } catch {}
      }
      if (changed && generation === this._generation) this._invalidate();
    }

    _coversForLibrary(entries) {
      return this._coversForAlbums(entries, async (coverId, picture, group) => {
        let changed = false;
        const have = await idb(this.db, "covers", "readonly", (s) => s.getKey(coverId)).catch(() => null);
        if (!have) {
          await idb(this.db, "covers", "readwrite", (s) => s.put(new Blob([picture.data], { type: picture.mime }), coverId));
          // A song already showing its album's place for a cover shows the
          // cover now, which only a fresh look at the store finds.
          this._coverUrls.delete(coverId);
          changed = true;
        }
        for (const entry of group) {
          const track = this.tracks.get(entry.id);
          if (!track || track.coverId === coverId) continue;
          track.coverId = coverId;
          await idb(this.db, "tracks", "readwrite", (s) => s.put(track));
          changed = true;
        }
        return changed;
      }, async (group) => {
        // Read, and there is no picture in it: not asked again at every start.
        for (const entry of group) {
          const track = this.tracks.get(entry.id);
          if (!track || track.artChecked) continue;
          track.artChecked = true;
          await idb(this.db, "tracks", "readwrite", (s) => s.put(track));
        }
      }).catch(() => {});
    }

    // Songs whose album's cover is stored by now, from another of its songs,
    // show it; songs from a drive that still have none are asked for it again.
    async _catchUpCovers() {
      const generation = this._generation;
      const stored = new Set((await idb(this.db, "covers", "readonly", (s) => s.getAllKeys())) || []);
      if (generation !== this._generation) return;
      const missing = [];
      let changed = false;
      for (const track of this.tracks.values()) {
        if (track.coverId && stored.has(track.coverId)) continue;
        const albumCover = track.album ? this.albumKeyOf(track) : null;
        if (albumCover && stored.has(albumCover)) {
          track.coverId = albumCover;
          await idb(this.db, "tracks", "readwrite", (s) => s.put(track));
          changed = true;
          continue;
        }
        if (track.kind === "url" && track.url && !track.artChecked) missing.push({ id: track.id, url: track.url, tags: track });
      }
      if (changed && generation === this._generation) this._invalidate();
      if (missing.length && generation === this._generation) await this._coversForLibrary(missing);
    }

    // Play Only never touches the library, so the picture is hung on the
    // throwaway track rather than stored.
    _coversForRemote(entries) {
      return this._coversForAlbums(entries, async (_key, picture, group) => {
        let url = null;
        try {
          url = URL.createObjectURL(new Blob([picture.data], { type: picture.mime }));
        } catch {
          return false;
        }
        for (const entry of group) entry.track.coverUrl = url;
        return true;
      }).catch(() => {});
    }

    // A source added again keeps what is known of it, kept on the device
    // included. Writing it over lost that after the next restart.
    async _rememberSource(url) {
      if (this.sources.some((s) => s.url === url)) return;
      const source = { url, added: Date.now() };
      await idb(this.db, "sources", "readwrite", (s) => s.put(source));
      this.sources.push(source);
    }

    // The playlist a source's songs are filed under, made the first time when
    // create is set. A Rescan adds to it, and never brings back one deleted.
    async _fileUnder(sourceUrl, name, ids, create = true) {
      let pl = Array.from(this.playlists.values()).find((p) => p.sourceUrl === sourceUrl);
      if (!pl && !create) return null;
      if (!pl) pl = await this.createPlaylist(name, { sourceUrl });
      let grew = false;
      for (const id of ids) {
        if (!pl.trackIds.includes(id)) { pl.trackIds.push(id); grew = true; }
      }
      if (grew) await this._savePlaylist(pl);
      return pl;
    }

    // Waits on a drive, and says it is still looked for once that takes a
    // while: a drive nobody has read yet waits on PeerSky finding someone.
    async _whileLooking(task) {
      const hint = setTimeout(() => this._looking(), LOOKING_AFTER_MS);
      try {
        return await task();
      } finally {
        clearTimeout(hint);
      }
    }

    // Tells whoever shows the import that the drive is still looked for.
    _looking() {
      this.dispatchEvent(new CustomEvent("looking"));
    }

    async addUrl(inputUrl, opts = {}) {
      const remember = opts.remember !== false;
      const url = (inputUrl || "").trim();
      if (!url) return { added: 0, found: 0 };
      this.busy = true;
      try {
        // A folder published by PeerTunes describes itself, so take the names
        // from the manifest rather than reading every file to find them. The
        // folder is walked once: a second walk after a first that found
        // nothing only doubled the wait on a drive that had not answered.
        const state = {};
        const share = await this.resolveShared(url, state).catch(() => null);
        const files = share ? share.files : [];
        const meta = share?.meta || null;
        if (!files.length) throw importError(url, state);
        const res = await this._importUrls(files, meta);
        if (!res.ids.length && res.unreachable === files.length) throw importError(url, { rootError: true });
        // Remembered whichever way it went. A source every one of whose songs
        // was already here is still a source, and only remembering it when
        // something was new left it out of Rescan for good.
        if (remember) await this._rememberSource(url);
        // A drive's folder goes under a playlist of its name, as a shared
        // playlist does, which is where it is kept on the device from.
        if (res.ids.length && isDriveFolder(url)) await this._fileUnder(url, share.name, res.ids, remember);
        // A host that keeps every imported drive on the device, and lists them
        // in its settings (PeerSky on a phone), does it now. Starting the
        // download while listings were still being read slowed them down, and
        // nested folders came back empty. Anywhere else it is kept when asked.
        if (res.ids.length && /^hyper:\/\//i.test(url) && typeof window.peerskyKeepOffline === "function" &&
            typeof window.peerskyKeptFolders === "function") {
          Promise.resolve(window.peerskyKeepOffline(url))
            .then((kept) => (kept && kept.ok ? this.markSourceKept(url) : null))
            .catch(() => {});
        }
        // How many songs this source holds, and how many of them were new. The
        // two are different the moment an import is run twice, or resumed after
        // being interrupted, and reporting only the second read as a failure.
        return { added: res.added, found: res.ids.length, partial: Boolean(state.partial) };
      } finally {
        this.busy = false;
      }
    }

    // ---- shares ----

    // a share url is a folder with a playlist.json, a plain folder, or one file.
    // state says what did not answer, when nothing was found.
    async resolveShared(inputUrl, state = {}) {
      const url = (inputUrl || "").trim();
      if (PT.isAudioName(url.split("?")[0])) {
        return { url, name: decodeSafe(url.split("/").pop() || tKey(SHARED_SONG)), files: [url] };
      }
      const base = url.endsWith("/") ? url : url + "/";
      try {
        const res = await this._whileLooking(() => fetch(PT.mapP2p(base + MANIFEST_NAME), { headers: { Accept: "application/json" } }));
        if (res.ok) {
          const manifest = parseManifest(await res.json());
          if (manifest) {
            const { files, meta } = resolveManifestFiles(base, manifest);
            if (files.length) return { url, name: manifest.name, files, meta };
          }
        }
      } catch {}
      const files = await this._collectUrls(url, state);
      // Named after its folder. A whole drive has no name but its key.
      const segs = base.split("/").filter(Boolean);
      const name = (segs.length > 2 && decodeSafe(segs[segs.length - 1])) || tKey(SHARED_PLAYLIST);
      return { url, name, files };
    }

    // "Import": saves the songs and files them under a playlist
    async importShared(url) {
      this.busy = true;
      try {
        const state = {};
        const share = await this.resolveShared(url, state);
        if (!share.files.length) throw importError(share.url, state);
        const res = await this._importUrls(share.files, share.meta);
        if (!res.ids.length) {
          throw res.unreachable === share.files.length ? importError(share.url, { rootError: true }) : new Error("nothing imported");
        }
        const pl = await this._fileUnder(share.url, share.name, res.ids);
        await this._rememberSource(share.url);
        return { added: res.added, found: res.ids.length, playlist: pl };
      } finally {
        this.busy = false;
      }
    }

    // "Play Only": builds throwaway tracks, nothing touches the library
    async loadRemote(url, cap = 500) {
      const share = await this.resolveShared(url);
      const files = share.files.slice(0, cap);
      const tracks = new Array(files.length).fill(null);

      // Anything the manifest names is playable without reading a byte of it,
      // so the list is complete and immediate. Reading every file first was
      // both the wait and the reason songs went missing: one probe that failed
      // dropped that song out of the playlist entirely.
      const named = [];
      const jobs = [];
      files.forEach((u, i) => {
        const tags = share.meta && share.meta.get(u);
        if (!tags) { jobs.push({ u, i }); return; }
        const t = this._mkTrack("t" + hash(u), "url", tags, { url: u, temp: true });
        t.coverId = null;
        tracks[i] = t;
        named.push({ track: t, url: u, tags });
      });
      let done = files.length - jobs.length;
      const workers = Array.from({ length: IMPORT_CONCURRENCY }, async () => {
        while (jobs.length) {
          const job = jobs.shift();
          try {
            let tags;
            try {
              tags = await PT.readTags(await PT.urlSource(job.u));
            } catch (err) {
              // same rule as importing: skip p2p urls we cannot reach at all
              if (/^(hyper|ipfs|ipns):\/\//i.test(job.u)) {
                console.warn("url unreachable:", job.u, err);
                this._emitProgress(++done, files.length, decodeSafe(job.u.split("/").pop() || ""));
                continue;
              }
              tags = await PT.readTags({ name: decodeSafe(job.u.split("/").pop() || ""), size: 0, read: async () => new Uint8Array(0) });
            }
            const t = this._mkTrack("t" + hash(job.u), "url", tags, { url: job.u, temp: true }, job.u);
            t.coverId = null;
            if (tags.picture) {
              try { t.coverUrl = URL.createObjectURL(new Blob([tags.picture.data], { type: tags.picture.mime })); } catch {}
            }
            tracks[job.i] = t;
          } catch (err) {
            console.warn("load failed:", job.u, err);
          }
          this._emitProgress(++done, files.length, decodeSafe(job.u.split("/").pop() || ""));
        }
      });
      await Promise.all(workers);
      // One read per album, after the fact, so the covers catch up with a
      // playlist that is already playing.
      if (named.length) this._coversForRemote(named);
      return { name: share.name, tracks: tracks.filter(Boolean) };
    }

    // writes to a hyper:// address go there directly in PeerSky for desktop,
    // and through the app's bridge in PeerSky for phones, whose web view
    // cannot fetch hyper:// itself
    _hyperWrite(url, init) {
      const bridge = typeof window !== "undefined" && typeof window.peerskyHyperWrite === "function" ? window.peerskyHyperWrite : null;
      return fetch(bridge ? bridge(url) : url, init);
    }

    // the drive playlists are published to, made the first time it is asked for
    async _publishDrive() {
      const endpoints = ["hyper://localhost/?key=peertunes"];
      if (/^https?:$/.test(location.protocol)) endpoints.push(location.origin + "/?key=peertunes");
      for (const ep of endpoints) {
        try {
          const res = ep.startsWith("hyper:") ? await this._hyperWrite(ep, { method: "POST" }) : await fetch(ep, { method: "POST" });
          if (!res.ok) continue;
          const driveUrl = ((res.headers.get("Location") || "") || (await res.text())).trim();
          if (driveUrl) return driveUrl;
        } catch {}
      }
      return null;
    }

    // publish a set of tracks to a hyper:// drive so the share link works
    // anywhere. Local files get copied in, url tracks are listed as-is.
    async publishShare(name, tracks, key = "library") {
      let driveUrl = await this._publishDrive();
      if (!driveUrl) {
        const err = new Error("no hyper write access");
        err.code = "NOWRITE";
        throw err;
      }
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(driveUrl)) driveUrl = new URL(driveUrl, location.href).href;
      const folder = driveUrl.replace(/\/+$/, "") + "/" + slug(name) + "-" + hash(String(key)).slice(0, 6) + "/";

      const entries = [];
      const total = tracks.length + 1;
      for (let i = 0; i < tracks.length; i++) {
        const t = tracks[i];
        if (t.kind === "url") {
          entries.push({ file: t.url, title: t.title, artist: t.artist, album: t.album });
        } else {
          const blob = await this.trackBlob(t);
          const base = t.fileName || `${String(i + 1).padStart(2, "0")} - ${t.title}${extOf(t.fileName) || ".mp3"}`;
          const fname = sanitizeFileName(base);
          const res = await this._hyperWrite(folder + encodeURIComponent(fname), { method: "PUT", body: blob });
          if (!res.ok) throw new Error(`upload failed (${res.status})`);
          entries.push({ file: fname, title: t.title, artist: t.artist, album: t.album });
        }
        this._emitProgress(i + 1, total, t.title);
      }
      const manifest = buildManifest(name, entries);
      const res = await this._hyperWrite(folder + MANIFEST_NAME, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(manifest, null, 2),
      });
      if (!res.ok) throw new Error(`manifest upload failed (${res.status})`);
      this._emitProgress(total, total, MANIFEST_NAME);
      markPublished();
      return folder;
    }

    async trackBlob(track) {
      if (track.kind === "file") {
        const blob = await idb(this.db, "blobs", "readonly", (s) => s.get(track.id));
        if (!blob) throw new Error("audio blob missing");
        return blob;
      }
      const res = await fetch(PT.mapP2p(track.url));
      if (!res.ok) throw new Error(`fetch ${res.status}`);
      return res.blob();
    }

    // walk a directory url and collect audio file urls
    async _collectUrls(rootUrl, state = {}) {
      const found = [];
      if (PT.isAudioName(rootUrl.split("?")[0])) {
        found.push(rootUrl);
        return found;
      }
      const seen = new Set();
      const queue = [{ url: rootUrl.endsWith("/") ? rootUrl : rootUrl + "/", depth: 0, tries: 0, at: 0 }];
      while (queue.length && found.length < 5000) {
        const item = queue.shift();
        if ((!item.tries && seen.has(item.url)) || item.depth > 6) continue;
        seen.add(item.url);
        // A folder tried again waits out what is left of its pause. Listing
        // the other folders in the meantime used up the rest of it.
        const wait = item.at - Date.now();
        if (wait > 0) {
          this._looking();
          await sleep(wait);
        }
        let entries;
        try {
          entries = item.depth ? await this._listDir(item.url) : await this._whileLooking(() => this._listDir(item.url));
        } catch (err) {
          // maybe it was a file url without extension after all
          if (item.depth === 0) {
            const res = await fetch(PT.mapP2p(rootUrl)).catch(() => null);
            if (res && res.ok && (res.headers.get("content-type") || "").startsWith("audio/")) return [rootUrl];
            state.rootError = err;
          } else if (item.tries < SUBFOLDER_RETRIES) {
            // A folder deep in a drive nobody has read yet can time out while
            // its parent answered. It goes to the back of the queue for
            // another go, instead of its songs going missing until a Rescan.
            queue.push({ ...item, tries: item.tries + 1, at: Date.now() + SUBFOLDER_RETRY_MS * 2 ** item.tries });
          } else {
            state.partial = true;
          }
          continue;
        }
        for (const name of entries) {
          if (!name || name.startsWith(".")) continue;
          if (name.endsWith("/")) queue.push({ url: item.url + name, depth: item.depth + 1, tries: 0 });
          else if (PT.isAudioName(name)) found.push(item.url + encodeURIComponent(decodeSafe(name)));
        }
      }
      return found;
    }

    // hypercore-fetch style JSON listing, with an html index fallback
    async _listDir(url) {
      // A hyper:// folder holding index.html or README.md answers with that
      // file unless asked for the listing, and its songs were never found.
      const listUrl = /^hyper:\/\//i.test(url) ? url + (url.includes("?") ? "&" : "?") + "noResolve" : url;
      const res = await fetch(PT.mapP2p(listUrl), { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`listing ${res.status}`);
      const ct = res.headers.get("content-type") || "";
      const normalize = (data) => data
        .map((e) => (typeof e === "string" ? e : e && (e.name || e.path || "")))
        .filter(Boolean);
      if (ct.includes("json")) {
        const data = await res.json();
        if (Array.isArray(data)) return normalize(data);
        if (data && Array.isArray(data.files)) return normalize(data.files);
        throw new Error("unexpected listing");
      }
      const text = await res.text();
      // some handlers send json without the content type
      const trimmed = text.trim();
      if (trimmed.startsWith("[")) {
        try {
          const data = JSON.parse(trimmed);
          if (Array.isArray(data)) return normalize(data);
        } catch {}
      }
      return parseListingHtml(text, url);
    }

    async rescan() {
      let added = 0, found = 0, partial = false;
      for (const s of this.sources) {
        try {
          const res = await this.addUrl(s.url, { remember: false });
          added += res.added;
          found += res.found;
          partial = partial || res.partial;
        } catch {}
      }
      return { added, found, partial };
    }

    // ---- folders the host keeps on the device ----

    // On the phone every imported hyper:// folder is kept on the device. One
    // the person removed there, in Settings, P2P Data, takes its songs with
    // it, so the library only lists what is still here. Only a removal does:
    // a folder the host does not list (a list it could not read, a link
    // spelled another way, a drive not reached yet after a restart) keeps
    // its songs, which a check as the app opens used to wipe. A folder is
    // marked once the host reports it kept, so one that never was is left
    // alone. A host that cannot keep folders has no peerskyKeptFolders.
    async syncKeptSources() {
      if (typeof window === "undefined" || typeof window.peerskyKeptFolders !== "function") return 0;
      const hyper = this.sources.filter((s) => /^hyper:\/\//i.test(s.url || ""));
      if (!hyper.length) return 0;
      const res = await Promise.resolve(window.peerskyKeptFolders(hyper.map((s) => s.url))).catch(() => null);
      if (!res || !res.ok || !Array.isArray(res.kept)) return 0;
      const kept = new Set(res.kept);
      const removedThere = new Set(Array.isArray(res.removed) ? res.removed : []);
      let removed = 0;
      for (const source of hyper) {
        if (kept.has(source.url)) {
          if (!source.kept) await this._markKept(source);
        } else if (source.kept && removedThere.has(source.url)) {
          removed += await this.forgetSource(source.url);
        }
      }
      return removed;
    }

    // PeerSky said it keeps this folder on the device. From now on, removing
    // it there takes its songs out of PeerTunes too.
    async markSourceKept(url) {
      const source = this.sources.find((s) => s.url === url);
      if (source && !source.kept) await this._markKept(source);
    }

    async _markKept(source) {
      source.kept = true;
      await idb(this.db, "sources", "readwrite", (s) => s.put(source));
    }

    isSourceKept(url) {
      return this.sources.some((s) => s.url === url && s.kept === true);
    }

    // Where each song of a list stands with a host that keeps songs on the
    // device. Asking also has the host fetch whatever is missing, so a song it
    // could not get before is tried again each time. Null where the host
    // cannot keep songs one by one.
    async keepSongs(tracks, before = null) {
      if (typeof window === "undefined" || typeof window.peerskyKeepSongs !== "function") return null;
      const known = before && before.savedUrls ? before.savedUrls : null;
      const ask = new Set();
      for (const t of tracks) {
        if (keepableSong(t) && !(known && known.has(t.url))) ask.add(t.url);
      }
      let answer = { ok: true, saved: [], saving: [], waiting: [] };
      if (ask.size) answer = await Promise.resolve(window.peerskyKeepSongs(Array.from(ask))).catch(() => null);
      if (!answer || !answer.ok) return null;
      return keepState(tracks, answer, known);
    }

    // A source, every song read from it, and the playlist it made once that
    // is empty. Songs added from files stay: they live in the library itself.
    async forgetSource(url) {
      const folder = url.endsWith("/") ? url : url + "/";
      let removed = 0;
      for (const track of Array.from(this.tracks.values())) {
        if (track.kind !== "url" || typeof track.url !== "string") continue;
        if (track.url !== url && !track.url.startsWith(folder)) continue;
        if (await this.deleteTrack(track.id)) removed++;
      }
      for (const pl of Array.from(this.playlists.values())) {
        if (pl.sourceUrl === url && !pl.trackIds.length) await this.deletePlaylist(pl.id);
      }
      await this._dropSource(url);
      return removed;
    }

    async _dropSource(url) {
      await idb(this.db, "sources", "readwrite", (s) => s.delete(url));
      this.sources = this.sources.filter((s) => s.url !== url);
      this._invalidate();
    }

    async clear() {
      for (const store of ["tracks", "blobs", "covers", "sources", "playlists"]) {
        await idb(this.db, store, "readwrite", (s) => s.clear());
      }
      this.tracks.clear();
      this.playlists.clear();
      this.sources = [];
      for (const u of this._coverUrls.values()) if (u) URL.revokeObjectURL(u);
      this._coverUrls.clear();
      this._generation++;
      this._invalidate();
      this.dispatchEvent(new CustomEvent("cleared"));
    }

    // ---- playlists ----

    async createPlaylist(name, opts = {}) {
      const id = "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const pl = {
        id,
        name: (name || "").trim().slice(0, 80) || tKey(NEW_PLAYLIST),
        trackIds: [],
        created: Date.now(),
        sourceUrl: opts.sourceUrl || null,
      };
      this.playlists.set(id, pl);
      await idb(this.db, "playlists", "readwrite", (s) => s.put(pl));
      this._invalidate();
      return pl;
    }

    async _savePlaylist(pl) {
      await idb(this.db, "playlists", "readwrite", (s) => s.put(pl));
      this._invalidate();
    }

    // Remove a song everywhere: the record, its audio, any playlist that
    // referenced it, and its cover once no other song shares that album.
    async deleteTrack(id) {
      const track = this.tracks.get(id);
      if (!track) return false;

      this.tracks.delete(id);
      await idb(this.db, "tracks", "readwrite", (s) => s.delete(id));
      if (track.kind === "file") {
        await idb(this.db, "blobs", "readwrite", (s) => s.delete(id)).catch(() => {});
      }

      for (const pl of this.playlists.values()) {
        if (!pl.trackIds.includes(id)) continue;
        pl.trackIds = pl.trackIds.filter((t) => t !== id);
        await idb(this.db, "playlists", "readwrite", (s) => s.put(pl)).catch(() => {});
      }

      if (track.coverId) {
        const stillUsed = Array.from(this.tracks.values()).some((t) => t.coverId === track.coverId);
        if (!stillUsed) {
          await idb(this.db, "covers", "readwrite", (s) => s.delete(track.coverId)).catch(() => {});
          const url = this._coverUrls.get(track.coverId);
          if (url) URL.revokeObjectURL(url);
          this._coverUrls.delete(track.coverId);
        }
      }

      this._invalidate();
      return true;
    }

    // Remove every song on an album in one go.
    async deleteAlbum(key) {
      const album = this.album(key);
      if (!album) return 0;
      const ids = album.tracks.map((t) => t.id);
      let removed = 0;
      for (const id of ids) {
        if (await this.deleteTrack(id)) removed++;
      }
      return removed;
    }

    async deletePlaylist(id) {
      this.playlists.delete(id);
      await idb(this.db, "playlists", "readwrite", (s) => s.delete(id));
      this._invalidate();
    }

    async addToPlaylist(id, trackId) {
      const pl = this.playlists.get(id);
      if (!pl || !this.tracks.has(trackId)) return false;
      if (pl.trackIds.includes(trackId)) return false;
      pl.trackIds.push(trackId);
      await this._savePlaylist(pl);
      return true;
    }

    async removeFromPlaylist(id, trackId) {
      const pl = this.playlists.get(id);
      if (!pl) return;
      pl.trackIds = pl.trackIds.filter((t) => t !== trackId);
      await this._savePlaylist(pl);
    }

    getPlaylists() {
      return Array.from(this.playlists.values()).sort((a, b) => a.created - b.created);
    }

    playlist(id) { return this.playlists.get(id) || null; }

    playlistTracks(id) {
      const pl = this.playlists.get(id);
      if (!pl) return [];
      return pl.trackIds.map((t) => this.tracks.get(t)).filter(Boolean);
    }

    // ---- playback data ----

    async trackAudioUrl(track) {
      if (track.kind === "url") return PT.mapP2p(track.url);
      const blob = await idb(this.db, "blobs", "readonly", (s) => s.get(track.id));
      if (!blob) throw new Error("audio blob missing");
      return URL.createObjectURL(blob);
    }

    // temp tracks from Play Only carry their own cover url
    async trackCover(track) {
      if (!track) return null;
      if (track.coverUrl) return track.coverUrl;
      return this.coverUrl(track.coverId);
    }

    async coverUrl(coverId) {
      if (!coverId) return null;
      if (this._coverUrls.has(coverId)) return this._coverUrls.get(coverId);
      const blob = await idb(this.db, "covers", "readonly", (s) => s.get(coverId)).catch(() => null);
      if (!blob) {
        this._coverUrls.set(coverId, null);
        return null;
      }
      const u = URL.createObjectURL(blob);
      this._coverUrls.set(coverId, u);
      return u;
    }

    // ---- grouping ----

    // Albums, artists and genres. What has no name of its own is keyed by
    // the English one, so a page saved in one language opens in another,
    // and shown in the language picked, which builds them again.
    _group() {
      const lang = language();
      if (this._groups && this._groups.language === lang) return this._groups;
      const unknownAlbum = tKey(UNKNOWN_ALBUM);
      const unknownArtist = tKey(UNKNOWN_ARTIST);
      const unknownGenre = tKey(UNKNOWN_GENRE);
      const albums = new Map();
      const artists = new Map();
      const genres = new Map();
      for (const t of this.tracks.values()) {
        const albumName = t.album || UNKNOWN_ALBUM;
        const albumArtist = t.albumArtist || t.artist || UNKNOWN_ARTIST;
        const aKey = norm(albumArtist) + "|" + norm(albumName);
        if (!albums.has(aKey)) {
          albums.set(aKey, {
            key: aKey,
            name: t.album || unknownAlbum,
            artist: t.albumArtist || t.artist || unknownArtist,
            year: t.year,
            coverId: null,
            tracks: [],
          });
        }
        const album = albums.get(aKey);
        album.tracks.push(t);
        if (!album.coverId && t.coverId) album.coverId = t.coverId;
        if (t.year && (!album.year || t.year < album.year)) album.year = t.year;

        const artistName = t.artist || t.albumArtist || UNKNOWN_ARTIST;
        const arKey = norm(artistName);
        if (!artists.has(arKey)) artists.set(arKey, { key: arKey, name: t.artist || t.albumArtist || unknownArtist, albums: new Set(), tracks: [] });
        artists.get(arKey).albums.add(aKey);
        artists.get(arKey).tracks.push(t);

        const genreName = t.genre || UNKNOWN_GENRE;
        const gKey = norm(genreName);
        if (!genres.has(gKey)) genres.set(gKey, { key: gKey, name: t.genre || unknownGenre, tracks: [] });
        genres.get(gKey).tracks.push(t);
      }
      for (const album of albums.values()) {
        album.tracks.sort((a, b) => (a.disc || 1) - (b.disc || 1) || (a.track || 999) - (b.track || 999) || a.title.localeCompare(b.title));
      }
      this._groups = { albums, artists, genres, language: lang };
      return this._groups;
    }

    getAlbums() {
      const g = this._group();
      return Array.from(g.albums.values()).sort((a, b) => sortName(a.name).localeCompare(sortName(b.name), undefined, { numeric: true }));
    }

    getArtists() {
      const g = this._group();
      return Array.from(g.artists.values()).sort((a, b) => sortName(a.name).localeCompare(sortName(b.name)));
    }

    getGenres() {
      const g = this._group();
      return Array.from(g.genres.values()).sort((a, b) => sortName(a.name).localeCompare(sortName(b.name)));
    }

    getSongs() {
      return Array.from(this.tracks.values()).sort((a, b) => sortName(a.title).localeCompare(sortName(b.title), undefined, { numeric: true }));
    }

    albumsOfArtist(artistKey) {
      const g = this._group();
      const artist = g.artists.get(artistKey);
      if (!artist) return [];
      return Array.from(artist.albums).map((k) => g.albums.get(k)).filter(Boolean)
        .sort((a, b) => (a.year || 9999) - (b.year || 9999) || sortName(a.name).localeCompare(sortName(b.name)));
    }

    album(key) { return this._group().albums.get(key) || null; }
    artist(key) { return this._group().artists.get(key) || null; }
    genre(key) { return this._group().genres.get(key) || null; }

    // The album a song is filed under, as Albums lists it.
    albumOf(track) {
      if (!track) return null;
      for (const album of this._group().albums.values()) {
        if (album.tracks.includes(track)) return album;
      }
      return null;
    }

    get count() { return this.tracks.size; }
  }

  PT.Library = Library;
  PT.sortName = sortName;
  PT.songMatches = songMatches;
  PT.buildManifest = buildManifest;
  PT.parseManifest = parseManifest;
  PT.resolveManifestFiles = resolveManifestFiles;
  PT.keepState = keepState;
  PT.parseListingHtml = parseListingHtml;
  PT.readScannedUrl = readScannedUrl;
  PT.P2P_SCHEMES = P2P_SCHEMES;
  PT.SOURCE_SCHEME = SCANNABLE_SCHEME;
})(typeof window !== "undefined" ? (window.PT = window.PT || {}) : module.exports);
