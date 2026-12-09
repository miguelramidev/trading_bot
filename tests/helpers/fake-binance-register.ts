// Se carga con `node --import tsx --import <este archivo> src/index.ts`. Hace dos cosas:
// 1. Falla cerrado: cualquier conexión que no sea a loopback lanza un error (los tests nunca salen a la red).
// 2. Registra el hook que cambia './exchange/index.js' por el adaptador falso de fake-binance-module.ts.
import { registerHooks } from 'node:module';
import net from 'node:net';

const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];
const originalConnect = Reflect.get(net.Socket.prototype, 'connect') as (this: net.Socket, ...args: unknown[]) => net.Socket;

net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]): net.Socket {
  const first = args[0];
  const options = typeof first === 'object' && first !== null ? (first as { host?: string; path?: string }) : null;
  if (options?.path === undefined) {
    const host = options === null ? args[1] : options.host;
    const name = typeof host === 'string' ? host : 'localhost';
    if (!LOOPBACK.includes(name)) throw new Error(`RED BLOQUEADA en el test: ${name}`);
  }
  return originalConnect.apply(this, args);
};

const fakeUrl = new URL('./fake-binance-module.ts', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './exchange/index.js' && context.parentURL?.endsWith('/src/index.ts')) {
      return { url: fakeUrl, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
