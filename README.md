# OpenMedia

A media center for the couch. One big-screen menu that launches your
browser-based streaming services and plays your local music and audiobooks,
driven entirely by arrow keys, a remote, or a gamepad.

- **Streaming**: Netflix, TF1+, M6+, arte, france.tv and YouTube out of the
  box; add any other site in the config file.
- **Music**: albums and artists from your tags, cover art, shuffle.
- **Audiobooks**: one book per folder, remembers where you stopped, playback
  speed, 30-second skips, sleep timer.
- **Cross-platform**: Windows, macOS and Linux. Written in TypeScript, MIT
  licensed.

## How it works

OpenMedia is a small local web server plus a fullscreen page. Streaming
services are opened in your real browser (Chrome, Edge, Brave or Firefox) in
kiosk mode, so DRM-protected sites such as Netflix work exactly as they do
normally. Close the player window and you are back at the menu.

Nothing leaves your machine: the server listens on `127.0.0.1` only.

## Getting started

Requires [Node.js](https://nodejs.org) 20 or newer and one of the browsers
above.

```sh
npm install
npm start
```

OpenMedia opens fullscreen. On first run:

1. Go to **Settings** and add your music and audiobook folders
   (`~/Music` and `~/Audiobooks` are picked up automatically if they exist).
2. Open each streaming service once and sign in. OpenMedia keeps its own
   browser profile, so sign-ins are separate from your everyday browser and
   are remembered from then on.

Options: `--windowed` (normal windows, handy for trying things out),
`--no-open` (server only), `--port <n>`.

## Controls

|                     | Keyboard / remote      | Gamepad             |
| ------------------- | ---------------------- | ------------------- |
| Move                | Arrow keys             | D-pad or left stick |
| Select              | Enter                  | A                   |
| Back                | Esc or Backspace       | B                   |
| Play / pause        | P or the media key     | X                   |
| Previous / next     | Media keys             | LB / RB             |
| Now playing         | N                      | Start               |
| Leave a streaming site | Alt+F4 (Cmd+Q on macOS) | -                |

Inside a streaming site you are using that site's own interface, so a
keyboard or an air mouse is needed there.

## Configuration

Settings live in `~/.openmedia/config.json` (created on first run):

```json
{
  "port": 8686,
  "browser": "auto",
  "services": [
    { "id": "netflix", "name": "Netflix", "url": "https://www.netflix.com/", "color": "#141414", "textColor": "#e50914" }
  ],
  "musicDirs": ["/home/me/Music"],
  "audiobookDirs": ["/home/me/Audiobooks"]
}
```

- `browser`: `auto`, `chrome`, `edge`, `brave`, `firefox`, `chromium`, or
  `default` (hands the URL to the system default browser; no kiosk mode and
  OpenMedia cannot tell when you are done).
- `browserPath`: full path to a browser executable, if it is not found
  automatically.
- `services`: the streaming tiles. `color` is any CSS colour or gradient.

Set `OPENMEDIA_HOME` to keep the config, library cache, resume positions and
browser profiles somewhere other than `~/.openmedia`.

## Library layout

Audio files: mp3, m4a, m4b, flac, ogg, opus, wav.

- **Music** is grouped by the album and album-artist tags; untagged files
  fall back to folder and file names. Cover art comes from the tags or from
  an image in the album folder (`cover.jpg`, `folder.jpg`, ...).
- **Audiobooks**: each folder is a book and its files are the chapters, in
  file-name order. Subfolders named like `CD 1` or `Part 2` are merged into
  the book. A single audio file directly inside the audiobook folder is a
  book by itself.

## Development

```sh
npm run dev        # build and run in normal windows
npm run typecheck
```

- `src/server` - Node server: config, library scan, browser launching, HTTP API
- `src/web` - the interface: spatial navigation, audio player, views
- `src/shared` - types shared by both

## License

[MIT](LICENSE)
