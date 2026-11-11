import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ApiErrorDTO } from '@filmfind/shared';
import { isApiRequest } from './request-path.js';

/**
 * Сравнение строк за константное время.
 *
 * Обе строки конвертируются в буферы; при разной длине возвращается false сразу —
 * ранний выход есть только по длине (это осознанно: leaked длина не раскрывает
 * содержимое токена). По содержимому раннего выхода нет: при равной длине
 * вызывается `crypto.timingSafeEqual`, который всегда проходит по всем байтам.
 */
export function safeTokenEquals(candidate: string, expected: string): boolean {
  const candidateBuffer = Buffer.from(candidate, 'utf8');
  const expectedBuffer = Buffer.from(expected, 'utf8');

  if (candidateBuffer.length !== expectedBuffer.length) return false;

  return timingSafeEqual(candidateBuffer, expectedBuffer);
}

/** Неудачных попыток авторизации с одного IP в минуту; дальше — 429 до конца окна. */
export const AUTH_FAILURE_LIMIT = 10;
const AUTH_FAILURE_WINDOW_MS = 60_000;

export interface AuthHookOptions {
  now?: () => number;
}

/**
 * Если задан `APP_ACCESS_TOKEN`, все `/api/*` требуют
 * `Authorization: Bearer <token>`.
 *
 * Исключение: `/api/health` остаётся публичным — он нужен Docker healthcheck
 * и индикатору статуса до ввода токена (осознанное отклонение от ТЗ,
 * см. notes/wave3-security.md).
 *
 * Не-`/api` пути (статика, SPA) не защищаются: там только оболочка приложения,
 * данные всё равно требуют токен через `/api`.
 */
export function registerAuthHook(
  app: FastifyInstance,
  accessToken: string | undefined,
  options: AuthHookOptions = {},
): void {
  if (accessToken === undefined) return;

  const now = options.now ?? Date.now;
  const failures = new Map<string, { count: number; resetAt: number }>();
  let sweepTimer: NodeJS.Timeout | undefined;

  const sweep = (): void => {
    const currentTime = now();
    for (const [ip, entry] of failures) {
      if (entry.resetAt <= currentTime) failures.delete(ip);
    }
  };

  app.addHook('onClose', async () => {
    if (sweepTimer !== undefined) clearInterval(sweepTimer);
    sweepTimer = undefined;
    failures.clear();
  });

  app.addHook('onRequest', async (request, reply) => {
    if (!isApiRequest(request) || request.routeOptions?.url === '/api/health') return;

    sweepTimer ??= setInterval(sweep, AUTH_FAILURE_WINDOW_MS);
    sweepTimer.unref?.();

    const currentTime = now();
    let entry = failures.get(request.ip);
    if (entry !== undefined && entry.resetAt <= currentTime) {
      failures.delete(request.ip);
      entry = undefined;
    }
    if (entry !== undefined && entry.count >= AUTH_FAILURE_LIMIT) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - currentTime) / 1000));
      return reply
        .code(429)
        .header('Retry-After', String(retryAfterSeconds))
        .send({
          code: 'RATE_LIMITED',
          message: 'Слишком много неудачных попыток авторизации, попробуйте позже',
        } satisfies ApiErrorDTO);
    }

    const header = request.headers.authorization;
    const headerValue = typeof header === 'string' ? header : undefined;
    // `Bearer ` сравнивается до извлечения токена: в логах заголовок всё равно
    // маскируется pino-redact, а нефигурирующая схема просто отклоняется.
    const token =
      headerValue !== undefined && headerValue.startsWith('Bearer ')
        ? headerValue.slice('Bearer '.length)
        : '';

    if (token.length === 0 || !safeTokenEquals(token, accessToken)) {
      if (entry === undefined) {
        failures.set(request.ip, { count: 1, resetAt: currentTime + AUTH_FAILURE_WINDOW_MS });
      } else {
        entry.count += 1;
      }
      return reply
        .code(401)
        .header('WWW-Authenticate', 'Bearer')
        .send({ code: 'UNAUTHORIZED', message: 'Требуется токен доступа' } satisfies ApiErrorDTO);
    }
  });
}
