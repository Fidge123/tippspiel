import type { FC } from 'hono/jsx';
import { gamePoints } from '../../scoring';
import type { ScheduleGame, TeamView } from '../../schedule/query';
import { IN_PROGRESS, Stats } from './Stats';
import { TeamButton } from './TeamButton';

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

export const Matchup: FC<{
  game: ScheduleGame;
  home: TeamView | undefined;
  away: TeamView | undefined;
  hidden: boolean;
  doublerGameId: string | null;
  doublerLocked: boolean;
  now: Date;
  error?: string;
}> = ({
  game,
  home,
  away,
  hidden,
  doublerGameId,
  doublerLocked,
  now,
  error,
}) => {
  const started = now >= game.date;
  const inProgress = IN_PROGRESS.includes(game.status);
  const final = game.status === 'STATUS_FINAL';
  const showScore = !hidden && (inProgress || final);
  const homeWon = game.homeScore > game.awayScore;
  const awayWon = game.awayScore > game.homeScore;
  const isDoubled = doublerGameId === game.id;

  if (game.status === 'STATUS_CANCELED') {
    return (
      <div class="py-1 w-fit" id={`game-${game.id}`}>
        <div class="flex items-center w-16 sm:w-20">Abgesagt</div>
      </div>
    );
  }

  return (
    <div class="py-1 w-fit" id={`game-${game.id}`}>
      <div class="flex">
        <TeamButton
          team={away}
          gameId={game.id}
          side="away"
          selected={game.myWinner === 'away'}
          disabled={started}
        />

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
                name="doubler"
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

        <TeamButton
          team={home}
          gameId={game.id}
          side="home"
          selected={game.myWinner === 'home'}
          disabled={started}
        />

        <input
          type="text"
          name={`stake-${game.id}`}
          value={game.myPointDiff ?? ''}
          inputmode="numeric"
          pattern="[1-5]"
          maxlength={1}
          autocomplete="off"
          title="Einsatz zwischen 1 und 5"
          class="h-10 w-11 ml-1 p-px text-center border-gray-700 rounded dark:disabled:bg-gray-600 dark:disabled:text-gray-100"
          disabled={started}
          aria-label="Einsatz"
        />
      </div>

      {error ? <p class="text-red-600">{error}</p> : ''}

      <details>
        <summary class="cursor-pointer text-xs">Details</summary>
        <Stats
          game={game}
          home={home}
          away={away}
          hidden={hidden}
          started={started}
          points={pointsByPlayer(game)}
        />
      </details>
    </div>
  );
};
