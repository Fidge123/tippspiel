# Deploying the Hono server

The server answers every path under `/tippspiel` on `127.0.0.1:5002`, so nginx is the only way in.
The SPA build and the Nest API it replaced are gone, so nginx no longer splits traffic between two applications.

## URL layout

nginx proxies without rewriting and the app mounts itself at `BASE_PATH`, so links the app generates already carry the prefix.
The alternative, stripping the prefix in nginx, would leave the app generating links it cannot serve.

The session cookie gets `Path=/tippspiel` for the same reason.

## Install

```
useradd --system --home /srv/tippspiel tippspiel
git clone https://github.com/Fidge123/tippspiel /srv/tippspiel
chown -R tippspiel:tippspiel /srv/tippspiel
cd /srv/tippspiel
curl -fsSL https://bun.com/install | BUN_INSTALL=/usr/local bash -s "bun-v$(cat .bun-version)"
sudo -u tippspiel bun run deploy
```

The installer puts Bun at `/usr/local/bin/bun`, where the unit starts it, in the version `.bun-version` pins and CI tests with.
Run git and bun in the checkout as `tippspiel`, as every command below does: git refuses to work in a checkout another user owns, root included.

Give the new server a directory of its own.
If the Nest API runs from a checkout of this repository, leave that checkout as it is until "Retire the old app" below: this branch deletes `backend/` and `frontend/`, so a `git pull` there takes away the way back.

`bun run deploy` is `bun ci --production`, which installs the seven runtime dependencies and none of the test, lint or type tooling: 43 MB rather than 309 MB.
Tailwind is a runtime dependency rather than a development one because the service builds its own stylesheet on every start, which is what keeps that file from ever being stale.

`/etc/tippspiel/server.env` should be `0600` and owned by root:

| Variable                                             | Required | What                                                                                  |
| ---------------------------------------------------- | -------- | ------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                       | yes      | The application database. Must be a `postgres://` or `postgresql://` url              |
| `COOKIE_SECRET`                                      | yes      | Signs the session cookie. Rotating it logs everyone out                               |
| `EMAIL`                                              | no       | Where the admin alerts go. Unset means a failed import stays silent                   |
| `SMTP2GO_API_KEY`                                    | no       | Unset means no mail is sent at all, so nobody can register or reset a password        |
| `SEASON`                                             | no       | Pins the season the jobs import and remind for and new leagues belong to              |
| `R2_API`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | no       | Where the imports record their ESPN responses                                         |
| `JOBS_DISABLED`                                      | no       | `true` stops the scheduled jobs from registering. For dev and tests, never production |

The server checks all of these on startup.
A missing `DATABASE_URL` or `COOKIE_SECRET`, or a value it cannot parse, is a `FATAL` line and a refusal to start, because there is no useful way to run without them: an unset `COOKIE_SECRET` would fall back to the development key that ships in the repository, and anyone reading it could forge a session.
Everything else that is missing is a `WARN` line naming what stops working, and the server starts.

Leave `SEASON` unset in production.
The season then follows the calendar: from March on it is the current year, and in January and February it is still the previous one, because the Super Bowl falls in February.

The R2 credentials are not optional in practice.
Every ESPN response an import reads is written to that bucket, and the recorded corpus is what the golden master in `test/replay` replays.
Without them the recordings land in `/var/lib/tippspiel/backup` instead and the corpus stops growing.
systemd creates that directory from `StateDirectory`, so it sits outside the checkout and survives a redeploy.

```
cp deploy/tippspiel-server.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable tippspiel-server
```

The first start belongs to the cut over below, not here.
Until then the Nest API is still running the same scheduled jobs, and with both running every player would get each reminder twice.

`ExecStartPre` runs the migrations and regenerates the stylesheet on every start, so a failed migration is a failed start rather than a half-running server, and the only generated file is never stale or committed.
The application itself runs from the `.ts` and `.tsx` sources, with no build step.

The unit sets `TZ=Europe/Berlin`, the zone the Nest API ran in.
The time columns carry no time zone, so they hold Berlin wall-clock time, and a process in another zone would read every kickoff and deadline an hour off.
The commands below that run the app outside the unit set it too.

## Updating

```
cd /srv/tippspiel
sudo -u tippspiel git pull
[ "$(/usr/local/bin/bun --version)" = "$(cat .bun-version)" ] ||
  curl -fsSL https://bun.com/install | BUN_INSTALL=/usr/local bash -s "bun-v$(cat .bun-version)"
sudo -u tippspiel bun run deploy
systemctl restart tippspiel-server
```

The `[` line reinstalls Bun only when the pull changed `.bun-version`.

Run `bun ci` instead of `bun run deploy` when you need the test tooling on the box, and `bun run deploy` again afterwards to get back to the runtime set.

Confirm it survives a reboot rather than assuming it: `systemctl reboot`, then `curl -sf 127.0.0.1:5002/tippspiel/health`.

## Monitoring

`/tippspiel/health` is reachable from anywhere, because the monitoring runs on another machine.
Restricting it to `127.0.0.1` would mean the one outage that matters most, this machine being unreachable, is the one outage the check cannot report.

It answers `200` with `{"status":"ok","database":true}` while the database is reachable, and `503` with `"degraded"` when it is not, so watching the status code is enough.
The body names no internals and the check behind it is a single `SELECT 1`, which is cheaper than any page that was already public.

Point the external check at `https://nfl-tippspiel.de/tippspiel/health`.
It goes through the same `location` block as the rest of the application, so there is nothing to keep in step when the proxy configuration changes.

## Scheduled jobs

The five jobs run inside the server process on `Bun.cron`, on the schedules the Nest `@Cron` decorators carried, read in Berlin time.

| Job                  | Runs                    | What it does                                   |
| -------------------- | ----------------------- | ---------------------------------------------- |
| `import-master-data` | 07:03 daily, Aug to Feb | Teams, divisions and standings                 |
| `import-schedule`    | 07:48 daily, Aug to Feb | Every week of the season                       |
| `update-games`       | every 5 minutes         | Scores for games that have kicked off          |
| `bet-reminder`       | 18:00 daily, Sep to Feb | Mails players about games they have not bet on |
| `clean-up`           | hourly                  | Expired tokens, sessions and unverified users  |

A rejected `Bun.cron` handler reaches `unhandledRejection`, which ends the process, and that process is the web server.
Every job is therefore wrapped in a catch that logs and returns, so a failed ESPN request costs one run rather than the site.
`src/jobs/cron.test.ts` pins that.

Bun computes the next fire only once a handler settles, so a run that overruns its interval delays the next one instead of stacking a second copy on top of it.

Run one by hand without waiting for its schedule, in its own process.
Only root can read `server.env`, so root reads it and `sudo -E` hands it to the service user:

```
(set -a; . /etc/tippspiel/server.env; set +a; cd /srv/tippspiel &&
  sudo -E -u tippspiel TZ=Europe/Berlin BACKUP_DIR=/var/lib/tippspiel/backup bun run src/jobs/cli.ts update-games)
```

Read what they did with `journalctl -u tippspiel-server -f`; each run logs its name and duration.
Check after the first full day that all five have appeared there and that new objects are showing up in the bucket.

## Migrations

`bun run migrate` applies everything in `src/db/migrations` and books it in `kysely_migration`.
`000-legacy-schema` builds the schema TypeORM used to own, and does nothing if that schema is already there, so an existing database and an empty one both end up at the same place.

## Back up

Take a dump before the rehearsal and again right before the cut over.
The scheduled backups have not run since 2024-03-03 (#39), so this dump is the only way back if the database itself is damaged.

As root, on the machine that runs Postgres:

```
set -a; . /etc/tippspiel/server.env; set +a
set -o pipefail; umask 077
pg_dump --version; psql "$DATABASE_URL" -Atc 'show server_version'
pg_dump --no-owner "$DATABASE_URL" | gzip > /root/tippspiel-$(date +%F-%H%M).sql.gz
```

`pg_dump` refuses a server with a newer major version than its own, which is the classic way a backup dies quietly, so compare the two versions first.
The dump is plain SQL, the same format as the old backups, so the season replay can read it too.

Then prove it restores, with the file name from above:

```
OWNER=$(psql "$DATABASE_URL" -Atc 'select current_user')
sudo -u postgres createdb -O "$OWNER" restore_check
gunzip -c /root/tippspiel-<date>.sql.gz | psql -q -v ON_ERROR_STOP=1 "${DATABASE_URL%/*}/restore_check"
psql "${DATABASE_URL%/*}/restore_check" -Atc 'select count(*) from bet'
psql "$DATABASE_URL" -Atc 'select count(*) from bet'
sudo -u postgres dropdb restore_check
```

The two counts must match, give or take bets placed since the dump.
`${DATABASE_URL%/*}` swaps the database name at the end of the url, so it assumes no `?` options follow the name.

Copy the file off the machine, for example with `scp` to your own computer.
It holds e-mail addresses, password hashes and live reset tokens, so keep it out of shared storage, and keep it until the scheduled backups run again.

## Rehearse

A day or two before the cut over, run the new server against a restored copy of production that no player can reach.
It is the one run of real data through the new code before it goes live, and the migrations meet the real schema here first.

As root, with the dump from "Back up":

```
set -a; . /etc/tippspiel/server.env; set +a
REHEARSAL_URL="${DATABASE_URL%/*}/tippspiel_rehearsal"
sudo -u postgres createdb -O "$(psql "$DATABASE_URL" -Atc 'select current_user')" tippspiel_rehearsal
gunzip -c /root/tippspiel-<date>.sql.gz | psql -q -v ON_ERROR_STOP=1 "$REHEARSAL_URL"
cd /srv/tippspiel
sudo -u tippspiel env DATABASE_URL="$REHEARSAL_URL" bun run migrate
sudo -u tippspiel bun run build:css
sudo -E -u tippspiel TZ=Europe/Berlin DATABASE_URL="$REHEARSAL_URL" bun run scripts/backfill-team-seasons.ts 2022 2023 2024 2025
sudo -u tippspiel env TZ=Europe/Berlin DATABASE_URL="$REHEARSAL_URL" PORT=5003 SITE_URL=http://localhost:5003 \
  INSECURE_COOKIES=true JOBS_DISABLED=true bun run src/index.tsx
```

The backfill line is a dry run of step 6 of the cut over: it prints each finished season's final standings from the recordings in R2, with the time each division was recorded, and writes nothing.
Check one season's seeds against its real final standings.
A season fails when a division has no recording between the end of its regular season and 20 February; leave it out of step 6, since there is nothing to recover it from.

Without a mail key and without jobs it mails nobody and leaves ESPN alone.
The local `SITE_URL` lets the CSRF check accept forms sent through the tunnel, and `INSECURE_COOKIES` lets the session cookie work over plain http.

From your own computer, run `ssh -L 5003:127.0.0.1:5003 <server>` and open `http://localhost:5003/tippspiel/login`.
Then check that:

- your account logs in with its existing password;
- the leaderboard of each of your leagues matches the live site;
- this week's bets are there, and a changed bet saves;
- this week's kickoff times match the live site;
- the division page shows your picks;
- the leagues page lists your leagues and their members.

Stop the server with Ctrl-C and run `sudo -u postgres dropdb tippspiel_rehearsal`.

The rehearsal runs without jobs, so check separately that ESPN answers the header `src/jobs/espn.ts` sends:

```
curl -s -o /dev/null -w '%{http_code}\n' -A 'tippspiel (+https://nfl-tippspiel.de)' \
  'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard'
```

It must print `200`.
A `403` means every import would fail, so scores would stop updating and each failed request would mail the admin.

## Cut over

Cut over between Monday night and Thursday night, so a mistake costs nobody a week of bets.

The Nest API behind `/nfl/api/` has to stop in the same step the new server starts, because it runs the same scheduled jobs.

1. Take a fresh dump as in "Back up" and check that it restores.
2. Keep a copy of the nginx site configuration as it is now, because it is the way back.
3. Stop the Nest API and keep it from starting again on boot. It runs under pm2 as `tippspiel`:

   ```
   pm2 stop tippspiel && pm2 save
   ```

   At boot pm2 starts whatever `pm2 save` last recorded, so without the save a reboot brings the Nest API and its jobs back.
   Run both as the user pm2 runs under, not as root: root's pm2 is a separate one that does not know the app.

4. Start the new server and check that it answers:

   ```
   systemctl start tippspiel-server
   curl -sf 127.0.0.1:5002/tippspiel/health
   ```

5. In the `server` block that serves `nfl-tippspiel.de`, replace the `/tippspiel` blocks with `nginx.conf.example` and delete the `/nfl/api/` block, then:

   ```
   nginx -t && systemctl reload nginx
   curl -sI -H 'Accept-Encoding: gzip' https://nfl-tippspiel.de/tippspiel/login | grep -i content-encoding
   ```

   The last line must print `Content-Encoding: gzip`.
   By the end of a season the betting page is a megabyte of HTML and every save reloads it, so uncompressed it would cost each player a megabyte per save.

6. Record each finished season's final standings, with the seasons the rehearsal's dry run printed (#40):

   ```
   (set -a; . /etc/tippspiel/server.env; set +a; cd /srv/tippspiel &&
     sudo -E -u tippspiel TZ=Europe/Berlin bun run scripts/backfill-team-seasons.ts 2022 2023 2024 2025 --write)
   ```

   Until then a finished season is scored with the seeds of the newest import, as the Nest API scored it, so past leaderboards can change.
   The imports record the current season themselves.

## Back to the Nest API

If the cut over goes wrong, the Nest API still runs against the migrated database, because the migrations only add tables.
Bets placed on the new server in the meantime stay.

1. `systemctl disable --now tippspiel-server`, so its jobs stop too.
2. Restore the nginx configuration saved in step 2 of the cut over, then `nginx -t && systemctl reload nginx`.
3. `pm2 start tippspiel && pm2 save`, as the user from step 3 of the cut over.

If the database itself is damaged, restore the dump from step 1 of the cut over into a new database as in "Back up", and point the Nest API at it.
Bets placed after the dump are lost.

## Retire the old app

Keep the Nest API's checkout and build, its pm2 entry, and the SPA build for one full game week after the cut over, so the way back above stays open.

Then check that nothing still calls the old API, which the cron-driven callers make easy to miss:

```
zgrep -c '/nfl/api/' /var/log/nginx/access.log*
```

Every file that covers the week since the cut over should count `0`; older files still hold the old traffic.
Run `pm2 delete tippspiel && pm2 save` as the user from step 3 of the cut over, then remove the old checkout, its build and the SPA build.

## Roll back

Once the Nest API is gone, rolling back means checking out the previous commit and restarting:

```
cd /srv/tippspiel
sudo -u tippspiel git checkout <previous>
[ "$(/usr/local/bin/bun --version)" = "$(cat .bun-version)" ] ||
  curl -fsSL https://bun.com/install | BUN_INSTALL=/usr/local bash -s "bun-v$(cat .bun-version)"
sudo -u tippspiel bun run deploy
systemctl restart tippspiel-server
```

If the change being rolled back was a Bun upgrade, the `[` line is what undoes it.
That leaves the checkout on no branch, so `git pull` fails until `sudo -u tippspiel git checkout master` puts it back.

Rehearse this against the live site once, and record here how long it actually took.
A rollback that has never been run is a plan rather than a capability.

| Rehearsed on | Wall-clock time | Notes |
| ------------ | --------------- | ----- |
| _not yet_    |                 |       |
