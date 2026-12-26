/** Streaming sites are laid out as if the screen were this many pixels wide. */
const COUCH_WIDTH = 1280;

export const ZOOM_CHOICES: ("auto" | number)[] = ["auto", 1, 1.25, 1.5, 1.75, 2, 2.5, 3];

/**
 * Websites are designed to be read from a desk. "auto" enlarges them so that
 * any screen shows about as much as a 1280-pixel one, which is what TV
 * interfaces are designed around. `screenWidth` is in physical pixels.
 */
export function siteScale(setting: "auto" | number, screenWidth: number | undefined): number | undefined {
  if (setting !== "auto") return setting;
  if (!screenWidth) return undefined;
  return Math.min(4, Math.max(1, Math.round((screenWidth / COUCH_WIDTH) * 20) / 20));
}
