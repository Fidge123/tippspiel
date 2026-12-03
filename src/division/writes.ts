import { type Kysely, sql } from 'kysely';
import { db } from '../db/kysely';
import type { Database } from '../db/types';
import { type DivisionTeam, orderOf, seasonStart } from './query';

export type DivisionResult =
  | { ok: true }
  | { ok: false; reason: 'late' | 'duplicate' | 'not-a-member' | 'invalid' };

type Executor = Kysely<Database>;

/** Runs `work` only once every earlier holder of `key` has committed. */
async function queued<T>(
  key: string,
  work: (trx: Executor) => Promise<T>,
): Promise<T> {
  return db()
    .transaction()
    .execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtext(${key}))`.execute(trx);
      return work(trx);
    });
}

async function isMember(
  leagueId: string,
  userId: string,
  executor: Executor,
): Promise<boolean> {
  const row = await executor
    .selectFrom('member')
    .select('userId')
    .where('leagueId', '=', leagueId)
    .where('userId', '=', userId)
    .executeTakeFirst();
  return !!row;
}

async function closed(year: number, executor: Executor): Promise<boolean> {
  const start = await seasonStart(year, executor);
  return !start || new Date() >= start;
}

function moved(
  order: string[],
  teamId: string,
  direction: 'up' | 'down',
): string[] {
  const from = order.indexOf(teamId);
  const to = direction === 'up' ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= order.length) {
    return order;
  }
  const next = [...order];
  [next[from], next[to]] = [next[to]!, next[from]!];
  return next;
}

export async function setDivisionBet(
  userId: string,
  leagueId: string,
  year: number,
  division: string,
  teams: string[],
  executor: Executor = db(),
): Promise<DivisionResult> {
  if (!(await isMember(leagueId, userId, executor))) {
    return { ok: false, reason: 'not-a-member' };
  }
  if (teams.length !== 4 || teams.some((team) => !team)) {
    return { ok: false, reason: 'invalid' };
  }
  // A bet naming the same team twice would be scored against itself.
  if (new Set(teams).size !== teams.length) {
    return { ok: false, reason: 'duplicate' };
  }
  if (await closed(year, executor)) {
    return { ok: false, reason: 'late' };
  }

  const belong = await executor
    .selectFrom('team')
    .leftJoin('team_season', (join) =>
      join
        .onRef('team_season.teamId', '=', 'team.id')
        .on('team_season.year', '=', year),
    )
    .select('team.id as id')
    .where('team.id', 'in', teams)
    .where((eb) =>
      eb.or([
        eb('team_season.divisionName', '=', division),
        eb.and([
          eb('team_season.divisionName', 'is', null),
          eb('team.divisionName', '=', division),
        ]),
      ]),
    )
    .execute();

  if (belong.length !== 4) {
    return { ok: false, reason: 'invalid' };
  }

  const [first, second, third, fourth] = teams;
  const order = {
    firstId: first,
    secondId: second,
    thirdId: third,
    fourthId: fourth,
  };
  await executor
    .insertInto('divisionBet')
    .values({ year, divisionName: division, userId, leagueId, ...order })
    .onConflict((oc) =>
      oc
        .columns(['divisionName', 'userId', 'leagueId', 'year'])
        .doUpdateSet(order),
    )
    .execute();

  return { ok: true };
}

/** Two quick clicks would both start from the same saved order, so moves in one division queue. */
export async function moveTeam(
  userId: string,
  leagueId: string,
  year: number,
  division: { name: string; teams: DivisionTeam[] },
  teamId: string,
  direction: 'up' | 'down',
): Promise<DivisionResult> {
  return queued(
    `division:${userId}:${leagueId}:${year}:${division.name}`,
    async (trx) => {
      const saved = await trx
        .selectFrom('divisionBet')
        .select(['firstId', 'secondId', 'thirdId', 'fourthId'])
        .where('leagueId', '=', leagueId)
        .where('year', '=', year)
        .where('userId', '=', userId)
        .where('divisionName', '=', division.name)
        .executeTakeFirst();

      const order = orderOf(
        division,
        saved && {
          name: division.name,
          teams: [saved.firstId, saved.secondId, saved.thirdId, saved.fourthId],
        },
      );

      return setDivisionBet(
        userId,
        leagueId,
        year,
        division.name,
        moved(order, teamId, direction),
        trx,
      );
    },
  );
}

/** This table has no unique index to upsert on, so picks queue instead. */
export async function setChampionBet(
  userId: string,
  leagueId: string,
  year: number,
  teamId: string,
): Promise<DivisionResult> {
  return queued(`champion:${userId}:${leagueId}:${year}`, async (trx) => {
    if (!(await isMember(leagueId, userId, trx))) {
      return { ok: false, reason: 'not-a-member' };
    }
    if (await closed(year, trx)) {
      return { ok: false, reason: 'late' };
    }

    const team = await trx
      .selectFrom('team')
      .select('id')
      .where('id', '=', teamId)
      .executeTakeFirst();

    if (!team) {
      return { ok: false, reason: 'invalid' };
    }

    const existing = await trx
      .selectFrom('superbowlBet')
      .select('id')
      .where('leagueId', '=', leagueId)
      .where('year', '=', year)
      .where('userId', '=', userId)
      .executeTakeFirst();

    if (existing) {
      await trx
        .updateTable('superbowlBet')
        .set({ teamId })
        .where('id', '=', existing.id)
        .execute();
    } else {
      await trx
        .insertInto('superbowlBet')
        .values({ year, teamId, userId, leagueId })
        .execute();
    }

    return { ok: true };
  });
}
