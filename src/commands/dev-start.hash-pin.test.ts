// Prueba que el hash de configuración del modo papel no cambió con TB-43: defaultRiskConfig no trae maxDailyLossPct (la regla
// nueva está apagada por defecto) y el hash de la foto de la corrida base es el mismo que tenía en main.
import { describe, expect, it } from 'vitest';
import { defaultRiskConfig } from '../config/risk.js';
import { defaultPaperConfig } from '../config/paper.js';
import { buildPaperRun } from '../tracking/paper-runner.js';
import { configHashOf, paperConfigSnapshot } from './dev-start.js';

describe('hash de configuración del papel (TB-43)', () => {
  it('defaultRiskConfig no incluye la regla opcional de pérdida diaria', () => {
    expect(defaultRiskConfig).not.toHaveProperty('maxDailyLossPct');
    expect(Object.keys(JSON.parse(JSON.stringify(defaultRiskConfig)) as object)).not.toContain('maxDailyLossPct');
  });

  it('el hash de la corrida base es el de antes del cambio', () => {
    const run = buildPaperRun(Date.UTC(2026, 0, 1), ['SOLUSDT', 'XRPUSDT']);
    expect(configHashOf(paperConfigSnapshot(run, defaultPaperConfig))).toBe('9b51428157536aaae48ba9b208f5c9f3f78629fb9bd26a470cc84b75610f57b9');
  });
});
