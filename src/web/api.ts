import type {
  BookProgress,
  ConfigResponse,
  FsResponse,
  LibraryResponse,
  StatusResponse,
} from "../shared/types";

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    // Lets a progress save finish even while the window is closing.
    keepalive: method !== "GET",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export const api = {
  config: () => req<ConfigResponse>("GET", "/api/config"),
  library: () => req<LibraryResponse>("GET", "/api/library"),
  status: () => req<StatusResponse>("GET", "/api/status"),
  launch: (id: string) => req<{ tracked: boolean; couch: boolean }>("POST", `/api/launch/${encodeURIComponent(id)}`, {
      // Physical pixels, so the server can size the site for this screen.
      screenWidth: Math.round(screen.width * devicePixelRatio),
    }),
  setZoom: (siteZoom: "auto" | number) => req<ConfigResponse>("PUT", "/api/zoom", { siteZoom }),
  closePlayer: () => req<unknown>("POST", "/api/player/close"),
  saveProgress: (bookId: string, p: Omit<BookProgress, "updated">) =>
    req<BookProgress>("PUT", `/api/progress/${encodeURIComponent(bookId)}`, p),
  setDirs: (musicDirs: string[], audiobookDirs: string[]) =>
    req<ConfigResponse>("PUT", "/api/dirs", { musicDirs, audiobookDirs }),
  rescan: () => req<unknown>("POST", "/api/rescan"),
  fs: (path: string) => req<FsResponse>("GET", `/api/fs?path=${encodeURIComponent(path)}`),
  quit: () => req<unknown>("POST", "/api/quit"),
};
