import type { FC } from 'hono/jsx';
import { basePath, imageUrl } from '../config';
import {
  type DivisionPick,
  type DivisionTeam,
  orderOf,
} from '../division/query';
import { teamColors } from './teamColors';

type DivisionView = { name: string; teams: DivisionTeam[] };

export function divisionAnchor(name: string): string {
  return `division-${name.replace(/\W+/g, '-')}`;
}

const Logo: FC<{ team: DivisionTeam }> = ({ team }) =>
  team.logo ? (
    <img
      src={`${imageUrl}${team.logo}`}
      class="float-left"
      width="24"
      height="24"
      alt=""
      loading="lazy"
    />
  ) : (
    ''
  );

const Record: FC<{ team: DivisionTeam }> = ({ team }) => (
  <span class="flex-1 px-1 text-center truncate">
    <span class="font-semibold">{team.name}</span>
    {` ${team.wins ?? 0}-${team.losses ?? 0}${(team.ties ?? 0) > 0 ? `-${team.ties}` : ''}`}
  </span>
);

const signed = Intl.NumberFormat('de-DE', { signDisplay: 'always' });

const DivisionSection: FC<{
  division: DivisionView;
  pick: DivisionPick | undefined;
  closed: boolean;
  error?: string;
}> = ({ division, pick, closed, error }) => {
  const order = orderOf(division, pick);
  const byId = new Map(division.teams.map((team) => [team.id, team]));
  const teams = closed
    ? division.teams
    : order.map((id) => byId.get(id)).filter((team) => !!team);

  return (
    <section id={divisionAnchor(division.name)}>
      <h2 class="text-lg">{division.name}</h2>
      {error ? <p class="text-red-600">{error}</p> : ''}
      <form method="post" action={`${basePath}/division`}>
        <input type="hidden" name="division" value={division.name} />
        {teams.map((team, index) => (
          <div
            class={`flex items-center justify-between pr-0 rounded team-l ${pick ? 'picked' : ''}`}
            style={teamColors(team)}
          >
            <Logo team={team} />
            <Record team={team} />
            {closed ? (
              <span class="w-8 shrink-0 pr-1 text-right">
                {pick
                  ? order.indexOf(team.id) === index
                    ? '✅'
                    : signed.format(order.indexOf(team.id) - index)
                  : ''}
              </span>
            ) : (
              <span class="shrink-0 space-x-0.5">
                <button
                  type="submit"
                  name="move"
                  value={`${team.id}:up`}
                  class="arrow"
                  disabled={index === 0}
                  aria-label={`${team.name} nach oben`}
                >
                  ⬆️
                </button>
                <button
                  type="submit"
                  name="move"
                  value={`${team.id}:down`}
                  class="arrow"
                  disabled={index === teams.length - 1}
                  aria-label={`${team.name} nach unten`}
                >
                  ⬇️
                </button>
              </span>
            )}
          </div>
        ))}
      </form>
    </section>
  );
};

const INTRO = {
  unscheduled: (season: number) =>
    `Der Spielplan für die Saison ${season} ist noch nicht da. Sobald er da ist, kannst du hier tippen.`,
  open: () =>
    'Sortiere die Teams mit ⬆️ und ⬇️. Für Teams mit weißem Hintergrund wurde noch kein Tipp übermittelt.',
  closed: () =>
    'Divisions werden nach NFL Regeln sortiert angezeigt. Die Zahlen am Rand zeigen den Unterschied zu deinem Tipp an.',
};

export const Division: FC<{
  divisions: DivisionView[];
  picks: DivisionPick[];
  champion: string | null;
  season: number;
  phase: 'unscheduled' | 'open' | 'closed';
  errors: Map<string, string>;
}> = ({ divisions, picks, champion, season, phase, errors }) => (
  <div class="flex flex-wrap sm:mx-4">
    <article class="py-4 ml-4 w-min">
      <h1 class="text-xl font-semibold">Wähle den Sieger je Division:</h1>
      <p>{INTRO[phase](season)}</p>
      {divisions.map((division) => (
        <DivisionSection
          division={division}
          pick={picks.find((p) => p.name === division.name)}
          closed={phase !== 'open'}
          error={errors.get(division.name)}
        />
      ))}
    </article>
    <article class="py-4 ml-4 w-min" id="champion">
      <h1 class="text-xl font-semibold">Wähle den Champion:</h1>
      {errors.get('champion') ? (
        <p class="text-red-600">{errors.get('champion')}</p>
      ) : (
        ''
      )}
      <form method="post" action={`${basePath}/division/champion`}>
        {divisions
          .flatMap((division) => division.teams)
          .map((team) => (
            <button
              type="submit"
              name="team"
              value={team.id}
              class={`block team-l ${champion === team.id ? 'picked' : ''}`}
              style={teamColors(team)}
              disabled={phase !== 'open'}
              aria-pressed={champion === team.id ? 'true' : 'false'}
            >
              <Logo team={team} />
              <span>{team.name}</span>
            </button>
          ))}
      </form>
    </article>
  </div>
);
