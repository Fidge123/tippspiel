import { db } from './kysely';

/** Every team as recorded for `year`, so a later import cannot change a past season. */
export function teamsIn(year: number) {
  return db()
    .selectFrom('team')
    .leftJoin('team_season as season', (join) =>
      join.onRef('season.teamId', '=', 'team.id').on('season.year', '=', year),
    )
    .select(({ fn }) => [
      'team.id as id',
      fn.coalesce('season.name', 'team.name').as('name'),
      fn.coalesce('season.shortName', 'team.shortName').as('shortName'),
      fn
        .coalesce('season.abbreviation', 'team.abbreviation')
        .as('abbreviation'),
      fn.coalesce('season.logo', 'team.logo').as('logo'),
      fn
        .coalesce('season.divisionName', 'team.divisionName')
        .as('divisionName'),
      fn.coalesce('season.playoffSeed', 'team.playoffSeed').as('playoffSeed'),
      fn.coalesce('season.wins', 'team.wins').as('wins'),
      fn.coalesce('season.losses', 'team.losses').as('losses'),
      fn.coalesce('season.ties', 'team.ties').as('ties'),
      fn.coalesce('season.color1', 'team.color1').as('color1'),
      fn.coalesce('season.color2', 'team.color2').as('color2'),
    ])
    .as('seasonTeam');
}
