import type { Env, MiddlewareHandler } from 'hono';
import { createGate, type GateOptions } from './index.js';

/** Hono middleware. Register it before the routes it should guard. */
export function fragmentGate<E extends Env = Env>(
  options?: GateOptions<E['Bindings']>,
): MiddlewareHandler<E> {
  const gate = createGate(options);
  return async (c, next) => (await gate(c.req.raw, c.env)) ?? next();
}
