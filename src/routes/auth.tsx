import { zValidator } from '@hono/zod-validator';
import { type Context, Hono } from 'hono';
import type { FC } from 'hono/jsx';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import {
  clearAuthCookies,
  readSessionCookie,
  setSessionCookie,
} from '../auth/cookies';
import type { Variables } from '../auth/middleware';
import { rateLimit } from '../auth/rateLimit';
import { createSession, revokeSession } from '../auth/session';
import {
  authenticate,
  createResetToken,
  createUser,
  createVerifyToken,
  deleteUser,
  resetPassword,
  verifyUser,
} from '../auth/users';
import { adminEmail, basePath, siteUrl } from '../config';
import { sendEmail } from '../email/send';
import { loadHTML, loadTXT, type Template } from '../email/templates';
import { Layout } from '../views/Layout';
import { Login } from '../views/Login';
import { Register } from '../views/Register';
import { Reset } from '../views/Reset';
import { Verify } from '../views/Verify';

const password = z.string().min(8).max(100);
const credentials = z.object({ email: z.string().email(), password });
const registration = z.object({
  email: z.string().email(),
  name: z.string().min(1),
  password,
});
const tokenPair = z.object({ id: z.string().min(1), token: z.string().min(1) });

export const auth = new Hono<{ Variables: Variables }>();

/** The validator has already consumed the body; Hono caches it, so it can be read again. */
async function submitted(c: Context, field: string): Promise<string> {
  const value = (await c.req.parseBody())[field];
  return typeof value === 'string' ? value : '';
}

const TOO_MANY =
  'Zu viele Versuche. Bitte warte eine Minute und versuche es dann noch einmal.';

const MAIL_FAILED =
  'Die Bestätigungs-E-Mail konnte nicht verschickt werden. Bitte versuche es später noch einmal.';

function page<P extends object>(
  title: string,
  View: FC<P>,
  loginAction?: 'register',
) {
  return (c: Context, props = {} as P, status: ContentfulStatusCode = 200) =>
    c.html(
      <Layout title={title} loginAction={loginAction}>
        <View {...props} />
      </Layout>,
      status,
    );
}

const loginPage = page('Einloggen', Login, 'register');
const registerPage = page('Registrieren', Register);
const verifyPage = page('Account bestätigen', Verify);
const resetPage = page('Passwort zurücksetzen', Reset);

/** Not worth failing a request over, so a failed alert is only logged. */
async function alertAdmin(
  subject: string,
  template: Template,
  id: string,
): Promise<void> {
  await sendEmail({
    to: adminEmail,
    subject,
    text: await loadTXT(template),
    html: await loadHTML(template, { id, time: new Date().toLocaleString() }),
  }).catch((error) => console.error(error));
}

async function sendVerifyMail(
  to: string,
  name: string,
  id: string,
  token: string,
): Promise<void> {
  const link = `${siteUrl}${basePath}/verify?id=${id}&token=${token}`;

  await sendEmail({
    to,
    subject: 'Bitte verifiziere deinen neuen Tippspiel Account',
    text: await loadTXT('verifyUser', { name, link }),
    html: await loadHTML('verifyUser', { name, link }),
  });
}

auth.get('/login', (c) =>
  c.get('user') ? c.redirect(`${basePath}/#current`, 303) : loginPage(c),
);

auth.post(
  '/login',
  rateLimit('login', 10, async (c) =>
    loginPage(c, { error: TOO_MANY, email: await submitted(c, 'email') }, 429),
  ),
  zValidator('form', credentials, async (result, c) =>
    result.success
      ? undefined
      : loginPage(
          c,
          {
            error: 'E-Mail oder Passwort ist ungültig.',
            email: await submitted(c, 'email'),
          },
          400,
        ),
  ),
  async (c) => {
    const { email, password } = c.req.valid('form');
    const user = await authenticate(email, password);

    if (!user) {
      return loginPage(
        c,
        { error: 'E-Mail oder Passwort ist falsch.', email },
        401,
      );
    }

    if (!user.verified) {
      try {
        await sendVerifyMail(
          email,
          user.name,
          user.id,
          await createVerifyToken(user.id),
        );
      } catch (error) {
        console.error(error);

        return loginPage(c, { error: MAIL_FAILED, email }, 502);
      }

      return loginPage(
        c,
        {
          notice:
            'Dein Konto ist noch nicht bestätigt. Wir haben dir den Link zum Bestätigen noch einmal geschickt.',
          email,
        },
        403,
      );
    }

    const session = await createSession(
      user.id,
      c.req.header('user-agent') ?? null,
    );
    await setSessionCookie(c, session.id, session.expiresAt);

    return c.redirect(`${basePath}/#current`, 303);
  },
);

auth.post('/logout', async (c) => {
  const id = await readSessionCookie(c);
  if (id) {
    await revokeSession(id);
  }
  clearAuthCookies(c);

  return c.redirect(`${basePath}/login`, 303);
});

auth.get('/register', (c) =>
  c.get('user') ? c.redirect(`${basePath}/#current`, 303) : registerPage(c),
);

auth.post(
  '/register',
  rateLimit('register', 3, async (c) =>
    registerPage(
      c,
      {
        error: TOO_MANY,
        name: await submitted(c, 'name'),
        email: await submitted(c, 'email'),
      },
      429,
    ),
  ),
  zValidator('form', registration, async (result, c) =>
    result.success
      ? undefined
      : registerPage(
          c,
          {
            error:
              'Bitte prüfe Name, E-Mail und ein Passwort mit mindestens 8 Zeichen.',
            name: await submitted(c, 'name'),
            email: await submitted(c, 'email'),
          },
          400,
        ),
  ),
  async (c) => {
    const { email, name, password } = c.req.valid('form');
    const created = await createUser(email, name, password);

    if (!created) {
      return registerPage(
        c,
        {
          error: 'Es existiert bereits ein Konto mit dieser E-Mail.',
          name,
          email,
        },
        409,
      );
    }

    await alertAdmin('Neuer Nutzer registriert', 'newUserAlert', created.id);

    // An account nobody can verify is one nobody can log into, so registration rolls back.
    try {
      await sendVerifyMail(email, name, created.id, created.token);
    } catch (error) {
      console.error(error);
      await deleteUser(created.id);

      return registerPage(c, { error: MAIL_FAILED, name, email }, 502);
    }

    return registerPage(c, {
      success:
        'Erfolgreich registriert! Du solltest gleich eine E-Mail mit einem Bestätigungslink erhalten. Nach der Bestätigung kannst du dich einloggen.',
    });
  },
);

auth.get('/verify', (c) =>
  verifyPage(c, { id: c.req.query('id'), token: c.req.query('token') }),
);

auth.post(
  '/verify',
  rateLimit('verify', 10, async (c) =>
    verifyPage(
      c,
      {
        error: TOO_MANY,
        id: await submitted(c, 'id'),
        token: await submitted(c, 'token'),
      },
      429,
    ),
  ),
  zValidator('form', tokenPair, (result, c) =>
    result.success
      ? undefined
      : verifyPage(c, { error: 'Der Link ist ungültig.' }, 400),
  ),
  async (c) => {
    const { id, token } = c.req.valid('form');

    if (!(await verifyUser(id, token))) {
      return verifyPage(
        c,
        { error: 'Der Link ist ungültig oder abgelaufen.' },
        400,
      );
    }

    await alertAdmin('Nutzer verifiziert', 'userVerifiedAlert', id);

    return verifyPage(c, {
      success: 'Account erfolgreich bestätigt! Du kannst dich jetzt einloggen.',
    });
  },
);

auth.post(
  '/reset/request',
  rateLimit('reset-request', 10, async (c) =>
    loginPage(c, { error: TOO_MANY, email: await submitted(c, 'email') }, 429),
  ),
  zValidator(
    'form',
    z.object({ email: z.string().email() }),
    async (result, c) =>
      result.success
        ? undefined
        : loginPage(
            c,
            {
              error: 'Bitte gib zuerst deine E-Mail-Adresse ein.',
              email: await submitted(c, 'email'),
            },
            400,
          ),
  ),
  async (c) => {
    const { email } = c.req.valid('form');
    const reset = await createResetToken(email);

    if (reset) {
      const link = `${siteUrl}${basePath}/reset?id=${reset.id}&token=${reset.token}`;

      await alertAdmin(
        'Passwort Reset angefragt',
        'passwordResetAlert',
        reset.id,
      );

      await sendEmail({
        to: email,
        subject: 'Tippspiel Passwort zurücksetzen',
        text: await loadTXT('passwordReset', { name: reset.name, link }),
        html: await loadHTML('passwordReset', { name: reset.name, link }),
      }).catch((error) => console.error(error));
    }

    // The same answer either way, so the form cannot enumerate accounts.
    return loginPage(c, {
      notice:
        'Falls ein Konto mit dieser E-Mail existiert, wurde ein Link zum Zurücksetzen verschickt.',
    });
  },
);

auth.get('/reset', (c) =>
  resetPage(c, { id: c.req.query('id'), token: c.req.query('token') }),
);

auth.post(
  '/reset',
  rateLimit('reset', 1, async (c) =>
    resetPage(
      c,
      {
        error: TOO_MANY,
        id: await submitted(c, 'id'),
        token: await submitted(c, 'token'),
      },
      429,
    ),
  ),
  zValidator('form', tokenPair.extend({ password }), (result, c) =>
    result.success
      ? undefined
      : resetPage(
          c,
          { error: 'Das Passwort muss mindestens 8 Zeichen lang sein.' },
          400,
        ),
  ),
  async (c) => {
    const { id, token, password } = c.req.valid('form');

    if (!(await resetPassword(id, token, password))) {
      return resetPage(
        c,
        { error: 'Der Link ist ungültig oder abgelaufen.' },
        400,
      );
    }

    return resetPage(c, {
      success:
        'Passwort erfolgreich zurückgesetzt! Du kannst dich jetzt einloggen.',
    });
  },
);
