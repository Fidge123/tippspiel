import { revokeExpiredSessions } from '../auth/session';
import { db } from '../db/kysely';

const DAY = 24 * 60 * 60 * 1000;

export interface CleanupResult {
  resetTokens: number;
  verifyTokens: number;
  users: number;
  sessions: number;
}

export async function cleanUp(): Promise<CleanupResult> {
  const now = Date.now();

  const deleted = await db()
    .transaction()
    .execute(async (trx) => {
      const resets = await trx
        .deleteFrom('reset')
        .where('createdAt', '<', new Date(now - DAY))
        .executeTakeFirst();

      const verifies = await trx
        .deleteFrom('verify')
        .where('createdAt', '<', new Date(now - 7 * DAY))
        .executeTakeFirst();

      // A resent link keeps the account until that link expires.
      const expired = trx
        .selectFrom('user')
        .select('id')
        .where('verified', '=', false)
        .where('createdAt', '<', new Date(now - 7 * DAY))
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('verify')
                .select('verify.id')
                .whereRef('verify.userId', '=', 'user.id'),
            ),
          ),
        );

      for (const table of ['member', 'admin', 'reset'] as const) {
        await trx.deleteFrom(table).where('userId', 'in', expired).execute();
      }
      const users = await trx
        .deleteFrom('user')
        .where('id', 'in', expired)
        .executeTakeFirst();

      return {
        resetTokens: Number(resets.numDeletedRows),
        verifyTokens: Number(verifies.numDeletedRows),
        users: Number(users.numDeletedRows),
      };
    });

  return { ...deleted, sessions: await revokeExpiredSessions() };
}
