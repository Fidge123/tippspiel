import { sql } from 'kysely';
import { db } from '../db/kysely';

export type WriteResult =
  | { ok: true }
  | { ok: false; reason: 'late' | 'invalid' | 'not-a-member' | 'no-doubler' };

/** Server clock only: nothing about a deadline may come from the client. */
const now = () => new Date();

async function isMember(leagueId: string, userId: string): Promise<boolean> {
  const row = await db()
    .selectFrom('member')
    .select('userId')
    .where('leagueId', '=', leagueId)
    .where('userId', '=', userId)
    .executeTakeFirst();

  return !!row;
}

export async function setGameBet(
  userId: string,
  leagueId: string,
  gameId: string,
  winner: 'home' | 'away',
  pointDiff: number,
): Promise<WriteResult> {
  if (!(await isMember(leagueId, userId))) {
    return { ok: false, reason: 'not-a-member' };
  }

  const game = await db()
    .selectFrom('game')
    .select(['id', 'date'])
    .where('id', '=', gameId)
    .executeTakeFirst();

  if (!game) {
    return { ok: false, reason: 'invalid' };
  }

  if (now() >= game.date) {
    return { ok: false, reason: 'late' };
  }

  const existing = await db()
    .selectFrom('bet')
    .select('id')
    .where('gameId', '=', gameId)
    .where('userId', '=', userId)
    .where('leagueId', '=', leagueId)
    .executeTakeFirst();

  if (existing) {
    await db()
      .updateTable('bet')
      .set({ winner, pointDiff })
      .where('id', '=', existing.id)
      .execute();
  } else {
    await db()
      .insertInto('bet')
      .values({ gameId, userId, leagueId, winner, pointDiff })
      .execute();
  }

  return { ok: true };
}

export async function setDoubler(
  userId: string,
  leagueId: string,
  weekId: string,
  gameId: string,
): Promise<WriteResult> {
  if (!(await isMember(leagueId, userId))) {
    return { ok: false, reason: 'not-a-member' };
  }

  const game = await db()
    .selectFrom('game')
    .select(['id', 'date'])
    .where('id', '=', gameId)
    .where('weekId', '=', weekId)
    .executeTakeFirst();

  if (!game) {
    return { ok: false, reason: 'invalid' };
  }

  const existing = await db()
    .selectFrom('betDoubler')
    .leftJoin('game', 'game.id', 'betDoubler.gameId')
    .select(['betDoubler.id as id', 'game.date as gameDate'])
    .where('betDoubler.weekId', '=', weekId)
    .where('betDoubler.userId', '=', userId)
    .where('betDoubler.leagueId', '=', leagueId)
    .executeTakeFirst();

  // Both the game it is on and the game it moves to must not have started.
  if (
    now() >= game.date ||
    (existing?.gameDate && now() >= existing.gameDate)
  ) {
    return { ok: false, reason: 'late' };
  }

  if (existing) {
    await db()
      .updateTable('betDoubler')
      .set({ gameId })
      .where('id', '=', existing.id)
      .execute();
  } else {
    await db()
      .insertInto('betDoubler')
      .values({ gameId, userId, leagueId, weekId })
      .execute();
  }

  return { ok: true };
}

export async function removeDoubler(
  userId: string,
  leagueId: string,
  weekId: string,
): Promise<WriteResult> {
  const existing = await db()
    .selectFrom('betDoubler')
    .leftJoin('game', 'game.id', 'betDoubler.gameId')
    .select(['betDoubler.id as id', 'game.date as gameDate'])
    .where('betDoubler.weekId', '=', weekId)
    .where('betDoubler.userId', '=', userId)
    .where('betDoubler.leagueId', '=', leagueId)
    .executeTakeFirst();

  if (!existing) {
    return { ok: false, reason: 'no-doubler' };
  }

  if (!existing.gameDate || now() >= existing.gameDate) {
    return { ok: false, reason: 'late' };
  }

  await db().deleteFrom('betDoubler').where('id', '=', existing.id).execute();

  return { ok: true };
}

export async function setHidden(
  userId: string,
  weekId: string,
  hidden: boolean,
): Promise<void> {
  await db()
    .updateTable('user')
    .set({
      settings: sql`jsonb_set(
        settings,
        '{hidden}',
        coalesce(settings->'hidden', '{}'::jsonb) || ${JSON.stringify({ [weekId]: hidden })}::jsonb
      )`,
    })
    .where('id', '=', userId)
    .execute();
}

export async function hiddenSettings(
  userId: string,
): Promise<{ hidden: Record<string, boolean>; hideByDefault: boolean }> {
  const row = await db()
    .selectFrom('user')
    .select('settings')
    .where('id', '=', userId)
    .executeTakeFirstOrThrow();

  const settings = (row.settings ?? {}) as {
    hidden?: Record<string, boolean>;
    hideByDefault?: boolean;
  };

  // Defaults to on: an untouched toggle must not reveal an unwatched score.
  return {
    hidden: settings.hidden ?? {},
    hideByDefault: settings.hideByDefault ?? true,
  };
}

export interface WeekBet {
  gameId: string;
  winner: 'home' | 'away';
  pointDiff: number;
}

export type WriteError = Exclude<WriteResult, { ok: true }>['reason'];

/**
 * Writes only what differs from the stored bets and doublers, so an untouched game cannot fail as late.
 * `doublers` maps a week to the game its doubler should be on.
 */
export async function saveBets(
  userId: string,
  leagueId: string,
  bets: WeekBet[],
  doublers: Map<string, string>,
): Promise<{ errors: Map<string, WriteError>; saved: string[] }> {
  const errors = new Map<string, WriteError>();
  const saved: string[] = [];

  const stored = new Map(
    bets.length === 0
      ? []
      : (
          await db()
            .selectFrom('bet')
            .select(['gameId', 'winner', 'pointDiff'])
            .where('userId', '=', userId)
            .where('leagueId', '=', leagueId)
            .where(
              'gameId',
              'in',
              bets.map((bet) => bet.gameId),
            )
            .execute()
        ).map((row) => [row.gameId, row]),
  );

  for (const bet of bets) {
    const before = stored.get(bet.gameId);
    if (before?.winner === bet.winner && before.pointDiff === bet.pointDiff) {
      continue;
    }
    const result = await setGameBet(
      userId,
      leagueId,
      bet.gameId,
      bet.winner,
      bet.pointDiff,
    );
    if (result.ok) {
      saved.push(bet.gameId);
    } else {
      errors.set(bet.gameId, result.reason);
    }
  }

  if (doublers.size > 0) {
    const current = new Map(
      (
        await db()
          .selectFrom('betDoubler')
          .select(['weekId', 'gameId'])
          .where('userId', '=', userId)
          .where('leagueId', '=', leagueId)
          .where('weekId', 'in', [...doublers.keys()])
          .execute()
      ).map((row) => [row.weekId, row.gameId]),
    );

    for (const [weekId, gameId] of doublers) {
      if (current.get(weekId) === gameId) {
        continue;
      }
      const result = await setDoubler(userId, leagueId, weekId, gameId);
      if (result.ok) {
        saved.push(gameId);
      } else {
        errors.set(gameId, result.reason);
      }
    }
  }

  return { errors, saved };
}

export async function weekOfGame(gameId: string): Promise<string | undefined> {
  const row = await db()
    .selectFrom('game')
    .select('weekId')
    .where('id', '=', gameId)
    .executeTakeFirst();

  return row?.weekId ?? undefined;
}
