import type { ServiceStatus } from '@filmfind/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { buildBaseApp } from '../app.js';
import { loadConfig } from '../config.js';
import { HEALTH_CACHE_TTL_MS, registerHealthRoute } from '../routes/health.js';

const ok: ServiceStatus = { ok: true, configured: true, latencyMs: 5 };
const broken: ServiceStatus = {
  ok: false,
  configured: true,
  message: 'HTTP 401 Unauthorized',
  latencyMs: 7,
};

interface Harness {
  app: FastifyInstance;
  calls: { count: number };
  clock: { now: number };
}

async function createApp(token?: string): Promise<Harness> {
  const config = loadConfig(token ? { APP_ACCESS_TOKEN: token } : {});
  const app = await buildBaseApp(config);
  app.log.level = 'silent';

  const calls = { count: 0 };
  const clock = { now: 1_000_000 };
  const check = async (): Promise<ServiceStatus> => {
    calls.count += 1;
    return ok;
  };
  registerHealthRoute(app, config, {
    checks: { tmdb: check, prowlarr: async () => broken, transmission: check },
    now: () => clock.now,
  });

  await app.ready();
  return { app, calls, clock };
}

const apps: FastifyInstance[] = [];
afterAll(async () => {
  for (const app of apps) await app.close();
});

describe('GET /api/health', () => {
  it('без токена в конфиге отдаёт полный статус с message и latencyMs', async () => {
    const { app } = await createApp();
    apps.push(app);

    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'degraded',
      services: { tmdb: ok, prowlarr: broken, transmission: ok },
    });
  });

  it('с токеном в конфиге анониму уходят только ok и configured', async () => {
    const { app } = await createApp('secret');
    apps.push(app);

    const anonymous = await app.inject({ method: 'GET', url: '/api/health' });
    expect(anonymous.statusCode).toBe(200);
    expect(anonymous.json()).toEqual({
      status: 'degraded',
      services: {
        tmdb: { ok: true, configured: true },
        prowlarr: { ok: false, configured: true },
        transmission: { ok: true, configured: true },
      },
    });

    const authed = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { authorization: 'Bearer secret' },
    });
    expect(authed.json().services.prowlarr).toEqual(broken);
  });

  it('результат кэшируется и параллельные запросы делят одну проверку', async () => {
    const { app, calls, clock } = await createApp();
    apps.push(app);

    await Promise.all(
      Array.from({ length: 10 }, () => app.inject({ method: 'GET', url: '/api/health' })),
    );
    expect(calls.count).toBe(2);

    await app.inject({ method: 'GET', url: '/api/health' });
    expect(calls.count).toBe(2);

    clock.now += HEALTH_CACHE_TTL_MS + 1;
    await app.inject({ method: 'GET', url: '/api/health' });
    expect(calls.count).toBe(4);
  });
});
