import type { RouteOptions } from 'fastify';

/** For a route that takes no query string (or no fields at all). Anything sent is rejected. */
export const NO_FIELDS = { type: 'object', additionalProperties: false, properties: {} };

const ERROR_ANSWER = {
  type: 'object',
  required: ['error', 'message'],
  additionalProperties: false,
  properties: { error: { type: 'string' }, message: { type: 'string' } },
};

/** Route options that would switch off a check made for every route. */
const FORBIDDEN_OPTIONS = ['attachValidation', 'validatorCompiler', 'serializerCompiler', 'logSerializers'] as const;

/**
 * Refuses to add a route unless it declares everything it accepts and answers, and forbids the rest.
 * This runs when a route is added, so a forgotten check stops the server from starting.
 */
export function requireSchema(route: RouteOptions): void {
  const methods = [route.method].flat();
  const problems: string[] = [];

  const answers = isObject(route.schema?.response) ? Object.entries(route.schema.response) : [];
  if (answers.length === 0) problems.push('must declare its response');
  for (const [status, schema] of answers) {
    if (!isStrictField(schema)) problems.push(`must forbid undeclared fields in its ${status} answer`);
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
  for (const option of FORBIDDEN_OPTIONS) {
    if (route[option]) problems.push(`must not use ${option}`);
  }

  if (problems.length > 0) throw new Error(`${methods.join()} ${route.url} ${problems.join('; ')}`);
}

/**
 * Any status that a route did not declare must look like an error. Without this, Fastify sends such an
 * answer as it is, undeclared fields included. With it, writing the answer fails and the client gets a 500.
 * Text and buffers are not checked by any schema, so a handler must return objects.
 */
export function declareErrorAnswer(route: RouteOptions): void {
  if (isObject(route.schema?.response)) {
    route.schema.response = { default: ERROR_ANSWER, ...route.schema.response };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isStrictObject(schema: unknown): boolean {
  return isObject(schema) && schema.type === 'object' && schema.additionalProperties === false
    && !('patternProperties' in schema) && isObject(schema.properties) && Object.values(schema.properties).every(isStrictField);
}

function isStrictField(schema: unknown): boolean {
  if (!isObject(schema)) return false;
  if (schema.type === 'object') return isStrictObject(schema);
  if (schema.type === 'array') return isStrictField(schema.items);
  return typeof schema.type === 'string';
}
