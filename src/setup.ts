// Runs once before the server starts. It knows the owner's password, so the server does not have to.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import { readSetupConfig } from './config.ts';
import { migrate } from './migrate.ts';

const { ownerDatabaseUrl, appPassword, demoData } = readSetupConfig(process.env);

const applied = await migrate(ownerDatabaseUrl, appPassword);
console.log(applied.length > 0 ? `applied ${applied.join(', ')}` : 'the tables are already up to date');

if (demoData) {
  const client = new Client({ connectionString: ownerDatabaseUrl });
  await client.connect();
  try {
    await client.query(await readFile(path.join(import.meta.dirname, '../demo/demo-train.sql'), 'utf8'));
  } finally {
    await client.end();
  }
  console.log('the demo train is ready');
}
