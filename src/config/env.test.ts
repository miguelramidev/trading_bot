// Prueba parseEnv: defaults, variables opcionales y mensajes de error por variable.
import { describe, expect, it } from 'vitest';
import { parseEnv, validateDatabaseUrl } from './env.js';

const DB = 'postgres://trading:trading@localhost:5432/trading_bot';

describe('parseEnv', () => {
  it('acepta solo DATABASE_URL y aplica los valores por defecto', () => {
    expect(parseEnv({ DATABASE_URL: DB })).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DATABASE_URL: DB,
      MODE: 'paper',
    });
  });

  it('MODE=paper se acepta', () => {
    expect(parseEnv({ DATABASE_URL: DB, MODE: 'paper' }).MODE).toBe('paper');
  });

  it('MODE=live falla con el mensaje exacto y nombra la variable', () => {
    expect(() => parseEnv({ DATABASE_URL: DB, MODE: 'live' })).toThrow(/MODE: El modo real todavía no existe; el bot solo corre en papel/);
  });

  it.each(['real', 'PAPER', 'Live', 'papel'])('MODE=%s se rechaza por no ser un modo válido', (mode) => {
    expect(() => parseEnv({ DATABASE_URL: DB, MODE: mode })).toThrow(/MODE/);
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
    'acepta el protocolo de Postgres %s',
    (url) => {
      expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
    },
  );

  it.each(['http://localhost:5432/db', 'mysql://u:p@localhost:3306/db', 'localhost:5432/db'])(
    'rechaza %s como DATABASE_URL',
    (url) => {
      expect(() => parseEnv({ DATABASE_URL: url })).toThrow(/DATABASE_URL/);
    },
  );

  it('ya no conoce DATABASE_URL_TEST: la ignora', () => {
    const env = parseEnv({ DATABASE_URL: DB, DATABASE_URL_TEST: 'xx' });
    expect(env).not.toHaveProperty('DATABASE_URL_TEST');
  });

  describe('sslmode de DATABASE_URL en hosts remotos', () => {
    const REMOTE = 'postgres://u:p@ep-cool-123-pooler.us-east-2.aws.neon.tech/db';

    it('rechaza un host remoto sin sslmode y nombra DATABASE_URL', () => {
      expect(() => parseEnv({ DATABASE_URL: REMOTE })).toThrow(
        /DATABASE_URL: un host que no es local necesita sslmode=verify-full/,
      );
    });

    it('acepta un host remoto con sslmode=verify-full', () => {
      const url = `${REMOTE}?sslmode=verify-full`;
      expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
    });

    it.each(['require', 'prefer', 'disable', 'verify-ca', 'allow'])(
      'rechaza un host remoto con sslmode=%s',
      (mode) => {
        expect(() => parseEnv({ DATABASE_URL: `${REMOTE}?sslmode=${mode}` })).toThrow(
          /DATABASE_URL.*verify-full/,
        );
      },
    );

    it('rechaza sslmode vacío en un host remoto', () => {
      expect(() => parseEnv({ DATABASE_URL: `${REMOTE}?sslmode=` })).toThrow(/DATABASE_URL/);
    });

    it('acepta verify-full junto a otros parámetros', () => {
      const url = `${REMOTE}?channel_binding=require&sslmode=verify-full`;
      expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
    });

    it.each(['localhost', '127.0.0.1', '[::1]'])('acepta %s sin sslmode', (host) => {
      const url = `postgres://u:p@${host}:5432/db`;
      expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
    });

    it('no confunde un host remoto que empieza con localhost', () => {
      expect(() => parseEnv({ DATABASE_URL: 'postgres://u:p@localhost.evil.com/db' })).toThrow(
        /DATABASE_URL/,
      );
    });

    it.each([
      'postgres://u:p@ep-x-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=verify-full&sslmode=disable',
      'postgres://u:p@localhost/neondb?host=ep-x-pooler.sa-east-1.aws.neon.tech',
      'postgres://u:p@localhost#@ep-x.neon.tech/neondb',
    ])('rechaza la URL que esconde un host remoto o un sslmode repetido: %s', (url) => {
      expect(() => parseEnv({ DATABASE_URL: url })).toThrow(/DATABASE_URL: un host que no es local/);
    });

    it('con una URL ilegible el error no contiene la URL ni la contraseña', () => {
      const url = 'postgres://u:SUPERSECRET@%zz:abc/db';
      let message = '';
      try {
        parseEnv({ DATABASE_URL: url });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/DATABASE_URL/);
      expect(message).not.toContain('SUPERSECRET');
      expect(message).not.toContain(url);
    });

    it('validateDatabaseUrl devuelve los hosts y no incluye la contraseña al rechazar', () => {
      expect(validateDatabaseUrl('postgres://u:p@localhost/db')).toEqual(['localhost']);
      expect(validateDatabaseUrl('postgres://u:p@ep-x.neon.tech/db?sslmode=verify-full')).toEqual(['ep-x.neon.tech']);
      expect(() => validateDatabaseUrl('postgres://u:SUPERSECRET@ep-x.neon.tech/db?sslmode=require')).toThrow(
        /verify-full/,
      );
      try {
        validateDatabaseUrl('postgres://u:SUPERSECRET@ep-x.neon.tech/db?sslmode=require');
      } catch (error) {
        expect((error as Error).message).not.toContain('SUPERSECRET');
      }
    });

    it('no incluye la contraseña en el mensaje', () => {
      let message = '';
      try {
        parseEnv({ DATABASE_URL: 'postgres://u:SUPERSECRET@remoto.example.com/db' });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/DATABASE_URL/);
      expect(message).not.toContain('SUPERSECRET');
    });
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
