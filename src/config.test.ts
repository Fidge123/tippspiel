import { env } from 'node:process';
import { beforeEach, describe, expect, it } from 'bun:test';
import { currentSeason } from './config';

beforeEach(() => {
  delete env.SEASON;
});

describe('the current season', () => {
  it('runs from March into February of the next year', () => {
    expect(currentSeason(new Date(2026, 11, 4))).toBe(2026);
    expect(currentSeason(new Date(2027, 1, 28))).toBe(2026);
    expect(currentSeason(new Date(2027, 2, 1))).toBe(2027);
  });

  it('follows SEASON when it is set', () => {
    env.SEASON = '2023';

    expect(currentSeason(new Date(2026, 11, 4))).toBe(2023);
  });
});
