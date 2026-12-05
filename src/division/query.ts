import type { Kysely } from 'kysely';
import { db } from '../db/kysely';
import { teamsIn } from '../db/teams';
import type { Database } from '../db/types';

export interface DivisionTeam {
  id: string;
  name: string;
  shortName: string;
  abbreviation: string;
  logo: string;
  wins: number | null;
  losses: number | null;
  ties: number | null;
  playoffSeed: number | null;
  color1: string | null;
  color2: string | null;
}

export interface DivisionPick {
  name: string;
  teams: (string | null)[];
}

export async function seasonStart(
  year: number,
  executor: Kysely<Database> = db(),
): Promise<Date | undefined> {
  const row = await executor
    .selectFrom('game')
    .innerJoin('week', 'week.id', 'game.weekId')
    .where('week.year', '=', year)
    .where('week.seasontype', '=', 2)
    .where('week.week', '=', 1)
    .select('game.date as date')
    .orderBy('game.date', 'asc')
    .executeTakeFirst();

  return row?.date;
}

export async function myDivisionBets(
  leagueId: string,
  year: number,
  userId: string,
): Promise<DivisionPick[]> {
  const rows = await db()
    .selectFrom('divisionBet')
    .select(['divisionName', 'firstId', 'secondId', 'thirdId', 'fourthId'])
    .where('leagueId', '=', leagueId)
    .where('year', '=', year)
    .where('userId', '=', userId)
    .execute();

  return rows.map((row) => ({
    name: row.divisionName ?? '',
    teams: [row.firstId, row.secondId, row.thirdId, row.fourthId],
  }));
}

export async function myChampionBet(
  leagueId: string,
  year: number,
  userId: string,
): Promise<string | null> {
  const row = await db()
    .selectFrom('superbowlBet')
    .select('teamId')
    .where('leagueId', '=', leagueId)
    .where('year', '=', year)
    .where('userId', '=', userId)
    .executeTakeFirst();

  return row?.teamId ?? null;
}

export async function divisions(
  year: number,
): Promise<{ name: string; teams: DivisionTeam[] }[]> {
  const teams = await db().selectFrom(teamsIn(year)).selectAll().execute();
  const seed = (team: DivisionTeam) =>
    team.playoffSeed ?? Number.POSITIVE_INFINITY;

  return [...Map.groupBy(teams, (team) => team.divisionName ?? '')]
    .filter(([name]) => name)
    .map(([name, list]) => ({
      name,
      teams: list.sort(
        (a, b) => seed(a) - seed(b) || a.name.localeCompare(b.name),
      ),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The saved order when it is complete, otherwise the division as listed. */
export function orderOf(
  division: { teams: DivisionTeam[] },
  pick: DivisionPick | undefined,
): string[] {
  const listed = division.teams.map((team) => team.id);
  const saved = pick?.teams ?? [];
  const complete =
    saved.length === listed.length && listed.every((id) => saved.includes(id));
  return complete ? (saved as string[]) : listed;
}
