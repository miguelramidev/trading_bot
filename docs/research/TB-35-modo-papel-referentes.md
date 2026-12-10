# Referentes del modo papel: registro, medición y Telegram (TB-35, con TB-13 y TB-14)

- **Fecha:** 2026-12-10
- **Pedido por:** TB-35
- **Profundidad:** normal (no se leyó el código fuente de los referentes; ver "No se pudo confirmar")

## Respuesta corta

1. **Estándar de hecho:** los frameworks (Freqtrade, NautilusTrader, Jesse) corren la **misma estrategia** en backtest, papel y real, y el papel es un **simulador de ejecución sobre datos en vivo**, con base y billetera separadas de lo real. Eso es justo el diseño propuesto (misma función pura, mismo simulador).
2. **La medición que importa** viene de la literatura: implementation shortfall (Perold) mide el desvío entre la cartera "en papel" al precio de decisión y lo realmente ejecutado. Para esta app: guardar el **precio de decisión** (cierre de la vela de la señal) y el **precio de ejecución real** que declara el CEO, y comparar tres curvas: backtest, "todas las señales" simulado, "las tomadas" (QuantConnect hace algo parecido con live contra backtest fuera de muestra).
3. **Duplicados:** ningún referente documenta un mecanismo propio; lo que sí está documentado es que Telegram reenvía updates y que `update_id` sirve para ignorar repetidos. Conviene una clave única natural en Postgres (par + estrategia + cierre de vela) con `ON CONFLICT DO NOTHING`. Esto es inferencia mía, no un patrón citado.
4. **Telegram:** lo que repiten Freqtrade y Jesse: notificaciones configurables y comandos de solo lectura (`/status`, `/profit`, `/daily`, `/performance`, `/stats`). Para $50 y una operación a la vez alcanza con `/estado`, y quizás `/resumen`.

## Referentes

### Freqtrade (dry-run + Telegram) — confianza alta (doc oficial) [1][2]
- **Dry-run:** billetera simulada (`dry_run_wallet`), órdenes que no se envían al exchange, **base separada** (`tradesv3.dryrun.sqlite`, y recomiendan base nueva al pasar a real para no mezclar estadísticas). Llenado de mercado según el libro con tope de slippage del 5%; límite se llena al tocar el precio; el stop on-exchange se **asume** llenado; las órdenes abiertas persisten al reiniciar y se asumen no llenadas mientras el bot estuvo caído. API key opcional, solo operaciones de lectura [2].
- **Telegram:** `/status` (por trade abierto: id, tiempo abierto, par, apalancamiento, tag de entrada, precio de apertura y actual, ganancia no realizada, stop y su distancia), `/trades`, `/count`, `/profit` (ROI, cantidad, duración media, profit factor, win rate, expectancy, drawdown máximo), `/performance` por par, `/daily|/weekly|/monthly`, `/stats` (aciertos por motivo de salida y duraciones), `/pause`. Notificaciones por evento con valor `on | silent | off` [1].
- **Lección:** el estado del bot son comandos de lectura baratos; la estadística sale de los trades cerrados, no de consultas periódicas.

### NautilusTrader — confianza media (doc y crate, sin leer código) [3]
- Tres contextos (backtest, sandbox sobre datos en vivo con ejecución simulada, real) con **el mismo código de estrategia**. El sandbox usa un motor de matching simulado contra el mercado en vivo. Es el patrón de "mismo simulador" que se quiere.

### Jesse — confianza media [4]
- Papel y real con notificaciones a Telegram/Slack/Discord; la lógica corre una vez por vela **cerrada**. No encontré cómo guarda órdenes de papel.

### Hummingbot — confianza media-baja [5]
- Su doc advierte que el papel puede **sobreestimar** el retorno porque en el mercado real otros reaccionan a tus órdenes. Un blog de un competidor dice que su papel no genera llenados para market making (afirmación no verificada). Para esta app no aplica: el CEO opera a mercado o con órdenes de grid/DCA de Binance y la señal no mueve el libro con $50.

### 3Commas y servicios de señales en Telegram — confianza baja [6][7]
- 3Commas (Signal Bot): alertas de TradingView con un ID único por alerta y reintentos ante fallas de red; no encontré deduplicación ni modo papel documentados (se recomienda probar en cuenta demo). Las páginas son de marketing.
- Mensajes típicos de señales: par, dirección, entrada (precio o rango), stop loss y uno o varios take profit; los buenos canales **editan** el mensaje original o postean seguimientos (stop movido, objetivo alcanzado). Las guías marcan como señal de alerta mostrar solo ganadores y no tener un registro de cerradas; no hay un estándar de "track record verificado" [7].

### Literatura: desvío backtest vs real — confianza media [8][9]
- **Implementation shortfall** (Perold): compara el retorno de una cartera "en papel" al precio de decisión con el de la cartera real después de fricciones; se descompone en costo de demora, de ejecución y de oportunidad (no ejecutada). Hasbrouck advierte que los cierres usados como precio de papel son precios ideales que no siempre se pueden alcanzar, una fuente conocida de backtests optimistas [8].
- **QuantConnect:** corre en paralelo un backtest fuera de muestra con cada despliegue real y muestra las dos curvas y los llenados superpuestos; cualquier divergencia se atribuye a datos, modelo, broker o indicadores [9].
- **IBKR** (paper): simula llenados desde el tope del libro, así que son aproximados [search result, no leído a fondo].

## A nuestra manera

| Patrón | Referentes | Decisión | Motivo para esta app |
| --- | --- | --- | --- |
| Misma estrategia/simulador en backtest, papel y real | Freqtrade, Nautilus, Jesse | **Tomar** | Ya es la regla 7 del proyecto. |
| Papel en base/etiqueta separada de lo real | Freqtrade (sqlite distinta) | **Adaptar** | Una columna `mode` (paper/real) en las tablas, o la rama `dev` de Neon; no una segunda base (cuota de Neon Free). |
| Evaluar solo sobre vela cerrada | Jesse, Freqtrade | **Tomar** | Regla 4. |
| Precio de decisión vs precio de ejecución (shortfall) | Perold, Hasbrouck | **Adaptar** | Guardar `decisionPrice` (cierre de la vela), precio simulado y precio real que el CEO anota en "La tomé" (opcional). Comparar "todas" vs "tomadas" vs backtest, como pide TB-17. |
| Curva en vivo vs backtest superpuestas | QuantConnect | **Adaptar** | Sin gráfico: una tabla por período con operaciones, R medio y diferencia contra el backtest del mismo período. Con pocas operaciones por mes, el papel prueba ejecución, no ventaja (regla 8). |
| Registrar también lo no tomado ("ignoradas") y lo rechazado por `risk/` | shortfall: costo de oportunidad | **Tomar** | Sin las ignoradas no se puede medir "si hubiera tomado todas". Registrar el motivo de rechazo ya lo exige la regla 3. |
| Marcar tomada/ignorada con botón y editar el mensaje | Mensajes de señales (se editan o se siguen) | **Adaptar** | Botones inline; al tocar, `answerCallbackQuery` y editar el mensaje con el estado y la hora (America/Asuncion). Guardar quién, cuándo y el estado en `decisions`; permitir cambiar mientras la señal siga abierta. |
| Anti-duplicados | Telegram: `update_id` único y creciente; reenvío si el handler tarda [10][11] | **Adaptar** | Clave única (par, estrategia, `closeTime` de la vela) con `ON CONFLICT DO NOTHING`; el envío a Telegram solo si el insert devolvió fila. Long polling (por defecto de grammY) en un solo proceso. Es inferencia mía. |
| Al reiniciar: asumir órdenes no llenadas / reconciliar | Freqtrade | **Adaptar** | Al reconectar, rellenar las velas cerradas que faltaron y reevaluar solo esas; el seguimiento de señales abiertas se recalcula con las velas, no con estado en memoria. |
| Comandos de estado de solo lectura | Freqtrade | **Adaptar** | `/estado`: señal abierta (par, estrategia, entrada, stop, TP, distancia, ganancia/pérdida simulada), si el CEO la tomó, y cantidad del mes (señales, tomadas, ignoradas). Opcional `/resumen` con win rate, R medio y drawdown de "todas" vs "tomadas". Descartar `/daily`, `/weekly` y `/performance` por par. |
| Notificaciones configurables on/silent/off por evento | Freqtrade | **Descartar** por ahora | Una sola persona; hay pocos mensajes por semana. |
| Comandos que operan (`/forceexit`, `/forcelong`, `/stop`) | Freqtrade | **Descartar** | Regla 1: el bot no opera. |
| Billetera simulada y slippage con libro | Freqtrade | **Descartar** el libro; **tomar** el slippage del backtest | El simulador ya incluye comisión, funding y slippage (regla 5); con $50 el libro no cambia nada. |
| `account_snapshots` periódicos | QuantConnect | **Adaptar** | Solo ante eventos (cierre de operación, señal tomada) para no consumir cómputo de Neon. |
| Mensaje con par, dirección, entrada, stop, TPs | Servicios de señales | **Tomar** | Más las razones a favor y en contra, el bloque "Configurar en Binance" y la hora en America/Asuncion. |

## No se pudo confirmar

- Cómo guardan las señales y evitan duplicados Freqtrade, Jesse y 3Commas (código y esquema de base sin leer).
- Si 3Commas deduplica alertas repetidas.
- Dónde persiste Jesse las órdenes de papel.
- Una lista oficial de limitaciones del papel de Hummingbot; la afirmación del blog no está verificada.
- Un estándar de "track record verificado" para canales de señales.
- Los límites exactos de reintento de Telegram con long polling (la doc leída habla de webhooks).

## Fuentes

1. [Freqtrade, Telegram usage](https://www.freqtrade.io/en/stable/telegram-usage/) — doc oficial, consultada el 2026-12-10.
2. [Freqtrade, Configuration (dry-run)](https://www.freqtrade.io/en/stable/configuration/) — doc oficial, consultada el 2026-12-10.
3. [NautilusTrader, Live Trading](https://nautechsystems.github.io/nautilus_docs/nightly/concepts/live) y [nautilus-sandbox](https://docs.rs/crate/nautilus-sandbox/latest) — doc oficial y crate, consultadas el 2026-12-10 (solo resultados de búsqueda).
4. [Jesse, Notifications](https://docs.jesse.trade/docs/notifications) — doc oficial, consultada el 2026-12-10 (solo resultado de búsqueda).
5. [Hummingbot, paper trade](https://hummingbot.org/client/global-configs/paper-trade/) y [The Nitty-Gritty of Paper Trading a Market Making Strategy](https://medium.com/open-crypto-market-data-initiative/the-nitty-gritty-of-paper-trading-a-market-making-strategy-792e08116296) — doc oficial y blog de un competidor; consultadas el 2026-12-10 (solo resultados de búsqueda).
6. [3Commas, Signal Bot](https://3commas.io/signal-bot) — marketing del proveedor, consultada el 2026-12-10.
7. [Mudrex, Bitcoin signals on Telegram](https://mudrex.com/learn/bitcoin-signals-telegram-free-entry-sl-targets/) y [Crypto Signals on Telegram](https://mudrex.com/learn/?p=84695) — guías de un proveedor, consultadas el 2026-12-10.
8. [Implementation shortfall, Wikipedia](https://en.wikipedia.org/wiki/Implementation_shortfall) y [Hasbrouck, Trading costs (NYU Stern)](https://pages.stern.nyu.edu/~jhasbrou/Teaching/POST%202015%20Fall/classNotes/STPPTradingCosts.pdf) — apuntes académicos, consultados el 2026-12-10 (solo resultados de búsqueda).
9. [QuantConnect, Live trading reconciliation](https://www.quantconnect.com/docs/v2/writing-algorithms/live-trading/reconciliation) — doc oficial, consultada el 2026-12-10.
10. [Telegram Bot API, Update y getUpdates](https://core.telegram.org/bots/api#update) — doc oficial, consultada el 2026-12-10.
11. [grammY, deployment types](https://grammy.dev/guide/deployment-types) — doc oficial, consultada el 2026-12-10.

Complemento: `docs/research/TB-16-backtest-referentes.md` (simulación de velas y funding, no repetido aquí).
