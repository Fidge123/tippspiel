import type { FC } from 'hono/jsx';
import type { ScheduleWeekView, TeamView } from '../../schedule/query';
import { FirstError, Matchup } from './Matchup';

/** What a rejected submit sent for a game, shown again so it can be corrected. */
export interface Draft {
  winner: string;
  stake: string;
}

function formatDate(date: Date): string {
  return date.toLocaleString('de', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  });
}

export const Week: FC<{
  week: ScheduleWeekView;
  teams: Map<string, TeamView>;
  hidden: boolean;
  current: boolean;
  now: Date;
  errors: Map<string, string>;
  firstError: string | undefined;
  drafts: Map<string, Draft>;
}> = ({ week, teams, hidden, current, now, errors, firstError, drafts }) => {
  const doubledGame = week.games.find((g) => g.id === week.doublerGameId);
  const doublerLocked = !!doubledGame && now >= doubledGame.date;
  const open = week.games.some((game) => now < game.date);
  const kickoffs = [
    ...new Set(week.games.map((game) => game.date.getTime())),
  ].sort((a, b) => a - b);
  const error = errors.get(week.id);

  return (
    <article class="week pt-4 scroll-mt-12" id={`week-${week.id}`}>
      {current ? <span id="current" class="block scroll-mt-12" /> : ''}
      <hgroup class="flex justify-between pr-6">
        <h1 class="text-2xl truncate dark:text-gray-100 w-52 sm:w-64 md:w-80">
          {week.label}
        </h1>
        <button
          type="submit"
          name="action"
          value={`hidden:${week.id}:${hidden ? 'off' : 'on'}`}
          formnovalidate
          class={`border border-gray-800 dark:border-black rounded ${
            hidden
              ? 'text-white dark:text-white bg-gray-600 dark:bg-gray-900'
              : 'text-gray-800 dark:text-gray-900 bg-gray-100 dark:bg-gray-400'
          }`}
        >
          Spoilerschutz {hidden ? 'an' : 'aus'}
        </button>
      </hgroup>

      {week.byes.length > 0 ? (
        <div class="pb-1.5 max-w-fit dark:text-gray-300">
          Bye: {week.byes.join(', ')}
        </div>
      ) : (
        ''
      )}

      {kickoffs.map((time) => (
        <section>
          <h1 class="text-gray-400 py-0.5 leading-none">
            <time dateTime={new Date(time).toISOString()}>
              {formatDate(new Date(time))}
            </time>
          </h1>
          {week.games
            .filter((game) => game.date.getTime() === time)
            .map((game) => (
              <Matchup
                game={game}
                weekId={week.id}
                home={teams.get(game.homeTeamId ?? '')}
                away={teams.get(game.awayTeamId ?? '')}
                hidden={hidden}
                doublerGameId={week.doublerGameId}
                doublerLocked={doublerLocked}
                now={now}
                error={errors.get(game.id)}
                firstError={firstError === game.id}
                draft={drafts.get(game.id)}
              />
            ))}
        </section>
      ))}

      {open ? (
        <div class="week-actions pt-2 space-x-2">
          <input
            type="hidden"
            name={`was-doubler-${week.id}`}
            value={week.doublerGameId ?? ''}
          />
          <button type="submit" name="action" value={`save:${week.id}`}>
            OK
          </button>
          {week.doublerGameId && !doublerLocked ? (
            <button
              type="submit"
              name="action"
              value={`remove-doubler:${week.id}`}
              formnovalidate
            >
              Doppler entfernen
            </button>
          ) : (
            ''
          )}
          <span class="unsaved-note">Änderungen noch nicht gespeichert</span>
        </div>
      ) : (
        ''
      )}
      {firstError === week.id ? <FirstError /> : ''}
      {error ? <p class="text-red-600">{error}</p> : ''}
    </article>
  );
};
