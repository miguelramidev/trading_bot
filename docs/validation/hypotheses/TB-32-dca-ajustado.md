# Hipótesis: DCA ajustado con filtro de tendencia diaria (TB-32)

Plantilla del protocolo de validación (`docs/backtest.md`, sección 7). Una hipótesis commiteada no se edita: cualquier cambio, incluida una variante no prevista, es una hipótesis nueva (otro archivo).

- **Ticket:** TB-32
- **Fecha de escritura:** 2026-12-10 (UTC)

## Qué se cambia

- **Base:** el DCA actual con $50: de 2 a 5 órdenes DCA, sin filtro diario y con el stop de la regla actual (EMA50 de 4h / extremo de 10 velas de 4h).
- **Ajustado:** filtro de tendencia diaria (Donchian de 50, TB-30: long solo con tendencia alcista, short solo con bajista, sin entrada con "ninguna"), stop a 3% o más de la entrada (`minStopDistancePct` 0,03) y de 0 a 2 órdenes DCA.
- En todas las variantes: TP 3% sobre el precio promedio (el mejor de TB-16), con comisión taker.

## Qué se espera y por qué

- El filtro diario saca las entradas contra la tendencia diaria y el stop más amplio baja el peso de los costos (≤ ~7% del riesgo).
- Se espera que la expectativa pase de alrededor de 0 R (TB-16: +0,002 USDT por operación en validación, PF 1,01) a más de 0 R, también con costos x2.
- Fuente: `docs/research/TB-26-estrategias-capital-chico.md`.

## Período y pares

- **Período (2024-12-01 a 2026-11-30):** se solapa entero con TB-16, y su tramo de validación (2026-05-01 a 2026-12-08) ya se miró: sirve de contexto, **no cuenta como evidencia nueva**.
- **Datos nuevos:** ninguno. Aunque pase, lo único que habilita es el papel (TB-17), nunca dinero real.
- **Pares:** los de `src/config/market.ts` por defecto.

## Criterio de aprobación

Se fija ahora, no después de ver los números:

- **Métrica y umbral:** expectativa en R mayor que 0, también con costos x2.
- **Significancia:** t mayor que `minTStatistic` (3), con al menos `minTradesForSignificance` (30) operaciones y las "Operaciones necesarias" del informe. Si no, es "no concluyente", no "casi aprobado".
- **Operaciones mínimas:** `minTradesForApproval` (100). Con el filtro y una operación a la vez puede no alcanzarse, y entonces la conclusión es "no aprobado por falta de operaciones".
- **Drawdown máximo:** menor al 30%.
- Se elige entre 0, 1 y 2 órdenes por la expectativa en R, no por el % de aciertos.

## Variantes previstas

| Variante | Valor |
| --- | --- |
| 1 | DCA actual (base) |
| 2 | Ajustado, 0 órdenes DCA |
| 3 | Ajustado, 1 orden DCA |
| 4 | Ajustado, 2 órdenes DCA |

Se suman a mano las 4 variantes de TP (1%, 1,5%, 2%, 3%) que probó TB-16 sobre el mismo período, porque el registro automático no existía entonces: **8 variantes en total**.

## Resultado (se llena después de correr)

Va en la sección "Resultados" del ticket: [TB-32](https://ippo-team.atlassian.net/browse/TB-32).
