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
  saveBets,
  setHidden,
  type WeekBet,
  weekOfGame,
} from '../schedule/writes';
import { Layout } from '../views/Layout';
import { Schedule } from '../views/Schedule/index';
import type { Draft } from '../views/Schedule/Week';

export const schedule = new Hono<{ Variables: Variables }>();

const pageForm = z.object({
  league: z.string().min(1),
  action: z.string().optional(),
});

type Action =
  | { kind: 'save'; week?: string }
  | { kind: 'hidden'; week: string; hidden: boolean }
  | { kind: 'remove-doubler'; week: string };

function actionOf(value: string | undefined): Action | undefined {
  if (!value || value === 'save') {
    return { kind: 'save' };
  }
  const [kind, week, flag] = value.split(':');
  if (!week) {
    return undefined;
  }
  if (kind === 'save' && flag === undefined) {
    return { kind, week };
  }
  if (kind === 'remove-doubler' && flag === undefined) {
    return { kind, week };
  }
  if (kind === 'hidden' && (flag === 'on' || flag === 'off')) {
    return { kind, week, hidden: flag === 'on' };
  }
  return undefined;
}

type FormError = 'no-team' | 'stake' | 'invalid';

const winnerSchema = z.enum(['home', 'away']);
const stakeSchema = z.coerce.number().int().min(1).max(5);

/** Field names carry the game id, because one form holds every game of the season. */
function betsOf(body: Record<string, unknown>): {
  bets: WeekBet[];
  invalid: Map<string, FormError>;
  drafts: Map<string, Draft>;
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
  const drafts = new Map<string, Draft>();
  for (const gameId of gameIds) {
    const winner = field('winner-', gameId);
    const stake = field('stake-', gameId);
    if (!winner && !stake) {
      continue;
    }
    const parsedWinner = winnerSchema.safeParse(winner);
    const parsedStake = stakeSchema.safeParse(stake);
    if (parsedWinner.success && parsedStake.success) {
      // Unchanged since this page loaded, so an older tab cannot overwrite a bet made elsewhere.
      if (
        body[`was-${gameId}`] === `${parsedWinner.data}:${parsedStake.data}`
      ) {
        continue;
      }
      bets.push({
        gameId,
        winner: parsedWinner.data,
        pointDiff: parsedStake.data,
      });
      continue;
    }
    drafts.set(gameId, { winner, stake });
    if (!winner) {
      invalid.set(gameId, 'no-team');
    } else if (!parsedWinner.success) {
      invalid.set(gameId, 'invalid');
    } else {
      invalid.set(gameId, 'stake');
    }
  }
  return { bets, invalid, drafts };
}

/** One radio group per week, named after it; a doubler this page did not move is left alone. */
function doublersOf(body: Record<string, unknown>): Map<string, string> {
  const doublers = new Map<string, string>();
  for (const [key, value] of Object.entries(body)) {
    if (key.startsWith('doubler-') && typeof value === 'string' && value) {
      const week = key.slice('doubler-'.length);
      if (body[`was-doubler-${week}`] !== value) {
        doublers.set(week, value);
      }
    }
  }
  return doublers;
}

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
  options: {
    errors?: Map<string, string>;
    drafts?: Map<string, Draft>;
    league?: string;
  } = {},
) {
  const user = c.get('user');
  const league = await activeLeague(
    user.id,
    options.league ?? c.req.query('league'),
  );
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

  if (weeks.length === 0) {
    return c.html(
      <Layout title="Tippspiel" user={user}>
        <p class="p-4 text-center">
          Der Spielplan für die Saison {league.season} ist noch nicht da.
        </p>
      </Layout>,
    );
  }

  return c.html(
    <Layout title="Tippspiel" user={user}>
      <Schedule
        weeks={weeks}
        leagueId={league.id}
        teams={teams}
        hidden={settings.hidden}
        hideByDefault={settings.hideByDefault}
        now={new Date()}
        errors={options.errors ?? new Map()}
        drafts={options.drafts ?? new Map()}
      />
    </Layout>,
    options.errors?.size ? 400 : 200,
  );
}

schedule.get('/', requireUser, (c) => renderSchedule(c));

/** Every button on the betting page posts here, so a click never drops what was entered elsewhere. */
schedule.post('/week', requireUser, async (c) => {
  const body = await c.req.parseBody();
  const form = pageForm.safeParse(body);
  const action = form.success ? actionOf(form.data.action) : undefined;
  if (!form.success || !action) {
    return c.redirect(`${basePath}/#current`, 303);
  }

  const user = c.get('user');
  const { league } = form.data;
  const { bets, invalid, drafts } = betsOf(body);
  const doublers = doublersOf(body);
  if (action.kind === 'remove-doubler') {
    doublers.delete(action.week);
  }

  const { errors: failed, saved } = await saveBets(
    user.id,
    league,
    bets,
    doublers,
  );

  const errors = new Map<string, string>(
    [...invalid].map(([gameId, reason]) => [gameId, MESSAGES[reason]]),
  );
  for (const [gameId, reason] of failed) {
    errors.set(gameId, MESSAGES[reason]);
  }

  if (action.kind === 'hidden') {
    await setHidden(user.id, action.week, action.hidden);
  }
  if (action.kind === 'remove-doubler') {
    const result = await removeDoubler(user.id, league, action.week);
    if (!result.ok) {
      errors.set(action.week, MESSAGES[result.reason]);
    }
  }

  if (errors.size > 0) {
    return renderSchedule(c, { errors, drafts, league });
  }

  const week =
    action.week ?? (saved[0] ? await weekOfGame(saved[0]) : undefined);
  return c.redirect(`${basePath}/${week ? `#week-${week}` : '#current'}`, 303);
});
