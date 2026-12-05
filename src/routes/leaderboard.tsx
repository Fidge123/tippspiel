import { Hono } from 'hono';
import { requireUser, type Variables } from '../auth/middleware';
import { buildLeaderboard } from '../leaderboard/build';
import { divisions as divisionsIn } from '../division/query';
import {
  anonymousBets,
  leaguesOf,
  seasonSchedule,
  seasonTeams,
} from '../leaderboard/query';
import { pickLeague } from '../leagues/query';
import { Leaderboard } from '../views/Leaderboard/index';
import { Layout } from '../views/Layout';

export const leaderboard = new Hono<{ Variables: Variables }>();

leaderboard.get('/leaderboard', requireUser, async (c) => {
  const user = c.get('user');

  const leagues = await leaguesOf(user.id);
  const league = await pickLeague(user.id, leagues, c.req.query('league'));

  if (!league) {
    return c.html(
      <Layout title="Tabelle" user={user}>
        <p class="p-4 text-center">Du bist noch in keiner Liga.</p>
      </Layout>,
      404,
    );
  }

  const season = Number(c.req.query('season') ?? league.season);
  const board = await buildLeaderboard(league.id, season, user.id);

  if (!board) {
    return c.text('Diese Liga hat diese Saison nicht gespielt.', 400);
  }

  const [weeks, teams, divisions, anonymous] = await Promise.all([
    seasonSchedule(season),
    seasonTeams(season),
    divisionsIn(season),
    anonymousBets(league.id, season),
  ]);

  return c.html(
    <Layout title="Tabelle" user={user}>
      <Leaderboard
        board={board}
        leagues={leagues}
        weeks={weeks}
        teams={teams}
        divisions={divisions}
        anonymous={anonymous}
      />
    </Layout>,
  );
});
