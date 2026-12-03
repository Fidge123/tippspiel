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

const { closeDatabase, db } = await import('../db/kysely');
const { createSchema, truncate } = await import('../db/fixture');
const { createLeague } = await import('../leagues/writes');
const { cleanUp } = await import('./cleanup');

const DAY = 24 * 60 * 60 * 1000;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY);
}

async function user(
  name: string,
  { verified, createdAt }: { verified: boolean; createdAt: Date },
): Promise<string> {
  const row = await db()
    .insertInto('user')
    .values({
      email: `${name}@example.invalid`,
      name,
      salt: '00',
      password: '00',
      settings: JSON.stringify({}),
      consentedAt: createdAt,
      createdAt,
      verified,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function verifyToken(userId: string, createdAt: Date): Promise<void> {
  await db()
    .insertInto('verify')
    .values({ userId, token: `token-${createdAt.getTime()}`, createdAt })
    .execute();
}

async function names(): Promise<string[]> {
  const rows = await db()
    .selectFrom('user')
    .select('name')
    .orderBy('name')
    .execute();
  return rows.map((row) => row.name);
}

beforeAll(createSchema);
beforeEach(truncate);
afterAll(closeDatabase);

describe('the hourly clean-up', () => {
  it('removes an expired unconfirmed account even from a league', async () => {
    const admin = await user('admin', {
      verified: true,
      createdAt: daysAgo(30),
    });
    const expired = await user('expired', {
      verified: false,
      createdAt: daysAgo(8),
    });
    await verifyToken(expired, daysAgo(8));
    const { id: league } = await createLeague('Testliga', admin);
    await db()
      .insertInto('member')
      .values({ leagueId: league!, userId: expired })
      .execute();

    const result = await cleanUp();

    expect(result.users).toBe(1);
    expect(await names()).toEqual(['admin']);
    const members = await db()
      .selectFrom('member')
      .select('userId')
      .where('leagueId', '=', league!)
      .execute();
    expect(members).toEqual([{ userId: admin }]);
  });

  it('keeps an unconfirmed account while a resent link is still valid', async () => {
    const waiting = await user('waiting', {
      verified: false,
      createdAt: daysAgo(8),
    });
    await verifyToken(waiting, daysAgo(8));
    await verifyToken(waiting, daysAgo(1));

    await cleanUp();

    expect(await names()).toEqual(['waiting']);
  });

  it('keeps a new unconfirmed account and an old confirmed one', async () => {
    await user('fresh', { verified: false, createdAt: daysAgo(1) });
    await user('veteran', { verified: true, createdAt: daysAgo(400) });

    expect((await cleanUp()).users).toBe(0);
    expect(await names()).toEqual(['fresh', 'veteran']);
  });
});
