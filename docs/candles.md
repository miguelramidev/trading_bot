# Caché local de velas

Guía para bajar el histórico de velas de Binance (y el funding y los filtros de los pares) a un archivo local. Lo usa el backtest (`docs/backtest.md`): nada de esto va a la base del bot en Neon.

- **Dónde está:** `data/candles/candles.db` (SQLite). La carpeta `data/` la ignora git. El archivo y su carpeta se crean solos si no existen.
- **Qué guarda:** solo velas cerradas, por serie (un par con una temporalidad), más el funding histórico y los filtros de cada par. Los tiempos son UTC.
- **Qué necesita:** nada de key ni archivo de entorno. Son datos de mercado públicos.

## Descargar velas

`--from` es obligatorio (`AAAA-MM-DD`, UTC). El resto es opcional.

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `--from` | Primer día a descargar. No acepta fechas anteriores a `earliestFrom` (por defecto `2019-09-01`, el lanzamiento de USDⓈ-M). | obligatorio |
| `--to` | Último día, inclusive. Nunca pasa de ahora. | ahora |
| `--symbol` | Par en USDT, como `SOLUSDT`. Se puede repetir. | los pares de `src/config/market.ts` (SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT, AAVEUSDT) |
| `--interval` | `15m`, `1h`, `4h` o `1d` (día UTC, abre a las 00:00). Se puede repetir. | las temporalidades de `src/config/market.ts` (`1h` y `4h`; las de `1d` hay que pedirlas) |

Ejemplos:

```bash
# Todos los pares y temporalidades por defecto
pnpm candles:sync --from 2024-01-01

# Un par y una temporalidad
pnpm candles:sync --symbol SOLUSDT --interval 1h --from 2024-01-01 --to 2024-12-31

# Velas diarias (filtro de tendencia diaria, TB-30; el backtest las necesita)
pnpm candles:sync --interval 1d --from 2024-05-15

# Extender el rango hacia atrás
pnpm candles:sync --symbol SOLUSDT --interval 1h --from 2023-01-01
```

Correrlo de nuevo es seguro: solo baja lo que falta. Si se corta a la mitad, lo ya guardado se conserva y la próxima corrida sigue desde ahí.

## Qué muestra

Por cada serie, una línea de log `candles_sync_series` con:

- `newCandles`: velas nuevas de esta corrida; `totalCandles`: velas de la serie en la caché.
- `from` y `to`: primera y última vela guardadas.
- `gaps`: huecos de Binance registrados en total; `newGaps`: los de esta corrida.
- `requests`: pedidos hechos a Binance.

Si el rango pedido no alcanza una vela entera para una serie, se informa con `candles_sync_series_skipped`.

## Huecos

Un rango sin velas que Binance confirma no tener se registra y no se vuelve a pedir:

- `gap`: Binance no tiene velas en ese rango (un salto en el medio de la serie). Es el único tipo que cuentan `gaps` y `newGaps`.
- `listing`: el par todavía no existía en ese rango (antes de su inicio). Si después aparecen velas antes de ese inicio, se corrige a `gap`.

## Qué pasa si faltan velas

`loadCandles` (en `src/market/candle-cache.ts`) lee de la caché las velas de una serie en un rango. Los huecos registrados no son un error: vuelven aparte para que el backtest decida qué hacer. Si faltan velas que no se bajaron ni son un hueco, lanza `MissingCandlesError`, con el mensaje "Faltan velas de <PAR> <temporalidad> en la caché: ... Corré pnpm candles:sync para descargarlas.". Corré el comando con el rango que dice el mensaje.

## Funding y filtros de los pares

La misma caché guarda el funding histórico y los filtros de los pares (`tickSize`, `stepSize`, `minQty`, `minNotional`), que el backtest necesita (ver `docs/backtest.md`). Se bajan con otro comando, sin `--interval`:

```bash
pnpm funding:sync --from 2024-11-30
pnpm funding:sync --symbol SOLUSDT --from 2024-11-30 --to 2025-06-30
```

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `--from` | Primer día a descargar (`AAAA-MM-DD`, UTC). Mismo mínimo que `candles:sync` | obligatorio |
| `--to` | Último día, inclusive. Nunca pasa de ahora | ahora |
| `--symbol` | Par en USDT. Se puede repetir | los pares de `src/config/market.ts` |

- **Qué baja:** las filas reales de funding de cada par (una por cobro; el intervalo cambió con el tiempo) y, al final, los filtros de `exchangeInfo`, con el momento en que se leyeron. Todo el backtest usa los filtros del último `funding:sync`: corrélo de nuevo para actualizarlos.
- **Es seguro repetirlo:** solo baja lo que falta, antes o después del rango ya cubierto. Si se corta a la mitad, lo guardado se conserva.
- **Cobertura:** como las filas no siguen una grilla fija, la caché guarda el rango confirmado de cada par. La cobertura se confirma hasta 1 h antes de ahora: una fila que Binance publique más tarde queda como hueco hasta el próximo sync.
- **Qué muestra:** por cada par, un log `funding_sync_series` (`newRows`, `totalRows`, `from`, `to`, `gaps`, `requests`) y un `symbol_filters_saved` al final.
- **Huecos:** dos cobros seguidos separados por más de 9 h (`maxFundingGapMs`: el intervalo más largo, 8 h, más 1 h de margen) cuentan como hueco. No se inventan filas; el backtest los informa y en ese tramo no se cobra funding. Un hueco más corto en un par con cobros cada 1 h o 4 h no se detecta.

## Qué pasa si falta funding o filtros

El backtest lee el funding con `loadFunding` y los filtros con `loadSymbolFilters` (en `src/market/funding-cache.ts`). Si el rango no está cubierto, lanza `MissingFundingError` ("Falta funding de <PAR> entre ... y .... Corré pnpm funding:sync --from ... para descargarlo."). Si el par no tiene filtros, lanza `MissingFiltersError` ("Faltan los filtros de <PAR> en la caché. Corré pnpm funding:sync --from <AAAA-MM-DD> --symbol <PAR> para descargarlos."). Corré el comando que dice el mensaje.

## Si falla

- Argumento inválido (fecha mal escrita, `--from` faltante, `--symbol` que no termina en `USDT`, `--interval` fuera de `15m|1h|4h|1d`): el comando imprime el motivo (y el uso si falta `--from` o la opción no existe), y termina con error.
- Falla de red o de Binance: imprime `candles:sync falló: <motivo>`. Volvé a correr el mismo comando. Con `funding:sync` el mensaje empieza con `funding:sync falló:`.
