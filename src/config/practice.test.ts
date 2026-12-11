// Prueba la configuración del panel de práctica (TB-46): valores por defecto, valores parciales, y el rechazo de fechas, puertos, topes,
// campos de más y zonas horarias inválidas, siempre con un error que nombra el parámetro.
import { describe, expect, it } from 'vitest';
import { defaultPracticeConfig, parsePracticeConfig } from './practice.js';

describe('parsePracticeConfig: valores por defecto', () => {
  it('sin argumentos da los valores documentados en el diseño', () => {
    expect(parsePracticeConfig()).toEqual({
      symbol: 'BTCUSDT',
      rangeFrom: '2021-01-01',
      rangeTo: null,
      minRunwayDays: 30,
      initialHistoryDays: 20,
      stepInterval: '15m',
      maxAdvance: { '15m': 672, '1h': 168 },
      stateCandleLimit: 3000,
      maxStartAttempts: 50,
      fakeEpochSeconds: 946_684_800,
      anchorTimeZone: 'America/Asuncion',
      port: 4646,
      storePath: 'data/practice/practice.db',
      staticDir: 'web/dist',
    });
  });

  it('la época ficticia por defecto es el 2000-01-01 a las 00:00 UTC', () => {
    expect(defaultPracticeConfig.fakeEpochSeconds).toBe(Date.UTC(2000, 0, 1) / 1000);
  });

  it('defaultPracticeConfig es lo mismo que parsear un objeto vacío', () => {
    expect(defaultPracticeConfig).toEqual(parsePracticeConfig({}));
  });

  it('completa con los valores por defecto lo que no se pasó', () => {
    const config = parsePracticeConfig({ port: 5000, rangeFrom: '2022-06-15' });
    expect(config.port).toBe(5000);
    expect(config.rangeFrom).toBe('2022-06-15');
    expect(config.minRunwayDays).toBe(30);
    expect(config.anchorTimeZone).toBe('America/Asuncion');
  });
});

describe('parsePracticeConfig: rangeFrom y rangeTo', () => {
  it.each(['2021-13-01', '2021-02-30', '2023-02-29', '21-01-01', '2021/01/01', '2021-1-1', '', '2021-01-01T00:00:00Z', 'ayer', ' 2021-01-01'])(
    'rechaza rangeFrom %j',
    (value) => {
      expect(() => parsePracticeConfig({ rangeFrom: value })).toThrow(/rangeFrom/);
    },
  );

  it.each([20210101, null, undefined, {}, ['2021-01-01']])('rechaza rangeFrom que no es texto: %j', (value) => {
    // `undefined` es "no se pasó" para Zod y toma el valor por defecto; el resto es un tipo equivocado
    if (value === undefined) {
      expect(parsePracticeConfig({ rangeFrom: value }).rangeFrom).toBe('2021-01-01');
    } else {
      expect(() => parsePracticeConfig({ rangeFrom: value })).toThrow(/rangeFrom/);
    }
  });

  it('acepta el 29 de febrero de un año bisiesto', () => {
    expect(parsePracticeConfig({ rangeFrom: '2024-02-29' }).rangeFrom).toBe('2024-02-29');
  });

  it('acepta rangeTo nulo o con fecha y rechaza una fecha que no existe', () => {
    expect(parsePracticeConfig({ rangeTo: null }).rangeTo).toBeNull();
    expect(parsePracticeConfig({ rangeTo: '2025-12-31' }).rangeTo).toBe('2025-12-31');
    expect(() => parsePracticeConfig({ rangeTo: '2025-02-29' })).toThrow(/rangeTo/);
    expect(() => parsePracticeConfig({ rangeTo: 'nunca' })).toThrow(/rangeTo/);
  });
});

describe('parsePracticeConfig: puerto', () => {
  it.each([0, 80, 1023, 65536, 70000, -1, 4646.5, Number.NaN, '4646'])('rechaza el puerto %j', (port) => {
    expect(() => parsePracticeConfig({ port })).toThrow(/port/);
  });

  it.each([1024, 4646, 65535])('acepta el puerto %i', (port) => {
    expect(parsePracticeConfig({ port }).port).toBe(port);
  });
});

describe('parsePracticeConfig: topes y enteros', () => {
  it.each(['minRunwayDays', 'initialHistoryDays', 'stateCandleLimit', 'maxStartAttempts'])('%s exige un entero positivo', (key) => {
    for (const bad of [0, -5, 1.5, Number.NaN, '3']) {
      expect(() => parsePracticeConfig({ [key]: bad })).toThrow(new RegExp(key));
    }
    expect(parsePracticeConfig({ [key]: 7 })[key as 'minRunwayDays']).toBe(7);
  });

  it('fakeEpochSeconds acepta 0 y rechaza negativos y decimales', () => {
    expect(parsePracticeConfig({ fakeEpochSeconds: 0 }).fakeEpochSeconds).toBe(0);
    expect(() => parsePracticeConfig({ fakeEpochSeconds: -1 })).toThrow(/fakeEpochSeconds/);
    expect(() => parsePracticeConfig({ fakeEpochSeconds: 1.5 })).toThrow(/fakeEpochSeconds/);
  });

  it('stepInterval solo admite 15m', () => {
    expect(() => parsePracticeConfig({ stepInterval: '5m' })).toThrow(/stepInterval/);
    expect(() => parsePracticeConfig({ stepInterval: '1h' })).toThrow(/stepInterval/);
  });

  it.each(['symbol', 'storePath', 'staticDir', 'anchorTimeZone'])('%s no puede ser un texto vacío', (key) => {
    expect(() => parsePracticeConfig({ [key]: '' })).toThrow(new RegExp(key));
  });
});

describe('parsePracticeConfig: campos de más', () => {
  it('rechaza un campo desconocido y lo nombra', () => {
    expect(() => parsePracticeConfig({ portt: 5000 })).toThrow(/portt|Unrecognized/i);
  });

  it('no deja pasar un campo de más junto a campos válidos', () => {
    expect(() => parsePracticeConfig({ port: 5000, apiKey: 'x' })).toThrow();
  });
});

describe('parsePracticeConfig: maxAdvance parcial', () => {
  it('completa la temporalidad que falta con su valor por defecto', () => {
    expect(parsePracticeConfig({ maxAdvance: { '15m': 100 } }).maxAdvance).toEqual({ '15m': 100, '1h': 168 });
    expect(parsePracticeConfig({ maxAdvance: { '1h': 24 } }).maxAdvance).toEqual({ '15m': 672, '1h': 24 });
    expect(parsePracticeConfig({ maxAdvance: {} }).maxAdvance).toEqual({ '15m': 672, '1h': 168 });
  });

  it('rechaza una temporalidad que no existe, un tope no positivo o decimal', () => {
    expect(() => parsePracticeConfig({ maxAdvance: { '5m': 10 } })).toThrow();
    expect(() => parsePracticeConfig({ maxAdvance: { '15m': 0 } })).toThrow(/maxAdvance/);
    expect(() => parsePracticeConfig({ maxAdvance: { '1h': -1 } })).toThrow(/maxAdvance/);
    expect(() => parsePracticeConfig({ maxAdvance: { '1h': 1.5 } })).toThrow(/maxAdvance/);
    expect(() => parsePracticeConfig({ maxAdvance: 672 })).toThrow(/maxAdvance/);
  });
});

describe('parsePracticeConfig: anchorTimeZone', () => {
  it('acepta una zona horaria IANA', () => {
    expect(parsePracticeConfig({ anchorTimeZone: 'UTC' }).anchorTimeZone).toBe('UTC');
  });

  it('rechaza al cargar una zona que no existe (si no, falla recién al sortear la primera sesión)', () => {
    expect(() => parsePracticeConfig({ anchorTimeZone: 'Marte/Olimpo' })).toThrow(/anchorTimeZone/);
  });
});

describe('parsePracticeConfig: mensaje de error', () => {
  it('lista todos los parámetros inválidos, uno por línea', () => {
    expect(() => parsePracticeConfig({ port: 1, rangeFrom: 'x' })).toThrow(/port[\s\S]*rangeFrom|rangeFrom[\s\S]*port/);
  });
});
