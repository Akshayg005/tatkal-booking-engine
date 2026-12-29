import type { FastifyInstance, RouteOptions } from 'fastify';

declare module 'fastify' {
  interface FastifyReply { checkedBySchema: boolean }
}

/** For a route that takes no query string (or no fields at all). Anything sent is rejected. */
export const NO_FIELDS = { type: 'object', additionalProperties: false, properties: {} };

const ERROR_ANSWER = {
  type: 'object',
  required: ['error', 'message'],
  additionalProperties: false,
  properties: { error: { type: 'string' }, message: { type: 'string' } },
};

/**
 * The only words a schema may use. Some others quietly replace the declared fields, such as "content" and
 * "patternProperties". Before adding one, check that it cannot let an undeclared field through.
 */
const SCHEMA_WORDS = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'maxItems',
  'enum', 'format', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum',
]);

/** Route options that would switch off a check made for every route. */
const FORBIDDEN_OPTIONS = [
  'attachValidation', 'validatorCompiler', 'serializerCompiler', 'errorHandler', 'schemaErrorFormatter',
  'onSend', 'logSerializers', 'logLevel',
] as const;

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
    if (!isStrict(schema)) problems.push(`must forbid undeclared fields in its ${status} answer, and use only SCHEMA_WORDS`);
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
    } else if (!isStrict(schema) || !(schema.type === 'object' || (part === 'body' && schema.type === 'null'))) {
      problems.push(`must forbid undeclared fields in its ${part}, and use only SCHEMA_WORDS`);
    }
  }
  const headers = route.schema?.headers;
  if (headers !== undefined && !isStrictForHeaders(headers)) {
    problems.push('must name its headers in small letters, use only SCHEMA_WORDS, and leave out additionalProperties');
  }
  for (const option of FORBIDDEN_OPTIONS) {
    // Fastify itself adds a HEAD route for every GET route, with an onSend hook that removes the body.
    if (route[option] && !(option === 'onSend' && route.method === 'HEAD')) problems.push(`must not use ${option}`);
  }

  if (problems.length > 0) throw new Error(`${methods.join()} ${route.url} ${problems.join('; ')}`);
}

/**
 * Every client sends headers that we do not know, so they cannot be refused like unknown fields in a body. Instead, a
 * route's handler finds in request.headers only those that the route declares, and they have been checked. Fastify's own way to set
 * request.headers can only add to them, so the property itself is replaced. It stays configurable, because Fastify runs this
 * hook a second time if a handler calls reply.callNotFound().
 */
export function hideUndeclaredHeaders(app: FastifyInstance): void {
  app.addHook('preHandler', (request, _reply, done) => { // Runs after the checks.
    const schema = request.routeOptions.schema?.headers;
    const names = isObject(schema) && isObject(schema.properties) ? Object.keys(schema.properties) : [];
    const { headers } = request;
    const value = Object.fromEntries(names.map((name) => [name, headers[name]]));
    Object.defineProperty(request, 'headers', { value, configurable: true });
    done();
  });
}

/**
 * Any status that a route did not declare must look like an error. Without this, Fastify sends such an
 * answer as it is, undeclared fields included. With it, writing the answer fails and the client gets a 500.
 */
export function declareErrorAnswer(route: RouteOptions): void {
  if (isObject(route.schema?.response)) {
    route.schema.response = { default: ERROR_ANSWER, ...route.schema.response };
  }
}

/**
 * Fastify checks only objects against the declared answer. Text, buffers and streams would go out as they are,
 * so they are refused: the client gets a 500 instead of, say, a whole row that was already JSON text.
 * An onSend hook added to the app after this one could still replace a checked answer, so do not change answers there.
 */
export function refuseUncheckedAnswers(app: FastifyInstance): void {
  app.decorateReply('checkedBySchema', false);
  app.addHook('preSerialization', (_request, reply, payload, done) => { // Runs for objects only.
    reply.checkedBySchema = true;
    done(null, payload);
  });
  app.addHook('onSend', (_request, reply, payload, done) => {
    const empty = payload === undefined || payload === null || payload === '';
    if (empty || reply.checkedBySchema) done(null, payload);
    else done(new Error('a route must answer with an object, because text and streams skip its response schema'));
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** The same rules as for a body, except that unknown headers are not refused. Node gives us names in small letters. */
function isStrictForHeaders(schema: unknown): boolean {
  return isObject(schema) && schema.type === 'object' && schema.additionalProperties === undefined
    && isStrict({ ...schema, additionalProperties: false })
    && Object.keys(schema.properties ?? {}).every((name) => name === name.toLowerCase());
}

/** True if every object, at every level, names all its fields and has additionalProperties: false. */
function isStrict(schema: unknown): schema is Record<string, unknown> {
  if (!isObject(schema) || !Object.keys(schema).every((word) => SCHEMA_WORDS.has(word))) return false;
  if (schema.format === 'unsafe') return false; // Fastify writes such text into the answer as it is.
  if (schema.type === 'object') {
    return schema.additionalProperties === false && isObject(schema.properties) && Object.values(schema.properties).every(isStrict);
  }
  if (schema.type === 'array') return isStrict(schema.items);
  return typeof schema.type === 'string';
}
