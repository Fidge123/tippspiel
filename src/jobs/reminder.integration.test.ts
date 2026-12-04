import { env } from 'node:process';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime,
} from 'bun:test';

const recipients: string[] = [];

await mock.module('../email/send', () => ({
  sendEmail: mock(async ({ to }: { to: string }) => {
    recipients.push(to);
  }),
}));

env.DATABASE_URL = env.TEST_DATABASE_URL;
delete env.SEASON;
// A season no constant in the code names, so only the calendar can find it.
setSystemTime(new Date(2031, 9, 15, 12));

const { closeDatabase, db } = await import('../db/kysely');
const { createSchema, truncate } = await import('../db/fixture');
const { currentSeason } = await import('../config');
const { betReminder } = await import('./reminder');

const HOUR = 60 * 60 * 1000;
const WEEK = 'reminder-week';
const GAME = 'reminder-game';

async function league(name: string, season: number): Promise<string> {
  const row = await db()
    .insertInto('league')
    .values({ name, season })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function player(
  name: string,
  leagueId: string,
  {
    verified = true,
    settings = {},
  }: { verified?: boolean; settings?: object } = {},
): Promise<string> {
  const row = await db()
    .insertInto('user')
    .values({
      email: `${name}@example.invalid`,
      name,
      salt: '00',
      password: '00',
      settings: JSON.stringify(settings),
      consentedAt: new Date(),
      verified,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db()
    .insertInto('member')
    .values({ leagueId, userId: row.id })
    .execute();
  return row.id;
}

beforeAll(createSchema);
beforeEach(async () => {
  await truncate();
  recipients.length = 0;

  await db().insertInto('division').values({ name: 'AFC North' }).execute();
  await db()
    .insertInto('team')
    .values(
      ['BAL', 'CIN'].map((abbreviation) => ({
        id: abbreviation,
        logo: `${abbreviation}.png`,
        abbreviation,
        shortName: abbreviation,
        name: `${abbreviation} Team`,
        divisionName: 'AFC North',
      })),
    )
    .execute();
  await db()
    .insertInto('week')
    .values({
      id: WEEK,
      year: currentSeason(),
      seasontype: 2,
      week: 1,
      start: new Date(Date.now() - 24 * HOUR),
      end: new Date(Date.now() + 5 * 24 * HOUR),
      label: 'Week 1',
    })
    .execute();
  await db()
    .insertInto('game')
    .values({
      id: GAME,
      date: new Date(Date.now() + 10 * HOUR),
      homeTeamId: 'BAL',
      awayTeamId: 'CIN',
      homeScore: 0,
      awayScore: 0,
      winner: 'none',
      status: 'STATUS_SCHEDULED',
      weekId: WEEK,
    })
    .execute();
});
afterAll(async () => {
  setSystemTime();
  await closeDatabase();
});

describe('the bet reminder', () => {
  it('mails confirmed players of this season with a game still to bet', async () => {
    const current = await league('Liga', currentSeason());
    const past = await league('Altliga', currentSeason() - 1);
    await player('eager', current);
    const done = await player('done', current);
    await db()
      .insertInto('bet')
      .values({
        gameId: GAME,
        userId: done,
        leagueId: current,
        winner: 'home',
        pointDiff: 3,
      })
      .execute();
    await player('quiet', current, { settings: { sendReminder: false } });
    await player('pending', current, { verified: false });
    await player('veteran', past);

    await betReminder();

    expect(recipients).toEqual(['eager@example.invalid']);
  });
});
