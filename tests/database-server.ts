import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Port 5432 can be taken, or reserved by Windows. DB_PORT in the file .env moves it, for compose.yaml as well as for us.
const settings = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(settings)) process.loadEnvFile(settings);

/** Where the PostgreSQL server of compose.yaml can be reached from this machine. */
export const DATABASE_SERVER = `127.0.0.1:${process.env.DB_PORT || '5432'}`;
