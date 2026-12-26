export type BrowserChoice = "auto" | "chrome" | "edge" | "brave" | "firefox" | "chromium" | "default";

export interface Service {
  id: string;
  name: string;
  url: string;
  /** Tile background (any CSS colour or gradient). */
  color?: string;
  textColor?: string;
  /** Set to false to leave this site alone (no couch controls). */
  couch?: boolean;
}

export interface Config {
  port: number;
  browser: BrowserChoice;
  /** Full path to a browser executable; overrides `browser`. */
  browserPath?: string;
  /** Extra command-line flags passed to the browser. */
  browserArgs?: string[];
  /** Drive streaming sites with arrow keys / gamepad (Chromium browsers only). */
  couchControls: boolean;
  /** Size of streaming sites: "auto" fits them to the screen, or a factor such as 1.5. */
  siteZoom: "auto" | number;
  services: Service[];
  musicDirs: string[];
  audiobookDirs: string[];
}

export interface Track {
  id: string;
  title: string;
  artist: string;
  album: string;
  trackNo: number | null;
  discNo: number | null;
  /** Seconds; 0 when unknown. */
  duration: number;
  artId: string | null;
}

export interface Album {
  id: string;
  title: string;
  artist: string;
  year: number | null;
  artId: string | null;
  tracks: Track[];
}

export interface Audiobook {
  id: string;
  title: string;
  author: string;
  artId: string | null;
  duration: number;
  chapters: Track[];
}

export interface BookProgress {
  chapter: number;
  position: number;
  updated: number;
  finished: boolean;
}

export interface LibraryResponse {
  music: Album[];
  audiobooks: Audiobook[];
  progress: Record<string, BookProgress>;
}

export interface StatusResponse {
  /** Id of the streaming service currently open in a tracked browser window. */
  player: string | null;
  scanning: boolean;
  scanned: number;
}

export interface ConfigResponse {
  config: Config;
  configPath: string;
  browser: string;
}

export interface FsEntry {
  name: string;
  path: string;
}

export interface FsResponse {
  path: string;
  parent: string | null;
  dirs: FsEntry[];
}
