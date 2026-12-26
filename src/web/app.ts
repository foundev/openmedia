import type { Album, Audiobook, ConfigResponse, FsResponse, Service, Track } from "../shared/types";
import { api } from "./api";
import { artBox, btn, fmtTime, h, shuffled } from "./dom";
import { focusEl, initNav } from "./nav";
import { player, store } from "./player";
import { siteScale, ZOOM_CHOICES } from "../shared/zoom";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const viewEl = $("view");
const barEl = $<HTMLButtonElement>("bar");
const overlayEl = $("overlay");

let cfg: ConfigResponse;
let musicTab: "albums" | "artists" = "albums";

// ---------------------------------------------------------------- routing

interface Entry {
  name: string;
  render: () => HTMLElement;
  /** data-key of the element to focus when coming back to this view. */
  focus?: string;
}
const stack: Entry[] = [];
const top = () => stack[stack.length - 1];
const activeKey = () => (document.activeElement as HTMLElement | null)?.dataset?.key;
const byKey = (root: ParentNode, key?: string) =>
  key ? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;

function show(focusKey?: string, takeFocus = true): void {
  viewEl.replaceChildren(top().render());
  if (takeFocus) focusEl(byKey(document, focusKey) ?? viewEl.querySelector<HTMLElement>(".focusable"));
}

function push(name: string, render: () => HTMLElement, focusKey?: string): void {
  if (stack.length) top().focus = activeKey();
  stack.push({ name, render });
  viewEl.scrollTop = 0;
  show(focusKey);
}

function back(): void {
  if (!overlayEl.hidden || stack.length < 2) return;
  stack.pop();
  show(top().focus);
}

/** Re-renders the current view, keeping focus where it was. */
function refresh(): void {
  const inView = viewEl.contains(document.activeElement) || document.activeElement === document.body;
  show(activeKey(), inView);
}

let toastTimer: number | undefined;
function toast(message: string): void {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 4000);
}

const fail = (e: unknown) => toast(e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- streaming services

let overlaySince = 0;
let overlayReturn: string | undefined;

async function launch(service: Service): Promise<void> {
  player.pause();
  try {
    const { tracked, couch } = await api.launch(service.id);
    if (!tracked) {
      toast(`${service.name} opened in your default browser`);
      return;
    }
    overlayReturn = activeKey();
    overlaySince = Date.now();
    $("overlay-title").textContent = `${service.name} is open`;
    $("overlay-text").textContent = couch
      ? "To come back here, hold Esc for a second (or hold B on a gamepad)."
      : "Close its window to come back here: Alt+F4, or Cmd+Q on a Mac.";
    $("overlay-close").textContent = `Close ${service.name}`;
    overlayEl.hidden = false;
    $("overlay-close").focus();
  } catch (e) {
    fail(e);
  }
}

function closeOverlay(): void {
  if (overlayEl.hidden) return;
  overlayEl.hidden = true;
  focusEl(byKey(document, overlayReturn) ?? viewEl.querySelector<HTMLElement>(".focusable"));
}

$("overlay-close").addEventListener("click", () => {
  api.closePlayer().catch(fail);
  closeOverlay();
});

// ---------------------------------------------------------------- views

function header(title: string, subtitle?: string): HTMLElement {
  return h("div", { class: "top" }, h("div", null, h("h1", null, title), subtitle && h("div", { class: "muted" }, subtitle)));
}

function playAndShow(queue: Track[], index: number, book?: Audiobook): void {
  player.play(queue, index, book ? { kind: "book", book } : { kind: "music" });
  openNowPlaying();
}

function openNowPlaying(): void {
  if (!player.current || !overlayEl.hidden) return;
  if (top().name !== "now") push("now", nowView, "np-play");
}

function bookPercent(book: Audiobook): number {
  const p = store.lib.progress[book.id];
  if (!p) return 0;
  if (p.finished) return 100;
  // Chapter-based when durations are unknown, time-based otherwise.
  if (!book.duration) return (p.chapter / book.chapters.length) * 100;
  const before = book.chapters.slice(0, p.chapter).reduce((sum, c) => sum + c.duration, 0);
  return Math.min(100, ((before + p.position) / book.duration) * 100);
}

function bookCard(book: Audiobook, key: string, onclick: () => void): HTMLElement {
  return btn(
    key,
    "card",
    onclick,
    artBox(book.artId, book.title),
    h("div", { class: "name" }, book.title),
    h("div", { class: "sub" }, book.author || `${book.chapters.length} chapters`),
    h("div", { class: "meter" }, h("div", { style: `width:${bookPercent(book)}%` })),
  );
}

function homeView(): HTMLElement {
  const { music, audiobooks, progress } = store.lib;
  const resumable = audiobooks
    .filter((b) => progress[b.id] && !progress[b.id].finished)
    .sort((a, b) => progress[b.id].updated - progress[a.id].updated)
    .slice(0, 6);
  const tracks = music.reduce((sum, a) => sum + a.tracks.length, 0);
  const hint = "Add a folder in Settings";
  return h(
    "div",
    null,
    h("div", { class: "top" }, h("h1", null, "OpenMedia"), h("div", { class: "clock", id: "clock" }, clockText())),
    h("h2", null, "Streaming"),
    h(
      "div",
      { class: "grid services" },
      ...cfg.config.services.map((s) => {
        const tile = btn(`svc:${s.id}`, "tile", () => void launch(s), s.name);
        if (s.color) tile.style.background = s.color;
        if (s.textColor) tile.style.color = s.textColor;
        return tile;
      }),
    ),
    resumable.length > 0 && h("h2", null, "Continue listening"),
    resumable.length > 0 &&
      h(
        "div",
        { class: "grid" },
        ...resumable.map((b) =>
          bookCard(b, `resume:${b.id}`, () => {
            player.resume(b);
            openNowPlaying();
          }),
        ),
      ),
    h("h2", null, "Library"),
    h(
      "div",
      { class: "grid services" },
      btn(
        "lib:music",
        "tile lib",
        () => push("music", musicView),
        "Music",
        h("small", null, music.length ? `${music.length} albums · ${tracks} tracks` : hint),
      ),
      btn(
        "lib:books",
        "tile lib",
        () => push("books", booksView),
        "Audiobooks",
        h("small", null, audiobooks.length ? `${audiobooks.length} books` : hint),
      ),
      btn("lib:settings", "tile lib", () => push("settings", settingsView), "Settings", h("small", null, "Folders, rescan, exit")),
    ),
  );
}

function albumCard(album: Album): HTMLElement {
  return btn(
    `album:${album.id}`,
    "card",
    () => push("album", () => albumView(album.id)),
    artBox(album.artId, album.title),
    h("div", { class: "name" }, album.title),
    h("div", { class: "sub" }, album.artist),
  );
}

function musicView(): HTMLElement {
  const { music } = store.lib;
  if (!music.length) {
    return h("div", null, header("Music"), h("div", { class: "empty" }, "No music yet. Add a folder in Settings."));
  }
  const tab = (id: typeof musicTab, label: string) =>
    btn(`tab:${id}`, `pill ${musicTab === id ? "on" : ""}`, () => {
      musicTab = id;
      refresh();
    }, label);
  const artists = new Map<string, Album[]>();
  for (const album of music) artists.set(album.artist, [...(artists.get(album.artist) ?? []), album]);
  return h(
    "div",
    null,
    header("Music"),
    h(
      "div",
      { class: "toolbar" },
      btn("shuffle-all", "pill", () => playAndShow(shuffled(music.flatMap((a) => a.tracks)), 0), "Shuffle everything"),
      tab("albums", "Albums"),
      tab("artists", "Artists"),
    ),
    musicTab === "albums"
      ? h("div", { class: "grid" }, ...music.map(albumCard))
      : h(
          "div",
          { class: "list" },
          ...[...artists].map(([name, albums]) =>
            btn(
              `artist:${name}`,
              "row",
              () => push("artist", () => artistView(name)),
              h("span", { class: "grow" }, name),
              h("span", { class: "end" }, `${albums.length} album${albums.length === 1 ? "" : "s"}`),
            ),
          ),
        ),
  );
}

function artistView(name: string): HTMLElement {
  const albums = store.lib.music.filter((a) => a.artist === name);
  return h(
    "div",
    null,
    header(name),
    h(
      "div",
      { class: "toolbar" },
      btn("artist-play", "pill", () => playAndShow(albums.flatMap((a) => a.tracks), 0), "Play all"),
      btn("artist-shuffle", "pill", () => playAndShow(shuffled(albums.flatMap((a) => a.tracks)), 0), "Shuffle"),
    ),
    h("div", { class: "grid" }, ...albums.map(albumCard)),
  );
}

function trackRows(tracks: Track[], onPick: (index: number) => void): HTMLElement {
  return h(
    "div",
    { class: "list" },
    ...tracks.map((t, i) =>
      btn(
        `track:${t.id}`,
        `row ${player.current?.id === t.id ? "playing" : ""}`,
        () => onPick(i),
        h("span", { class: "no" }, String(i + 1)),
        h("span", { class: "grow" }, t.title),
        h("span", { class: "end" }, t.duration ? fmtTime(t.duration) : ""),
      ),
    ),
  );
}

function albumView(id: string): HTMLElement {
  const album = store.lib.music.find((a) => a.id === id);
  if (!album) return h("div", { class: "empty" }, "This album is no longer in the library.");
  return h(
    "div",
    null,
    h(
      "div",
      { class: "detail" },
      artBox(album.artId, album.title),
      h(
        "div",
        null,
        h("h1", null, album.title),
        h("div", { class: "muted" }, [album.artist, album.year].filter(Boolean).join(" · ")),
        h(
          "div",
          { class: "toolbar" },
          btn("album-play", "pill", () => playAndShow(album.tracks, 0), "Play"),
          btn("album-shuffle", "pill", () => playAndShow(shuffled(album.tracks), 0), "Shuffle"),
        ),
      ),
    ),
    trackRows(album.tracks, (i) => playAndShow(album.tracks, i)),
  );
}

function booksView(): HTMLElement {
  const { audiobooks } = store.lib;
  return h(
    "div",
    null,
    header("Audiobooks"),
    audiobooks.length
      ? h("div", { class: "grid", style: "margin-top:1.5rem" }, ...audiobooks.map((b) => bookCard(b, `book:${b.id}`, () => push("book", () => bookView(b.id)))))
      : h("div", { class: "empty" }, "No audiobooks yet. Add a folder in Settings."),
  );
}

function bookView(id: string): HTMLElement {
  const book = store.lib.audiobooks.find((b) => b.id === id);
  if (!book) return h("div", { class: "empty" }, "This book is no longer in the library.");
  const p = store.lib.progress[book.id];
  const started = p && !p.finished;
  return h(
    "div",
    null,
    h(
      "div",
      { class: "detail" },
      artBox(book.artId, book.title),
      h(
        "div",
        null,
        h("h1", null, book.title),
        h(
          "div",
          { class: "muted" },
          [book.author, `${book.chapters.length} chapters`, book.duration && fmtTime(book.duration), p?.finished && "Finished"]
            .filter(Boolean)
            .join(" · "),
        ),
        h(
          "div",
          { class: "toolbar" },
          btn(
            "book-resume",
            "pill",
            () => {
              player.resume(book);
              openNowPlaying();
            },
            started ? `Resume chapter ${p.chapter + 1} at ${fmtTime(p.position)}` : "Start listening",
          ),
          started && btn("book-restart", "pill", () => playAndShow(book.chapters, 0, book), "Start over"),
        ),
      ),
    ),
    trackRows(book.chapters, (i) => playAndShow(book.chapters, i, book)),
  );
}

function nowView(): HTMLElement {
  const track = player.current;
  if (!track) return h("div", { class: "empty" }, "Nothing is playing.");
  const ctx = player.ctx;
  const skip = player.skip;
  const view = h(
    "div",
    { class: "now" },
    artBox(track.artId, track.album),
    h(
      "div",
      { class: "now-info" },
      h(
        "div",
        { class: "now-sub" },
        ctx.kind === "book" ? `${ctx.book.title} · chapter ${player.index + 1} of ${player.queue.length}` : track.album,
      ),
      h("h1", null, track.title),
      h("div", { class: "now-artist" }, ctx.kind === "book" ? ctx.book.author : track.artist),
      h("div", { class: "progress" }, h("div", { class: "fill", id: "np-fill" })),
      h("div", { class: "times" }, h("span", { id: "np-pos" }), h("span", { id: "np-dur" })),
      h(
        "div",
        { class: "toolbar" },
        btn("np-prev", "pill", () => player.prev(), "Previous"),
        btn("np-rew", "pill", () => player.seekBy(-skip), `- ${skip} s`),
        btn("np-play", "pill", () => player.toggle(), ""),
        btn("np-fwd", "pill", () => player.seekBy(skip), `+ ${skip} s`),
        btn("np-next", "pill", () => player.next(), "Next"),
      ),
      h(
        "div",
        { class: "toolbar" },
        ctx.kind === "book" &&
          btn("np-rate", "pill", () => {
            player.cycleRate();
            refresh();
          }, `Speed ${player.bookRate}x`),
        btn("np-sleep", "pill", () => {
          player.cycleSleep();
          refresh();
        }, player.sleepAt ? `Sleep in ${Math.ceil((player.sleepAt - Date.now()) / 60_000)} min` : "Sleep timer off"),
      ),
    ),
  );
  queueMicrotask(updateTransport);
  return view;
}

function settingsView(): HTMLElement {
  const { config, configPath, browser } = cfg;
  const folders = (kind: "music" | "audiobook", dirs: string[]) => [
    h("h2", null, kind === "music" ? "Music folders" : "Audiobook folders"),
    h(
      "div",
      { class: "list" },
      ...dirs.map((dir) =>
        btn(
          `rm:${kind}:${dir}`,
          "row",
          () => setDirs(kind, dirs.filter((d) => d !== dir)),
          h("span", { class: "grow" }, dir),
          h("span", { class: "end" }, "Remove"),
        ),
      ),
      btn(`add:${kind}`, "row", () => void openPicker(kind, ""), h("span", { class: "grow" }, "+ Add a folder")),
    ),
  ];
  return h(
    "div",
    null,
    header("Settings"),
    ...folders("music", config.musicDirs),
    ...folders("audiobook", config.audiobookDirs),
    h("h2", null, "Streaming sites"),
    h(
      "div",
      { class: "toolbar" },
      btn("zoom", "pill", () => {
        const next = ZOOM_CHOICES[(ZOOM_CHOICES.indexOf(config.siteZoom) + 1) % ZOOM_CHOICES.length];
        api.setZoom(next).then((res) => {
          cfg = res;
          refresh();
        }).catch(fail);
      }, zoomLabel(config.siteZoom)),
    ),
    h("h2", null, "Library"),
    h(
      "div",
      { class: "toolbar" },
      btn("rescan", "pill", () => {
        api.rescan().catch(fail);
        toast("Rescanning the library");
      }, "Rescan library"),
      btn("quit", "pill", () => {
        player.saveProgress();
        api.quit().catch(fail);
      }, "Exit OpenMedia"),
    ),
    h("p", { class: "muted" }, `Streaming services, port and browser (currently ${browser}) are set in ${configPath}`),
  );
}

function zoomLabel(setting: "auto" | number): string {
  const percent = (n: number | undefined) => (n ? `${Math.round(n * 100)}%` : "");
  return setting === "auto"
    ? `Size: automatic (${percent(siteScale("auto", screen.width * devicePixelRatio))})`
    : `Size: ${percent(setting)}`;
}

function setDirs(kind: "music" | "audiobook", dirs: string[]): void {
  const { musicDirs, audiobookDirs } = cfg.config;
  api
    .setDirs(kind === "music" ? dirs : musicDirs, kind === "audiobook" ? dirs : audiobookDirs)
    .then((res) => {
      cfg = res;
      refresh();
    })
    .catch(fail);
}

/** Folder browser, one view per level so Back walks up the way you came. */
async function openPicker(kind: "music" | "audiobook", dir: string): Promise<void> {
  let listing: FsResponse;
  try {
    listing = await api.fs(dir);
  } catch (e) {
    return fail(e);
  }
  push("picker", () =>
    h(
      "div",
      null,
      header(kind === "music" ? "Add a music folder" : "Add an audiobook folder", listing.path || "Pick a location"),
      h(
        "div",
        { class: "list", style: "margin-top:1.5rem" },
        listing.path &&
          btn("pick-use", "row", () => {
            while (top().name === "picker") stack.pop();
            const current = kind === "music" ? cfg.config.musicDirs : cfg.config.audiobookDirs;
            show(`add:${kind}`);
            setDirs(kind, [...current, listing.path]);
          }, h("span", { class: "grow" }, "Use this folder")),
        ...listing.dirs.map((d) =>
          btn(`dir:${d.path}`, "row", () => void openPicker(kind, d.path), h("span", { class: "grow" }, d.name)),
        ),
        !listing.dirs.length && h("div", { class: "muted", style: "padding:1rem" }, "No subfolders here."),
      ),
    ),
  );
}

// ---------------------------------------------------------------- transport UI

const barArt = h("div", { class: "slot" });
const barName = h("div", { class: "name" });
const barSub = h("div", { class: "muted" });
const barTime = h("div", { class: "end" });
barEl.append(barArt, h("div", { class: "grow" }, barName, barSub), barTime);
barEl.addEventListener("click", openNowPlaying);

function updateTransport(): void {
  const track = player.current;
  if (!track) return;
  const pos = player.audio.currentTime;
  const dur = player.duration;
  barTime.textContent = `${player.playing ? "Playing" : "Paused"} · ${fmtTime(pos)} / ${fmtTime(dur)}`;
  const set = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el && el.textContent !== text) el.textContent = text;
  };
  set("np-pos", fmtTime(pos));
  set("np-dur", fmtTime(dur));
  const toggle = byKey(viewEl, "np-play");
  if (toggle) toggle.textContent = player.playing ? "Pause" : "Play";
  const fill = document.getElementById("np-fill");
  if (fill) fill.style.width = `${dur ? (pos / dur) * 100 : 0}%`;
}

player.onState = updateTransport;
player.onTrack = () => {
  const track = player.current!;
  barEl.hidden = false;
  barArt.replaceChildren(artBox(track.artId, track.album));
  barName.textContent = track.title;
  barSub.textContent = player.ctx.kind === "book" ? player.ctx.book.title : track.artist;
  updateTransport();
  // Lists highlight the playing track and the now-playing view shows it.
  if (stack.length && ["now", "album", "book"].includes(top().name)) refresh();
};

// ---------------------------------------------------------------- start-up

function clockText(): string {
  return new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

async function pollStatus(): Promise<void> {
  // Assume a scan was running at page load so its results get picked up.
  let wasScanning = true;
  for (;;) {
    const asked = Date.now();
    try {
      const status = await api.status();
      // Ignore answers that predate the launch that opened the overlay.
      if (!status.player && asked > overlaySince) closeOverlay();
      const chip = $("chip");
      chip.hidden = !status.scanning;
      chip.textContent = `Scanning library: ${status.scanned} files`;
      if (wasScanning && !status.scanning) {
        store.lib = await api.library();
        if (top().name !== "now") refresh();
      }
      wasScanning = status.scanning;
    } catch {
      // Server gone (it exits when asked to quit); keep the page quiet.
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function start(): Promise<void> {
  [cfg, store.lib] = await Promise.all([api.config(), api.library()]);
  initNav({
    back,
    playPause: () => player.toggle(),
    next: () => player.next(),
    prev: () => player.prev(),
    nowPlaying: openNowPlaying,
  });
  push("home", homeView);
  setInterval(() => {
    const clock = document.getElementById("clock");
    if (clock) clock.textContent = clockText();
  }, 10_000);
  window.addEventListener("pagehide", () => player.saveProgress());
  void pollStatus();
}

start().catch((e) => {
  viewEl.replaceChildren(h("div", { class: "empty" }, `OpenMedia could not start: ${e.message}`));
});
