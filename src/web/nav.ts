type Dir = "up" | "down" | "left" | "right";

export interface NavActions {
  back(): void;
  playPause(): void;
  next(): void;
  prev(): void;
  nowPlaying(): void;
}

function focusables(): HTMLElement[] {
  // An open overlay traps focus.
  const scope = document.querySelector<HTMLElement>(".overlay:not([hidden])") ?? document.body;
  return [...scope.querySelectorAll<HTMLElement>(".focusable")].filter((el) => el.offsetParent !== null);
}

export function focusEl(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "center", behavior: "smooth" });
}

/**
 * Spatial navigation: move to the nearest focusable element that lies in the
 * given direction, preferring ones lined up with the current element.
 */
export function move(dir: Dir): void {
  const els = focusables();
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !els.includes(cur)) {
    focusEl(els[0]);
    return;
  }
  const a = cur.getBoundingClientRect();
  const horizontal = dir === "left" || dir === "right";
  let best: HTMLElement | undefined;
  let bestScore = Infinity;
  for (const el of els) {
    if (el === cur) continue;
    const b = el.getBoundingClientRect();
    const gap =
      dir === "right" ? b.left - a.right : dir === "left" ? a.left - b.right : dir === "down" ? b.top - a.bottom : a.top - b.bottom;
    if (gap < -2) continue;
    // Distance between the two elements on the other axis; 0 when they overlap.
    const off = horizontal
      ? Math.max(0, b.top - a.bottom, a.top - b.bottom)
      : Math.max(0, b.left - a.right, a.left - b.right);
    const centers = horizontal
      ? Math.abs(b.top + b.height / 2 - (a.top + a.height / 2))
      : Math.abs(b.left + b.width / 2 - (a.left + a.width / 2));
    const score = gap + off * 4 + centers * 0.05;
    if (score < bestScore) [best, bestScore] = [el, score];
  }
  focusEl(best);
}

const ARROWS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

export function initNav(actions: NavActions): void {
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const dir = ARROWS[e.key];
    if (dir) move(dir);
    else if (e.key === "Escape" || e.key === "Backspace" || e.key === "BrowserBack") actions.back();
    else if (e.key === "p" || e.key === "MediaPlayPause") actions.playPause();
    else if (e.key === "n") actions.nowPlaying();
    else return;
    e.preventDefault();
  });

  // Gamepad: d-pad / left stick to move, A select, B back, X play/pause,
  // LB/RB previous/next, Start for now playing.
  const buttons: Record<number, () => void> = {
    0: () => (document.activeElement as HTMLElement | null)?.click(),
    1: actions.back,
    2: actions.playPause,
    4: actions.prev,
    5: actions.next,
    9: actions.nowPlaying,
  };
  const held = new Map<string, number>();
  const press = (id: string, down: boolean, now: number, fire: () => void, repeat: boolean) => {
    if (!down) {
      held.delete(id);
      return;
    }
    const due = held.get(id);
    if (due === undefined) {
      held.set(id, now + 450);
      fire();
    } else if (repeat && now >= due) {
      held.set(id, now + 140);
      fire();
    }
  };
  const poll = (now: number) => {
    if (document.hasFocus()) {
      for (const pad of navigator.getGamepads()) {
        if (!pad) continue;
        const b = (i: number) => !!pad.buttons[i]?.pressed;
        const [x = 0, y = 0] = pad.axes;
        press(`${pad.index}u`, b(12) || y < -0.6, now, () => move("up"), true);
        press(`${pad.index}d`, b(13) || y > 0.6, now, () => move("down"), true);
        press(`${pad.index}l`, b(14) || x < -0.6, now, () => move("left"), true);
        press(`${pad.index}r`, b(15) || x > 0.6, now, () => move("right"), true);
        for (const [index, fire] of Object.entries(buttons)) {
          press(`${pad.index}b${index}`, b(Number(index)), now, fire, false);
        }
      }
    }
    requestAnimationFrame(poll);
  };
  requestAnimationFrame(poll);
}
