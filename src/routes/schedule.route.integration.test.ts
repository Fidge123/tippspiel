import { env } from 'node:process';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';

env.DATABASE_URL = env.TEST_DATABASE_URL;
env.COOKIE_SECRET = 'cookie-secret-for-tests';
env.INSECURE_COOKIES = 'true';

const { app } = await import('../app');
const { closeDatabase, db } = await import('../db/kysely');
const { createSchema, truncate } = await import('../db/fixture');
const { hash, newSalt } = await import('../auth/password');
const { resetRateLimits } = await import('../auth/rateLimit');

const BASE = '/tippspiel';
const SEASON = 2026;
const WEEK = `${SEASON}-2-1`;
const HOUR = 60 * 60 * 1000;
const PASSWORD = 'a-good-enough-password';

let league: string;
let alice: string;
let cookie: string;
let upcoming: string;
let started: string;

async function seed() {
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
      year: SEASON,
      seasontype: 2,
      week: 1,
      start: new Date(Date.now() - 24 * HOUR),
      end: new Date(Date.now() + 5 * 24 * HOUR),
      label: 'Week 1',
    })
    .execute();

  upcoming = `${WEEK}-upcoming`;
  started = `${WEEK}-started`;
  await db()
    .insertInto('game')
    .values([
      {
        id: upcoming,
        date: new Date(Date.now() + 2 * HOUR),
        homeTeamId: 'BAL',
        awayTeamId: 'CIN',
        homeScore: 0,
        awayScore: 0,
        winner: 'none',
        status: 'STATUS_SCHEDULED',
        weekId: WEEK,
      },
      {
        id: started,
        date: new Date(Date.now() - 2 * HOUR),
        homeTeamId: 'CIN',
        awayTeamId: 'BAL',
        homeScore: 3,
        awayScore: 0,
        winner: 'home',
        status: 'STATUS_FINAL',
        weekId: WEEK,
      },
    ])
    .execute();

  const salt = newSalt();
  const row = await db()
    .insertInto('user')
    .values({
      email: 'alice@example.invalid',
      name: 'alice',
      salt: salt.toString('hex'),
      password: (await hash(PASSWORD, salt)).toString('hex'),
      settings: JSON.stringify({}),
      consentedAt: new Date(),
      verified: true,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  alice = row.id;

  const leagueRow = await db()
    .insertInto('league')
    .values({ name: 'Testliga', season: SEASON })
    .returning('id')
    .executeTakeFirstOrThrow();
  league = leagueRow.id;
  await db()
    .insertInto('member')
    .values({ leagueId: league, userId: alice })
    .execute();

  // Logs in for real, so these break if the session format changes.
  const login = await app.request(`${BASE}/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
    },
    body: new URLSearchParams({
      email: 'alice@example.invalid',
      password: PASSWORD,
    }).toString(),
  });
  cookie = login.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
      cookie,
    },
    body: new URLSearchParams(fields).toString(),
  };
}

beforeAll(createSchema);
beforeEach(async () => {
  await truncate();
  resetRateLimits();
  await seed();
});
afterAll(closeDatabase);

describe('the betting page', () => {
  it('shows the league the user activated, not the first by name', async () => {
    const other = await db()
      .insertInto('league')
      .values({ name: 'Zweite Liga', season: SEASON })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db()
      .insertInto('member')
      .values({ leagueId: other.id, userId: alice })
      .execute();

    const before = await app.request(`${BASE}/`, { headers: { cookie } });
    expect(await before.text()).not.toContain(other.id);

    await db()
      .updateTable('user')
      .set({ settings: JSON.stringify({ league: other.id }) })
      .where('id', '=', alice)
      .execute();
    const after = await app.request(`${BASE}/`, { headers: { cookie } });

    expect(await after.text()).toContain(other.id);
  });
});

describe('saving a week', () => {
  it('stores the bets and the doubler and returns to the week', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        week: WEEK,
        [`winner-${upcoming}`]: 'home',
        [`stake-${upcoming}`]: '4',
        doubler: upcoming,
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}/#week-${WEEK}`);
    expect(
      await db()
        .selectFrom('bet')
        .select(['gameId', 'winner', 'pointDiff'])
        .execute(),
    ).toEqual([{ gameId: upcoming, winner: 'home', pointDiff: 4 }]);
    expect(
      await db().selectFrom('betDoubler').select('gameId').execute(),
    ).toEqual([{ gameId: upcoming }]);
  });

  it('skips a game left empty', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, week: WEEK, [`stake-${upcoming}`]: '' }),
    );

    expect(response.status).toBe(303);
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('says so on the page when a bet comes after kickoff', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        week: WEEK,
        [`winner-${started}`]: 'home',
        [`stake-${started}`]: '3',
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Zu spät');
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('does not fail an unchanged bet whose game has started', async () => {
    await db()
      .insertInto('bet')
      .values({
        gameId: started,
        userId: alice,
        leagueId: league,
        winner: 'home',
        pointDiff: 3,
      })
      .execute();

    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        week: WEEK,
        [`winner-${started}`]: 'home',
        [`stake-${started}`]: '3',
        [`winner-${upcoming}`]: 'away',
        [`stake-${upcoming}`]: '2',
      }),
    );

    expect(response.status).toBe(303);
  });

  it('rejects a stake outside 1 to 5 and says so', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        week: WEEK,
        [`winner-${upcoming}`]: 'home',
        [`stake-${upcoming}`]: '9',
      }),
    );

    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('Bitte gib einen Einsatz zwischen 1 und 5 ein.');
    expect(html).not.toContain('Bitte wähle ein Team');
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('rejects a stake without a team and asks for the team', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, week: WEEK, [`stake-${upcoming}`]: '3' }),
    );

    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain('Bitte wähle ein Team');
    expect(html).not.toContain('Bitte gib einen Einsatz');
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('rejects a winner that is neither home nor away', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        week: WEEK,
        [`winner-${upcoming}`]: 'sideways',
        [`stake-${upcoming}`]: '3',
      }),
    );

    expect(response.status).toBe(400);
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('says so when the doubler goes on a game that has started', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, week: WEEK, doubler: started }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Zu spät');
  });
});

describe('a rejected doubler removal', () => {
  it('says so when there is nothing to remove', async () => {
    const response = await app.request(
      `${BASE}/doubler/remove`,
      form({ league, week: WEEK }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('kein Doppler');
  });
});
