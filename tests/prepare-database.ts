// Runs before the tests: gives them a fresh database of their own, next to the one the server uses.
import { Client } from 'pg';
import { migrate } from '../src/migrate.ts';
import { asOwner } from './trains.ts';
import { APP_PASSWORD, OWNER_DATABASE_URL, withDatabase } from './helpers.ts';

const client = new Client({ connectionString: withDatabase('postgres') });
await client.connect();
await client.query('DROP DATABASE IF EXISTS booking_test WITH (FORCE)');
await client.query('CREATE DATABASE booking_test');
await client.end();
await migrate(OWNER_DATABASE_URL, APP_PASSWORD);
await asOwner((owner) => owner.query('CREATE SEQUENCE test_trains')); // Gives each test its own train number.
