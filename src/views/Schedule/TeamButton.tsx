import type { FC } from 'hono/jsx';
import { imageUrl } from '../../config';
import type { TeamView } from '../../schedule/query';

export const TeamLabel: FC<{ team: TeamView | undefined }> = ({ team }) => (
  <>
    <span class="sm:hidden">{team?.abbreviation ?? ''}</span>
    <span class="hidden sm:inline md:hidden">{team?.shortName ?? ''}</span>
    <span class="hidden md:inline">{team?.name ?? ''}</span>
  </>
);

function teamColors(team: TeamView | undefined): string {
  return [
    team?.color1 ? `--team-color-1: #${team.color1}` : '',
    team?.color2 ? `--team-color-2: #${team.color2}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export const TeamButton: FC<{
  team: TeamView | undefined;
  gameId: string;
  side: 'home' | 'away';
  selected: boolean;
  disabled: boolean;
}> = ({ team, gameId, side, selected, disabled }) => (
  <label class="team" style={teamColors(team)}>
    <input
      type="radio"
      name={`winner-${gameId}`}
      value={side}
      checked={selected}
      disabled={disabled}
      class="sr-only"
      aria-label={team?.name ?? side}
    />
    {team?.logo ? (
      <img
        src={`${imageUrl}${team.logo}`}
        class="float-left"
        alt=""
        width="24"
        height="24"
        loading="lazy"
      />
    ) : (
      ''
    )}
    <TeamLabel team={team} />
  </label>
);
