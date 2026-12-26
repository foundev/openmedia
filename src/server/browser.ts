import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Config, Service } from "../shared/types";
import { dataDir } from "./config";
import { attachCouch, COUCH_ARGS, COUCH_STDIO } from "./couch";

type Kind = "chrome" | "edge" | "brave" | "firefox" | "chromium";
interface Found {
  kind: Kind;
  exe: string;
}

// Chromium itself usually ships without Widevine, so it is the last resort.
const AUTO_ORDER: Kind[] = ["chrome", "edge", "brave", "firefox", "chromium"];

function candidates(kind: Kind): string[] {
  if (process.platform === "win32") {
    const rel: Record<Kind, string> = {
      chrome: "Google\\Chrome\\Application\\chrome.exe",
      edge: "Microsoft\\Edge\\Application\\msedge.exe",
      brave: "BraveSoftware\\Brave-Browser\\Application\\brave.exe",
      firefox: "Mozilla Firefox\\firefox.exe",
      chromium: "Chromium\\Application\\chrome.exe",
    };
    return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
      .filter((r): r is string => !!r)
      .map((r) => path.join(r, rel[kind]));
  }
  if (process.platform === "darwin") {
    const app: Record<Kind, string> = {
      chrome: "Google Chrome.app/Contents/MacOS/Google Chrome",
      edge: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      brave: "Brave Browser.app/Contents/MacOS/Brave Browser",
      firefox: "Firefox.app/Contents/MacOS/firefox",
      chromium: "Chromium.app/Contents/MacOS/Chromium",
    };
    return ["/Applications", path.join(os.homedir(), "Applications")].map((r) => path.join(r, app[kind]));
  }
  const names: Record<Kind, string[]> = {
    chrome: ["google-chrome", "google-chrome-stable"],
    edge: ["microsoft-edge", "microsoft-edge-stable"],
    brave: ["brave-browser", "brave"],
    firefox: ["firefox"],
    chromium: ["chromium", "chromium-browser"],
  };
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  return names[kind].flatMap((n) => dirs.map((d) => path.join(d, n)));
}

function find(kind: Kind): Found | null {
  const exe = candidates(kind).find((c) => fs.existsSync(c));
  return exe ? { kind, exe } : null;
}

function resolve(cfg: Config): Found | null {
  if (cfg.browserPath) {
    if (!fs.existsSync(cfg.browserPath)) throw new Error(`browserPath not found: ${cfg.browserPath}`);
    const base = path.basename(cfg.browserPath).toLowerCase();
    const kind: Kind = base.includes("firefox") ? "firefox" : base.includes("edge") ? "edge" : "chrome";
    return { kind, exe: cfg.browserPath };
  }
  if (cfg.browser === "default") return null;
  if (cfg.browser !== "auto") {
    const found = find(cfg.browser);
    if (!found) throw new Error(`Browser "${cfg.browser}" was not found; set "browserPath" in the config.`);
    return found;
  }
  for (const kind of AUTO_ORDER) {
    const found = find(kind);
    if (found) return found;
  }
  return null;
}

function openWithOs(url: string): void {
  const [cmd, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  spawn(cmd as string, args as string[], { stdio: "ignore", detached: true })
    .on("error", (e) => console.error(`Could not open ${url}: ${e.message}`))
    .unref();
}

/**
 * Asks a browser to close and waits for it. The close must be a polite one:
 * a browser that is killed outright loses the cookies it has not yet written
 * to disk, which signs the user out of everything. Force is the fallback for
 * a browser that ignores the request.
 */
function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const windows = process.platform === "win32" && child.pid !== undefined;
  const taskkill = (...flags: string[]) =>
    spawn("taskkill", ["/pid", String(child.pid), ...flags], { stdio: "ignore" }).on("error", () => child.kill());
  return new Promise((done) => {
    const force = setTimeout(() => (windows ? taskkill("/T", "/F") : child.kill("SIGKILL")), 5000);
    const giveUp = setTimeout(done, 8000);
    child.once("exit", () => {
      clearTimeout(force);
      clearTimeout(giveUp);
      done();
    });
    // Without /F, taskkill sends the window a normal close request.
    if (windows) taskkill();
    else child.kill("SIGTERM");
  });
}

/**
 * Runs the launcher UI and the streaming sites in two separate browser
 * profiles kept under the data directory. Separate profiles mean separate
 * processes, which is what makes kiosk mode reliable and lets us know when a
 * player window has been closed.
 */
export class Browsers {
  private readonly found: Found | null;
  private ui?: ChildProcess;
  private player?: { child: ChildProcess; serviceId: string };

  constructor(private readonly cfg: Config) {
    this.found = resolve(cfg);
  }

  get name(): string {
    return this.found ? this.found.kind : "system default";
  }

  get playing(): string | null {
    return this.player?.serviceId ?? null;
  }

  private start(profile: string, url: string, windowed: boolean, couch = false, scale?: number): ChildProcess | null {
    if (!this.found) {
      openWithOs(url);
      return null;
    }
    const dir = path.join(dataDir, "profiles", profile);
    fs.mkdirSync(dir, { recursive: true });
    let args: string[];
    if (this.found.kind === "firefox") {
      args = ["-profile", dir, "-no-remote", ...(windowed ? [] : ["--kiosk"]), url];
    } else {
      args = [
        `--user-data-dir=${dir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-crash-restore-bubble",
        "--autoplay-policy=no-user-gesture-required",
        ...(windowed ? [`--app=${url}`, "--window-size=1280,720"] : ["--kiosk", url]),
      ];
      if (this.found.kind === "edge" && !windowed) args.push("--edge-kiosk-type=fullscreen");
    }
    // Renders pages larger, like the browser's own zoom but for the whole window.
    if (scale && this.found.kind !== "firefox") args.unshift(`--force-device-scale-factor=${scale}`);
    args.unshift(...(this.cfg.browserArgs ?? []));
    if (!couch) return spawn(this.found.exe, args, { stdio: "ignore" });
    return spawn(this.found.exe, [...COUCH_ARGS, ...args], { stdio: [...COUCH_STDIO] });
  }

  /** Opens the launcher UI. `onClosed` fires when the user closes its window. */
  openUi(url: string, windowed: boolean, onClosed: () => void): void {
    const child = this.start("ui", url, windowed);
    if (!child) return;
    this.ui = child;
    const started = Date.now();
    child.on("error", (e) => console.error(`Could not start the browser: ${e.message}`));
    child.on("exit", () => {
      this.ui = undefined;
      // A browser that exits straight away has handed off to another
      // process, so its exit says nothing about the window.
      if (Date.now() - started > 5000) onClosed();
      else console.log(`The browser process exited early; open ${url} yourself if no window appeared.`);
    });
  }

  /**
   * `tracked`: we will know when the window closes. `couch`: the site can be
   * driven with arrows / gamepad and left by holding Esc.
   */
  async launch(service: Service, windowed: boolean, scale?: number): Promise<{ tracked: boolean; couch: boolean }> {
    await this.closePlayer();
    const couch = this.cfg.couchControls && service.couch !== false && !!this.found && this.found.kind !== "firefox";
    const child = this.start("players", service.url, windowed, couch, scale);
    if (!child) return { tracked: false, couch: false };
    if (couch) attachCouch(child, () => void this.closePlayer());
    const entry = { child, serviceId: service.id };
    this.player = entry;
    const clear = () => {
      if (this.player === entry) this.player = undefined;
    };
    child.on("error", (e) => {
      console.error(`Could not start the browser: ${e.message}`);
      clear();
    });
    child.on("exit", clear);
    return { tracked: true, couch };
  }

  async closePlayer(): Promise<void> {
    const current = this.player;
    if (!current) return;
    this.player = undefined;
    await stop(current.child);
  }

  async shutdown(): Promise<void> {
    await Promise.all([this.closePlayer(), this.ui ? stop(this.ui) : undefined]);
  }
}
