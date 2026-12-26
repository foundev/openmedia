import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BookProgress, Config, Service } from "../shared/types";

export const dataDir = process.env.OPENMEDIA_HOME || path.join(os.homedir(), ".openmedia");
export const configPath = path.join(dataDir, "config.json");
const statePath = path.join(dataDir, "state.json");

const defaultServices: Service[] = [
  { id: "netflix", name: "Netflix", url: "https://www.netflix.com/", color: "#141414", textColor: "#e50914" },
  { id: "tf1", name: "TF1+", url: "https://www.tf1.fr/", color: "linear-gradient(135deg,#0a1a6b,#2d4bff)" },
  { id: "m6", name: "M6+", url: "https://www.m6.fr/", color: "linear-gradient(135deg,#1b1b2f,#7a2cff)" },
  { id: "arte", name: "arte", url: "https://www.arte.tv/fr/", color: "#fa481c" },
  { id: "francetv", name: "france.tv", url: "https://www.france.tv/", color: "linear-gradient(135deg,#0b1533,#1d3a8a)" },
  { id: "youtube", name: "YouTube", url: "https://www.youtube.com/", color: "#f2f2f2", textColor: "#e00000" },
];

function defaults(): Config {
  const home = os.homedir();
  const existing = (...dirs: string[]) => dirs.filter((d) => fs.existsSync(d));
  return {
    port: 8686,
    browser: "auto",
    couchControls: true,
    siteZoom: "auto",
    services: defaultServices,
    musicDirs: existing(path.join(home, "Music")),
    audiobookDirs: existing(path.join(home, "Audiobooks")),
  };
}

export function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string): T | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${(e as Error).message}`);
  }
}

export function loadConfig(): Config {
  const saved = readJson<Partial<Config>>(configPath);
  const cfg: Config = { ...defaults(), ...saved };
  for (const key of ["services", "musicDirs", "audiobookDirs"] as const) {
    if (!Array.isArray(cfg[key])) throw new Error(`${configPath}: "${key}" must be a list`);
  }
  if (!saved) writeJson(configPath, cfg);
  return cfg;
}

export function saveConfig(cfg: Config): void {
  writeJson(configPath, cfg);
}

interface State {
  books: Record<string, BookProgress>;
}
let state: State | undefined;

export function getProgress(): Record<string, BookProgress> {
  if (!state) {
    try {
      state = readJson<State>(statePath);
    } catch {
      // A corrupt state file only costs resume positions; start fresh.
    }
    state = { books: { ...state?.books } };
  }
  return state.books;
}

export function setProgress(bookId: string, progress: BookProgress): void {
  getProgress()[bookId] = progress;
  writeJson(statePath, state);
}
