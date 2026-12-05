export function teamColors(team: {
  color1: string | null;
  color2: string | null;
}): string {
  return [
    team.color1 ? `--team-color-1: #${team.color1}` : '',
    team.color2 ? `--team-color-2: #${team.color2}` : '',
  ]
    .filter(Boolean)
    .join('; ');
}
