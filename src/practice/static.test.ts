// Prueba los archivos estáticos del panel de práctica (`serveStatic`): que la ruta no salga de su carpeta (`..`, codificados, barra
// invertida, byte nulo, enlaces simbólicos), la vuelta a `index.html` para rutas sin extensión, los tipos de contenido, HEAD, métodos
// no permitidos y la carpeta ausente. Usa carpetas temporales.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serveStatic } from './static.js';

let base: string;
let dist: string;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'practice-static-'));
  dist = join(base, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), '<html>INDEX</html>');
  writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
  writeFileSync(join(dist, 'assets', 'app.css'), 'a{}');
  writeFileSync(join(dist, 'data.bin'), 'bin');
  // un archivo de afuera que no debe poder leerse
  writeFileSync(join(base, 'package.json'), '{"secret":true}');
  writeFileSync(join(base, 'outside.txt'), 'SECRET');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function text(body: Buffer | string): string {
  return body.toString();
}

describe('serveStatic: archivos', () => {
  it('sirve un archivo con su tipo de contenido', async () => {
    const js = await serveStatic(dist, 'GET', '/assets/app.js');
    expect(js.status).toBe(200);
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(text(js.body)).toBe('console.log(1)');
    const css = await serveStatic(dist, 'GET', '/assets/app.css');
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
  });

  it('sirve index.html en la raíz', async () => {
    const response = await serveStatic(dist, 'GET', '/');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(text(response.body)).toBe('<html>INDEX</html>');
  });

  it('una extensión desconocida sirve octet-stream si el archivo existe', async () => {
    const response = await serveStatic(dist, 'GET', '/data.bin');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('application/octet-stream');
  });

  it('una ruta sin extensión que no existe devuelve index.html', async () => {
    for (const path of ['/sesion/abc', '/practica', '/a/b/c']) {
      const response = await serveStatic(dist, 'GET', path);
      expect(response.status, path).toBe(200);
      expect(text(response.body), path).toBe('<html>INDEX</html>');
    }
  });

  it('una extensión inexistente da 404 y no cae a index.html', async () => {
    for (const path of ['/nada.js', '/assets/falta.css', '/foto.png']) {
      const response = await serveStatic(dist, 'GET', path);
      expect(response.status, path).toBe(404);
      expect(text(response.body)).not.toContain('INDEX');
    }
  });

  it('HEAD da el mismo estado y cabeceras que GET pero sin cuerpo', async () => {
    const get = await serveStatic(dist, 'GET', '/assets/app.js');
    const head = await serveStatic(dist, 'HEAD', '/assets/app.js');
    expect(head.status).toBe(200);
    expect(head.headers).toEqual(get.headers);
    expect(text(head.body)).toBe('');
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('%s da 405 con Allow', async (method) => {
    const response = await serveStatic(dist, method, '/index.html');
    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe('GET, HEAD');
  });
});

describe('serveStatic: encerrado en su carpeta', () => {
  it.each([
    '/../package.json',
    '/%2e%2e/package.json',
    '/%2E%2E/package.json',
    '/..%5cpackage.json',
    '/..%2fpackage.json',
    '/assets/../../package.json',
    '/assets/%2e%2e/%2e%2e/package.json',
    '/..%00/package.json',
    '/index.html%00.png',
    '/%00',
    '/%',
    '/%E0%A4%A',
    '/assets\\..\\..\\package.json',
    '//..//package.json',
  ])('no sirve nada de afuera con la ruta %s', async (path) => {
    const response = await serveStatic(dist, 'GET', path);
    expect(response.status, path).toBe(404);
    expect(text(response.body)).not.toContain('secret');
    expect(text(response.body)).not.toContain('SECRET');
  });

  it('una ruta absoluta no se escapa de la carpeta', async () => {
    const response = await serveStatic(dist, 'GET', `/${join(base, 'package.json')}`);
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('secret');
  });

  it('no sigue un enlace simbólico a un archivo de afuera', async () => {
    symlinkSync(join(base, 'outside.txt'), join(dist, 'link.txt'));
    const response = await serveStatic(dist, 'GET', '/link.txt');
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('SECRET');
  });

  it('no sigue un enlace simbólico a una carpeta de afuera', async () => {
    symlinkSync(base, join(dist, 'escape'));
    const response = await serveStatic(dist, 'GET', '/escape/package.json');
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('secret');
  });

  it('un enlace simbólico hacia adentro de la carpeta sí se sirve', async () => {
    symlinkSync(join(dist, 'assets', 'app.js'), join(dist, 'alias.js'));
    const response = await serveStatic(dist, 'GET', '/alias.js');
    expect(response.status).toBe(200);
    expect(text(response.body)).toBe('console.log(1)');
  });

  it('un index.html que es un enlace hacia afuera no se sirve en la raíz', async () => {
    rmSync(join(dist, 'index.html'));
    writeFileSync(join(base, 'evil.html'), 'EVIL');
    symlinkSync(join(base, 'evil.html'), join(dist, 'index.html'));
    const response = await serveStatic(dist, 'GET', '/');
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('EVIL');
  });

  it('una carpeta hermana con el mismo prefijo no cuenta como adentro', async () => {
    const sibling = `${dist}-extra`;
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'x.js'), 'LEAK');
    const response = await serveStatic(dist, 'GET', '/../dist-extra/x.js');
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('LEAK');
  });
});

describe('serveStatic: sin build', () => {
  it('la raíz responde 404 con una página de aviso en español', async () => {
    const response = await serveStatic(join(base, 'no-existe'), 'GET', '/');
    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(text(response.body)).toContain('Falta el build del cliente');
  });

  it('otras rutas dan 404 sin la página de aviso', async () => {
    const response = await serveStatic(join(base, 'no-existe'), 'GET', '/algo');
    expect(response.status).toBe(404);
    expect(text(response.body)).not.toContain('Falta el build');
  });

  it('HEAD en la raíz sin build da 404 sin cuerpo', async () => {
    const response = await serveStatic(join(base, 'no-existe'), 'HEAD', '/');
    expect(response.status).toBe(404);
    expect(text(response.body)).toBe('');
  });

  it('una carpeta sin index.html da 404 en una ruta sin extensión', async () => {
    const empty = join(base, 'vacia');
    mkdirSync(empty);
    const response = await serveStatic(empty, 'GET', '/sesion');
    expect(response.status).toBe(404);
  });
});
