// Servidor HTTP local del panel de práctica (TB-46): `node:http` escuchando solo en 127.0.0.1. Lee el pedido, aplica las
// comprobaciones del borde (`Host`, `Origin`, `Content-Type`, tamaño del cuerpo), manda `/api` a `handle` y el resto a los estáticos.
// No manda cabeceras CORS: el cliente se sirve desde el mismo origen (o con el proxy de su servidor de desarrollo).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Logger } from 'pino';
import { checkBorder, errorResponse, type ApiRequest, type ApiResponse } from './http.js';
import { serveStatic } from './static.js';

/** Tope del cuerpo de un pedido, en bytes. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Lo que necesita el servidor: el puerto (0 = uno libre), la API ya armada, la carpeta del cliente y el logger. */
export interface PracticeServerOptions {
  port: number;
  handle: (request: ApiRequest) => ApiResponse;
  staticDir: string;
  logger: Logger;
}

/** Servidor en marcha: `port` es el puerto real; `close` espera a que terminen los pedidos en curso. */
export interface PracticeServer {
  port: number;
  close(): Promise<void>;
}

// Contra el clickjacking: la CSP lleva solo `frame-ancestors` para no restringir nada más de la página.
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
};

/** Lee el cuerpo hasta `MAX_BODY_BYTES`; devuelve `null` si lo pasa. */
function readBody(req: IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      resolve(null);
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        chunks.length = 0;
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Cuerpo JSON: vacío es `undefined`; si no es JSON válido devuelve `'invalid'`. */
function parseJson(raw: Buffer): unknown {
  if (raw.length === 0) return undefined;
  try {
    return JSON.parse(raw.toString('utf8')) as unknown;
  } catch {
    return 'invalid';
  }
}

function sendJson(res: ServerResponse, response: ApiResponse): void {
  if (response.status === 204) {
    res.writeHead(204, { ...SECURITY_HEADERS, 'cache-control': 'no-store' });
    res.end();
    return;
  }
  const payload = JSON.stringify(response.body);
  res.writeHead(response.status, {
    ...SECURITY_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function dispatch(req: IncomingMessage, res: ServerResponse, options: PracticeServerOptions, port: number): Promise<number> {
  const method = req.method ?? 'GET';
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    sendJson(res, errorResponse(400, 'INVALID_REQUEST', 'Ruta inválida.'));
    return 400;
  }
  const request: ApiRequest = {
    method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams),
    headers: req.headers as Record<string, string | undefined>,
    body: undefined,
  };
  const blocked = checkBorder(request, port);
  if (blocked !== null) {
    sendJson(res, blocked);
    return blocked.status;
  }
  const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
  if (!isApi) {
    const file = await serveStatic(options.staticDir, method, url.pathname);
    res.writeHead(file.status, { ...SECURITY_HEADERS, ...file.headers });
    res.end(file.body);
    return file.status;
  }
  if (method === 'POST') {
    const raw = await readBody(req);
    if (raw === null) {
      sendJson(res, errorResponse(413, 'BODY_TOO_LARGE', 'El cuerpo es demasiado grande.'));
      return 413;
    }
    const body = parseJson(raw);
    if (body === 'invalid') {
      sendJson(res, errorResponse(400, 'INVALID_REQUEST', 'El cuerpo no es JSON válido.'));
      return 400;
    }
    request.body = body;
  }
  const response = options.handle(request);
  sendJson(res, response);
  return response.status;
}

/** Arranca el servidor en `127.0.0.1:<port>` (nunca otra interfaz). Falla si el puerto está ocupado. */
export function startPracticeServer(options: PracticeServerOptions): Promise<PracticeServer> {
  const server = createServer((req, res) => {
    const started = Date.now();
    const port = (server.address() as AddressInfo).port;
    dispatch(req, res, options, port)
      .then((status) => {
        options.logger.info(
          { method: req.method, path: (req.url ?? '').split('?')[0], status, ms: Date.now() - started },
          'practice_request',
        );
      })
      .catch((error: unknown) => {
        options.logger.error({ err: error, method: req.method }, 'practice_server_error');
        if (!res.headersSent) sendJson(res, errorResponse(500, 'INTERNAL_ERROR', 'Error interno del servidor.'));
        else res.destroy();
      });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve({
        port: (server.address() as AddressInfo).port,
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((error) => (error === undefined ? done() : fail(error)));
            server.closeAllConnections();
          }),
      });
    });
  });
}
