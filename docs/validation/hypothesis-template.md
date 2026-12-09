# Hipótesis: <título corto> (TB-<n>)

Plantilla del protocolo de validación (`docs/backtest.md`, sección 7). Copiala a `docs/validation/hypotheses/TB-<n>-<resumen>.md`, llenala **antes de correr nada** y commitealo antes de correr: el orden de los commits prueba que la hipótesis precede al resultado. Una hipótesis commiteada no se edita: cualquier cambio, incluida una variante no prevista, es una hipótesis nueva (otro archivo).

- **Ticket:** TB-<n>
- **Fecha de escritura:** AAAA-MM-DD (UTC)

## Qué se cambia

El parámetro, la regla o la estrategia, con el valor de antes y el de ahora (por ejemplo, `dca.takeProfitPct` de 0,015 a 0,03).

## Qué se espera y por qué

El efecto esperado en números (por ejemplo, "la expectativa pasa de -0,05 R a más de 0 R") y la razón, con la fuente si la hay. Una frase por cada efecto.

## Período y pares

- **Período (AAAA-MM-DD a AAAA-MM-DD):** si se solapa con un período ya usado para ajustar, decirlo: sirve de contexto, pero **no cuenta como evidencia nueva**.
- **Datos nuevos:** qué parte del período no se había mirado nunca (el tiempo que pasó desde la última prueba, o pares nunca usados).
- **Pares:**

## Criterio de aprobación

Se fija ahora, no después de ver los números:

- **Métrica y umbral** (por ejemplo, expectativa en R mayor que 0 con costos x2).
- **Significancia:** t mayor al umbral configurado (`minTStatistic`, hoy 3), con al menos `minTradesForSignificance` operaciones (hoy 30) y las operaciones necesarias que calcula el informe. Con t menor o igual, o sin esas operaciones, el resultado es "no concluyente", no "casi aprobado".
- **Operaciones mínimas:** las de `minTradesForApproval`, y las del informe ("Operaciones necesarias").
- **Drawdown máximo:**

## Variantes previstas

Todas las que se van a probar (valores de cada parámetro). Cada una cuenta en el registro de variantes. Si aparece una no prevista, no se agrega acá: se escribe otra hipótesis. Los períodos contiguos que no comparten ningún día no se cuentan entre sí en el registro, ni el calentamiento de 170 días: sumá a mano las pruebas anteriores sobre esos datos.

| Variante | Valor |
| --- | --- |
| 1 | |

## Resultado (se llena después de correr)

Va en la sección "Resultados" del ticket: período, pares, operaciones, expectativa, % de aciertos, drawdown, variantes contadas, t y conclusión. Acá solo el enlace al ticket.
