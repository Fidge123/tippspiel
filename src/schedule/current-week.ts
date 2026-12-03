export interface WeekPeriod {
  start: Date;
  end: Date;
}

/**
 * The week we are inside of, else the last one that ended if all are past,
 * else the earliest one still to come.
 */
export function selectCurrentWeek<T extends WeekPeriod>(
  weeks: T[],
  now = new Date(),
): T | undefined {
  if (weeks.length === 0) {
    return undefined;
  }
  return weeks.reduce((prev, curr) => {
    const startA = prev.start;
    const endA = prev.end;
    const startB = curr.start;
    const endB = curr.end;
    if (now <= endA && now >= startA) {
      return prev;
    }
    if (now <= endB && now >= startB) {
      return curr;
    }
    if (endA <= now && endB <= now) {
      return endA > endB ? prev : curr;
    }
    if (endA >= now && endB >= now) {
      return endA < endB ? prev : curr;
    }
    return endA < now ? prev : curr;
  });
}
