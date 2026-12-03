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

  it('says so while the season has no schedule yet', async () => {
    const next = await db()
      .insertInto('league')
      .values({ name: 'Nächste Saison', season: SEASON + 1 })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db()
      .insertInto('member')
      .values({ leagueId: next.id, userId: alice })
      .execute();

    const response = await app.request(`${BASE}/?league=${next.id}`, {
      headers: { cookie },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      `Der Spielplan für die Saison ${SEASON + 1} ist noch nicht da.`,
    );
  });
});

describe('saving a week', () => {
  it('stores the bets and the doubler and returns to the week', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: `save:${WEEK}`,
        [`winner-${upcoming}`]: 'home',
        [`stake-${upcoming}`]: '4',
        [`doubler-${WEEK}`]: upcoming,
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

  it('saves once when the same save arrives twice at once', async () => {
    const save = () =>
      app.request(
        `${BASE}/week`,
        form({
          league,
          action: `save:${WEEK}`,
          [`winner-${upcoming}`]: 'home',
          [`stake-${upcoming}`]: '4',
          [`doubler-${WEEK}`]: upcoming,
        }),
      );

    const responses = await Promise.all([save(), save()]);

    expect(responses.map((response) => response.status)).toEqual([303, 303]);
    expect(await db().selectFrom('bet').selectAll().execute()).toHaveLength(1);
    expect(
      await db().selectFrom('betDoubler').selectAll().execute(),
    ).toHaveLength(1);
  });

  it('skips a game left empty', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: `save:${WEEK}`, [`stake-${upcoming}`]: '' }),
    );

    expect(response.status).toBe(303);
    expect(await db().selectFrom('bet').selectAll().execute()).toEqual([]);
  });

  it('says so on the page when a bet comes after kickoff', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: `save:${WEEK}`,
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
        action: `save:${WEEK}`,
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
        action: `save:${WEEK}`,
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

  it('shows a rejected stake again so it can be corrected', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: `save:${WEEK}`, [`stake-${upcoming}`]: '4' }),
    );

    const html = await response.text();
    expect(html).toMatch(new RegExp(`name="stake-${upcoming}"[^>]*value="4"`));
    expect(html).toContain('data-unsaved');
  });

  it('rejects a stake without a team and asks for the team', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: `save:${WEEK}`, [`stake-${upcoming}`]: '3' }),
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
        action: `save:${WEEK}`,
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
      form({ league, action: `save:${WEEK}`, [`doubler-${WEEK}`]: started }),
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain('Zu spät');
  });
});

describe('a rejected doubler removal', () => {
  it('says so when there is nothing to remove', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: `remove-doubler:${WEEK}` }),
    );

    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html.indexOf('id="first-error"')).toBeGreaterThan(
      html.indexOf(`value="save:${WEEK}"`),
    );
    expect(
      html.indexOf('Für diese Woche ist kein Doppler gesetzt.'),
    ).toBeGreaterThan(html.indexOf('id="first-error"'));
  });
});

describe('a rejected save', () => {
  it('posts to the first error, so the page opens there', async () => {
    const html = await (
      await app.request(`${BASE}/`, { headers: { cookie } })
    ).text();

    expect(html).toContain(`action="${BASE}/week#first-error"`);
    expect(html).not.toContain('id="first-error"');
  });

  it('marks the rejected game', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: 'save', [`stake-${upcoming}`]: '3' }),
    );

    const html = await response.text();
    const marker = html.indexOf('id="first-error"');
    expect(marker).toBeGreaterThan(html.indexOf(`id="game-${upcoming}"`));
    expect(html.indexOf('Bitte wähle ein Team')).toBeGreaterThan(marker);
  });

  it('marks only the earliest of several rejected games', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: 'save',
        [`winner-${started}`]: 'home',
        [`stake-${started}`]: '3',
        [`stake-${upcoming}`]: '3',
      }),
    );

    const html = await response.text();
    const marker = html.indexOf('id="first-error"');
    expect(html.split('id="first-error"')).toHaveLength(2);
    expect(marker).toBeGreaterThan(html.indexOf(`id="game-${started}"`));
    expect(html.indexOf(`id="game-${upcoming}"`)).toBeGreaterThan(marker);
  });

  it('returns a malformed form to the current week', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ action: 'save' }),
    );

    expect(response.headers.get('location')).toBe(`${BASE}/#current`);
  });
});

describe('a page opened before a change made elsewhere', () => {
  beforeEach(async () => {
    await db()
      .insertInto('bet')
      .values({
        gameId: upcoming,
        userId: alice,
        leagueId: league,
        winner: 'home',
        pointDiff: 5,
      })
      .execute();
  });

  async function storedBet() {
    return db()
      .selectFrom('bet')
      .select(['winner', 'pointDiff'])
      .where('gameId', '=', upcoming)
      .executeTakeFirst();
  }

  it('leaves a bet it did not change alone', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: 'save',
        [`was-${upcoming}`]: 'away:3',
        [`winner-${upcoming}`]: 'away',
        [`stake-${upcoming}`]: '3',
      }),
    );

    expect(response.status).toBe(303);
    expect(await storedBet()).toEqual({ winner: 'home', pointDiff: 5 });
  });

  it('still saves a bet it changed', async () => {
    await app.request(
      `${BASE}/week`,
      form({
        league,
        action: 'save',
        [`was-${upcoming}`]: 'away:3',
        [`winner-${upcoming}`]: 'away',
        [`stake-${upcoming}`]: '4',
      }),
    );

    expect(await storedBet()).toEqual({ winner: 'away', pointDiff: 4 });
  });

  it('leaves a doubler it did not move alone', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: 'save',
        [`was-doubler-${WEEK}`]: upcoming,
        [`doubler-${WEEK}`]: upcoming,
      }),
    );

    expect(response.status).toBe(303);
    expect(await db().selectFrom('betDoubler').selectAll().execute()).toEqual(
      [],
    );
  });

  it('carries what each open game showed when it loaded', async () => {
    const html = await (
      await app.request(`${BASE}/`, { headers: { cookie } })
    ).text();

    expect(html).toContain(`name="was-${upcoming}" value="home:5"`);
    expect(html).not.toContain(`name="was-${started}"`);
    expect(html).toContain(`name="was-doubler-${WEEK}" value=""`);
  });
});

describe('the other buttons on the betting page', () => {
  const pick = () => ({
    [`winner-${upcoming}`]: 'away',
    [`stake-${upcoming}`]: '2',
  });

  async function storedBets() {
    return db()
      .selectFrom('bet')
      .select(['gameId', 'winner', 'pointDiff'])
      .execute();
  }

  it('saves what was entered when spoiler protection is toggled', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: `hidden:${WEEK}:off`,
        ...pick(),
      }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}/#week-${WEEK}`);
    expect(await storedBets()).toEqual([
      { gameId: upcoming, winner: 'away', pointDiff: 2 },
    ]);
    const user = await db()
      .selectFrom('user')
      .select('settings')
      .where('id', '=', alice)
      .executeTakeFirstOrThrow();
    expect(user.settings).toMatchObject({ hidden: { [WEEK]: false } });
  });

  it('saves what was entered when the doubler is removed', async () => {
    await db()
      .insertInto('betDoubler')
      .values({
        gameId: upcoming,
        userId: alice,
        leagueId: league,
        weekId: WEEK,
      })
      .execute();

    const response = await app.request(
      `${BASE}/week`,
      form({
        league,
        action: `remove-doubler:${WEEK}`,
        [`doubler-${WEEK}`]: upcoming,
        ...pick(),
      }),
    );

    expect(response.status).toBe(303);
    expect(await storedBets()).toEqual([
      { gameId: upcoming, winner: 'away', pointDiff: 2 },
    ]);
    expect(await db().selectFrom('betDoubler').selectAll().execute()).toEqual(
      [],
    );
  });

  it('returns Enter in a stake field to the week of the saved bet', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: 'save', ...pick() }),
    );

    expect(response.headers.get('location')).toBe(`${BASE}/#week-${WEEK}`);
  });

  it('returns to the current week when nothing changed', async () => {
    const response = await app.request(
      `${BASE}/week`,
      form({ league, action: 'save' }),
    );

    expect(response.headers.get('location')).toBe(`${BASE}/#current`);
  });
});

describe("other players' bets", () => {
  beforeEach(async () => {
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
  });

  it('stay hidden after kickoff until the game is reported as started', async () => {
    await db()
      .updateTable('game')
      .set({ status: 'STATUS_SCHEDULED' })
      .where('id', '=', started)
      .execute();

    const response = await app.request(`${BASE}/`, { headers: { cookie } });

    expect(await response.text()).not.toContain('<span>alice</span>');
  });

  it('show each player their own points, even under a shared name', async () => {
    for (const [email, winner, pointDiff] of [
      ['max1@example.invalid', 'home', 2],
      ['max2@example.invalid', 'away', 4],
    ] as const) {
      const max = await db()
        .insertInto('user')
        .values({
          email,
          name: 'max',
          salt: '00',
          password: '00',
          settings: JSON.stringify({}),
          consentedAt: new Date(),
          verified: true,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db()
        .insertInto('member')
        .values({ leagueId: league, userId: max.id })
        .execute();
      await db()
        .insertInto('bet')
        .values({
          gameId: started,
          userId: max.id,
          leagueId: league,
          winner,
          pointDiff,
        })
        .execute();
    }
    await db()
      .updateTable('user')
      .set({ settings: JSON.stringify({ hidden: { [WEEK]: false } }) })
      .where('id', '=', alice)
      .execute();

    const html = await (
      await app.request(`${BASE}/`, { headers: { cookie } })
    ).text();

    expect(html).toContain(
      '<span>max</span><span></span><span class="text-center">2</span><span class="text-center">2</span>',
    );
    expect(html).toContain(
      '<span>max</span><span></span><span class="text-center">4</span><span class="text-center">-4</span>',
    );
  });

  it('show once the game is reported as started', async () => {
    await db()
      .updateTable('game')
      .set({ status: 'STATUS_IN_PROGRESS' })
      .where('id', '=', started)
      .execute();

    const response = await app.request(`${BASE}/`, { headers: { cookie } });

    expect(await response.text()).toContain('<span>alice</span>');
  });
});
