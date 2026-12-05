import { db } from '../db/kysely';
import { currentSeason } from '../config';
import {
  BASE_URL,
  fetchEspn,
  getWinner,
  loadGroups,
  loadScoreboard,
  notify,
  teamState,
  type WeekKey,
} from './espn';
import type { EspnEvent, Team } from './espn.types';
import { recordToFile } from './record';

const regularSeason = { seasonType: 2, weeks: 18 };
const postSeason = { seasonType: 3, weeks: [1, 2, 3, 5] };

async function upsertDivision(name: string): Promise<void> {
  await db()
    .insertInto('division')
    .values({ name })
    .onConflict((c) => c.column('name').doNothing())
    .execute();
}

async function upsertTeam(
  team: Team,
  divisionName: string,
  year: number,
): Promise<void> {
  const state = teamState(team);

  await db()
    .insertInto('team')
    .values({ id: team.uid, divisionName, ...state })
    .onConflict((c) => c.column('id').doUpdateSet({ divisionName, ...state }))
    .execute();

  await db()
    .insertInto('team_season')
    .values({ teamId: team.uid, year, divisionName, ...state })
    .onConflict((c) =>
      c.columns(['teamId', 'year']).doUpdateSet({ divisionName, ...state }),
    )
    .execute();
}

export async function importMasterData(
  year: number = currentSeason(),
): Promise<void> {
  const data = await loadGroups();

  await recordToFile('groups', data);

  for (const conference of data.groups as { children: unknown[] }[]) {
    for (const division of conference.children as {
      name: string;
      teams: { id: string }[];
    }[]) {
      await importTeamsOfDivision(division, year);
    }
  }
}

export async function importTeamsOfDivision(
  division: { name: string; teams: { id: string }[] },
  year: number,
): Promise<void> {
  await upsertDivision(division.name);

  try {
    const responses = await Promise.all(
      division.teams.map((team) =>
        fetchEspn(`teams/${team.id}`).then((r) => r.json()),
      ),
    );

    await recordToFile(`teams-${division.name}`, responses);

    for (const { team } of responses as { team: Team }[]) {
      await upsertTeam(team, division.name, year);
    }
  } catch (error) {
    await notify(`${BASE_URL}teams/<team.id>`);
    console.error('Error during import of divisions', (error as Error)?.stack);
  }
}

export async function importWeek(key: WeekKey): Promise<void> {
  const response = await loadScoreboard(key).catch((error: Error) => {
    console.error(error.message);
  });
  if (!response) {
    return;
  }

  const weekId = `${key.year}-${key.seasontype}-${key.week}`;
  await recordToFile(`scoreboard-${weekId}`, response);

  const calendar =
    response.leagues[0]?.calendar[key.seasontype - 1]?.entries[key.week - 1];
  if (!calendar) {
    throw new Error(
      `ESPN's scoreboard for ${weekId} carries no calendar entry for that week`,
    );
  }

  const week = {
    id: weekId,
    ...key,
    start: new Date(calendar.startDate),
    end: new Date(calendar.endDate),
    label: calendar.label,
  };

  await db()
    .insertInto('week')
    .values(week)
    .onConflict((c) => c.column('id').doUpdateSet(week))
    .execute();

  for (const event of response.events) {
    await upsertGame(event, weekId);
  }

  for (const team of response.week.teamsOnBye ?? []) {
    await upsertBye(team.uid, weekId);
  }
}

async function upsertGame(event: EspnEvent, weekId: string): Promise<void> {
  const competition = event.competitions[0];
  const home = competition?.competitors.find((c) => c.homeAway === 'home');
  const away = competition?.competitors.find((c) => c.homeAway === 'away');
  if (!competition || !home || !away) {
    throw new Error(`ESPN's event ${event.uid} names no home and away pair`);
  }

  // Pro Bowl teams are in no division, and so in no team row.
  const known = new Set(
    (
      await db()
        .selectFrom('team')
        .select('id')
        .where('id', 'in', [home.uid, away.uid])
        .execute()
    ).map((row) => row.id),
  );

  const game = {
    date: new Date(event.date),
    weekId,
    homeTeamId: known.has(home.uid) ? home.uid : null,
    awayTeamId: known.has(away.uid) ? away.uid : null,
    homeScore: Number.parseInt(home.score, 10),
    awayScore: Number.parseInt(away.score, 10),
    winner: getWinner(home, away),
    status: competition.status.type.name,
  };

  await db()
    .insertInto('game')
    .values({ id: event.uid, ...game })
    .onConflict((c) => c.column('id').doUpdateSet(game))
    .execute();
}

async function upsertBye(teamId: string, weekId: string): Promise<void> {
  const existing = await db()
    .selectFrom('bye')
    .select('id')
    .where('weekId', '=', weekId)
    .where('teamId', '=', teamId)
    .executeTakeFirst();

  if (!existing) {
    await db().insertInto('bye').values({ teamId, weekId }).execute();
  }
}

export async function importSchedule(
  year: number = currentSeason(),
): Promise<void> {
  for (let week = 1; week <= regularSeason.weeks; week++) {
    await importWeek({ year, seasontype: regularSeason.seasonType, week });
  }
  for (const week of postSeason.weeks) {
    await importWeek({ year, seasontype: postSeason.seasonType, week });
  }
}

export async function updateGames(): Promise<void> {
  const now = new Date();
  const fourHoursAgo = new Date(now.getTime() - 4 * 60 * 60 * 1000);

  const weeks = await db()
    .selectFrom('game')
    .innerJoin('week', 'week.id', 'game.weekId')
    .select(['week.year', 'week.seasontype', 'week.week'])
    .distinct()
    .where((eb) =>
      eb.or([
        eb.and([
          eb('game.date', '>=', fourHoursAgo),
          eb('game.date', '<=', now),
        ]),
        eb('game.status', '=', 'STATUS_IN_PROGRESS'),
      ]),
    )
    .execute();

  for (const week of weeks) {
    await importWeek(week);
  }
}
