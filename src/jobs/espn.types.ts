export interface Team {
  uid: string;
  abbreviation: string;
  shortDisplayName: string;
  displayName: string;
  color?: string;
  alternateColor?: string;
  logos?: { href: string }[];
  record?: { items: { stats: { name: string; value: number }[] }[] };
}

export interface Competitor {
  uid: string;
  homeAway: 'home' | 'away';
  score: string;
  winner?: boolean;
}

export interface EspnEvent {
  uid: string;
  date: string;
  competitions: {
    competitors: Competitor[];
    status: { type: { name: string } };
  }[];
}

export interface Scoreboard {
  events: EspnEvent[];
  leagues: {
    calendar: {
      entries: { label: string; startDate: string; endDate: string }[];
    }[];
  }[];
  week: { teamsOnBye?: { uid: string }[] };
}
