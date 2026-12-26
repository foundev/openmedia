import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { parseFile, selectCover } from "music-metadata";
import type { Album, Audiobook, Config, Track } from "../shared/types";
import { dataDir, readJson, writeJson } from "./config";

const AUDIO = new Set([".mp3", ".m4a", ".m4b", ".flac", ".ogg", ".opus", ".wav"]);
const IMAGE = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const DISC_DIR = /^(cd|dis[ck]|disque|part|partie|vol|volume)[\s._-]*\d+$/i;
const CACHE_VERSION = 1;
const cachePath = path.join(dataDir, "library-cache.json");

interface Meta {
  title?: string;
  artist?: string;
  albumArtist?: string;
  album?: string;
  year?: number;
  trackNo?: number;
  discNo?: number;
  duration?: number;
  embeddedArt: boolean;
}

interface Scanned {
  id: string;
  file: string;
  root: string;
  dir: string;
  folderArt?: string;
  meta: Meta;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  meta: Meta;
}
type Cache = Record<string, CacheEntry>;

const hash = (s: string) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 16);
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
const stem = (file: string) => path.basename(file, path.extname(file));

/** The value every item shares, or undefined when they differ or it is empty. */
function common<T>(items: T[], pick: (item: T) => string | undefined): string | undefined {
  const first = pick(items[0]);
  return first && items.every((i) => pick(i) === first) ? first : undefined;
}

async function walk(dir: string, root: string, out: Omit<Scanned, "id" | "meta">[]): Promise<void> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const audio: string[] = [];
  const subdirs: string[] = [];
  let art: string | undefined;
  let artRank = Infinity;
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    const ext = path.extname(e.name).toLowerCase();
    if (e.isDirectory()) subdirs.push(full);
    else if (!e.isFile()) continue;
    else if (AUDIO.has(ext)) audio.push(full);
    else if (IMAGE.has(ext)) {
      const rank = /^(cover|folder|front)/i.test(e.name) ? 0 : 1;
      if (rank < artRank) [art, artRank] = [full, rank];
    }
  }
  for (const file of audio) out.push({ file, root, dir, folderArt: art });
  for (const sub of subdirs) await walk(sub, root, out);
}

async function readMeta(file: string): Promise<Meta> {
  try {
    const { common: c, format } = await parseFile(file, { duration: false });
    return {
      title: c.title,
      artist: c.artist,
      albumArtist: c.albumartist,
      album: c.album,
      year: c.year,
      trackNo: c.track.no ?? undefined,
      discNo: c.disk.no ?? undefined,
      duration: format.duration,
      embeddedArt: !!c.picture?.length,
    };
  } catch {
    return { embeddedArt: false };
  }
}

async function pool<T>(items: T[], workers: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (next < items.length) await fn(items[next++]);
    }),
  );
}

export class Library {
  music: Album[] = [];
  audiobooks: Audiobook[] = [];
  scanning = false;
  scanned = 0;

  private files = new Map<string, string>();
  /** Track id -> "embedded" or the path of a folder image. */
  private art = new Map<string, string>();
  private again = false;

  pathOf(id: string): string | undefined {
    return this.files.get(id);
  }

  async artOf(id: string): Promise<{ file: string } | { data: Uint8Array; type: string } | null> {
    const src = this.art.get(id);
    const file = this.files.get(id);
    if (!src || !file) return null;
    if (src !== "embedded") return { file: src };
    try {
      const { common: c } = await parseFile(file, { duration: false });
      const cover = selectCover(c.picture);
      return cover ? { data: cover.data, type: cover.format } : null;
    } catch {
      return null;
    }
  }

  /** Rescans every configured folder. Calls made mid-scan queue one more pass. */
  async scan(cfg: Config): Promise<void> {
    if (this.scanning) {
      this.again = true;
      return;
    }
    this.scanning = true;
    this.scanned = 0;
    try {
      let cache: Cache = {};
      try {
        const saved = readJson<{ version: number; entries: Cache }>(cachePath);
        if (saved?.version === CACHE_VERSION) cache = saved.entries;
      } catch {
        // An unreadable cache just means a full rescan.
      }
      const nextCache: Cache = {};
      const music = await this.scanRoots(cfg.musicDirs, cache, nextCache);
      const books = await this.scanRoots(cfg.audiobookDirs, cache, nextCache);

      const files = new Map<string, string>();
      const art = new Map<string, string>();
      for (const s of [...music, ...books]) {
        files.set(s.id, s.file);
        const src = s.meta.embeddedArt ? "embedded" : s.folderArt;
        if (src) art.set(s.id, src);
      }
      const track = (s: Scanned, album: string, title?: string): Track => ({
        id: s.id,
        title: title ?? s.meta.title ?? stem(s.file),
        artist: s.meta.artist || s.meta.albumArtist || "Unknown artist",
        album,
        trackNo: s.meta.trackNo ?? null,
        discNo: s.meta.discNo ?? null,
        duration: s.meta.duration ?? 0,
        artId: art.has(s.id) ? s.id : null,
      });

      this.music = buildMusic(music, track);
      this.audiobooks = buildBooks(books, track);
      this.files = files;
      this.art = art;
      writeJson(cachePath, { version: CACHE_VERSION, entries: nextCache });
    } catch (e) {
      console.error(`Library scan failed: ${(e as Error).message}`);
    } finally {
      this.scanning = false;
      if (this.again) {
        this.again = false;
        void this.scan(cfg);
      }
    }
  }

  private async scanRoots(dirs: string[], cache: Cache, nextCache: Cache): Promise<Scanned[]> {
    const found = new Map<string, Omit<Scanned, "id" | "meta">>();
    for (const dir of dirs) {
      const root = path.resolve(dir);
      const list: Omit<Scanned, "id" | "meta">[] = [];
      await walk(root, root, list);
      for (const item of list) if (!found.has(item.file)) found.set(item.file, item);
    }
    const out: Scanned[] = [];
    await pool([...found.values()], 8, async (item) => {
      try {
        const st = await fsp.stat(item.file);
        const hit = cache[item.file];
        const meta = hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size ? hit.meta : await readMeta(item.file);
        nextCache[item.file] = { mtimeMs: st.mtimeMs, size: st.size, meta };
        out.push({ ...item, id: hash(item.file), meta });
      } catch {
        // File vanished mid-scan.
      }
      this.scanned++;
    });
    return out;
  }
}

type MakeTrack = (s: Scanned, album: string, title?: string) => Track;

function buildMusic(files: Scanned[], track: MakeTrack): Album[] {
  const groups = new Map<string, Scanned[]>();
  for (const s of files) {
    const album = (s.meta.album || path.basename(s.dir)).toLowerCase();
    // Without an album-artist tag, group by folder so compilations stay whole.
    const key = s.meta.albumArtist ? `a\0${s.meta.albumArtist.toLowerCase()}\0${album}` : `d\0${s.dir}\0${album}`;
    const group = groups.get(key);
    if (group) group.push(s);
    else groups.set(key, [s]);
  }
  const albums = [...groups].map(([key, items]): Album => {
    items.sort(
      (a, b) =>
        (a.meta.discNo ?? 1) - (b.meta.discNo ?? 1) ||
        (a.meta.trackNo ?? 1e9) - (b.meta.trackNo ?? 1e9) ||
        natural(a.file, b.file),
    );
    const title = items[0].meta.album || path.basename(items[0].dir);
    const artist = common(items, (i) => i.meta.albumArtist || i.meta.artist || "Unknown artist") ?? "Various artists";
    const tracks = items.map((i) => track(i, title));
    return {
      id: hash(key),
      title,
      artist,
      year: items.find((i) => i.meta.year)?.meta.year ?? null,
      artId: tracks.find((t) => t.artId)?.artId ?? null,
      tracks,
    };
  });
  return albums.sort((a, b) => natural(a.artist, b.artist) || (a.year ?? 0) - (b.year ?? 0) || natural(a.title, b.title));
}

function buildBooks(files: Scanned[], track: MakeTrack): Audiobook[] {
  const groups = new Map<string, Scanned[]>();
  for (const s of files) {
    // A loose file in the root is a book by itself; otherwise the folder is
    // the book, with "CD 1" / "Part 2" style subfolders folded into it.
    let key = s.file;
    if (s.dir !== s.root) {
      key = s.dir;
      while (key !== s.root && DISC_DIR.test(path.basename(key))) key = path.dirname(key);
    }
    const group = groups.get(key);
    if (group) group.push(s);
    else groups.set(key, [s]);
  }
  const books = [...groups].map(([key, items]): Audiobook => {
    items.sort((a, b) => natural(a.file, b.file));
    const single = items.length === 1 && items[0].file === key;
    const title = single
      ? items[0].meta.album || items[0].meta.title || stem(key)
      : common(items, (i) => i.meta.album) ?? path.basename(key);
    const tagged = new Set(items.map((i) => i.meta.title).filter(Boolean)).size === items.length;
    // Untagged chapters are named by their path inside the book ("CD 1 / 03").
    const fileName = (i: Scanned) =>
      single ? stem(i.file) : path.relative(key, i.file).slice(0, -path.extname(i.file).length).split(path.sep).join(" / ");
    const chapters = items.map((i) => track(i, title, tagged ? i.meta.title : fileName(i)));
    return {
      id: hash(key),
      title,
      author: common(items, (i) => i.meta.albumArtist || i.meta.artist) ?? "",
      artId: chapters.find((c) => c.artId)?.artId ?? null,
      duration: chapters.reduce((sum, c) => sum + c.duration, 0),
      chapters,
    };
  });
  return books.sort((a, b) => natural(a.title, b.title));
}
