import { env } from 'node:process';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from 'bun:test';

let mailFails = false;

await mock.module('../email/send', () => ({
  sendEmail: mock(async () => {
    if (mailFails) {
      throw new Error('SMTP2GO rejected 1 recipient(s)');
    }
  }),
}));

env.DATABASE_URL = env.TEST_DATABASE_URL;
env.COOKIE_SECRET = 'cookie-secret-for-tests';
env.INSECURE_COOKIES = 'true';

const { app } = await import('../app');
const { closeDatabase, db } = await import('../db/kysely');
const { createSchema, truncate } = await import('../db/fixture');
const { resetRateLimits } = await import('../auth/rateLimit');
const { hash, newSalt } = await import('../auth/password');

const BASE = '/tippspiel';
const PASSWORD = 'a-good-enough-password';

async function insertUser(
  email: string,
  { verified } = { verified: true },
): Promise<string> {
  const salt = newSalt();
  const row = await db()
    .insertInto('user')
    .values({
      email,
      name: 'Testnutzer',
      salt: salt.toString('hex'),
      password: (await hash(PASSWORD, salt)).toString('hex'),
      settings: JSON.stringify({}),
      consentedAt: new Date(),
      verified,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  return row.id;
}

function form(fields: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
    },
    body: new URLSearchParams(fields).toString(),
  };
}

function cookiesFrom(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

beforeAll(createSchema);
beforeEach(async () => {
  await truncate();
  resetRateLimits();
  mailFails = false;
});
afterAll(closeDatabase);

describe('login', () => {
  it('creates a session row and redirects with 303', async () => {
    await insertUser('player@example.com');

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}/#current`);

    const sessions = await db().selectFrom('session').selectAll().execute();
    expect(sessions).toHaveLength(1);
  });

  it('sends someone already logged in to the current week', async () => {
    await insertUser('player@example.com');
    const login = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );

    for (const page of ['login', 'register']) {
      const response = await app.request(`${BASE}/${page}`, {
        headers: { cookie: cookiesFrom(login) },
      });
      expect(response.headers.get('location')).toBe(`${BASE}/#current`);
    }
  });

  it('sets an HttpOnly session cookie scoped to the base path', async () => {
    await insertUser('player@example.com');

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );
    const session = response.headers
      .getSetCookie()
      .find((c) => c.startsWith('session='));

    expect(session).toContain('HttpOnly');
    expect(session).toContain('SameSite=Lax');
    expect(session).toContain(`Path=${BASE}`);
  });

  it('re-issues the cookie when the session slides', async () => {
    await insertUser('player@example.com');
    const login = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );
    const cookie = cookiesFrom(login);

    const fresh = await app.request(`${BASE}/`, { headers: { cookie } });
    expect(fresh.headers.getSetCookie()).toEqual([]);

    await db()
      .updateTable('session')
      .set({ lastSeenAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000) })
      .execute();
    const later = await app.request(`${BASE}/`, { headers: { cookie } });
    const renewed = later.headers
      .getSetCookie()
      .find((c) => c.startsWith('session='));
    const { expiresAt } = await db()
      .selectFrom('session')
      .select('expiresAt')
      .executeTakeFirstOrThrow();

    expect(renewed?.split(';')[0]).toBe(cookie);
    expect(renewed).toContain(`Expires=${expiresAt.toUTCString()}`);
  });

  it('rejects a wrong password with 401 and no session', async () => {
    await insertUser('player@example.com');

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: 'not-the-password' }),
    );

    expect(response.status).toBe(401);
    expect(await db().selectFrom('session').selectAll().execute()).toEqual([]);
  });

  it('sends an unconfirmed account a fresh link instead of a session', async () => {
    await app.request(
      `${BASE}/register`,
      form({ name: 'Neu', email: 'new@example.com', password: PASSWORD }),
    );

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'new@example.com', password: PASSWORD }),
    );

    expect(response.status).toBe(403);
    const html = await response.text();
    expect(html).toContain('noch nicht bestätigt');
    expect(html).toContain('value="new@example.com"');
    expect(await db().selectFrom('session').selectAll().execute()).toEqual([]);

    const tokens = await db()
      .selectFrom('verify')
      .select(['userId', 'token', 'createdAt'])
      .orderBy('createdAt')
      .execute();
    expect(tokens).toHaveLength(2);

    const resent = tokens[1]!;
    await app.request(
      `${BASE}/verify`,
      form({ id: resent.userId!, token: resent.token }),
    );
    expect(await db().selectFrom('verify').selectAll().execute()).toEqual([]);
  });

  it('says only that the password is wrong to an unconfirmed account', async () => {
    await insertUser('unverified@example.com', { verified: false });

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'unverified@example.com', password: 'not-the-password' }),
    );

    expect(response.status).toBe(401);
    expect(await response.text()).toContain('falsch');
    expect(await db().selectFrom('verify').selectAll().execute()).toEqual([]);
  });

  it('reports a resend that does not go out', async () => {
    await insertUser('unverified@example.com', { verified: false });
    mailFails = true;

    const response = await app.request(
      `${BASE}/login`,
      form({ email: 'unverified@example.com', password: PASSWORD }),
    );

    expect(response.status).toBe(502);
    expect(await response.text()).toContain('nicht verschickt');
  });

  it('rate limits after ten attempts in a minute, whatever X-Forwarded-For claims', async () => {
    let forged = 1;
    const attempt = () =>
      app.request(`${BASE}/login`, {
        ...form({ email: 'nobody@example.com', password: PASSWORD }),
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'sec-fetch-site': 'same-origin',
          'x-real-ip': '203.0.113.7',
          'x-forwarded-for': `198.51.100.${forged++}`,
        },
      });

    for (let i = 0; i < 10; i++) {
      expect((await attempt()).status).toBe(401);
    }
    const limited = await attempt();
    expect(limited.status).toBe(429);
    const html = await limited.text();
    expect(html).toContain('Zu viele Versuche');
    expect(html).toContain('value="nobody@example.com"');
  });
});

describe('logout', () => {
  it('deletes the session row rather than only the cookie', async () => {
    await insertUser('player@example.com');
    const login = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );

    const response = await app.request(`${BASE}/logout`, {
      method: 'POST',
      headers: { cookie: cookiesFrom(login), 'sec-fetch-site': 'same-origin' },
    });

    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`${BASE}/login`);
    expect(await db().selectFrom('session').selectAll().execute()).toEqual([]);
  });
});

describe('the session-aware header', () => {
  it('shows the logged-in nav once a session exists', async () => {
    await insertUser('player@example.com');
    const login = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );

    const html = await (
      await app.request(`${BASE}/impressum`, {
        headers: { cookie: cookiesFrom(login) },
      })
    ).text();

    expect(html).toContain('Tabelle');
    expect(html).toContain('Ausloggen');
    expect(html).not.toContain('Einloggen');
  });

  it('shows the login button without one', async () => {
    const html = await (await app.request(`${BASE}/impressum`)).text();

    expect(html).toContain('Einloggen');
    expect(html).not.toContain('Ausloggen');
  });
});

describe('register', () => {
  it('stores an unverified user with a verify token', async () => {
    const response = await app.request(
      `${BASE}/register`,
      form({
        name: 'Neuer Nutzer',
        email: 'new@example.com',
        password: PASSWORD,
      }),
    );

    expect(response.status).toBe(200);

    const user = await db()
      .selectFrom('user')
      .select(['id', 'verified'])
      .executeTakeFirstOrThrow();
    expect(user.verified).toBe(false);

    const tokens = await db().selectFrom('verify').selectAll().execute();
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.userId).toBe(user.id);
  });

  it('refuses a duplicate email with 409 and writes nothing', async () => {
    await insertUser('taken@example.com');

    const response = await app.request(
      `${BASE}/register`,
      form({ name: 'Zweiter', email: 'taken@example.com', password: PASSWORD }),
    );

    expect(response.status).toBe(409);
    expect(await db().selectFrom('verify').selectAll().execute()).toEqual([]);
  });

  it('reports failure, and keeps no account, when the mail does not go out', async () => {
    mailFails = true;

    const response = await app.request(
      `${BASE}/register`,
      form({
        name: 'Neuer Nutzer',
        email: 'new@example.com',
        password: PASSWORD,
      }),
    );

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('Erfolgreich registriert');

    expect(await db().selectFrom('user').selectAll().execute()).toEqual([]);
    expect(await db().selectFrom('verify').selectAll().execute()).toEqual([]);
  });

  it('refuses a password under eight characters', async () => {
    const response = await app.request(
      `${BASE}/register`,
      form({ name: 'Kurz', email: 'short@example.com', password: 'seven77' }),
    );

    expect(response.status).toBe(400);
    expect(await db().selectFrom('user').selectAll().execute()).toEqual([]);
  });
});

describe('verify', () => {
  it('marks the user verified and consumes the token', async () => {
    await app.request(
      `${BASE}/register`,
      form({ name: 'Neu', email: 'new@example.com', password: PASSWORD }),
    );
    const { userId, token } = await db()
      .selectFrom('verify')
      .select(['userId', 'token'])
      .executeTakeFirstOrThrow();

    const response = await app.request(
      `${BASE}/verify`,
      form({ id: userId!, token }),
    );

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('erfolgreich bestätigt');

    const user = await db()
      .selectFrom('user')
      .select('verified')
      .executeTakeFirstOrThrow();
    expect(user.verified).toBe(true);
    expect(await db().selectFrom('verify').selectAll().execute()).toEqual([]);
  });

  it('rejects a token that does not belong to the user', async () => {
    const id = await insertUser('player@example.com', { verified: false });

    const response = await app.request(
      `${BASE}/verify`,
      form({ id, token: 'made-up' }),
    );

    expect(response.status).toBe(400);
    const user = await db()
      .selectFrom('user')
      .select('verified')
      .executeTakeFirstOrThrow();
    expect(user.verified).toBe(false);
  });
});

describe('reset', () => {
  it('answers the request form identically for unknown addresses', async () => {
    await insertUser('known@example.com');

    const known = await app.request(
      `${BASE}/reset/request`,
      form({ email: 'known@example.com' }),
    );
    resetRateLimits();
    const unknown = await app.request(
      `${BASE}/reset/request`,
      form({ email: 'nobody@example.com' }),
    );

    expect(known.status).toBe(unknown.status);
    expect(await known.text()).toBe(await unknown.text());
    expect(await db().selectFrom('reset').selectAll().execute()).toHaveLength(
      1,
    );
  });

  it('changes the password and ends every existing session', async () => {
    const id = await insertUser('player@example.com');
    await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: PASSWORD }),
    );
    await app.request(
      `${BASE}/reset/request`,
      form({ email: 'player@example.com' }),
    );
    const { token } = await db()
      .selectFrom('reset')
      .select('token')
      .executeTakeFirstOrThrow();

    resetRateLimits();
    const response = await app.request(
      `${BASE}/reset`,
      form({ id, token, password: 'a-brand-new-password' }),
    );

    expect(response.status).toBe(200);
    expect(await db().selectFrom('session').selectAll().execute()).toEqual([]);
    expect(await db().selectFrom('reset').selectAll().execute()).toEqual([]);

    resetRateLimits();
    const relogin = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: 'a-brand-new-password' }),
    );
    expect(relogin.status).toBe(303);
  });

  it('rate limits the reset form to one attempt a minute', async () => {
    const id = await insertUser('player@example.com');
    const attempt = () =>
      app.request(
        `${BASE}/reset`,
        form({ id, token: 'x', password: PASSWORD }),
      );

    expect((await attempt()).status).toBe(400);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    const html = await limited.text();
    expect(html).toContain('Zu viele Versuche');
    expect(html).toContain(`value="${id}"`);
  });

  it('confirms an account that never opened its verify link', async () => {
    const id = await insertUser('player@example.com', { verified: false });
    await app.request(
      `${BASE}/reset/request`,
      form({ email: 'player@example.com' }),
    );
    const { token } = await db()
      .selectFrom('reset')
      .select('token')
      .executeTakeFirstOrThrow();

    await app.request(
      `${BASE}/reset`,
      form({ id, token, password: 'a-brand-new-password' }),
    );

    const relogin = await app.request(
      `${BASE}/login`,
      form({ email: 'player@example.com', password: 'a-brand-new-password' }),
    );
    expect(relogin.status).toBe(303);
  });
});
