// Prueba parseDevArgs (TB-38): sin flags, cada flag, los dos juntos, un flag desconocido y un argumento suelto.
import { describe, expect, it } from 'vitest';
import { DevArgsError, parseDevArgs } from './dev-args.js';

describe('parseDevArgs', () => {
  it('sin flags deja los dos en falso', () => {
    expect(parseDevArgs([])).toEqual({ newRun: false, takeOver: false });
  });

  it('--new-run activa solo newRun', () => {
    expect(parseDevArgs(['--new-run'])).toEqual({ newRun: true, takeOver: false });
  });

  it('--take-over activa solo takeOver', () => {
    expect(parseDevArgs(['--take-over'])).toEqual({ newRun: false, takeOver: true });
  });

  it('acepta los dos juntos en cualquier orden', () => {
    expect(parseDevArgs(['--new-run', '--take-over'])).toEqual({ newRun: true, takeOver: true });
    expect(parseDevArgs(['--take-over', '--new-run'])).toEqual({ newRun: true, takeOver: true });
  });

  it('un flag desconocido tira DevArgsError con la lista de los válidos', () => {
    const error = (() => {
      try {
        parseDevArgs(['--force']);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(DevArgsError);
    expect((error as Error).message).toContain('--force');
    expect((error as Error).message).toContain('Flags válidos: --new-run, --take-over');
  });

  it('un valor pegado a un flag booleano o un flag válido con uno desconocido se rechaza', () => {
    expect(() => parseDevArgs(['--new-run=si'])).toThrow(DevArgsError);
    expect(() => parseDevArgs(['--new-run', '--nope'])).toThrow(DevArgsError);
  });

  it('un argumento suelto se rechaza', () => {
    expect(() => parseDevArgs(['paper'])).toThrow(DevArgsError);
    expect(() => parseDevArgs(['--new-run', 'extra'])).toThrow(DevArgsError);
  });

  it('el flag con una sola raya o en mayúsculas no cuenta como válido', () => {
    expect(() => parseDevArgs(['-new-run'])).toThrow(DevArgsError);
    expect(() => parseDevArgs(['--NEW-RUN'])).toThrow(DevArgsError);
  });
});
