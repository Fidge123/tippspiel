import type { FC } from 'hono/jsx';
import { gamePoints } from '../../scoring';
import {
  IN_PROGRESS,
  REVEALED,
  type ScheduleGame,
  type TeamView,
} from '../../schedule/query';
import { Stats } from './Stats';
import { TeamButton } from './TeamButton';
import type { Draft } from './Week';

function pointsByPlayer(game: ScheduleGame): Map<string, number> {
  const allBets = game.stats.map((line) => ({ winner: line.winner }));

  return new Map(
    game.stats.map((line) => [
      line.name,
      gamePoints({
        homeScore: game.homeScore,
        awayScore: game.awayScore,
        bet: { winner: line.winner, pointDiff: line.bet },
        allBets,
        doubled: line.doubler,
      }),
    ]),
  );
}

const Score: FC<{
  value: number;
  shown: boolean;
  won: boolean;
  wonMyBet: boolean;
  inProgress: boolean;
}> = ({ value, shown, won, wonMyBet, inProgress }) => (
  <span
    class={`sm:w-6 text-center m-auto ${won ? 'font-extrabold' : ''} ${
      wonMyBet ? 'text-green-500' : ''
    } ${inProgress ? 'italic' : ''}`}
  >
    {shown ? value : ''}
  </span>
);

/** The larger margin keeps the kickoff time above the game clear of the fixed header. */
export const FirstError: FC = () => (
  <span id="first-error" class="block scroll-mt-20" />
);

export const Matchup: FC<{
  game: ScheduleGame;
  weekId: string;
  home: TeamView | undefined;
  away: TeamView | undefined;
  hidden: boolean;
  doublerGameId: string | null;
  doublerLocked: boolean;
  now: Date;
  error?: string;
  firstError: boolean;
  draft?: Draft;
}> = ({
  game,
  weekId,
  home,
  away,
  hidden,
  doublerGameId,
  doublerLocked,
  now,
  error,
  firstError,
  draft,
}) => {
  const started = now >= game.date;
  const revealed = started && REVEALED.includes(game.status);
  const inProgress = IN_PROGRESS.includes(game.status);
  const final = game.status === 'STATUS_FINAL';
  const showScore = !hidden && (inProgress || final);
  const homeWon = game.homeScore > game.awayScore;
  const awayWon = game.awayScore > game.homeScore;
  const isDoubled = doublerGameId === game.id;
  const winner = draft ? draft.winner : game.myWinner;
  const stake = draft ? draft.stake : (game.myPointDiff ?? '');

  return (
    <div
      class="matchup py-1 w-fit"
      id={`game-${game.id}`}
      data-unsaved={draft ? '' : undefined}
    >
      {firstError ? <FirstError /> : ''}
      {started ? (
        ''
      ) : (
        <input
          type="hidden"
          name={`was-${game.id}`}
          value={game.myWinner ? `${game.myWinner}:${game.myPointDiff}` : ''}
        />
      )}
      <div class="flex">
        <TeamButton
          team={away}
          gameId={game.id}
          side="away"
          selected={winner === 'away'}
          disabled={started}
        />

        {game.status === 'STATUS_CANCELED' ? (
          <div class="flex items-center justify-center w-16 text-xs sm:w-20 sm:text-sm">
            CANCELED
          </div>
        ) : (
          <div class="flex items-center w-16 text-gray-700 sm:w-20 dark:text-gray-200">
            <Score
              value={game.awayScore}
              shown={showScore}
              won={awayWon}
              wonMyBet={final && game.myWinner === 'away' && awayWon}
              inProgress={inProgress}
            />
            {started || doublerLocked ? (
              <span
                role="img"
                aria-label={isDoubled ? 'Doppler' : 'kein Doppler'}
              >
                {isDoubled ? '🌟' : '@'}
              </span>
            ) : (
              <label class="doubler group" title="Doppler">
                <input
                  type="radio"
                  name={`doubler-${weekId}`}
                  value={game.id}
                  checked={isDoubled}
                  class="sr-only"
                  aria-label={`Doppler auf ${away?.name ?? 'away'} gegen ${home?.name ?? 'home'}`}
                />
                <span class="group-has-checked:hidden">@</span>
                <span class="hidden group-has-checked:inline">🌟</span>
              </label>
            )}
            <Score
              value={game.homeScore}
              shown={showScore}
              won={homeWon}
              wonMyBet={final && game.myWinner === 'home' && homeWon}
              inProgress={inProgress}
            />
          </div>
        )}

        <TeamButton
          team={home}
          gameId={game.id}
          side="home"
          selected={winner === 'home'}
          disabled={started}
        />

        <input
          type="text"
          name={`stake-${game.id}`}
          value={stake}
          inputmode="numeric"
          pattern="[1-5]"
          maxlength={1}
          autocomplete="off"
          title="Einsatz zwischen 1 und 5"
          class="stake h-10 w-11 ml-1 p-px text-center border-gray-700 rounded dark:disabled:bg-gray-600 dark:disabled:text-gray-100"
          disabled={started}
          aria-label="Einsatz"
        />

        <label
          class="details-toggle flex items-center justify-end w-6 h-10 p-1 cursor-pointer"
          title="Details"
        >
          <input type="checkbox" class="sr-only" aria-label="Details" />
          <span class="chevron inline-block h-2 w-2 p-0.5 border-r-2 border-b-2 border-black dark:border-gray-200" />
        </label>
      </div>

      {error ? <p class="text-red-600">{error}</p> : ''}

      <div class="stats">
        <Stats
          game={game}
          home={home}
          away={away}
          hidden={hidden}
          revealed={revealed}
          points={pointsByPlayer(game)}
        />
      </div>
    </div>
  );
};
