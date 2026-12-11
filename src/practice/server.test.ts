// Prueba el servidor HTTP del panel de práctica (`startPracticeServer`) con un socket real en 127.0.0.1 y puerto 0: que escuche solo
// en la interfaz local, que cierre, el borde (Host 421, Origin 403, Content-Type 415, tamaño 413, JSON roto 400), las cabeceras de
// `/api` (no-store, sin CORS), el 204 de `discard` (sin cuerpo y sin content-type) y el reparto entre la API y los estáticos. La API es
// una función falsa: lo de `handle` se prueba en http.test.ts (el 204 también se prueba una vez con `handle` de verdad).
import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { practiceConfig, practiceData, seededRandom } from '../../tests/helpers/practice-data.js';
import { handle, type ApiRequest, type ApiResponse } from './http.js';
import { startPracticeServer, type PracticeServer } from './server.js';
import { openPracticeStore } from './store.js';

const silent = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger;

let dir: string;
let server: PracticeServer | null;
let seen: ApiRequest[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'practice-server-'));
  writeFileSync(join(dir, 'index.html'), '<html>INDEX</html>');
  server = null;
  seen = [];
});

afterEach(async () => {
  await server?.close();
  rmSync(dir, { recursive: true, force: true });
});

async function start(handle?: (request: ApiRequest) => ApiResponse): Promise<PracticeServer> {
  server = await startPracticeServer({
    port: 0,
    staticDir: dir,
    logger: silent,
    handle:
      handle ??
      ((request) => {
        seen.push(request);
        return { status: 200, body: { ok: true, echo: request.body ?? null, query: request.query } };
      }),
  });
  return server;
}

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: () => { error?: { code: string }; [key: string]: unknown };
}

/** Pedido crudo con `node:http`, para poder fijar `Host`, `Content-Length` y demás cabeceras tal cual. */
function send(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path ?? '/', headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) as ReturnType<Reply['json']> });
        });
      },
    );
    req.on('error', reject);
    req.end(options.body);
  });
}

function ownHeaders(port: number, extra: Record<string, string> = {}): Record<string, string> {
  return { host: `127.0.0.1:${port}`, ...extra };
}

describe('arranque y cierre', () => {
  it('escucha solo en 127.0.0.1 con un puerto real y close() termina', async () => {
    const running = await start();
    expect(running.port).toBeGreaterThan(0);
    const ok = await send(running.port, { path: '/api/x', headers: ownHeaders(running.port) });
    expect(ok.status).toBe(200);
    await running.close();
    server = null;
    await expect(send(running.port, { path: '/api/x', headers: ownHeaders(running.port) })).rejects.toThrow();
  });

  it('el socket queda atado a 127.0.0.1, no a todas las interfaces', async () => {
    const net = await import('node:net');
    const running = await start();
    const info = await new Promise<{ address: string; family: string }>((resolve, reject) => {
      const socket = net.connect(running.port, '127.0.0.1', () => {
        resolve({ address: socket.remoteAddress ?? '', family: socket.remoteFamily ?? '' });
        socket.destroy();
      });
      socket.on('error', reject);
    });
    expect(info.address).toBe('127.0.0.1');
  });

  it('falla si el puerto ya está ocupado', async () => {
    const first = await start();
    await expect(startPracticeServer({ port: first.port, handle: () => ({ status: 200, body: {} }), staticDir: dir, logger: silent })).rejects.toThrow();
  });
});

describe('borde de red', () => {
  it('Host ajeno da 421 y no llega a la API', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/api/x', headers: { host: 'evil.example' } });
    expect(response.status).toBe(421);
    expect(response.json().error?.code).toBe('MISDIRECTED_REQUEST');
    expect(seen).toHaveLength(0);
  });

  it('Host ajeno da 421 también en los estáticos', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/', headers: { host: 'evil.example:80' } });
    expect(response.status).toBe(421);
    expect(response.text).not.toContain('INDEX');
  });

  it('acepta Host localhost:<puerto>', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/api/x', headers: { host: `localhost:${running.port}` } });
    expect(response.status).toBe(200);
  });

  it('un POST con Origin ajeno da 403 y no llega a la API', async () => {
    const running = await start();
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { origin: 'https://evil.example', 'content-type': 'application/json' }),
      body: '{}',
    });
    expect(response.status).toBe(403);
    expect(response.json().error?.code).toBe('FORBIDDEN_ORIGIN');
    expect(seen).toHaveLength(0);
  });

  it('un POST con Origin propio y uno sin Origin pasan', async () => {
    const running = await start();
    const own = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { origin: `http://127.0.0.1:${running.port}`, 'content-type': 'application/json' }),
      body: '{"a":1}',
    });
    expect(own.status).toBe(200);
    const none = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json' }),
      body: '{}',
    });
    expect(none.status).toBe(200);
    expect(seen).toHaveLength(2);
  });

  it('un POST con text/plain da 415 y no llega a la API', async () => {
    const running = await start();
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'text/plain' }),
      body: '{}',
    });
    expect(response.status).toBe(415);
    expect(response.json().error?.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(seen).toHaveLength(0);
  });

  it('un POST sin Content-Type da 415', async () => {
    const running = await start();
    const response = await send(running.port, { method: 'POST', path: '/api/sessions', headers: ownHeaders(running.port) });
    expect(response.status).toBe(415);
  });

  it('17 KB con Content-Length declarado da 413 BODY_TOO_LARGE', async () => {
    const running = await start();
    const body = JSON.stringify({ pad: 'x'.repeat(17 * 1024) });
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
      body,
    });
    expect(response.status).toBe(413);
    expect(response.json().error?.code).toBe('BODY_TOO_LARGE');
    expect(seen).toHaveLength(0);
  });

  it('17 KB sin Content-Length (chunked) también da 413', async () => {
    const running = await start();
    const body = JSON.stringify({ pad: 'x'.repeat(17 * 1024) });
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json', 'transfer-encoding': 'chunked' }),
      body,
    });
    expect(response.status).toBe(413);
    expect(seen).toHaveLength(0);
  });

  it('un cuerpo justo debajo del tope pasa', async () => {
    const running = await start();
    const body = JSON.stringify({ pad: 'x'.repeat(15 * 1024) });
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json' }),
      body,
    });
    expect(response.status).toBe(200);
  });

  it.each(['{', '{"a":', 'no es json', '{"a":1}}', "{'a':1}"])('JSON roto %j da 400 INVALID_REQUEST', async (body) => {
    const running = await start();
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json' }),
      body,
    });
    expect(response.status).toBe(400);
    expect(response.json().error?.code).toBe('INVALID_REQUEST');
    expect(seen).toHaveLength(0);
  });

  it('un cuerpo vacío llega a la API como undefined', async () => {
    const running = await start();
    await send(running.port, { method: 'POST', path: '/api/sessions', headers: ownHeaders(running.port, { 'content-type': 'application/json' }) });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.body).toBeUndefined();
  });

  it('un cuerpo con acentos y eñes llega intacto', async () => {
    const running = await start();
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions',
      headers: ownHeaders(running.port, { 'content-type': 'application/json; charset=utf-8' }),
      body: Buffer.from(JSON.stringify({ nota: 'señal náutica ñandú' }), 'utf8'),
    });
    expect((response.json().echo as { nota: string }).nota).toBe('señal náutica ñandú');
  });

  it('pasa el método, la ruta sin query y el query a la API', async () => {
    const running = await start();
    await send(running.port, { path: '/api/sessions?limit=5&status=open', headers: ownHeaders(running.port) });
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/api/sessions', query: { limit: '5', status: 'open' } });
  });
});

describe('cabeceras de /api', () => {
  it('trae cache-control: no-store, nosniff y ninguna cabecera access-control-*', async () => {
    const running = await start();
    for (const response of [
      await send(running.port, { path: '/api/x', headers: ownHeaders(running.port, { origin: 'https://evil.example' }) }),
      await send(running.port, { method: 'OPTIONS', path: '/api/x', headers: ownHeaders(running.port, { origin: 'https://evil.example' }) }),
      await send(running.port, { path: '/api/x', headers: { host: 'evil.example' } }),
    ]) {
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['content-type']).toContain('application/json');
      expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
    }
  });

  it('los errores de la API pasan por el mismo formato JSON', async () => {
    const running = await start(() => ({ status: 404, body: { error: { code: 'NOT_FOUND', message: 'No existe esa ruta.' } } }));
    const response = await send(running.port, { path: '/api/nada', headers: ownHeaders(running.port) });
    expect(response.status).toBe(404);
    expect(response.json().error?.code).toBe('NOT_FOUND');
  });
});

describe('204 sin cuerpo (discard)', () => {
  const discardHeaders = (port: number): Record<string, string> => ownHeaders(port, { 'content-type': 'application/json' });

  it('un 204 sale sin cuerpo, sin content-type ni content-length, con no-store y las cabeceras de seguridad', async () => {
    const running = await start(() => ({ status: 204, body: undefined }));
    const response = await send(running.port, {
      method: 'POST',
      path: '/api/sessions/00000000-0000-4000-8000-000000000001/discard',
      headers: discardHeaders(running.port),
      body: '{}',
    });
    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(response.headers['content-type']).toBeUndefined();
    expect(response.headers['content-length']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
  });

  it('el servidor sigue atendiendo después de un 204 (la conexión no queda colgada)', async () => {
    let calls = 0;
    const running = await start(() => (++calls === 1 ? { status: 204, body: undefined } : { status: 200, body: { ok: true } }));
    const first = await send(running.port, { method: 'POST', path: '/api/x/discard', headers: discardHeaders(running.port), body: '{}' });
    const second = await send(running.port, { path: '/api/x', headers: ownHeaders(running.port) });
    expect(first.status).toBe(204);
    expect(second.status).toBe(200);
    expect(second.json()).toEqual({ ok: true });
  });

  it('un 200 con cuerpo sigue llevando content-type JSON (el 204 no lo cambia)', async () => {
    const running = await start(() => ({ status: 200, body: { a: 1 } }));
    const response = await send(running.port, { path: '/api/x', headers: ownHeaders(running.port) });
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.text).toBe('{"a":1}');
  });

  it('con la API de verdad: crear, descartar por socket (204 vacío), leer la descartada y crear otra', async () => {
    const store = openPracticeStore(':memory:');
    try {
      let ids = 0;
      const running = await start((request) =>
        handle(request, {
          data: practiceData(),
          config: practiceConfig(),
          store,
          random: seededRandom(3),
          newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
          now: () => 1_800_000_000_000 + ids,
          logger: silent,
        }),
      );
      const json = { 'content-type': 'application/json' };
      const created = await send(running.port, { method: 'POST', path: '/api/sessions', headers: ownHeaders(running.port, json), body: '{}' });
      expect(created.status).toBe(201);
      const id = (created.json() as { id?: string }).id ?? '';
      const discarded = await send(running.port, { method: 'POST', path: `/api/sessions/${id}/discard`, headers: ownHeaders(running.port, json), body: '{}' });
      expect(discarded.status).toBe(204);
      expect(discarded.text).toBe('');
      expect(discarded.headers['content-type']).toBeUndefined();
      expect(discarded.headers['cache-control']).toBe('no-store');
      const again = await send(running.port, { method: 'POST', path: `/api/sessions/${id}/discard`, headers: ownHeaders(running.port, json), body: '{}' });
      expect(again.status).toBe(204);
      const got = await send(running.port, { path: `/api/sessions/${id}`, headers: ownHeaders(running.port) });
      expect(got.json()).toMatchObject({ status: 'discarded', reveal: null, seq: 1 });
      const advanced = await send(running.port, {
        method: 'POST',
        path: `/api/sessions/${id}/advance`,
        headers: ownHeaders(running.port, json),
        body: JSON.stringify({ fromStep: 0, count: 1, timeframe: '15m' }),
      });
      expect(advanced.status).toBe(409);
      expect(advanced.json().error?.code).toBe('SESSION_DISCARDED');
      const next = await send(running.port, { method: 'POST', path: '/api/sessions', headers: ownHeaders(running.port, json), body: '{}' });
      expect(next.status).toBe(201);
      expect(next.json()).toMatchObject({ seq: 2 });
    } finally {
      await server?.close();
      server = null;
      store.close();
    }
  });
});

describe('estáticos y errores del servidor', () => {
  it('sirve index.html fuera de /api, sin cabeceras CORS y con nosniff', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/', headers: ownHeaders(running.port) });
    expect(response.status).toBe(200);
    expect(response.text).toBe('<html>INDEX</html>');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control-'))).toEqual([]);
    expect(seen).toHaveLength(0);
  });

  describe('cabeceras contra el clickjacking', () => {
    const expectFrameHeaders = (response: Reply): void => {
      expect(response.headers['x-frame-options']).toBe('DENY');
      expect(response.headers['content-security-policy']).toBe("frame-ancestors 'none'");
    };

    it('van en los estáticos (index y 404)', async () => {
      const running = await start();
      expectFrameHeaders(await send(running.port, { path: '/', headers: ownHeaders(running.port) }));
      const missing = await send(running.port, { path: '/%2e%2e/package.json', headers: ownHeaders(running.port) });
      expect(missing.status).toBe(404);
      expectFrameHeaders(missing);
    });

    it('van en la API, también en un 204', async () => {
      const running = await start((request) => (request.method === 'POST' ? { status: 204, body: undefined } : { status: 200, body: { ok: true } }));
      expectFrameHeaders(await send(running.port, { path: '/api/x', headers: ownHeaders(running.port) }));
      const noContent = await send(running.port, {
        method: 'POST',
        path: '/api/x/discard',
        headers: ownHeaders(running.port, { 'content-type': 'application/json' }),
        body: '{}',
      });
      expect(noContent.status).toBe(204);
      expectFrameHeaders(noContent);
    });

    it('van en los errores del borde (421, 403, 415, 413, 400) y en el 500', async () => {
      const running = await start();
      const json = { 'content-type': 'application/json' };
      const replies = [
        await send(running.port, { path: '/api/x', headers: { host: 'evil.example' } }),
        await send(running.port, { method: 'POST', path: '/api/x', headers: ownHeaders(running.port, { ...json, origin: 'http://evil.example' }), body: '{}' }),
        await send(running.port, { method: 'POST', path: '/api/x', headers: ownHeaders(running.port, { 'content-type': 'text/plain' }), body: 'x' }),
        await send(running.port, { method: 'POST', path: '/api/x', headers: ownHeaders(running.port, json), body: JSON.stringify({ a: 'x'.repeat(20_000) }) }),
        await send(running.port, { method: 'POST', path: '/api/x', headers: ownHeaders(running.port, json), body: '{roto' }),
      ];
      expect(replies.map((r) => r.status)).toEqual([421, 403, 415, 413, 400]);
      for (const reply of replies) expectFrameHeaders(reply);
      await running.close();
      server = null;
      const broken = await startPracticeServer({
        port: 0,
        staticDir: dir,
        logger: silent,
        handle: () => {
          throw new Error('boom');
        },
      });
      server = broken;
      const failed = await send(broken.port, { path: '/api/x', headers: ownHeaders(broken.port) });
      expect(failed.status).toBe(500);
      expectFrameHeaders(failed);
    });
  });

  it('no deja salir de la carpeta de estáticos por HTTP', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/%2e%2e/package.json', headers: ownHeaders(running.port) });
    expect(response.status).toBe(404);
  });

  it('/apix no es de la API: cae en los estáticos', async () => {
    const running = await start();
    const response = await send(running.port, { path: '/apix', headers: ownHeaders(running.port) });
    expect(seen).toHaveLength(0);
    expect(response.status).toBe(200);
  });

  it('si la API lanza, responde 500 INTERNAL_ERROR sin detalle y el servidor sigue vivo', async () => {
    const error = vi.fn();
    server = await startPracticeServer({
      port: 0,
      staticDir: dir,
      logger: { error, info: vi.fn(), warn: vi.fn(), debug: vi.fn() } as unknown as Logger,
      handle: () => {
        throw new Error('detalle interno /etc/secreto');
      },
    });
    const response = await send(server.port, { path: '/api/x', headers: ownHeaders(server.port) });
    expect(response.status).toBe(500);
    expect(response.json().error?.code).toBe('INTERNAL_ERROR');
    expect(response.text).not.toContain('secreto');
    expect(error).toHaveBeenCalled();
    const after = await send(server.port, { path: '/', headers: ownHeaders(server.port) });
    expect(after.status).toBe(200);
  });
});
