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

// Loading the app parses SITE_URL and IMAGE_URL, so a bad one would crash before the check could name it.
const { app } = await import('./app');

if (jobsEnabled) {
  startJobs();
}

console.log(
  `tippspiel listening on ${port}${basePath} season=${currentSeason()} jobs=${jobsEnabled ? 'on' : 'off'} alerts=${adminEmail ?? 'none'}`,
);

// Only nginx may reach it, because the rate limiter trusts the X-Real-IP header nginx sets.
export default { fetch: app.fetch, hostname: '127.0.0.1', port };
