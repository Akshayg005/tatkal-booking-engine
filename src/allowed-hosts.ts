const NEAR = ['127.0.0.1', 'localhost', '[::1]'];

/** The names under which a program answers, from its settings. Without a setting, only this machine reaches it. */
export function readAllowedHosts(env: NodeJS.ProcessEnv): string[] {
  const hosts = env.ALLOWED_HOSTS?.split(',').map((host) => host.trim()) ?? NEAR;
  if (!hosts.every((host) => /^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/.test(host))) {
    throw new Error('ALLOWED_HOSTS must be names in small letters with commas between them, without ports, like 127.0.0.1,booking.example');
  }
  return hosts;
}

/**
 * True if the request was sent to one of our names. A web page on the attacker's own name can let that name lead to this machine. The browser then takes our
 * answers for the attacker's own and lets the page read them, but it still sends the attacker's name.
 */
export function isAllowedHost(hosts: string[], header: string | undefined): boolean {
  return hosts.includes((header ?? '').toLowerCase().replace(/:\d*$/, ''));
}
