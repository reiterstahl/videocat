// [count] of [ids] in random order, each at most once (a partial Fisher–Yates shuffle).
export function sampleIds(ids: string[], count: number, random: () => number = Math.random): string[] {
  const pool = [...ids];
  const take = Math.min(count, pool.length);
  for (let index = 0; index < take; index += 1) {
    const pick = index + Math.floor(random() * (pool.length - index));
    [pool[index], pool[pick]] = [pool[pick], pool[index]];
  }
  return pool.slice(0, take);
}
