// Prueba getFundingRateHistory del exchange falso: filtra por símbolo y rango inclusivo, aplica limit y convierte markPrice "" a null.
import { describe, expect, it } from 'vitest';
import { createFakeExchange } from './fake-exchange.js';

const T0 = 1_700_000_000_000;
const STEP = 28_800_000;

describe('fake exchange: getFundingRateHistory', () => {
  it('devuelve las filas del rango con los valores convertidos', async () => {
    const rows = await createFakeExchange().getFundingRateHistory('SOLUSDT', { startTime: T0, endTime: T0 + 4 * STEP, limit: 1000 });
    expect(rows).toHaveLength(5);
    expect(rows[1]).toEqual({ symbol: 'SOLUSDT', fundingTime: T0 + STEP, fundingRate: -0.0000523, markPrice: 62.15 });
  });

  it('convierte markPrice vacío en null y no en 0', async () => {
    const rows = await createFakeExchange().getFundingRateHistory('SOLUSDT', { startTime: T0, endTime: T0, limit: 10 });
    expect(rows).toEqual([{ symbol: 'SOLUSDT', fundingTime: T0, fundingRate: 0.0001, markPrice: null }]);
  });

  it('el rango es inclusivo en ambos extremos', async () => {
    const rows = await createFakeExchange().getFundingRateHistory('SOLUSDT', { startTime: T0 + STEP, endTime: T0 + 2 * STEP, limit: 10 });
    expect(rows.map((r) => r.fundingTime)).toEqual([T0 + STEP, T0 + 2 * STEP]);
  });

  it('excluye lo que queda fuera del rango y devuelve vacío si no hay nada', async () => {
    const ex = createFakeExchange();
    expect(await ex.getFundingRateHistory('SOLUSDT', { startTime: T0 + 1, endTime: T0 + STEP - 1, limit: 10 })).toEqual([]);
    expect(await ex.getFundingRateHistory('SOLUSDT', { startTime: T0 + 5 * STEP, endTime: T0 + 9 * STEP, limit: 10 })).toEqual([]);
  });

  it('filtra por símbolo', async () => {
    const rows = await createFakeExchange().getFundingRateHistory('BTCUSDT', { startTime: 0, endTime: T0 * 2, limit: 10 });
    expect(rows).toEqual([]);
  });

  it('aplica limit tomando las primeras filas (ascendente)', async () => {
    const rows = await createFakeExchange().getFundingRateHistory('SOLUSDT', { startTime: T0, endTime: T0 + 4 * STEP, limit: 2 });
    expect(rows.map((r) => r.fundingTime)).toEqual([T0, T0 + STEP]);
  });
});
