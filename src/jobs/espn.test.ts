import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../..');

describe('the ESPN client', () => {
  it('can be loaded before DATABASE_URL is set', () => {
    const script = `
      await import('./src/jobs/espn.ts');
      process.env.DATABASE_URL = 'postgresql://set-later/db';
      const { databaseUrl } = await import('./src/config.ts');
      console.log(databaseUrl);
    `;
    const env = { ...process.env };
    delete env.DATABASE_URL;

    const result = Bun.spawnSync([process.execPath, '-e', script], {
      cwd: root,
      env,
    });

    expect(result.stdout.toString().trim()).toBe('postgresql://set-later/db');
  });
});
