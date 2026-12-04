import { app } from './app';
import {
  adminEmail,
  basePath,
  currentSeason,
  jobsEnabled,
  port,
} from './config';
import { checkEnvironment } from './env';
import { startJobs } from './jobs/cron';

checkEnvironment();

if (jobsEnabled) {
  startJobs();
}

console.log(
  `tippspiel listening on ${port}${basePath} season=${currentSeason()} jobs=${jobsEnabled ? 'on' : 'off'} alerts=${adminEmail ?? 'none'}`,
);

export default { fetch: app.fetch, port };
