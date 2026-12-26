import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  BookProgress,
  Config,
  ConfigResponse,
  FsResponse,
  LibraryResponse,
  StatusResponse,
} from "../shared/types";
import type { Browsers } from "./browser";
import { configPath, getProgress, saveConfig, setProgress } from "./config";
import type { Library } from "./library";
import { siteScale } from "../shared/zoom";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".m4b": "audio/mp4",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wav": "audio/wav",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

const webDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "web");

export interface Deps {
  cfg: Config;
  port: number;
  windowed: boolean;
  library: Library;
  browsers: Browsers;
  quit: () => void;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function json(res: http.ServerResponse, body: unknown, status = 200): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new HttpError(413, "Body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Body must be JSON");
  }
}

async function sendFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  file: string,
  cacheControl: string,
): Promise<void> {
  let st: fs.Stats;
  try {
    st = await fsp.stat(file);
  } catch {
    throw new HttpError(404, "Not found");
  }
  if (!st.isFile()) throw new HttpError(404, "Not found");

  const headers: Record<string, string | number> = {
    "Content-Type": MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
  };
  let start = 0;
  let end = st.size - 1;
  let status = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(Number(range[2]), end);
    } else {
      start = Math.max(0, st.size - Number(range[2]));
    }
    if (start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${st.size}` });
      res.end();
      return;
    }
    status = 206;
    headers["Content-Range"] = `bytes ${start}-${end}/${st.size}`;
  }
  headers["Content-Length"] = end - start + 1;
  res.writeHead(status, headers);
  if (req.method === "HEAD" || st.size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

async function listDirs(dir: string): Promise<FsResponse> {
  if (!dir) {
    const roots = [os.homedir()];
    if (process.platform === "win32") {
      for (let c = 65; c <= 90; c++) {
        const drive = `${String.fromCharCode(c)}:\\`;
        if (fs.existsSync(drive)) roots.push(drive);
      }
    } else {
      roots.push("/");
      for (const extra of ["/media", "/mnt", "/Volumes"]) if (fs.existsSync(extra)) roots.push(extra);
    }
    return { path: "", parent: null, dirs: roots.map((r) => ({ name: r, path: r })) };
  }
  const full = path.resolve(dir);
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(full, { withFileTypes: true });
  } catch {
    throw new HttpError(404, "Cannot read that folder");
  }
  const parent = path.dirname(full);
  return {
    path: full,
    parent: parent === full ? "" : parent,
    dirs: entries
      .filter((e) => e.isDirectory() && !/^[.$]/.test(e.name))
      .map((e) => ({ name: e.name, path: path.join(full, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })),
  };
}

function cleanDirs(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !path.isAbsolute(v))) {
    throw new HttpError(400, "Folders must be a list of absolute paths");
  }
  for (const dir of value as string[]) {
    if (!fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new HttpError(400, `Not a folder: ${dir}`);
  }
  return [...new Set((value as string[]).map((d) => path.resolve(d)))];
}

export function createServer(deps: Deps): http.Server {
  const { cfg, library, browsers } = deps;
  const hosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`]);

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const host = req.headers.host ?? "";
    // The server only ever answers its own page: this blocks DNS rebinding
    // and other websites posting to it.
    if (!hosts.has(host)) throw new HttpError(403, "Forbidden");
    const method = req.method ?? "GET";
    const read = method === "GET" || method === "HEAD";
    if (!read && req.headers.origin && req.headers.origin !== `http://${host}`) throw new HttpError(403, "Forbidden");

    const url = new URL(req.url ?? "/", `http://${host}`);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const is = (m: string, ...p: string[]) =>
      method === m && parts.length === p.length && p.every((seg, i) => seg === "*" || seg === parts[i]);

    if (is("GET", "api", "config")) {
      return json(res, { config: cfg, configPath, browser: browsers.name } satisfies ConfigResponse);
    }
    if (is("PUT", "api", "dirs")) {
      const body = await readBody(req);
      cfg.musicDirs = cleanDirs(body.musicDirs);
      cfg.audiobookDirs = cleanDirs(body.audiobookDirs);
      saveConfig(cfg);
      void library.scan(cfg);
      return json(res, { config: cfg, configPath, browser: browsers.name } satisfies ConfigResponse);
    }
    if (is("GET", "api", "library")) {
      return json(res, {
        music: library.music,
        audiobooks: library.audiobooks,
        progress: getProgress(),
      } satisfies LibraryResponse);
    }
    if (is("POST", "api", "rescan")) {
      void library.scan(cfg);
      return json(res, { ok: true });
    }
    if (is("GET", "api", "status")) {
      return json(res, {
        player: browsers.playing,
        scanning: library.scanning,
        scanned: library.scanned,
      } satisfies StatusResponse);
    }
    if (is("POST", "api", "launch", "*")) {
      const service = cfg.services.find((s) => s.id === parts[2]);
      if (!service) throw new HttpError(404, "Unknown service");
      if (!/^https?:\/\//i.test(service.url)) throw new HttpError(400, `${service.name} has an invalid URL`);
      const body = await readBody(req).catch(() => ({}));
      const screenWidth = body.screenWidth > 0 ? Number(body.screenWidth) : undefined;
      return json(res, await browsers.launch(service, deps.windowed, siteScale(cfg.siteZoom, screenWidth)));
    }
    if (is("PUT", "api", "zoom")) {
      const { siteZoom } = await readBody(req);
      if (siteZoom !== "auto" && !(siteZoom >= 0.5 && siteZoom <= 5)) throw new HttpError(400, "Bad zoom");
      cfg.siteZoom = siteZoom;
      saveConfig(cfg);
      return json(res, { config: cfg, configPath, browser: browsers.name } satisfies ConfigResponse);
    }
    if (is("POST", "api", "player", "close")) {
      await browsers.closePlayer();
      return json(res, { ok: true });
    }
    if (is("PUT", "api", "progress", "*")) {
      if (!library.audiobooks.some((book) => book.id === parts[2])) throw new HttpError(404, "Unknown book");
      const b = await readBody(req);
      if (!Number.isInteger(b.chapter) || b.chapter < 0 || !(b.position >= 0)) throw new HttpError(400, "Bad progress");
      const progress: BookProgress = {
        chapter: b.chapter,
        position: Number(b.position),
        updated: Date.now(),
        finished: b.finished === true,
      };
      setProgress(parts[2], progress);
      return json(res, progress);
    }
    if (is("GET", "api", "fs")) {
      return json(res, await listDirs(url.searchParams.get("path") ?? ""));
    }
    if (is("POST", "api", "quit")) {
      json(res, { ok: true });
      deps.quit();
      return;
    }
    if (read && parts.length === 2 && parts[0] === "media") {
      const file = library.pathOf(parts[1]);
      if (!file) throw new HttpError(404, "Not found");
      return sendFile(req, res, file, "no-cache");
    }
    if (read && parts.length === 2 && parts[0] === "art") {
      const art = await library.artOf(parts[1]);
      if (!art) throw new HttpError(404, "Not found");
      if ("file" in art) return sendFile(req, res, art.file, "max-age=86400");
      res.writeHead(200, { "Content-Type": art.type, "Content-Length": art.data.length, "Cache-Control": "max-age=86400" });
      res.end(method === "HEAD" ? undefined : art.data);
      return;
    }
    if (read && parts[0] !== "api") {
      const file = path.join(webDir, ...(parts.length ? parts : ["index.html"]));
      if (!file.startsWith(webDir + path.sep)) throw new HttpError(404, "Not found");
      return sendFile(req, res, file, "no-cache");
    }
    throw new HttpError(404, "Not found");
  }

  return http.createServer((req, res) => {
    route(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) res.destroy();
      else json(res, { error: status === 500 ? "Internal error" : e.message }, status);
    });
  });
}
