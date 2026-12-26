import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";

/** Flags and stdio that give us a private debugging channel to the browser. */
export const COUCH_ARGS = ["--remote-debugging-pipe"];
export const COUCH_STDIO = ["ignore", "ignore", "ignore", "pipe", "pipe"] as const;

const BINDING = "__openmediaSend";
// The script runs in its own JavaScript world: the site cannot see it or call
// the binding, and it cannot collide with the site's code.
const WORLD = "openmedia";

const KEYS: Record<string, { key: string; code: string; vk: number; text?: string }> = {
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
  f: { key: "f", code: "KeyF", vk: 70, text: "f" },
};

let script: string | undefined;
function couchScript(): string {
  script ??= fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "couch.js"), "utf8");
  return script;
}

/** Minimal Chrome DevTools Protocol client over the browser's debugging pipe. */
class CdpPipe {
  onEvent: (method: string, params: any, sessionId?: string) => void = () => {};
  private id = 0;
  private buffer = "";
  private readonly sent = new Map<number, string>();

  constructor(
    private readonly out: Writable,
    input: Readable,
  ) {
    out.on("error", () => {});
    input.on("error", () => {});
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      // Messages are JSON separated by NUL bytes.
      for (let end = this.buffer.indexOf("\0"); end >= 0; end = this.buffer.indexOf("\0")) {
        const text = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        try {
          const msg = JSON.parse(text);
          if (msg.method) this.onEvent(msg.method, msg.params, msg.sessionId);
          else if (msg.error) console.error(`Couch controls: ${this.sent.get(msg.id)} failed: ${msg.error.message}`);
          this.sent.delete(msg.id);
        } catch {
          // Ignore anything that is not a protocol message.
        }
      }
    });
  }

  send(method: string, params: object = {}, sessionId?: string): void {
    if (!this.out.writable) return;
    this.sent.set(++this.id, method);
    this.out.write(`${JSON.stringify({ id: this.id, method, params, sessionId })}\0`);
  }
}

/**
 * Installs the couch-control script in every page of a browser started with
 * COUCH_ARGS / COUCH_STDIO, and carries out the input it asks for.
 */
export function attachCouch(child: ChildProcess, onExit: () => void): void {
  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const source = couchScript();

  const act = (payload: string, sessionId?: string) => {
    let msg: any;
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    const point = Number.isFinite(msg.x) && Number.isFinite(msg.y) ? { x: msg.x, y: msg.y } : null;
    const mouse = (type: string, extra: object = {}) =>
      cdp.send("Input.dispatchMouseEvent", { type, ...point, ...extra }, sessionId);
    if (msg.t === "exit") {
      onExit();
    } else if (msg.t === "move" && point) {
      mouse("mouseMoved");
    } else if (msg.t === "click" && point) {
      mouse("mouseMoved");
      mouse("mousePressed", { button: "left", clickCount: 1 });
      mouse("mouseReleased", { button: "left", clickCount: 1 });
    } else if (msg.t === "key" && Object.hasOwn(KEYS, msg.k)) {
      const { key, code, vk, text } = KEYS[msg.k];
      const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
      cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...base }, sessionId);
      cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, sessionId);
    }
  };

  cdp.onEvent = (method, params, sessionId) => {
    if (method === "Target.attachedToTarget") {
      const session = params.sessionId as string;
      if (params.targetInfo?.type === "page") {
        // Scripts are only injected, and the binding only reports back, while
        // these two domains are enabled.
        cdp.send("Page.enable", {}, session);
        cdp.send("Runtime.enable", {}, session);
        cdp.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD }, session);
        cdp.send("Page.addScriptToEvaluateOnNewDocument", { source, worldName: WORLD, runImmediately: true }, session);
      }
      // New targets start paused so the script is in place before they load.
      if (params.waitingForDebugger) cdp.send("Runtime.runIfWaitingForDebugger", {}, session);
    } else if (method === "Runtime.bindingCalled" && params.name === BINDING) {
      act(params.payload, sessionId);
    }
  };
  cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
}
