import type { FC } from 'hono/jsx';
import { basePath } from '../../config';
import { selectCurrentWeek } from '../../schedule/current-week';
import type { ScheduleWeekView, TeamView } from '../../schedule/query';
import { type Draft, Week } from './Week';

export const Schedule: FC<{
  weeks: ScheduleWeekView[];
  leagueId: string;
  teams: Map<string, TeamView>;
  hidden: Record<string, boolean>;
  hideByDefault: boolean;
  now: Date;
  errors: Map<string, string>;
  drafts: Map<string, Draft>;
}> = ({
  weeks,
  leagueId,
  teams,
  hidden,
  hideByDefault,
  now,
  errors,
  drafts,
}) => {
  const current = selectCurrentWeek(weeks, now);
  const firstError = weeks
    .flatMap((week) => [...week.games.map((game) => game.id), week.id])
    .find((id) => errors.has(id));

  return (
    // A rejected save renders in place, so the fragment scrolls it to the first error.
    <form method="post" action={`${basePath}/week#first-error`}>
      <input type="hidden" name="league" value={leagueId} />
      {/* Enter in a stake field presses the form's first submit button, so that one has to save. */}
      <button
        type="submit"
        name="action"
        value="save"
        class="sr-only"
        tabindex={-1}
      >
        Alle Tipps speichern
      </button>
      <div class="grid px-1 pb-8 gap-x-2 sm:gap-x-4 grid-fill-23 sm:grid-fill-27 md:grid-fill-45 gap-y-12 justify-items-center min-w-min">
        {weeks.map((week) => (
          <Week
            week={week}
            teams={teams}
            hidden={hidden[week.id] ?? hideByDefault}
            current={week === current}
            now={now}
            errors={errors}
            firstError={firstError}
            drafts={drafts}
          />
        ))}
      </div>
    </form>
  );
};
