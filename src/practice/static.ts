// Archivos estáticos del build del cliente del panel de práctica (TB-46). Todo queda encerrado en `staticDir`: la ruta se decodifica,
// no puede traer `..`, barras invertidas ni bytes nulos, y el archivo real (después de seguir enlaces) tiene que caer adentro.
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';

/** Respuesta de un archivo estático (o un 404 / 405). */
export interface StaticResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer | string;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const NO_BUILD_PAGE =
  '<!doctype html><html lang="es"><meta charset="utf-8"><title>Panel de práctica</title>' +
  '<body><h1>Falta el build del cliente</h1><p>La API anda, pero no hay cliente que servir. Armalo y volvé a abrir esta página.</p></body></html>';

function notFound(): StaticResponse {
  return { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: 'No encontrado' };
}

/** Ruta pedida → segmentos seguros, o `null` si no se puede leer con seguridad (mal codificada, `..`, `\`, byte nulo). */
function safeSegments(path: string): string[] | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const segments = decoded.split('/').filter((segment) => segment !== '' && segment !== '.');
  return segments.includes('..') ? null : segments;
}

/** `true` si `target` es `root` o está adentro. */
function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** El archivo real de `candidate` si existe, es un archivo y (siguiendo enlaces) queda dentro de `root`; si no, `null`. */
async function fileInside(root: string, candidate: string): Promise<string | null> {
  try {
    const real = await realpath(candidate);
    if (!isInside(root, real) || !(await stat(real)).isFile()) return null;
    return real;
  } catch {
    return null;
  }
}

async function send(file: string, method: string): Promise<StaticResponse> {
  const body = await readFile(file);
  const type = CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
  return { status: 200, headers: { 'content-type': type }, body: method === 'HEAD' ? '' : body };
}

/**
 * Sirve `path` desde `staticDir`. Solo `GET` y `HEAD` (405 el resto). Una ruta sin extensión que no existe devuelve `index.html`
 * (aplicación de una página). Si la carpeta no existe, responde 404 (la raíz con una página que avisa que falta el build).
 */
export async function serveStatic(staticDir: string, method: string, path: string): Promise<StaticResponse> {
  if (method !== 'GET' && method !== 'HEAD') return { status: 405, headers: { allow: 'GET, HEAD' }, body: 'Método no permitido' };
  let root: string;
  try {
    root = await realpath(resolve(staticDir));
  } catch {
    const page = path === '/' ? { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' }, body: NO_BUILD_PAGE } : notFound();
    return method === 'HEAD' ? { ...page, body: '' } : page;
  }
  const segments = safeSegments(path);
  if (segments === null) return notFound();
  const wanted = resolve(root, ...segments);
  if (!isInside(root, wanted)) return notFound();
  const found = (await fileInside(root, wanted)) ?? (await fileInside(root, resolve(wanted, 'index.html')));
  if (found !== null) return send(found, method);
  const last = segments.at(-1);
  if (last === undefined || extname(last) === '') {
    const index = await fileInside(root, resolve(root, 'index.html'));
    if (index !== null) return send(index, method);
  }
  return notFound();
}
