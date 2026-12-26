/**
 * Couch controls. OpenMedia injects this into every page of a streaming site
 * so the site's own interface can be driven with arrow keys or a gamepad.
 *
 * Two modes:
 *  - navigation: arrows move a highlight between the page's clickable things,
 *    Enter clicks the highlighted one;
 *  - player: keys go straight to the site's video player (arrows seek, Space
 *    pauses), and the gamepad is translated into those keys.
 * The mode follows what is on screen and Tab / X switches it by hand.
 *
 * Clicks and key presses are performed by the OpenMedia server through the
 * browser's debugging interface, so sites see them as real user input.
 */
import { nearest, type Box, type Dir } from "../shared/spatial";

type Mode = "nav" | "player";
type Message =
  | { t: "click" | "move"; x: number; y: number }
  | { t: "key"; k: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Space" | "f" | "Escape" }
  | { t: "exit" };

(() => {
  if (window.top !== window) return;
  const g = globalThis as any;
  if (g.__openmediaCouch) return;

  const HOLD_MS = 900;
  const IDLE_MS = 8000;
  const SELECTOR = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "video",
    "label[for]",
    "[role=button]",
    "[role=link]",
    "[role=menuitem]",
    "[role=tab]",
    "[role=option]",
    "[role=checkbox]",
    "[role=switch]",
    "[tabindex]:not([tabindex='-1'])",
    "[onclick]",
  ].join(",");
  /** Sites where the address says for certain whether a video is playing. */
  const PLAYER_PATHS: Record<string, RegExp> = { "netflix.com": /^\/watch\// };
  const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
  const ARROW_KEYS = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" } as const;

  const send = (msg: Message) => {
    try {
      g.__openmediaSend?.(JSON.stringify(msg));
    } catch {
      // The binding is missing when the script is loaded outside OpenMedia.
    }
  };

  let current: HTMLElement | null = null;
  let lastBox: Box | null = null;
  let forced: Mode | null = null;
  let forcedUrl = "";
  let lastInput = 0;
  let leaving = false;
  let clicked: HTMLElement | null = null;

  // ------------------------------------------------------------ overlay

  let host: HTMLElement | undefined;
  let ring: HTMLElement;
  let toastEl: HTMLElement;
  let toastTimer = 0;

  /** Our highlight and messages live in a shadow root so site CSS cannot touch them. */
  function overlay(): void {
    if (!host) {
      host = document.createElement("div");
      host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
      const root = host.attachShadow({ mode: "closed" });
      ring = document.createElement("div");
      ring.style.cssText =
        "position:fixed;display:none;box-sizing:border-box;border:4px solid #fff;border-radius:10px;" +
        "box-shadow:0 0 0 3px rgba(0,0,0,.85),0 0 26px 6px rgba(255,255,255,.45);transition:all 90ms ease-out";
      toastEl = document.createElement("div");
      toastEl.style.cssText =
        "position:fixed;display:none;left:50%;bottom:6vh;transform:translateX(-50%);max-width:80vw;" +
        "padding:.7em 1.3em;border-radius:.7em;background:rgba(12,14,20,.94);color:#fff;" +
        "font:600 clamp(16px,1.3vw,40px)/1.35 system-ui,sans-serif;text-align:center";
      root.append(ring, toastEl);
    }
    // A fullscreen element hides everything outside it, so follow it there.
    const fs = document.fullscreenElement;
    const parent = fs && !(fs instanceof HTMLVideoElement) ? fs : document.documentElement;
    if (parent && host.parentElement !== parent) parent.append(host);
  }

  function toast(text: string, ms = 3500): void {
    overlay();
    toastEl.textContent = text;
    toastEl.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toastEl.style.display = "none"), ms);
  }

  // ------------------------------------------------------------ what is on the page

  function isEditable(el: Element | null): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el instanceof HTMLInputElement) return !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/.test(el.type);
    return el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el.isContentEditable;
  }

  /** Clickable elements that are actually visible and reachable right now. */
  function candidates(): { el: HTMLElement; box: DOMRect }[] {
    const vw = innerWidth;
    const vh = innerHeight;
    const found = new Map<HTMLElement, DOMRect>();
    for (const el of document.querySelectorAll<HTMLElement>(SELECTOR)) {
      if ((el as HTMLButtonElement).disabled || el.getAttribute("aria-disabled") === "true") continue;
      const box = el.getBoundingClientRect();
      if (box.width < 10 || box.height < 10) continue;
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      if (cx < 0 || cy < 0 || cx > vw || cy > vh) continue;
      // Page-sized wrappers that happen to be clickable are not useful targets.
      if (box.width * box.height > vw * vh * 0.5 && el.tagName !== "VIDEO") continue;
      // Skip anything covered by something else (a dialog, a sticky header...).
      const hit = document.elementFromPoint(cx, cy);
      if (!hit || !el.contains(hit)) continue;
      found.set(el, box);
    }
    // A link wrapping a button of the same size is one target, not two.
    for (const [el, box] of found) {
      const outer = el.parentElement?.closest<HTMLElement>(SELECTOR);
      const o = outer && found.get(outer);
      if (o && Math.abs(o.left - box.left) < 8 && Math.abs(o.right - box.right) < 8 && Math.abs(o.top - box.top) < 8 && Math.abs(o.bottom - box.bottom) < 8) {
        found.delete(el);
      }
    }
    return [...found].map(([el, box]) => ({ el, box }));
  }

  function currentBox(): DOMRect | null {
    if (!current?.isConnected) return null;
    const box = current.getBoundingClientRect();
    return box.width && box.height ? box : null;
  }

  function scroller(el: Element | null, axis: "x" | "y"): Element | null {
    for (let p = el?.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const style = getComputedStyle(p);
      const scrolls = /(auto|scroll)/.test(axis === "y" ? style.overflowY : style.overflowX);
      const room = axis === "y" ? p.scrollHeight - p.clientHeight : p.scrollWidth - p.clientWidth;
      if (scrolls && room > 8) return p;
    }
    return axis === "y" ? document.scrollingElement : null;
  }

  // ------------------------------------------------------------ modes

  function playerOnScreen(): boolean {
    const rule = Object.entries(PLAYER_PATHS).find(([h]) => location.hostname === h || location.hostname.endsWith(`.${h}`));
    if (rule) return rule[1].test(location.pathname);
    if (document.fullscreenElement) return true;
    for (const v of document.querySelectorAll("video")) {
      const box = v.getBoundingClientRect();
      const started = v.readyState >= 2 && v.currentTime > 0 && !v.ended && !v.muted;
      if (started && box.width >= innerWidth * 0.9 && box.height >= innerHeight * 0.8) return true;
    }
    return false;
  }

  let modeCache: { at: number; player: boolean } = { at: 0, player: false };
  function autoPlayer(): boolean {
    const now = performance.now();
    if (now - modeCache.at > 300) modeCache = { at: now, player: playerOnScreen() };
    return modeCache.player;
  }

  function mode(): Mode {
    if (forced && forcedUrl !== location.href) forced = null;
    return forced ?? (autoPlayer() ? "player" : "nav");
  }

  function toggleMode(): void {
    forced = mode() === "nav" ? "player" : "nav";
    forcedUrl = location.href;
    if (forced === "nav") {
      toast("Navigation: arrows move, Enter selects");
      revealControls();
    } else {
      toast("Player: arrows seek, Space plays or pauses");
    }
  }

  /** Video players only show their buttons while the mouse is moving. */
  let wiggle = 0;
  function revealControls(): void {
    const box = currentBox();
    wiggle = (wiggle + 1) % 2;
    send({
      t: "move",
      x: box ? box.left + box.width / 2 + wiggle : innerWidth / 2 + wiggle,
      y: box ? box.top + box.height / 2 : innerHeight / 2,
    });
  }

  // ------------------------------------------------------------ actions

  function focusOn(target: { el: HTMLElement; box: DOMRect }): void {
    if (isEditable(document.activeElement) && document.activeElement !== target.el) (document.activeElement as HTMLElement).blur();
    current = target.el;
    lastBox = target.box;
    // Keep the highlight away from the screen edges so the next row shows.
    const cy = target.box.top + target.box.height / 2;
    if (cy < innerHeight * 0.2 || cy > innerHeight * 0.8) {
      scroller(target.el, "y")?.scrollBy({ top: cy - innerHeight / 2, behavior: "smooth" });
    }
    if (forced === "nav" && autoPlayer()) revealControls();
  }

  function move(dir: Dir, retry = true): void {
    const list = candidates();
    const from = currentBox();
    if (!from) {
      // Nothing highlighted (first press, or the element went away): start
      // from wherever the highlight last was, else near the top left. A
      // clicked element that vanished was a dialog or banner being dismissed,
      // and its old spot says nothing about where to go next.
      if (current && current === clicked) lastBox = null;
      const x = lastBox ? lastBox.left + lastBox.width / 2 : innerWidth * 0.3;
      const y = lastBox ? lastBox.top + lastBox.height / 2 : innerHeight * 0.35;
      const dist = (b: DOMRect) => Math.hypot(b.left + b.width / 2 - x, b.top + b.height / 2 - y);
      const first = list.sort((a, b) => dist(a.box) - dist(b.box))[0];
      if (first) focusOn(first);
      return;
    }
    const others = list.filter((c) => c.el !== current);
    const pick = (pool: typeof others) => pool[nearest(from, pool.map((c) => c.box), dir)];
    // Floating widgets (sticky headers, feedback tabs, chat bubbles) sit on
    // top of the page wherever it is scrolled. Coming from the page itself,
    // they are only a destination once there is no more page that way.
    const floating = pinned(current!);
    const next = pick(floating ? others : others.filter((c) => !pinned(c.el)));
    if (next) return focusOn(next);

    const vertical = dir === "up" || dir === "down";
    const sign = dir === "down" || dir === "right" ? 1 : -1;
    const target = scroller(current, vertical ? "y" : "x");
    if (retry && target && canScroll(target, vertical, sign)) {
      // Nothing that way on screen: bring more of the page (or carousel) into view.
      target.scrollBy(
        vertical
          ? { top: sign * innerHeight * 0.7, behavior: "smooth" }
          : { left: sign * target.clientWidth * 0.8, behavior: "smooth" },
      );
      setTimeout(() => move(dir, false), 450);
      return;
    }
    const fallback = pick(others);
    if (fallback) return focusOn(fallback);
    // Never get stuck on a floating widget in a corner: jump back into the page.
    if (floating) {
      const dist = (b: DOMRect) => Math.hypot(b.left + b.width / 2 - innerWidth * 0.3, b.top + b.height / 2 - innerHeight * 0.35);
      const home = others.filter((c) => !pinned(c.el)).sort((p, q) => dist(p.box) - dist(q.box))[0];
      if (home) focusOn(home);
    }
  }

  function canScroll(el: Element, vertical: boolean, sign: number): boolean {
    const pos = vertical ? el.scrollTop : el.scrollLeft;
    const max = vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
    return sign < 0 ? pos > 1 : pos < max - 1;
  }

  /** True for elements that stay put when the page scrolls. */
  function pinned(el: Element): boolean {
    for (let p: Element | null = el; p && p !== document.documentElement; p = p.parentElement) {
      const position = getComputedStyle(p).position;
      if (position === "fixed") return true;
      // Sticky bars count; sticky bits inside a carousel do not.
      if (position === "sticky" && p.getBoundingClientRect().width >= innerWidth * 0.6) return true;
    }
    return false;
  }

  function select(): boolean {
    const box = currentBox();
    if (!box || !current) return false;
    send({ t: "click", x: box.left + box.width / 2, y: box.top + box.height / 2 });
    clicked = current;
    // Park the pointer in a corner so it does not leave a hover effect behind.
    setTimeout(() => send({ t: "move", x: 0, y: 0 }), 200);
    if (isEditable(current)) current.focus();
    // Picking something from the player's controls hands the keys back to it.
    if (forced === "nav" && autoPlayer()) forced = null;
    return true;
  }

  function goBack(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      return;
    }
    const dialogOpen = [...document.querySelectorAll("[role=dialog],[aria-modal=true],dialog[open]")].some((d) => {
      const box = d.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    });
    if (dialogOpen) send({ t: "key", k: "Escape" });
    else history.back();
  }

  function exit(): void {
    if (leaving) return;
    leaving = true;
    toast("Returning to OpenMedia");
    send({ t: "exit" });
  }

  // ------------------------------------------------------------ keyboard

  const swallow = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  let escDown = 0;
  let backDown = 0;

  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.ctrlKey || e.altKey || e.metaKey) return;
      const now = performance.now();
      lastInput = now;
      const editing = isEditable(document.activeElement);

      if (e.key === "Escape") {
        // Escape keeps its normal meaning on the site; holding it leaves.
        if (!e.repeat) escDown = now;
        else if (escDown && now - escDown > HOLD_MS) exit();
        if (editing) (document.activeElement as HTMLElement).blur();
        return;
      }
      if (editing) {
        const dir = e.key === "ArrowUp" ? "up" : e.key === "ArrowDown" ? "down" : null;
        if (dir) {
          swallow(e);
          (document.activeElement as HTMLElement).blur();
          move(dir);
        }
        return;
      }
      if (e.key === "Backspace") {
        // Going back happens on release, so that holding it can mean "leave".
        swallow(e);
        if (!e.repeat) backDown = now;
        else if (backDown && now - backDown > HOLD_MS) exit();
        return;
      }
      if (e.key === "BrowserHome") {
        swallow(e);
        exit();
        return;
      }
      if (e.key === "Tab") {
        swallow(e);
        toggleMode();
        return;
      }
      if (mode() === "player") return;
      const dir = ARROWS[e.key];
      if (dir) {
        swallow(e);
        move(dir);
      } else if (e.key === "Enter" && select()) {
        swallow(e);
      }
    },
    true,
  );

  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key === "Escape") escDown = 0;
      if (e.key === "Backspace" && backDown) {
        backDown = 0;
        swallow(e);
        if (!leaving) goBack();
      }
    },
    true,
  );

  // ------------------------------------------------------------ gamepad

  const held = new Map<string, { since: number; due: number; long: boolean }>();
  /** Fires on press, then repeats while held (when `repeat`), and reports long holds and releases. */
  function button(
    id: string,
    down: boolean,
    now: number,
    on: { press?: () => void; repeat?: boolean; hold?: () => void; release?: () => void },
  ): void {
    const state = held.get(id);
    if (!down) {
      if (state) {
        held.delete(id);
        if (!state.long) on.release?.();
      }
      return;
    }
    lastInput = now;
    if (!state) {
      held.set(id, { since: now, due: now + 450, long: false });
      on.press?.();
    } else if (on.repeat && now >= state.due) {
      state.due = now + 140;
      on.press?.();
    } else if (on.hold && !state.long && now - state.since > HOLD_MS) {
      state.long = true;
      on.hold();
    }
  }

  function pollGamepads(now: number): void {
    for (const pad of navigator.getGamepads()) {
      if (!pad) continue;
      const b = (i: number) => !!pad.buttons[i]?.pressed;
      const [x = 0, y = 0] = pad.axes;
      const player = mode() === "player";
      const go = (dir: Dir) => () => (player ? send({ t: "key", k: ARROW_KEYS[dir] }) : move(dir));
      const id = (name: string) => `${pad.index}:${name}`;
      button(id("up"), b(12) || y < -0.6, now, { press: go("up"), repeat: true });
      button(id("down"), b(13) || y > 0.6, now, { press: go("down"), repeat: true });
      button(id("left"), b(14) || x < -0.6, now, { press: go("left"), repeat: true });
      button(id("right"), b(15) || x > 0.6, now, { press: go("right"), repeat: true });
      // A selects (or plays / pauses), B goes back and leaves when held.
      button(id("a"), b(0), now, { press: () => (player ? send({ t: "key", k: "Space" }) : select() || move("down")) });
      button(id("b"), b(1), now, { release: goBack, hold: exit });
      button(id("x"), b(2), now, { press: toggleMode });
      button(id("y"), b(3), now, { press: () => send({ t: "key", k: "f" }) });
      const page = (sign: number) => () => document.scrollingElement?.scrollBy({ top: sign * innerHeight * 0.8, behavior: "smooth" });
      button(id("lb"), b(4), now, { press: page(-1), repeat: true });
      button(id("rb"), b(5), now, { press: page(1), repeat: true });
      button(id("start"), b(9), now, { press: () => send({ t: "key", k: "Space" }) });
      button(id("leave"), b(8) || b(16), now, { press: exit });
    }
  }

  // ------------------------------------------------------------ upkeep

  function frame(now: number): void {
    if (document.hasFocus()) pollGamepads(now);
    const box = mode() === "nav" ? currentBox() : null;
    if (box || host) overlay();
    if (host) {
      if (box) {
        ring.style.display = "block";
        ring.style.left = `${box.left - 6}px`;
        ring.style.top = `${box.top - 6}px`;
        ring.style.width = `${box.width + 12}px`;
        ring.style.height = `${box.height + 12}px`;
      } else {
        ring.style.display = "none";
      }
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  setInterval(() => {
    // Navigation inside a player is temporary: after a pause, the keys go
    // back to the player. Until then, keep its controls on screen.
    if (forced !== "nav" || !autoPlayer()) return;
    if (performance.now() - lastInput > IDLE_MS) forced = null;
    else revealControls();
  }, 1000);

  const hint = () => {
    try {
      if (sessionStorage.getItem("openmedia.hint")) return;
      sessionStorage.setItem("openmedia.hint", "1");
    } catch {
      return;
    }
    toast("Arrows move · Enter selects · Backspace goes back · Tab switches to player keys · hold Esc to return to OpenMedia", 8000);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", hint);
  else hint();

  // Read-only view of the state, for debugging.
  g.__openmediaCouch = {
    get mode() {
      return mode();
    },
    get current() {
      return current;
    },
  };
})();
