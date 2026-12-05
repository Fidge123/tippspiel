import { jsonArrayFrom, jsonObjectFrom } from 'kysely/helpers/postgres';
import { db } from '../db/kysely';
import { teamsIn } from '../db/teams';

export interface LeaderboardTeam {
  id: string;
  abbreviation: string;
  name: string;
  shortName: string;
  logo: string;
  playoffSeed: number | null;
}

export interface LeaderboardRow {
  id: string;
  name: string;
  bets: { gameId: string; id: string; winner: string; pointDiff: number }[];
  doubled: { gameId: string }[];
  divBets: {
    name: string | null;
    first: LeaderboardTeam | null;
    second: LeaderboardTeam | null;
    third: LeaderboardTeam | null;
    fourth: LeaderboardTeam | null;
  }[];
  sbBet: { team: LeaderboardTeam | null } | null;
}

export interface LeaderboardGame {
  id: string;
  homeScore: number;
  awayScore: number;
  allBets: { winner: string; userId: string | null }[];
}

const teamColumns = [
  'id',
  'abbreviation',
  'name',
  'shortName',
  'logo',
  'playoffSeed',
] as const;

function pick(eb: any, year: number, teamId: string) {
  return jsonObjectFrom(
    eb
      .selectFrom(teamsIn(year))
      .select(teamColumns)
      .whereRef('seasonTeam.id', '=', teamId),
  );
}

export async function leaderboardRows(
  leagueId: string,
  year: number,
  reveal: { divBets: boolean; sbBet: boolean; viewerId: string },
): Promise<LeaderboardRow[]> {
  const rows = await db()
    .selectFrom('member')
    .innerJoin('user', 'user.id', 'member.userId')
    .where('member.leagueId', '=', leagueId)
    .select((eb) => [
      'user.id as id',
      'user.name as name',
      // Only the season's finished games look these up, so other bets are never scored.
      jsonArrayFrom(
        eb
          .selectFrom('bet')
          .select(['bet.gameId', 'bet.id', 'bet.winner', 'bet.pointDiff'])
          .whereRef('bet.userId', '=', 'user.id')
          .where('bet.leagueId', '=', leagueId),
      ).as('bets'),
      jsonArrayFrom(
        eb
          .selectFrom('betDoubler')
          .select('betDoubler.gameId')
          .whereRef('betDoubler.userId', '=', 'user.id')
          .where('betDoubler.leagueId', '=', leagueId),
      ).as('doubled'),
      jsonArrayFrom(
        eb
          .selectFrom('divisionBet')
          .where('divisionBet.leagueId', '=', leagueId)
          .where('divisionBet.year', '=', year)
          .whereRef('divisionBet.userId', '=', 'user.id')
          .select((bet) => [
            'divisionBet.divisionName as name',
            pick(bet, year, 'divisionBet.firstId').as('first'),
            pick(bet, year, 'divisionBet.secondId').as('second'),
            pick(bet, year, 'divisionBet.thirdId').as('third'),
            pick(bet, year, 'divisionBet.fourthId').as('fourth'),
          ]),
      ).as('divBets'),
      jsonObjectFrom(
        eb
          .selectFrom('superbowlBet')
          .where('superbowlBet.leagueId', '=', leagueId)
          .where('superbowlBet.year', '=', year)
          .whereRef('superbowlBet.userId', '=', 'user.id')
          .select((bet) => [pick(bet, year, 'superbowlBet.teamId').as('team')]),
      ).as('sbBet'),
    ])
    .execute();

  // Hiding is about who is asking, so the reveal rules apply after the read.
  return rows.map((row) => ({
    ...row,
    divBets:
      reveal.divBets || row.id === reveal.viewerId ? row.divBets : ([] as any),
    sbBet: reveal.sbBet || row.id === reveal.viewerId ? row.sbBet : null,
  })) as LeaderboardRow[];
}

export async function finishedGames(
  leagueId: string,
  year: number,
): Promise<LeaderboardGame[]> {
  return db()
    .selectFrom('game')
    .innerJoin('week', 'week.id', 'game.weekId')
    .where('week.year', '=', year)
    .where('game.status', '=', 'STATUS_FINAL')
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('bet')
          .whereRef('bet.gameId', '=', 'game.id')
          .where('bet.leagueId', '=', leagueId),
      ),
    )
    .select((eb) => [
      'game.id as id',
      'game.homeScore as homeScore',
      'game.awayScore as awayScore',
      jsonArrayFrom(
        eb
          .selectFrom('bet')
          .select(['bet.winner as winner', 'bet.userId as userId'])
          .whereRef('bet.gameId', '=', 'game.id')
          .where('bet.leagueId', '=', leagueId),
      ).as('allBets'),
    ])
    .execute() as Promise<LeaderboardGame[]>;
}

export async function currentWeek() {
  const weeks = db().selectFrom('week').select(['year', 'seasontype', 'week']);
  return (
    (await weeks
      .where('end', '>', new Date())
      .orderBy('end', 'asc')
      .executeTakeFirst()) ??
    (await weeks.orderBy('end', 'desc').executeTakeFirstOrThrow())
  );
}

export async function seasonChampion(
  year: number,
): Promise<LeaderboardTeam | null> {
  const game = await db()
    .selectFrom('game')
    .innerJoin('week', 'week.id', 'game.weekId')
    .where('week.year', '=', year)
    .where('week.seasontype', '=', 3)
    .where('week.week', '=', 5)
    .where('game.status', '=', 'STATUS_FINAL')
    .select(['game.winner as winner', 'game.homeTeamId', 'game.awayTeamId'])
    .executeTakeFirst();

  if (!game || game.winner === 'none') {
    return null;
  }

  const teamId = game.winner === 'home' ? game.homeTeamId : game.awayTeamId;
  if (!teamId) {
    return null;
  }

  return (
    (await db()
      .selectFrom(teamsIn(year))
      .select(teamColumns)
      .where('id', '=', teamId)
      .executeTakeFirst()) ?? null
  );
}

export async function leagueOf(
  leagueId: string,
): Promise<{ id: string; name: string; season: number } | undefined> {
  return db()
    .selectFrom('league')
    .select(['id', 'name', 'season'])
    .where('id', '=', leagueId)
    .executeTakeFirst();
}

export async function leaguesOf(
  userId: string,
): Promise<{ id: string; name: string; season: number }[]> {
  return db()
    .selectFrom('league')
    .innerJoin('member', 'member.leagueId', 'league.id')
    .where('member.userId', '=', userId)
    .select([
      'league.id as id',
      'league.name as name',
      'league.season as season',
    ])
    .orderBy('league.season', 'desc')
    .orderBy('league.name', 'asc')
    .execute();
}

export interface ScheduleWeek {
  id: string;
  label: string;
  seasontype: number;
  week: number;
  games: {
    id: string;
    homeTeamId: string | null;
    awayTeamId: string | null;
    homeScore: number;
    awayScore: number;
    winner: string;
    status: string;
  }[];
}

export async function seasonSchedule(year: number): Promise<ScheduleWeek[]> {
  return db()
    .selectFrom('week')
    .where('week.year', '=', year)
    .orderBy('week.seasontype', 'asc')
    .orderBy('week.week', 'asc')
    .select((eb) => [
      'week.id as id',
      'week.label as label',
      'week.seasontype as seasontype',
      'week.week as week',
      jsonArrayFrom(
        eb
          .selectFrom('game')
          .whereRef('game.weekId', '=', 'week.id')
          .orderBy('game.date', 'asc')
          .select([
            'game.id as id',
            'game.homeTeamId as homeTeamId',
            'game.awayTeamId as awayTeamId',
            'game.homeScore as homeScore',
            'game.awayScore as awayScore',
            'game.winner as winner',
            'game.status as status',
          ]),
      ).as('games'),
    ])
    .execute() as Promise<ScheduleWeek[]>;
}

export async function seasonTeams(year: number): Promise<LeaderboardTeam[]> {
  return db()
    .selectFrom(teamsIn(year))
    .select(teamColumns)
    .orderBy('abbreviation', 'asc')
    .execute();
}

/** Counts only, never attributed, which is why the reveal rules do not apply. */
export async function anonymousBets(
  leagueId: string,
  year: number,
): Promise<{
  division: {
    firstId: string | null;
    secondId: string | null;
    thirdId: string | null;
    fourthId: string | null;
  }[];
  sb: { teamId: string | null }[];
}> {
  const [division, sb] = await Promise.all([
    db()
      .selectFrom('divisionBet')
      .select(['firstId', 'secondId', 'thirdId', 'fourthId'])
      .where('leagueId', '=', leagueId)
      .where('year', '=', year)
      .execute(),
    db()
      .selectFrom('superbowlBet')
      .select(['teamId'])
      .where('leagueId', '=', leagueId)
      .where('year', '=', year)
      .execute(),
  ]);

  return { division, sb };
}
