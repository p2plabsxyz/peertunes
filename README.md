<p align="center">
  <img src="demo.png" alt="PeerTunes running in PeerSky, silver and black shells" width="880">
</p>

<h1 align="center">PeerTunes</h1>

<p align="center">A p2p music player for your own music, with a scroll wheel. One static page, no build, no server, no tracking.<br>Made for <a href="https://github.com/p2plabsxyz/peersky-browser">PeerSky Browser</a> and built into <a href="https://github.com/p2plabsxyz/peersky-mobile">PeerSky Mobile</a> on iOS and Android (<a href="https://github.com/p2plabsxyz/peersky-mobile/blob/main/docs/peertunes.md">how it runs on the phone</a>). Works in any modern browser too.</p>

## What it does

- Loads music from a `hyper://` drive folder, an `ipfs://` folder, a plain http folder listing, or a direct audio link
- Upload a folder (or drag and drop it on the page) and it syncs into the library
- Reads tags right from the files: MP3 (ID3v2.2/2.3/2.4 and ID3v1), FLAC, M4A, OGG/Opus, WAV. Any normally tagged song works, embedded covers included
- Shows a default cover when a song has none, and names an album after its folder when the file carries no album tag
- Albums open as a row of covers. Spin the wheel and the covers flip in 3D, like the good old days
- Artists, Songs and Genres as classic lists, sorted the way classic players did
- Songs gets a search bar once you have more than ten. It finds songs by title, artist or album, accents or not, and what it finds plays as its own list
- Custom playlists, with the On-The-Go gesture: hold the center button on a song to file it away, share it, or select several songs to add or delete at once
- Scan a QR code to load a drive or a share link, instead of typing a long `hyper://` key
- Touch and hold the progress bar to scrub, so you can jump to any point in a song
- Delete a song, a whole album, or a playlist when you are done with it
- Share a playlist as a `peersky://p2p/peertunes` link. It publishes to a hyper:// drive and the other side chooses Import or Play Only, so it never messes up their library
- The library lives in IndexedDB, so your songs stay on the device between visits
- A refresh brings back the exact page you were on, and the song that was playing, paused where you left it
- Shuffle: a Shuffle row at the top of every playlist, album and song list, and a shuffle mark on Now Playing that turns it on and off
- Media Session support: lock your phone and the song keeps playing, with cover art and controls on the lock screen
- A wheel with a clicker sound and a small vibration on phones
- Status bar shows whether a song is playing or paused, and a bluetooth mark when the sound is going somewhere other than the phone, car stereos included

Want to download your cloud songs playlist and own it locally? Use [zipify-tunes](https://github.com/akhileshthite/zipify-tunes). It turns a playlist into MP3s with ID3 tags and square cover art embedded, so everything shows up in PeerTunes with proper titles, albums and covers.

## How to use

The first visit opens with two short cards: what PeerTunes is, and how the wheel works. They are under `About -> How to Use` any time after that.

Open `index.html`. It also works straight from `file://`, no server needed. On desktop the player scales with your window. On a phone it fills the whole screen.

How the wheel works:

- Drag your finger (or mouse) in circles on the wheel to scroll, every step clicks
- Tap the center button to select
- The top of the wheel goes back, the bottom is play and pause, left and right are previous and next
- On the Now Playing screen, scrolling changes the volume. Press center to switch to scrubbing and scroll to seek, press center again for the Shuffle Off and On bar (scroll forward for on, back for off), and once more to go back to the volume. The bar goes back to the volume by itself after a few seconds
- Tap the shuffle mark beside the song count on Now Playing to turn shuffle on or off. It is blue when on
- Or just touch and hold the progress bar and slide: the song jumps when you let go
- In Albums you can also swipe sideways or tap a side cover
- Keyboard also works: arrows, Enter, Escape, Space. On Songs, just start typing to search; Escape clears the search, then goes back

To add music, go to `Add Music`:

- `Open URL…` and paste a `hyper://` folder that has your songs. Its songs also go under a playlist named after the folder, the way an imported share does, so it can be kept on the device from there
- `Scan QR Code` to point the camera at a code holding a drive link or a shared playlist
- `Upload Folder…` to pick a folder from your device
- Or just drop files or a folder anywhere on the page

## Playlists

`Music -> Playlists` to make your own mixtapes. Hold the center button on any song (or long press it on the screen) for the old On-The-Go move: share the song, pick a playlist or make a new one right there, or delete it. `Select Songs…` puts a checkmark on that song and lets you pick more, so a few songs go into a playlist, come out of one, or get deleted at once; Share is there while one song is picked. Inside a playlist you can add songs with checkmarks, remove one by holding it, share it, or delete it. The songs always stay in your library.

## Share a playlist

`Share Playlist…` inside a playlist (or `Add Music -> Share Library…`) publishes the songs to a `hyper://` drive right from the app: local files get copied into the drive, already-remote songs are just listed. Then it copies a link like:

```
peersky://p2p/peertunes/#playlist=hyper%3A%2F%2FKEY%2Flate-night-drive%2F
```

The drive carries a small `playlist.json` with the name and the track order.

On the other end, opening the link in PeerSky asks before touching anything:

- `Play Only` streams the playlist once and leaves their library exactly as it was
- `Import` saves the songs and files them under a playlist with your name for it
- Opening the same link again just opens the playlist, no double imports

In PeerSky, `Keep On This Device…` on an imported playlist, or on the playlist a `hyper://` folder from `Open URL…` makes, saves every song on the phone or the computer, so it plays with the network off. PeerSky Mobile keeps each imported folder on its own, and Settings, P2P Data lists it; removing it there takes its songs out of PeerTunes too, and nothing else does. PeerSky on a desktop keeps them when asked. The screen counts them as they arrive ("12 of 20 on this device", with the song being saved), and says when all of them are in. A song counts only once all of it is on the device. When the person who shared the playlist goes offline, it says the rest saves once they are back, and it carries on by itself when the playlist is opened again. The playlist row shows how many are on the device, and each song has a mark: blue when it is on the device, grey when it is not yet.

Publishing needs PeerSky (that is where the drive writes live), on a desktop or a phone. On a phone the web view cannot fetch `hyper://`, so PeerSky gives the page `window.peerskyHyperWrite(url)`, which turns a `hyper://` address into one on the app's own server, and the writes go there. A phone shares the drive while PeerSky is open, and opens it again when PeerTunes starts. Outside PeerSky you can still share folders you synced from a URL. The app accepts `#playlist=` or `?playlist=` (and old `src=` links) with `hyper://`, `ipfs://`, `ipns://` and http(s) sources.

On an iPhone a song in a web view plays at full volume whatever the page sets, so turning the wheel on Now Playing did nothing while a song played. PeerSky on an iPhone gives the page `window.peerskyVolume.change(step)`, which moves the phone's own volume, as the side buttons do, and answers `{ volume }`, which the bar shows. While Now Playing is open the page calls `window.peerskyVolume.follow(true)`, and PeerSky sends a `peersky-volume` event with `{ volume }` whenever the phone's volume moves some other way, so the bar follows the side buttons too. Everywhere else the wheel moves the song's volume.

## Languages

PeerTunes shows the language PeerSky shows. PeerSky Mobile sets `window.peerskyTunes = { language, strings }` before the page loads, the English text of each word to its translation, and calls `PT.setLanguage` with a new set when another language is picked: the pages are drawn again where they are and the song keeps playing. Arabic, Persian and Urdu turn the screen around; the wheel stays as it is. Without that, as on a desktop or in a plain browser, it is all English. The words live in PeerSky Mobile's catalogs, and its `scripts/i18n.mjs` lists every one the app uses, so each `t()`, `tp()` and `msg()` call names its English text as one plain string.

## Loading from hyper://

PeerTunes lists the folder with a `fetch` and the `Accept: application/json` header, the way hypercore-fetch answers with a JSON array of entries. It walks subfolders, reads only the byte ranges it needs for tags (with Range requests), and streams the audio straight from the drive when you play. If the server answers with an html index page instead of JSON, it reads the links from that, so a plain `python -m http.server` folder works too.

A drive nobody has read before can take a while to answer, and its folders even longer. A subfolder that does not answer is asked again after 1, 2, 4 and 8 seconds while the rest of the walk goes on, and the sync screen says it is still looking for someone who has the drive. When nothing answered at all, it says "Still looking for this drive. New drives can take a minute to show up, so try again shortly." with a `Try again` that runs the same import, instead of "No songs found", which is kept for a folder that answered with no songs in it.

## Publish it p2p

The whole app is static files with relative paths and plain scripts (no ES modules, so it runs from `file://` and older engines too). Put this folder in a hyperdrive and share the `hyper://` link, or ship it as a PeerSky p2p app at `peersky://p2p/peertunes/`. Your music folder can live in a second drive, then anyone with the share link has your mixtape and the player.

## Dev

No dependencies, no bundler:

- `js/i18n.js` the words in the language PeerSky shows, English by default
- `js/metadata.js` tag parsers over a chunked reader (small ranged reads for remote files)
- `js/library.js` IndexedDB library, folder scan, url crawl
- `js/player.js` queue, shuffle, repeat, Media Session
- `js/wheel.js` wheel input and the clicker sound (WebAudio, synthesized)
- `js/ui.js` screens, lists, album covers, now playing
- `js/main.js` boot and wiring
- `js/welcome.js` the two welcome cards shown on a first visit
- `assets/` icons (`icons.js`, kept as strings so glyphs can follow the shell theme), default cover, grain texture. The favicon comes from `peersky://static/assets/peertunes.ico` inside PeerSky

Console API for scripting: `PeerTunes.addUrl("hyper://…")`, `PeerTunes.addFiles([...])`, `PeerTunes.openNowPlaying(id)` (opens Now Playing on a song in the library, as a tap on PeerSky Mobile's widget does), `PeerTunes.player`, `PeerTunes.library`.

To try it against a plain folder of songs without a p2p node, serve any music folder over http and load its URL from Add Music:

```bash
python3 -m http.server 8641
```

### Tests

```bash
node --test "test/*.test.js"
```

## License

MIT
