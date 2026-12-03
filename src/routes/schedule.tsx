import { zValidator } from '@hono/zod-validator';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import {
  type AuthedVariables,
  requireUser,
  type Variables,
} from '../auth/middleware';
import { basePath } from '../config';
import { leaguesOf } from '../leaderboard/query';
import { pickLeague } from '../leagues/query';
import { scheduleFor, teamsForSeason } from '../schedule/query';
import {
  hiddenSettings,
  removeDoubler,
  saveWeek,
  setHidden,
  type WeekBet,
} from '../schedule/writes';
import { Layout } from '../views/Layout';
import { Schedule } from '../views/Schedule/index';

export const schedule = new Hono<{ Variables: Variables }>();

const weekForm = z.object({
  league: z.string().min(1),
  week: z.string().min(1),
  doubler: z.string().min(1).optional(),
});

type FormError = 'no-team' | 'stake' | 'invalid';

const winnerSchema = z.enum(['home', 'away']);
const stakeSchema = z.coerce.number().int().min(1).max(5);

/** Field names carry the game id, because one form holds every game of the week. */
function betsOf(body: Record<string, unknown>): {
  bets: WeekBet[];
  invalid: Map<string, FormError>;
} {
  const field = (prefix: string, gameId: string) => {
    const value = body[`${prefix}${gameId}`];
    return typeof value === 'string' ? value.trim() : '';
  };
  const gameIds = new Set(
    Object.keys(body)
      .filter((key) => key.startsWith('winner-') || key.startsWith('stake-'))
      .map((key) => key.slice(key.indexOf('-') + 1)),
  );

  const bets: WeekBet[] = [];
  const invalid = new Map<string, FormError>();
  for (const gameId of gameIds) {
    const winner = field('winner-', gameId);
    const stake = field('stake-', gameId);
    if (!winner && !stake) {
      continue;
    }
    const parsedWinner = winnerSchema.safeParse(winner);
    const parsedStake = stakeSchema.safeParse(stake);
    if (parsedWinner.success && parsedStake.success) {
      bets.push({
        gameId,
        winner: parsedWinner.data,
        pointDiff: parsedStake.data,
      });
    } else if (!winner) {
      invalid.set(gameId, 'no-team');
    } else if (!parsedWinner.success) {
      invalid.set(gameId, 'invalid');
    } else {
      invalid.set(gameId, 'stake');
    }
  }
  return { bets, invalid };
}

const removeForm = z.object({
  league: z.string().min(1),
  week: z.string().min(1),
});

const hiddenForm = z.object({
  week: z.string().min(1),
  hidden: z.enum(['on', 'off']),
});

async function activeLeague(userId: string, requested?: string) {
  return pickLeague(userId, await leaguesOf(userId), requested);
}

const MESSAGES = {
  late: 'Zu spät: das Spiel hat bereits begonnen.',
  invalid: 'Diese Eingabe passt nicht zu diesem Spiel.',
  'not-a-member': 'Du bist kein Mitglied dieser Liga.',
  'no-doubler': 'Für diese Woche ist kein Doppler gesetzt.',
  'no-team': 'Bitte wähle ein Team für deinen Einsatz.',
  stake: 'Bitte gib einen Einsatz zwischen 1 und 5 ein.',
} as const;

type Ctx = Context<{ Variables: AuthedVariables }>;

async function renderSchedule(
  c: Ctx,
  errors: Map<string, string>,
  status: 200 | 400 = 200,
) {
  const user = c.get('user');
  const league = await activeLeague(user.id, c.req.query('league'));
  if (!league) {
    return c.html(
      <Layout title="Tippspiel" user={user}>
        <p class="p-4 text-center">Du bist noch in keiner Liga.</p>
      </Layout>,
      404,
    );
  }

  const [weeks, teams, settings] = await Promise.all([
    scheduleFor(league.id, league.season, user.id),
    teamsForSeason(league.season),
    hiddenSettings(user.id),
  ]);

  return c.html(
    <Layout title="Tippspiel" user={user}>
      <Schedule
        weeks={weeks}
        leagueId={league.id}
        teams={teams}
        hidden={settings.hidden}
        hideByDefault={settings.hideByDefault}
        now={new Date()}
        errors={errors}
      />
    </Layout>,
    status,
  );
}

schedule.get('/', requireUser, (c) => renderSchedule(c, new Map()));

const back = (
  c: { redirect: (url: string, status: 303) => Response },
  anchor: string,
) => c.redirect(`${basePath}/${anchor}`, 303);

schedule.post('/week', requireUser, async (c) => {
  const body = await c.req.parseBody();
  const form = weekForm.safeParse(body);
  if (!form.success) {
    return c.redirect(`${basePath}/`, 303);
  }

  const { league, week, doubler } = form.data;
  const { bets, invalid } = betsOf(body);
  const failed = await saveWeek(c.get('user').id, league, week, bets, doubler);

  if (invalid.size === 0 && failed.size === 0) {
    return back(c, `#week-${week}`);
  }

  const errors = new Map<string, string>(
    [...invalid].map(([gameId, reason]) => [gameId, MESSAGES[reason]]),
  );
  for (const [gameId, reason] of failed) {
    errors.set(gameId, MESSAGES[reason]);
  }
  return renderSchedule(c, errors, 400);
});

schedule.post(
  '/doubler/remove',
  requireUser,
  zValidator('form', removeForm, (result, c) =>
    result.success ? undefined : c.redirect(`${basePath}/`, 303),
  ),
  async (c) => {
    const { league, week } = c.req.valid('form');
    const user = c.get('user');
    const result = await removeDoubler(user.id, league, week);
    if (!result.ok) {
      return renderSchedule(c, new Map([[week, MESSAGES[result.reason]]]), 400);
    }

    return back(c, `#week-${week}`);
  },
);

schedule.post(
  '/hidden',
  requireUser,
  zValidator('form', hiddenForm, (result, c) =>
    result.success ? undefined : c.redirect(`${basePath}/`, 303),
  ),
  async (c) => {
    const { week, hidden } = c.req.valid('form');
    const user = c.get('user');
    await setHidden(user.id, week, hidden === 'on');

    return back(c, `#week-${week}`);
  },
);
