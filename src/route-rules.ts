import type { RouteOptions } from 'fastify';

/** For a route that takes no query string (or no fields at all). Anything sent is rejected. */
export const NO_FIELDS = { type: 'object', additionalProperties: false, properties: {} };

/**
 * Refuses to add a route unless it declares everything it accepts and answers, and forbids the rest.
 * This runs when a route is added, so a forgotten check stops the server from starting.
 */
export function requireSchema(route: RouteOptions): void {
  const methods = [route.method].flat();
  const problems: string[] = [];

  if (!isObject(route.schema?.response) || Object.keys(route.schema.response).length === 0) {
    problems.push('must declare its response');
  }
  const accepts = {
    querystring: true,
    params: /[:*]/.test(route.url),
    body: methods.some((method) => method !== 'GET' && method !== 'HEAD'),
  };
  for (const part of ['querystring', 'params', 'body'] as const) {
    const schema = route.schema?.[part];
    if (schema === undefined) {
      if (accepts[part]) problems.push(`must declare its ${part}`);
    } else if (!isStrictObject(schema) && !(part === 'body' && isObject(schema) && schema.type === 'null')) {
      problems.push(`must forbid undeclared fields in its ${part} (additionalProperties: false, at every level)`);
    }
  }
  if (route.attachValidation) problems.push('must not use attachValidation, which lets bad requests through');

  if (problems.length > 0) throw new Error(`${methods.join()} ${route.url} ${problems.join('; ')}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStrictObject(schema: unknown): boolean {
  return isObject(schema) && schema.type === 'object' && schema.additionalProperties === false
    && isObject(schema.properties) && Object.values(schema.properties).every(isStrictField);
}

function isStrictField(schema: unknown): boolean {
  if (!isObject(schema)) return false;
  if (schema.type === 'object') return isStrictObject(schema);
  if (schema.type === 'array') return isStrictField(schema.items);
  return typeof schema.type === 'string';
}
