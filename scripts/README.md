# Operational scripts

Not part of the build, and not run by CI.
Each one talks to a real database, so read what it prints before letting it write.

## `backfill-team-seasons.ts`

Recovers per-season team state for seasons that finished before `team_season` existed (#40).

```
bun run scripts/backfill-team-seasons.ts 2022 2023 2024 2025          # dry run
bun run scripts/backfill-team-seasons.ts 2022 2023 2024 2025 --write  # apply
```

Needs `DATABASE_URL`, which the dry run reads too, and read access to the `nfl-tippspiel` bucket: `R2_API`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`.

Until it has run, finished seasons are still scored against whatever the last import wrote, because their seeds are not in the database at all.
`src/schedule/query.ts` deliberately falls back to the `team` row rather than showing nothing, so running this is what completes #40 rather than what starts it.
`deploy/README.md` dry-runs it in the rehearsal and writes it in the cut over.

For each division it takes the newest recording made between a day after the season's last regular-season kickoff in the database, when the seeds are final, and 20 February.
It reads the end of the regular season from the schedule rather than counting games, because the season grew from 16 to 17 games in 2021 and Buffalo and Cincinnati played only 16 in 2022.
A division with no recording in that window fails its season, and `--write` writes nothing unless every season named passes.
Check the printed seeds against the real final standings for at least one season before writing.
