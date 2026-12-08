// Prueba parseEnv: defaults, variables opcionales y mensajes de error por variable.
import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.js';

const DB = 'postgres://trading:trading@localhost:5432/trading_bot';

describe('parseEnv', () => {
  it('acepta solo DATABASE_URL y aplica los valores por defecto', () => {
    expect(parseEnv({ DATABASE_URL: DB })).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DATABASE_URL: DB,
    });
  });

  it('conserva DATABASE_URL_TEST cuando viene', () => {
    const testUrl = 'postgres://trading:trading@localhost:5433/trading_bot_test';
    const env = parseEnv({ DATABASE_URL: DB, DATABASE_URL_TEST: testUrl });
    expect(env.DATABASE_URL_TEST).toBe(testUrl);
  });

  it('respeta NODE_ENV y LOG_LEVEL válidos', () => {
    const env = parseEnv({ DATABASE_URL: DB, NODE_ENV: 'production', LOG_LEVEL: 'silent' });
    expect(env.NODE_ENV).toBe('production');
    expect(env.LOG_LEVEL).toBe('silent');
  });

  it('rechaza si falta DATABASE_URL y la nombra', () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rechaza DATABASE_URL vacía', () => {
    expect(() => parseEnv({ DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
  });

  it('rechaza DATABASE_URL que no es una URL', () => {
    expect(() => parseEnv({ DATABASE_URL: 'no soy una url' })).toThrow(/DATABASE_URL/);
  });

  it('rechaza DATABASE_URL_TEST que no es una URL', () => {
    expect(() => parseEnv({ DATABASE_URL: DB, DATABASE_URL_TEST: 'xx' })).toThrow(
      /DATABASE_URL_TEST/,
    );
  });

  it('rechaza LOG_LEVEL fuera del enum', () => {
    expect(() => parseEnv({ DATABASE_URL: DB, LOG_LEVEL: 'verbose' })).toThrow(/LOG_LEVEL/);
  });

  it('rechaza NODE_ENV inválido', () => {
    expect(() => parseEnv({ DATABASE_URL: DB, NODE_ENV: 'staging' })).toThrow(/NODE_ENV/);
  });

  it('nombra cada variable cuando hay varios errores a la vez', () => {
    let message = '';
    try {
      parseEnv({ NODE_ENV: 'staging', LOG_LEVEL: 'verbose', DATABASE_URL: 'nope' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/NODE_ENV/);
    expect(message).toMatch(/LOG_LEVEL/);
    expect(message).toMatch(/DATABASE_URL/);
  });

  it.each(['postgres://u:p@127.0.0.1:5432/db', 'postgresql://u:p@127.0.0.1:5432/db'])(
    'acepta el protocolo de Postgres %s en las dos variables',
    (url) => {
      const env = parseEnv({ DATABASE_URL: url, DATABASE_URL_TEST: url });
      expect(env.DATABASE_URL).toBe(url);
      expect(env.DATABASE_URL_TEST).toBe(url);
    },
  );

  it.each(['http://localhost:5432/db', 'mysql://u:p@localhost:3306/db', 'localhost:5432/db'])(
    'rechaza %s como DATABASE_URL y como DATABASE_URL_TEST',
    (url) => {
      expect(() => parseEnv({ DATABASE_URL: url })).toThrow(/DATABASE_URL/);
      expect(() => parseEnv({ DATABASE_URL: DB, DATABASE_URL_TEST: url })).toThrow(
        /DATABASE_URL_TEST/,
      );
    },
  );

  it('trata DATABASE_URL_TEST vacía como no definida', () => {
    const env = parseEnv({ DATABASE_URL: DB, DATABASE_URL_TEST: '' });
    expect(env.DATABASE_URL_TEST).toBeUndefined();
  });

  it('trata LOG_LEVEL vacío como ausente y usa info', () => {
    expect(parseEnv({ DATABASE_URL: DB, LOG_LEVEL: '' }).LOG_LEVEL).toBe('info');
  });

  it('trata NODE_ENV vacío como ausente y usa development', () => {
    expect(parseEnv({ DATABASE_URL: DB, NODE_ENV: '' }).NODE_ENV).toBe('development');
  });

  it('falla por DATABASE_URL vacía como variable requerida', () => {
    expect(() => parseEnv({ DATABASE_URL: '', LOG_LEVEL: '' })).toThrow(/DATABASE_URL/);
  });

  it('no incluye el valor de la contraseña en el mensaje de error', () => {
    let message = '';
    try {
      parseEnv({ DATABASE_URL: 'secreto-sin-formato', LOG_LEVEL: 'verbose' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain('secreto-sin-formato');
  });
});
