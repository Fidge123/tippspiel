import type { Insertable } from 'kysely';
import { closeDatabase, db } from '../src/db/kysely';
import type { TeamSeasonTable } from '../src/db/types';
import { findStat, logoFile } from '../src/jobs/espn';
import type { Team } from '../src/jobs/espn.types';
import { type Snapshot, snapshotsOf } from '../test/replay/corpus';
import { getJSON, missingCredentials } from '../test/replay/r2';

/**
 * Recovers per-season team state from the recorded ESPN responses in R2, because the team row only ever held the newest import.
 * Usage: bun run scripts/backfill-team-seasons.ts [--write] 2022 2023 2024
 * Dry run by default; --write rewrites historical scores, so read the printed diff first.
 */

const DAY = 24 * 60 * 60 * 1000;
const UNTIL_MONTH_DAY = '-02-20T00:00:00Z';

/** Read from the schedule rather than counted in games, which a cancelled game or a longer season would throw off. */
async function seedsFinalAt(year: number): Promise<Date> {
  const { lastKickoff } = await db()
    .selectFrom('game')
    .innerJoin('week', 'week.id', 'game.weekId')
    .select((eb) => eb.fn.max('game.date').as('lastKickoff'))
    .where('week.year', '=', year)
    .where('week.seasontype', '=', 2)
    .executeTakeFirstOrThrow();

  if (!lastKickoff) {
    throw new Error(`The database holds no regular-season games of ${year}.`);
  }
  return new Date(new Date(lastKickoff).getTime() + DAY);
}

/** A gap in the recordings has to fail here, or mid-season standings would be written as final. */
function finalSnapshot(
  teams: Snapshot[],
  division: string,
  year: number,
  from: Date,
): Snapshot {
  const until = new Date(`${year + 1}${UNTIL_MONTH_DAY}`);
  const chosen = teams.findLast(
    (snapshot) =>
      snapshot.group === division &&
      snapshot.recordedAt >= from &&
      snapshot.recordedAt <= until,
  );

  if (!chosen) {
    throw new Error(
      `${year} cannot be recovered: no recording of ${division} between ${from.toISOString()} and ${until.toISOString()}.`,
    );
  }
  return chosen;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const years = args.filter((arg) => /^\d{4}$/.test(arg)).map(Number);

  if (!years.length) {
    throw new Error('Name the seasons to backfill, e.g. 2022 2023 2024.');
  }

  const missing = missingCredentials();
  if (missing.length) {
    throw new Error(
      `Reads the recorded seasons out of R2. Missing: ${missing.join(', ')}.`,
    );
  }

  const teams = await snapshotsOf('teams-');
  const divisions = [...new Set(teams.map((snapshot) => snapshot.group))];
  const rows: Insertable<TeamSeasonTable>[] = [];

  // Every season is checked before anything is written, so a failing one cannot leave the others half done.
  for (const year of years) {
    const from = await seedsFinalAt(year);

    for (const division of divisions) {
      const { key, recordedAt } = finalSnapshot(teams, division, year, from);
      const responses = await getJSON<{ team: Team }[]>(key);
      console.log(
        `${year} ${division} as recorded ${recordedAt.toISOString()}`,
      );

      for (const { team } of responses) {
        const row = {
          teamId: team.uid,
          year,
          logo: logoFile(team),
          abbreviation: team.abbreviation,
          shortName: team.shortDisplayName,
          name: team.displayName,
          divisionName: division.replace(/^teams-/, ''),
          playoffSeed: findStat(team, 'playoffSeed'),
          wins: findStat(team, 'wins'),
          losses: findStat(team, 'losses'),
          ties: findStat(team, 'ties'),
          pointsFor: findStat(team, 'pointsFor'),
          pointsAgainst: findStat(team, 'pointsAgainst'),
          streak: findStat(team, 'streak'),
          color1: team.color,
          color2: team.alternateColor,
        };

        console.log(
          `  ${row.abbreviation.padEnd(4)} seed ${String(row.playoffSeed).padStart(2)} ${row.wins}-${row.losses}-${row.ties}`,
        );
        rows.push(row);
      }
    }
  }

  if (!write) {
    console.log('Dry run, nothing written. Pass --write to apply.');
    return;
  }

  await db()
    .transaction()
    .execute(async (trx) => {
      for (const row of rows) {
        const { teamId, year, ...state } = row;
        await trx
          .insertInto('team_season')
          .values(row)
          .onConflict((c) => c.columns(['teamId', 'year']).doUpdateSet(state))
          .execute();
      }
    });
  console.log(`Wrote ${rows.length} rows.`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(closeDatabase);
