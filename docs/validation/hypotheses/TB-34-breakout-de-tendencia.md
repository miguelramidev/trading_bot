# Hipótesis: breakout de tendencia operado a mano, en 4h y en 1d (TB-34)

Plantilla del protocolo de validación (`docs/backtest.md`, sección 7). Una hipótesis commiteada no se edita: cualquier cambio, incluida una variante no prevista, es una hipótesis nueva (otro archivo). Se commitea antes de correr nada.

- **Ticket:** TB-34
- **Fecha de escritura:** 2026-12-10 (UTC)
- **Diseño:** `docs/design/TB-33-tendencia-y-breakout.md` (aprobado), sección 9.

## Qué se cambia

Se prueba por primera vez la estrategia **breakout de tendencia** (TB-33): no existía antes, así que no hay valor anterior. El bot da una señal y el CEO pone las órdenes a mano, sin bots de Binance. La operación se simula con el simulador directo (TB-31). Reglas fijas, iguales en las dos variantes:

- **Entrada:** cierre de la vela de la señal fuera del canal Donchian de 20 velas (`channelCandles` 20), solo a favor de la tendencia diaria (filtro Donchian de 50 días, TB-30). Orden límite al cierre de la vela, válida 1 vela (`entryValidityCandles` 1).
- **Stop:** 2 ATR de 14 (`stopAtrMultiple` 2, `atrPeriod` 14), stop taker con deslizamiento.
- **Take profit:** 2R (`rewardRiskTarget` 2), orden límite maker.
- **Capital y riesgo:** $50 fijos, riesgo 2% por operación, una posición a la vez (una orden pendiente también ocupa el lugar).
- **Lo único que cambia entre variantes:** `breakout.timeframe`, `4h` o `1d`.

## Qué se espera y por qué

- **Operaciones (estimación propia, no medida):** 4h, 100 a 190 en todo el período (unas 30 a 55 en validación); 1d, 25 a 50 (unas 8 a 15 en validación).
- **Expectativa:** no se fija un número; la investigación (`docs/research/TB-26-estrategias-capital-chico.md`) solo respalda el breakout tipo Donchian a escala diaria y en cartera. A 4h con una sola posición es inferencia sin respaldo directo.
- **Lo más probable es "no concluyente" en las dos variantes.** Con salidas de -1R y +2R, `n ≈ 14,75 · (σ/μ)²` operaciones para t > 3:

| Aciertos | Expectativa | Operaciones necesarias |
| --- | --- | --- |
| 40% | 0,20 R | unas 800 |
| 43% | 0,30 R | unas 360 |
| 50% | 0,50 R | unas 130 |

- Con 100 a 190 operaciones, solo una ventaja de ~0,5 R por operación (50% de aciertos con R:R 2, mucho más de lo que la investigación hace esperar) saldría concluyente.
- El backtest sirve igual para tres cosas: descartar la variante si la expectativa sale negativa, medir cuántas operaciones y órdenes vencidas da, y comparar con el DCA.

## Período y pares

- **Período (2024-12-01 a 2026-11-30):** ya se usó en TB-16 (DCA y Grid), TB-30 y TB-32 con otras estrategias. La regla de breakout **nunca se probó en él**. Es contexto, **no cuenta como evidencia nueva**. Los parámetros salen de la literatura y de valores clásicos, no de estos datos.
- **Datos nuevos:** ninguno. La misma caché local, sin descargas nuevas.
- **Pares:** SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT y AAVEUSDT. BTC y ETH quedan afuera (con riesgo 2% de $50 no llegan al mínimo de notional).

## Comandos

Modo `study`, el de siempre (70/30 con costos normales y x2, más el t de todo el período):

```bash
pnpm backtest --strategy breakout --breakout-timeframe 4h --symbol all --from 2024-12-01 --to 2026-11-30
pnpm backtest --strategy breakout --breakout-timeframe 1d --symbol all --from 2024-12-01 --to 2026-11-30
```

## Criterio de aprobación

Se fija ahora, no después de ver los números:

- **Qué t decide:** el de **todo el período** (operaciones del tramo de optimización más las de validación). No se optimiza nada, así que los dos tramos quedan igual de fuera de muestra respecto de los parámetros.
- **Significancia:** ventaja real solo con t mayor que `minTStatistic` (3), con al menos `minTradesForSignificance` (30) operaciones y las "Operaciones necesarias" del informe. Si no, es "no concluyente", no "casi aprobado".
- **Aprobación de `docs/strategy.md` §6, sin cambios:** expectativa en R mayor que 0 en validación, drawdown menor al 30% en los dos tramos y 100 operaciones o más entre los dos.
- **Expectativa negativa con costos normales:** descarta la variante.
- **"No concluyente" no habilita dinero real:** solo papel, para probar la ejecución (no la ventaja), salvo que el CEO decida otra cosa de forma explícita.
- **Pares correlacionados** (0,5 a 0,85 diario, TB-4): la muestra efectiva es menor que n, y un t apenas arriba de 3 es optimista. Se repite en la conclusión.

## Comparación con el DCA (regla fijada antes de correr)

- **Referencia:** el DCA de 2 órdenes de TB-32 en el mismo período: **+0,041 R con costos normales, +0,009 R con costos x2**, drawdown 24,5%, 229 operaciones.
- **El breakout reemplaza al DCA** si su mejor variante cumple las tres condiciones a la vez:
  1. expectativa en R de todo el período mayor que la del DCA con costos normales **y** con x2;
  2. drawdown máximo menor al 30%;
  3. 100 operaciones o más en todo el período.

  En ese caso el DCA queda en pausa (como el Grid) y el breakout va solo a papel.
- **Si no las cumple,** el DCA sigue y va a papel. El breakout se **descarta** si su expectativa es negativa, o se **archiva** si es positiva pero peor.
- **A papel va una sola estrategia,** porque comparten el único lugar.
- **Aclaración:** comparar dos resultados "no concluyentes" es una elección práctica, no una prueba estadística. No dice que una estrategia tenga ventaja sobre la otra.

## Variantes previstas

| Variante | Valor |
| --- | --- |
| 1 | `breakout.timeframe` `4h` |
| 2 | `breakout.timeframe` `1d` |

El resto, fijo en las dos: canal 20, ATR 14, stop a 2 ATR, TP a 2R, orden límite válida 1 vela, filtro diario Donchian 50, $50 fijos, riesgo 2%, una posición a la vez, TP maker y stop taker.

**Variantes contadas: 2**, propias de esta hipótesis. El registro automático (`variants.jsonl`) las cuenta solo. Las pruebas de TB-16, TB-30 y TB-32 sobre las mismas velas fueron de otras estrategias y no se suman a las de la regla de breakout, que nunca se probó. Si aparece una variante no prevista (3R, trailing, otro canal, filtro horario, entrada a mercado), es otra hipótesis.

## Riesgos

- **Pares correlacionados:** ver el criterio de aprobación.
- **Señales de madrugada en 4h:** los cierres caen a las 21, 01, 05, 09, 13 y 17 de Asunción (UTC-3). Con 4 horas de validez, las de 01 y 05 probablemente se pierdan en la realidad, y el backtest las toma todas. Un filtro horario sería otra hipótesis.
- **Selección adversa de la entrada límite:** se llenan más las rupturas que vuelven. El llenado exige atravesar la límite (pesimista); el informe muestra cuántas órdenes vencen.
- **Funding en operaciones largas** (1d, semanas): se cobra con las filas reales de funding.
- **Diferencias con la ejecución real:** el TP adjunto del formulario de Binance sale a mercado (taker) y no maker, y el stop se dispara por Mark en vez de Last si el CEO lo deja así. El papel (TB-17) lo verifica.

## Resultado (se llena después de correr)

Va en la sección "Resultados" del ticket: [TB-34](https://ippo-team.atlassian.net/browse/TB-34). Campos que pide:

- Período:
- Pares:
- Operaciones (4h / 1d):
- Expectativa en R, costos normales y x2 (4h / 1d):
- % de aciertos (4h / 1d):
- Drawdown máximo (4h / 1d):
- Variantes contadas:
- t de validación y t de todo el período (4h / 1d):
- Órdenes vencidas y canceladas por el stop (4h / 1d):
- Comparación con el DCA (las tres condiciones):
- Conclusión:
