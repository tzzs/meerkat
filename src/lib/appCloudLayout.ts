/** The input is the current ranking, already ordered by descending positive milliseconds. */
export const cloudLimit = 8;

type Circle = { x: number; y: number; radius: number };

export function layoutCloud(times: readonly number[], width: number) {
  const values = times.slice(0, cloudLimit);
  if (!values.length || !values[0] || width < 44) return { circles: [], height: 0 };
  const gap = 10;
  const columns = Math.min(values.length, width < 370 ? 3 : 4);
  const max = Math.min(width, Math.max(56, Math.min(112, (width + gap) / columns - gap)));
  const min = 44;
  const circles: Circle[] = [];
  let left = 0, right = 0, top = 0, bottom = 0;
  for (const ms of values) {
    // Area above the minimum touch target varies linearly with time.
    const radius = Math.sqrt(min ** 2 + (max ** 2 - min ** 2) * ms / values[0]) / 2;
    let best = { x: 0, y: circles.length ? bottom + gap + radius : 0, radius };
    let score = Infinity;
    // Try tangent positions around each larger circle. The vertical penalty
    // favours a wide cluster. This bounded search runs only for the top eight.
    for (const other of circles) {
      const distance = radius + gap + other.radius;
      for (let step = 0; step < 36; step++) {
        const angle = step * Math.PI / 18;
        const x = other.x + distance * Math.cos(angle);
        const y = other.y + distance * Math.sin(angle);
        if (Math.max(right, x + radius) - Math.min(left, x - radius) > width + 0.001) continue;
        const cost = x * x + 2.4 * y * y;
        if (cost >= score || circles.some(c =>
          (c.x - x) ** 2 + (c.y - y) ** 2 < (c.radius + radius + gap - 0.001) ** 2)) continue;
        score = cost;
        best = { x, y, radius };
      }
    }
    circles.push(best);
    left = Math.min(left, best.x - radius);
    right = Math.max(right, best.x + radius);
    top = Math.min(top, best.y - radius);
    bottom = Math.max(bottom, best.y + radius);
  }
  return {
    circles: circles.map(({ x, y, radius }) => ({
      left: x - radius - left + (width - right + left) / 2,
      top: y - radius - top,
      size: radius * 2,
    })),
    height: Math.ceil(bottom - top),
  };
}
