import { zValidator } from '@hono/zod-validator';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import {
  type AuthedVariables,
  requireUser,
  type Variables,
} from '../auth/middleware';
import { basePath } from '../config';
import {
  divisions,
  myChampionBet,
  myDivisionBets,
  orderOf,
  seasonStart,
} from '../division/query';
import { setChampionBet, setDivisionBet } from '../division/writes';
import { activeLeagueId, leaguesOfUser } from '../leagues/query';
import { Division, divisionAnchor } from '../views/Division';
import { Layout } from '../views/Layout';

export const division = new Hono<{ Variables: Variables }>();

type Ctx = Context<{ Variables: AuthedVariables }>;

const MESSAGES = {
  late: 'Die Saison hat begonnen, die Tipps sind geschlossen.',
  duplicate: 'Jedes Team darf in einer Division nur einmal vorkommen.',
  'not-a-member': 'Du bist kein Mitglied dieser Liga.',
  invalid: 'Bitte wähle für jede Position ein Team dieser Division.',
} as const;

async function leagueOf(userId: string) {
  const [mine, active] = await Promise.all([
    leaguesOfUser(userId),
    activeLeagueId(userId),
  ]);
  return mine.find((l) => l.id === active) ?? mine[0];
}

async function render(
  c: Ctx,
  errors: Map<string, string>,
  status: 200 | 400 = 200,
) {
  const user = c.get('user');
  const league = await leagueOf(user.id);
  if (!league) {
    return c.html(
      <Layout title="Divisions" user={user}>
        <p class="p-4 text-center">Du bist noch in keiner Liga.</p>
      </Layout>,
      404,
    );
  }

  const [all, picks, champion, start] = await Promise.all([
    divisions(league.season),
    myDivisionBets(league.id, league.season, user.id),
    myChampionBet(league.id, league.season, user.id),
    seasonStart(league.season),
  ]);

  return c.html(
    <Layout title="Divisions" user={user}>
      <Division
        divisions={all}
        picks={picks}
        champion={champion}
        season={league.season}
        phase={!start ? 'unscheduled' : new Date() < start ? 'open' : 'closed'}
        errors={errors}
      />
    </Layout>,
    status,
  );
}

division.get('/division', requireUser, (c) => render(c, new Map()));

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

division.post(
  '/division',
  requireUser,
  zValidator(
    'form',
    z.object({
      division: z.string().min(1),
      move: z.string().regex(/^.+:(up|down)$/),
    }),
  ),
  async (c) => {
    const user = c.get('user');
    const league = await leagueOf(user.id);
    if (!league) {
      return render(c, new Map());
    }

    const { division: name, move } = c.req.valid('form');
    const [all, picks] = await Promise.all([
      divisions(league.season),
      myDivisionBets(league.id, league.season, user.id),
    ]);
    const current = all.find((d) => d.name === name);
    if (!current) {
      return render(c, new Map([[name, MESSAGES.invalid]]), 400);
    }

    const separator = move.lastIndexOf(':');
    const order = moved(
      orderOf(
        current,
        picks.find((p) => p.name === name),
      ),
      move.slice(0, separator),
      move.slice(separator + 1) as 'up' | 'down',
    );

    const result = await setDivisionBet(
      user.id,
      league.id,
      league.season,
      name,
      order,
    );

    return result.ok
      ? c.redirect(`${basePath}/division#${divisionAnchor(name)}`, 303)
      : render(c, new Map([[name, MESSAGES[result.reason]]]), 400);
  },
);

division.post(
  '/division/champion',
  requireUser,
  zValidator('form', z.object({ team: z.string().min(1) })),
  async (c) => {
    const user = c.get('user');
    const league = await leagueOf(user.id);
    if (!league) {
      return render(c, new Map());
    }

    const result = await setChampionBet(
      user.id,
      league.id,
      league.season,
      c.req.valid('form').team,
    );

    return result.ok
      ? c.redirect(`${basePath}/division#champion`, 303)
      : render(c, new Map([['champion', MESSAGES[result.reason]]]), 400);
  },
);
