import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { serveStatic } from 'hono/bun';
import { csrf } from 'hono/csrf';
import { etag } from 'hono/etag';
import { secureHeaders } from 'hono/secure-headers';
import { currentUser, type Variables } from './auth/middleware';
import { basePath, imageUrl, siteUrl } from './config';
import { isDatabaseReachable } from './db/kysely';
import { auth } from './routes/auth';
import { leaderboard } from './routes/leaderboard';
import { account } from './routes/account';
import { division } from './routes/division';
import { leagues } from './routes/leagues';
import { rules } from './routes/rules';
import { schedule } from './routes/schedule';
import { Impressum } from './views/Impressum';
import { Layout } from './views/Layout';

// Links in the wild carry the trailing slash, so the app root answers both.
export const app = new Hono<{ Variables: Variables }>({
  strict: false,
}).basePath(basePath);

app.use(
  '*',
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      // Team colours are per-team, so the buttons carry a style attribute.
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", new URL(imageUrl).origin],
      manifestSrc: ["'self'"],
      formAction: ["'self'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: 'DENY',
    // Without includeSubDomains, because this app does not speak for its siblings.
    strictTransportSecurity: 'max-age=31536000',
  }),
);

// Behind the proxy the request scheme is http, so the browser origin never matches it.
app.use('*', csrf({ origin: new URL(siteUrl).origin }));

app.get('/health', async (c) => {
  const database = await isDatabaseReachable();
  return c.json(
    { status: database ? 'ok' : 'degraded', database },
    database ? 200 : 503,
  );
});

// Every start rebuilds the stylesheet under the same name, so browsers ask before reusing it.
app.get(
  '/app.css',
  etag(),
  serveStatic({
    path: './static/app.css',
    onFound: (_path, c) => c.header('Cache-Control', 'no-cache'),
  }),
);
// The pattern takes only file names, which no page route is.
app.get(
  '/:file{[^/]+\\.[a-z0-9]+}',
  serveStatic({
    root: './public',
    rewriteRequestPath: (path) => path.slice(basePath.length),
  }),
);

// Registered after /health and the assets, so neither hits the session table.
app.use('*', currentUser);

app.route('/', auth);
app.route('/', leaderboard);
app.route('/', schedule);
app.route('/', account);
app.route('/', leagues);
app.route('/', division);
app.route('/', rules);

app.onError((error, c) => {
  if (error instanceof HTTPException) {
    return error.getResponse();
  }
  console.error(error);
  // A reload of a failed POST would send it again, so the link goes to the page instead.
  const retry = c.req.method === 'GET' ? c.req.path : `${basePath}/#current`;

  return c.html(
    <Layout title="Fehler" user={c.get('user')}>
      <div class="flex flex-col items-center justify-center h-60">
        <p class="p-4">Ein Fehler ist aufgetreten.</p>
        <a href={retry} class="button">
          Seite neu laden
        </a>
      </div>
    </Layout>,
    500,
  );
});

app.get('/impressum', (c) =>
  c.html(
    <Layout title="Impressum" user={c.get('user')}>
      <Impressum />
    </Layout>,
  ),
);
