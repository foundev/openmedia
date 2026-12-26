import { nearest, type Dir } from "../shared/spatial";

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

/** Moves focus to the nearest focusable element in the given direction. */
export function move(dir: Dir): void {
  const els = focusables();
  const cur = document.activeElement as HTMLElement | null;
  if (!cur || !els.includes(cur)) {
    focusEl(els[0]);
    return;
  }
  const others = els.filter((el) => el !== cur);
  const index = nearest(cur.getBoundingClientRect(), others.map((el) => el.getBoundingClientRect()), dir);
  focusEl(others[index]);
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
