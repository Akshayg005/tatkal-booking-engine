import { setTimeout as sleep } from 'node:timers/promises';
import type { Log } from './jobs.ts';

interface Options {
  log: Log;
  stop: AbortSignal;
  onHang: () => void;
  pause?: number;
  pauseAfterError?: number;
  hangsAfter?: number;
}

/**
 * Does the work again and again until it has to stop, without a pause if the work says that there is more.
 * An error, such as a database that is not ready, only makes it wait a little longer.
 */
export async function repeat(name: string, work: () => Promise<boolean>, options: Options): Promise<void> {
  const { log, stop, onHang, pause = 1_000, pauseAfterError = 5_000, hangsAfter = 60_000 } = options;
  while (!stop.aborted) {
    const watchdog = setTimeout(() => { // Everything in a round has a time limit, so this means a mistake of ours.
      log('error', `${name} hangs`);
      onHang();
    }, hangsAfter);
    let wait = pause;
    try {
      if (await work()) wait = 0;
    } catch (error) {
      log('error', `${name} failed`, { err: error });
      wait = pauseAfterError;
    } finally {
      clearTimeout(watchdog);
    }
    await sleep(wait, undefined, { signal: stop }).catch(() => undefined); // Stopping ends the pause.
  }
}
