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
const DIVISION = 'AFC North';
const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = 'a-good-enough-password';

let cookie: string;

async function seed(firstKickoff: Date) {
  await db().insertInto('division').values({ name: DIVISION }).execute();
  await db()
    .insertInto('team')
    .values(
      ['BAL', 'PIT', 'CIN', 'CLE'].map((abbreviation, index) => ({
        id: abbreviation,
        logo: `${abbreviation}.png`,
        abbreviation,
        shortName: abbreviation,
        name: `${abbreviation} Team`,
        divisionName: DIVISION,
        playoffSeed: index + 1,
      })),
    )
    .execute();
  await db()
    .insertInto('week')
    .values({
      id: `${SEASON}-2-1`,
      year: SEASON,
      seasontype: 2,
      week: 1,
      start: firstKickoff,
      end: new Date(firstKickoff.getTime() + 6 * DAY),
      label: 'Woche 1',
    })
    .execute();
  await db()
    .insertInto('game')
    .values({
      id: `${SEASON}-2-1-1`,
      date: firstKickoff,
      homeTeamId: 'BAL',
      awayTeamId: 'CIN',
      homeScore: 0,
      awayScore: 0,
      winner: 'none',
      status: 'STATUS_SCHEDULED',
      weekId: `${SEASON}-2-1`,
    })
    .execute();

  const salt = newSalt();
  const alice = await db()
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
  const league = await db()
    .insertInto('league')
    .values({ name: 'Testliga', season: SEASON })
    .returning('id')
    .executeTakeFirstOrThrow();
  await db()
    .insertInto('member')
    .values({ leagueId: league.id, userId: alice.id })
    .execute();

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

async function storedOrder() {
  return db()
    .selectFrom('divisionBet')
    .select(['firstId', 'secondId', 'thirdId', 'fourthId'])
    .execute();
}

beforeAll(createSchema);
afterAll(closeDatabase);

describe('before the season', () => {
  beforeEach(async () => {
    await truncate();
    resetRateLimits();
    await seed(new Date(Date.now() + DAY));
  });

  it('saves the listed order with one team moved up', async () => {
    const response = await app.request(
      `${BASE}/division`,
      form({ division: DIVISION, move: 'CIN:up' }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(
      `${BASE}/division#division-AFC-North`,
    );
    expect(await storedOrder()).toEqual([
      { firstId: 'BAL', secondId: 'CIN', thirdId: 'PIT', fourthId: 'CLE' },
    ]);
  });

  it('moves from the saved order, not the listed one', async () => {
    await app.request(
      `${BASE}/division`,
      form({ division: DIVISION, move: 'CLE:up' }),
    );
    await app.request(
      `${BASE}/division`,
      form({ division: DIVISION, move: 'CLE:up' }),
    );

    expect(await storedOrder()).toEqual([
      { firstId: 'BAL', secondId: 'CLE', thirdId: 'PIT', fourthId: 'CIN' },
    ]);
  });

  it('leaves the order alone when the top team is moved up', async () => {
    await app.request(
      `${BASE}/division`,
      form({ division: DIVISION, move: 'BAL:up' }),
    );

    expect(await storedOrder()).toEqual([
      { firstId: 'BAL', secondId: 'PIT', thirdId: 'CIN', fourthId: 'CLE' },
    ]);
  });

  it('applies both of two moves that arrive at once', async () => {
    const move = () =>
      app.request(
        `${BASE}/division`,
        form({ division: DIVISION, move: 'CLE:up' }),
      );

    const responses = await Promise.all([move(), move()]);

    expect(responses.map((response) => response.status)).toEqual([303, 303]);
    expect(await storedOrder()).toEqual([
      { firstId: 'BAL', secondId: 'CLE', thirdId: 'PIT', fourthId: 'CIN' },
    ]);
  });

  it('keeps one champion when two picks arrive at once', async () => {
    const pick = (team: string) =>
      app.request(`${BASE}/division/champion`, form({ team }));

    const responses = await Promise.all([pick('CIN'), pick('PIT')]);

    expect(responses.map((response) => response.status)).toEqual([303, 303]);
    expect(
      await db().selectFrom('superbowlBet').selectAll().execute(),
    ).toHaveLength(1);
  });

  it('saves the champion a team button names', async () => {
    const response = await app.request(
      `${BASE}/division/champion`,
      form({ team: 'CIN' }),
    );

    expect(response.status).toBe(303);
    expect(
      await db().selectFrom('superbowlBet').select('teamId').execute(),
    ).toEqual([{ teamId: 'CIN' }]);
  });
});

describe('once the season has started', () => {
  beforeEach(async () => {
    await truncate();
    resetRateLimits();
    await seed(new Date(Date.now() - DAY));
  });

  it('refuses a move and says why', async () => {
    const response = await app.request(
      `${BASE}/division`,
      form({ division: DIVISION, move: 'CIN:up' }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Die Saison hat begonnen');
    expect(await storedOrder()).toEqual([]);
  });

  it('offers no arrows', async () => {
    const response = await app.request(`${BASE}/division`, {
      headers: { cookie },
    });

    expect(await response.text()).not.toContain('nach oben');
  });
});

describe('before the schedule is out', () => {
  beforeEach(async () => {
    await truncate();
    resetRateLimits();
    await seed(new Date(Date.now() + DAY));
    await db().deleteFrom('game').execute();
  });

  it('says so instead of offering arrows', async () => {
    const response = await app.request(`${BASE}/division`, {
      headers: { cookie },
    });
    const html = await response.text();

    expect(html).toContain(
      `Der Spielplan für die Saison ${SEASON} ist noch nicht da.`,
    );
    expect(html).not.toContain('nach oben');
  });
});
