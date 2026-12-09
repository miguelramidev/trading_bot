// Cuándo recomendar cerrar un Futures DCA abierto (docs/strategy.md, sección 3). Función pura.
import type { DcaConfig } from '../../config/dca.js';
import type { RegimeReading } from '../../regime/detector.js';
import type { Side } from '../../risk/position-size.js';
import type { DcaCloseDecision } from './types.js';

/**
 * Recomienda cerrar el DCA abierto del lado `side` si, con la lectura más reciente del régimen (4h):
 * el régimen confirmado es lateral, o es la tendencia contraria (long con bajista, short con alcista),
 * o el ADX bajó de `closeAdxBelow`. Con régimen dudoso no cierra por régimen, pero lo dice en el motivo.
 * Un ADX sin datos (NaN) no cierra.
 */
export function shouldCloseDca(side: Side, reading: RegimeReading, config: DcaConfig): DcaCloseDecision {
  const { confirmed } = reading;
  if (confirmed === 'lateral') {
    return { close: true, reason: 'El mercado pasó a lateral: la tendencia que justificaba el DCA terminó.' };
  }
  const opposite = side === 'long' ? 'tendencia_bajista' : 'tendencia_alcista';
  if (confirmed === opposite) {
    return { close: true, reason: 'El régimen giró a la tendencia contraria: el DCA quedó en contra de la tendencia.' };
  }
  const adxValue = reading.values.adx;
  if (adxValue < config.closeAdxBelow) {
    return {
      close: true,
      reason: `El ADX de 4h (${(Math.floor(adxValue * 100 + 1e-9) / 100).toFixed(2)}) bajó de ${config.closeAdxBelow}: la tendencia perdió fuerza.`,
    };
  }
  if (confirmed === 'dudoso') {
    return { close: false, reason: 'El régimen está dudoso: no alcanza para cerrar, pero la tendencia no está confirmada.' };
  }
  return { close: false, reason: 'La tendencia sigue vigente.' };
}
