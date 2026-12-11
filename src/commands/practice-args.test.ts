// Prueba los argumentos de `pnpm practice` (parsePracticeArgs, PracticeArgsError, PRACTICE_USAGE): --port entre 1024 y 65535, --help,
// opciones desconocidas, argumentos posicionales y el mensaje de uso en los errores.
import { describe, expect, it } from 'vitest';
import { PRACTICE_USAGE, PracticeArgsError, parsePracticeArgs } from './practice-args.js';

function errorOf(argv: string[]): PracticeArgsError {
  try {
    parsePracticeArgs(argv);
  } catch (error) {
    expect(error).toBeInstanceOf(PracticeArgsError);
    return error as PracticeArgsError;
  }
  throw new Error('no lanzó');
}

describe('parsePracticeArgs', () => {
  it('sin argumentos deja el puerto en null y la ayuda apagada', () => {
    expect(parsePracticeArgs([])).toEqual({ port: null, help: false });
  });

  it('lee --port con un puerto válido', () => {
    expect(parsePracticeArgs(['--port', '5000'])).toEqual({ port: 5000, help: false });
    expect(parsePracticeArgs(['--port=8080'])).toEqual({ port: 8080, help: false });
  });

  it('acepta los extremos 1024 y 65535', () => {
    expect(parsePracticeArgs(['--port', '1024']).port).toBe(1024);
    expect(parsePracticeArgs(['--port', '65535']).port).toBe(65535);
  });

  it.each(['1023', '65536', '0', '999999999999'])('rechaza el puerto fuera de rango %s', (value) => {
    expect(errorOf(['--port', value]).message).toContain(`recibí "${value}"`);
  });

  it.each(['abc', '', '1.5', '5000.0', '1e4', '0x1F90', ' 5000', '5000 ', '+5000'])('rechaza el puerto no entero "%s"', (value) => {
    expect(errorOf(['--port', value]).message).toContain('--port debe ser un entero entre 1024 y 65535');
  });

  it('rechaza --port=abc', () => {
    expect(errorOf(['--port=abc']).message).toContain('recibí "abc"');
  });

  it('rechaza un puerto negativo, con --port -1 y con --port=-1', () => {
    expect(errorOf(['--port', '-1']).message).toContain('Uso: pnpm practice');
    expect(errorOf(['--port=-1']).message).toContain('recibí "-1"');
  });

  it('rechaza --port sin valor', () => {
    expect(errorOf(['--port']).message).toContain('Uso: pnpm practice');
  });

  it('rechaza una opción desconocida', () => {
    const error = errorOf(['--verbose']);
    expect(error.message).toContain('--verbose');
    expect(error.message).toContain(PRACTICE_USAGE);
  });

  it('rechaza un argumento posicional', () => {
    expect(errorOf(['5000']).message).toContain(PRACTICE_USAGE);
    expect(errorOf(['--port', '5000', 'extra']).message).toContain(PRACTICE_USAGE);
  });

  it('--help prende la ayuda', () => {
    expect(parsePracticeArgs(['--help'])).toEqual({ port: null, help: true });
    expect(parsePracticeArgs(['--help', '--port', '2000'])).toEqual({ port: 2000, help: true });
  });

  it('los errores de puerto llevan el uso completo y el nombre del error', () => {
    const error = errorOf(['--port', '80']);
    expect(error.name).toBe('PracticeArgsError');
    expect(error.message.endsWith(PRACTICE_USAGE)).toBe(true);
  });

  it('el texto de uso nombra el comando, el rango del puerto y --help', () => {
    expect(PRACTICE_USAGE).toContain('Uso: pnpm practice [--port <1024-65535>]');
    expect(PRACTICE_USAGE).toContain('--help');
  });
});
