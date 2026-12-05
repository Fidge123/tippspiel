import { env } from 'node:process';
import { afterAll, expect, it, spyOn } from 'bun:test';
import { sql } from 'kysely';
import { Client } from 'pg';

env.DATABASE_URL = env.TEST_DATABASE_URL;

const { closeDatabase, db } = await import('./kysely');

afterAll(closeDatabase);

async function backendPid(): Promise<number> {
  const { rows } = await sql<{
    pid: number;
  }>`select pg_backend_pid() as pid`.execute(db());
  return rows[0]!.pid;
}

it('carries on after the server drops an idle connection', async () => {
  const logged = spyOn(console, 'error').mockImplementation(() => {});
  const dropped = await backendPid();

  const admin = new Client({ connectionString: env.TEST_DATABASE_URL });
  await admin.connect();
  await admin.query('select pg_terminate_backend($1)', [dropped]);
  await admin.end();

  // pg-pool has purged the client by the time it reports the error.
  while (logged.mock.calls.length === 0) {
    await Bun.sleep(10);
  }
  logged.mockRestore();

  expect(await backendPid()).not.toBe(dropped);
});
