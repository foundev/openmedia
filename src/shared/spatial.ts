export type Dir = "up" | "down" | "left" | "right";

export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Spatial navigation: the index of the box nearest to `from` in the given
 * direction, preferring boxes lined up with it, or -1 when there is none.
 */
export function nearest(from: Box, boxes: Box[], dir: Dir): number {
  const horizontal = dir === "left" || dir === "right";
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    const gap =
      dir === "right"
        ? b.left - from.right
        : dir === "left"
          ? from.left - b.right
          : dir === "down"
            ? b.top - from.bottom
            : from.top - b.bottom;
    if (gap < -2) return;
    // Distance between the two boxes on the other axis; 0 when they overlap.
    const off = horizontal
      ? Math.max(0, b.top - from.bottom, from.top - b.bottom)
      : Math.max(0, b.left - from.right, from.left - b.right);
    const centers = horizontal
      ? Math.abs(b.top + b.height / 2 - (from.top + from.height / 2))
      : Math.abs(b.left + b.width / 2 - (from.left + from.width / 2));
    const score = gap + off * 4 + centers * 0.05;
    if (score < bestScore) [best, bestScore] = [i, score];
  });
  return best;
}
