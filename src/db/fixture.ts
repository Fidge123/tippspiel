import { sql } from 'kysely';
import { hash, newSalt } from '../auth/password';
import { db } from './kysely';
import { migrateToLatest } from './migrate';

export async function createSchema(): Promise<void> {
  await migrateToLatest();
}

export async function truncate(): Promise<void> {
  await sql`truncate "session", "verify", "reset", "user", "league", "member", "admin",
            "bet", "betDoubler", "divisionBet", "superbowlBet", "bye", "game",
            "week", "team_season", "team", "division" cascade`.execute(db());
}

export const PASSWORD = 'a-good-enough-password';

export async function insertUser(
  name: string,
  {
    email = `${name}@example.invalid`,
    password = PASSWORD,
    verified = true,
    createdAt = new Date(),
  } = {},
): Promise<string> {
  const salt = newSalt();
  const row = await db()
    .insertInto('user')
    .values({
      email,
      name,
      salt: salt.toString('hex'),
      password: (await hash(password, salt)).toString('hex'),
      settings: JSON.stringify({}),
      consentedAt: createdAt,
      createdAt,
      verified,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

export function form(fields: Record<string, string>, cookie = ''): RequestInit {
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
