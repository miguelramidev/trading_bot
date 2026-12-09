// Servidor websocket real en 127.0.0.1 (puerto 0, solo loopback) para probar src/exchange/kline-stream.ts sin internet.
// Puede mandar mensajes a los clientes conectados, cortar sus conexiones y aceptar sin mandar nada.
import { WebSocketServer, type WebSocket } from 'ws';

/** Servidor falso: `url` es la base a poner en `wsBaseUrl`. */
export interface FakeWsServer {
  url: string;
  /** Cantidad de conexiones aceptadas desde el inicio. */
  connections(): number;
  /** URLs pedidas por los clientes (con su query), en orden de conexión. */
  requestedUrls(): string[];
  /** Textos que los clientes mandaron al servidor (el bot no debería mandar ninguno). */
  received(): string[];
  /** Manda un texto a todos los clientes conectados. */
  broadcast(text: string): void;
  /** Cierra todas las conexiones de los clientes (el servidor sigue aceptando nuevas). */
  dropClients(code?: number): void;
  close(): Promise<void>;
}

/**
 * Levanta el servidor y espera a que esté escuchando. Con `greeting`, manda ese texto a cada cliente apenas conecta
 * (así el cliente ve "datos fluyendo" sin que el test mande nada).
 */
export async function startFakeWsServer(opts: { greeting?: string } = {}): Promise<FakeWsServer> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const clients = new Set<WebSocket>();
  const urls: string[] = [];
  const inbox: string[] = [];
  let total = 0;
  server.on('connection', (client, request) => {
    total += 1;
    client.on('message', (data) => inbox.push(Buffer.isBuffer(data) ? data.toString() : '[mensaje no textual]'));
    urls.push(request.url ?? '');
    clients.add(client);
    if (opts.greeting !== undefined) client.send(opts.greeting);
    client.on('close', () => clients.delete(client));
    client.on('error', () => clients.delete(client));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('El servidor falso no tiene puerto');
  return {
    url: `ws://127.0.0.1:${address.port}/market/stream`,
    connections: () => total,
    requestedUrls: () => [...urls],
    received: () => [...inbox],
    broadcast(text) {
      for (const client of clients) client.send(text);
    },
    dropClients(code = 1001) {
      for (const client of clients) client.close(code, 'test');
    },
    close() {
      for (const client of clients) client.terminate();
      return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}
