// Runs once before the server starts. It knows the owner's password, so the server does not have to.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import { readSetupConfig } from './config.ts';
import { logSerializers } from './logging.ts';
import { migrate } from './migrate.ts';

const { ownerDatabaseUrl, passwords, demoData } = readSetupConfig(process.env);

try {
  const applied = await migrate(ownerDatabaseUrl, passwords);
  console.log(applied.length > 0 ? `applied ${applied.join(', ')}` : 'the tables are already up to date');
  await asOwner(async (client) => {
    if (demoData) await addDemoTrain(client);
    // Counts the rows. Without this, PostgreSQL takes every train for a tiny one, and with 390 of 400 berths sold a search took ten times as long.
    await client.query('ANALYZE');
  });
} catch (error) {
  // Node would print the whole error, and PostgreSQL's errors can hold a passenger's data.
  console.error('setup failed', logSerializers.err(error));
  if (error instanceof Error && error.cause) console.error('because of', logSerializers.err(error.cause));
  process.exitCode = 1;
}

async function asOwner(work: (client: Client) => Promise<void>): Promise<void> {
  const client = new Client({ connectionString: ownerDatabaseUrl });
  await client.connect();
  try {
    await work(client);
  } finally {
    await client.end();
  }
}

async function addDemoTrain(client: Client): Promise<void> {
  await client.query(await readFile(path.join(import.meta.dirname, '../demo/demo-train.sql'), 'utf8'));
  console.log('the demo train is ready');
}
