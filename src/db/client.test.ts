// Prueba classifyDbError y createDbGuard (reintento ante corte de conexión, aviso de cuota una vez por hora, sin la URL en logs).
import { describe, expect, it, vi } from 'vitest';
import { classifyDbError, createDb, createDbGuard, isSafeToRetry } from './client.js';

const URL_WITH_SECRET = 'postgres://user:SUPERSECRET@ep-x.neon.tech/db?sslmode=verify-full';

function dbError(code?: string, message = 'fallo'): Error {
  const error = new Error(message) as Error & { code?: string };
  if (code !== undefined) error.code = code;
  return error;
}

function fakes(startMs = 1_000_000) {
  let clock = startMs;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const sleep = vi.fn((ms: number) => {
    clock += ms;
    return Promise.resolve();
  });
  const now = vi.fn(() => clock);
  return {
    logger,
    sleep,
    advance: (ms: number) => {
      clock += ms;
    },
    guard: createDbGuard(logger, { sleep, now }),
  };
}

function allLogs(logger: ReturnType<typeof fakes>['logger']): string {
  return JSON.stringify([
    logger.debug.mock.calls,
    logger.info.mock.calls,
    logger.warn.mock.calls,
    logger.error.mock.calls,
  ]);
}

/** Cortes previos al envío de la consulta: se pueden reintentar. */
const SAFE_CODES = ['CONNECT_TIMEOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', '57P03'];
/** Cortes en los que no se sabe si la consulta llegó a ejecutarse: no se reintentan. */
const AMBIGUOUS = ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED', '57P01', '57P02'];

describe('createDb', () => {
  it('rechaza una URL remota sin verify-full, sin conectar y sin la contraseña en el error', () => {
    const { logger } = fakes();
    let message = '';
    try {
      createDb('postgres://user:SUPERSECRET@ep-x.neon.tech/db?sslmode=require', logger);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('verify-full');
    expect(message).not.toContain('SUPERSECRET');
    expect(allLogs(logger)).not.toContain('SUPERSECRET');
    expect(logger.info).not.toHaveBeenCalled();
  });

  it('loguea el host real que usa postgres.js (el de ?host=), no el de la parte de autoridad', async () => {
    const { logger } = fakes();
    const handle = createDb('postgres://u:SUPERSECRET@localhost/db?host=ep-x.neon.tech&sslmode=verify-full', logger);
    await handle.close();
    expect(logger.info).toHaveBeenCalledTimes(1);
    const [context] = logger.info.mock.calls[0] as [{ host: string }];
    expect(context.host).toBe('ep-x.neon.tech');
    expect(allLogs(logger)).not.toContain('SUPERSECRET');
  });
});

describe('isSafeToRetry', () => {
  it.each(SAFE_CODES)('%s se puede reintentar', (code) => {
    expect(isSafeToRetry(dbError(code))).toBe(true);
  });

  it.each(AMBIGUOUS)('%s no se reintenta pero sigue siendo connection', (code) => {
    expect(isSafeToRetry(dbError(code))).toBe(false);
    expect(classifyDbError(dbError(code))).toBe('connection');
  });

  it.each(['53000', '23505', '42P01'])('%s no se reintenta', (code) => {
    expect(isSafeToRetry(dbError(code))).toBe(false);
  });

  it('un error sin código o un valor que no es error no se reintenta', () => {
    expect(isSafeToRetry(new Error('x'))).toBe(false);
    expect(isSafeToRetry(undefined)).toBe(false);
    expect(isSafeToRetry('ECONNREFUSED')).toBe(false);
  });

  it('mira el código dentro de cause', () => {
    expect(isSafeToRetry(new Error('x', { cause: dbError('ENOTFOUND') }))).toBe(true);
  });
});

describe('classifyDbError', () => {
  it('clasifica 53000 como cuota agotada', () => {
    expect(classifyDbError(dbError('53000'))).toBe('quota');
  });

  it.each(['ECONNRESET', '57P01', '57P02', '57P03', 'CONNECT_TIMEOUT', 'CONNECTION_CLOSED', 'ETIMEDOUT', 'EAI_AGAIN'])(
    'clasifica %s como corte de conexión',
    (code) => {
      expect(classifyDbError(dbError(code))).toBe('connection');
    },
  );

  it('clasifica una violación de unicidad (23505) como other', () => {
    expect(classifyDbError(dbError('23505'))).toBe('other');
  });

  it('clasifica un error sin código como other', () => {
    expect(classifyDbError(new Error('algo'))).toBe('other');
  });

  it.each([null, undefined, 'texto', 42])('clasifica un valor que no es un error (%s) como other', (value) => {
    expect(classifyDbError(value)).toBe('other');
  });

  it('mira el código dentro de cause', () => {
    const wrapped = new Error('Failed query', { cause: dbError('53000') });
    expect(classifyDbError(wrapped)).toBe('quota');
    expect(classifyDbError(new Error('x', { cause: dbError('ECONNRESET') }))).toBe('connection');
  });

  it('no se cuelga con una cadena de cause circular', () => {
    const a = new Error('a') as Error & { cause?: unknown };
    a.cause = a;
    expect(classifyDbError(a)).toBe('other');
  });
});

describe('createDbGuard', () => {
  it('devuelve el valor sin reintentar ni loguear cuando anda', async () => {
    const { guard, sleep, logger } = fakes();
    const op = vi.fn().mockResolvedValue(7);
    await expect(guard(op)).resolves.toBe(7);
    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('reintenta una vez tras 2 segundos ante un corte previo al envío y devuelve el valor', async () => {
    const { guard, sleep } = fakes();
    const op = vi.fn().mockRejectedValueOnce(dbError('CONNECT_TIMEOUT')).mockResolvedValueOnce('ok');
    await expect(guard(op)).resolves.toBe('ok');
    expect(op).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(2_000);
  });

  it('con dos cortes seguidos relanza el error, no reintenta más y loguea warn', async () => {
    const { guard, logger } = fakes();
    const failure = dbError('57P03');
    const op = vi.fn().mockRejectedValue(failure);
    await expect(guard(op)).rejects.toBe(failure);
    expect(op).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each(SAFE_CODES)('reintenta una vez ante %s', async (code) => {
    const { guard } = fakes();
    const op = vi.fn().mockRejectedValueOnce(dbError(code)).mockResolvedValueOnce('ok');
    await expect(guard(op)).resolves.toBe('ok');
    expect(op).toHaveBeenCalledTimes(2);
  });

  it.each(AMBIGUOUS)('no reintenta %s (no se sabe si la consulta se ejecutó): avisa warn y relanza', async (code) => {
    const { guard, sleep, logger } = fakes();
    const failure = dbError(code);
    const op = vi.fn().mockRejectedValue(failure);
    await expect(guard(op)).rejects.toBe(failure);
    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('no reintenta ECONNRESET aunque venga dentro de cause', async () => {
    const { guard } = fakes();
    const op = vi.fn().mockRejectedValue(new Error('Failed query', { cause: dbError('ECONNRESET') }));
    await expect(guard(op)).rejects.toThrow('Failed query');
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('no reintenta un error other y lo relanza', async () => {
    const { guard, sleep } = fakes();
    const failure = dbError('23505');
    const op = vi.fn().mockRejectedValue(failure);
    await expect(guard(op)).rejects.toBe(failure);
    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('no reintenta un error de cuota y lo relanza', async () => {
    const { guard, sleep } = fakes();
    const failure = dbError('53000');
    const op = vi.fn().mockRejectedValue(failure);
    await expect(guard(op)).rejects.toBe(failure);
    expect(op).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('loguea db_quota_exceeded una sola vez si hay dos errores de cuota en menos de una hora', async () => {
    const { guard, logger, advance } = fakes();
    const op = () => Promise.reject(dbError('53000'));
    await expect(guard(op)).rejects.toThrow();
    advance(59 * 60 * 1_000);
    await expect(guard(op)).rejects.toThrow();
    const quotaLogs = logger.error.mock.calls.filter(
      (call) => (call[0] as { event?: string }).event === 'db_quota_exceeded',
    );
    expect(quotaLogs).toHaveLength(1);
  });

  it('vuelve a loguear db_quota_exceeded pasada una hora', async () => {
    const { guard, logger, advance } = fakes();
    const op = () => Promise.reject(dbError('53000'));
    await expect(guard(op)).rejects.toThrow();
    advance(60 * 60 * 1_000 + 1);
    await expect(guard(op)).rejects.toThrow();
    const quotaLogs = logger.error.mock.calls.filter(
      (call) => (call[0] as { event?: string }).event === 'db_quota_exceeded',
    );
    expect(quotaLogs).toHaveLength(2);
  });

  it('detecta la cuota también dentro de cause', async () => {
    const { guard, logger } = fakes();
    const op = () => Promise.reject(new Error('Failed query', { cause: dbError('53000') }));
    await expect(guard(op)).rejects.toThrow('Failed query');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'db_quota_exceeded' }),
      expect.any(String),
    );
  });

  it('ningún log contiene la URL ni la contraseña, aunque el error la traiga en el mensaje', async () => {
    const { guard, logger } = fakes();
    const leaky = (code: string) => () =>
      Promise.reject(dbError(code, `no se pudo conectar a ${URL_WITH_SECRET}`));
    for (const code of ['ECONNRESET', '53000', '23505']) {
      await expect(guard(leaky(code))).rejects.toThrow();
    }
    const logs = allLogs(logger);
    expect(logs).not.toContain('SUPERSECRET');
    expect(logs).not.toContain(URL_WITH_SECRET);
    // Y sí registró algo: la prueba no pasa por no loguear nada.
    expect(logger.warn.mock.calls.length + logger.error.mock.calls.length).toBeGreaterThan(0);
  });
});
