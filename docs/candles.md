# Caché local de velas

Guía para bajar el histórico de velas de Binance a un archivo local. Lo usa el backtest: las velas no van a la base del bot en Neon.

- **Dónde está:** `data/candles/candles.db` (SQLite). La carpeta `data/` la ignora git. El archivo y su carpeta se crean solos si no existen.
- **Qué guarda:** solo velas cerradas, por serie (un par con una temporalidad). Los tiempos son UTC.
- **Qué necesita:** nada de key ni archivo de entorno. Son datos de mercado públicos.

## Descargar velas

`--from` es obligatorio (`AAAA-MM-DD`, UTC). El resto es opcional.

| Opción | Qué hace | Por defecto |
| --- | --- | --- |
| `--from` | Primer día a descargar. No acepta fechas anteriores a `earliestFrom` (por defecto `2019-09-01`, el lanzamiento de USDⓈ-M). | obligatorio |
| `--to` | Último día, inclusive. Nunca pasa de ahora. | ahora |
| `--symbol` | Par en USDT, como `SOLUSDT`. Se puede repetir. | los pares de `src/config/market.ts` (SOLUSDT, XRPUSDT, BNBUSDT, NEARUSDT, AAVEUSDT) |
| `--interval` | `15m`, `1h` o `4h`. Se puede repetir. | las temporalidades de `src/config/market.ts` (`1h` y `4h`) |

Ejemplos:

```bash
# Todos los pares y temporalidades por defecto
pnpm candles:sync --from 2024-01-01

# Un par y una temporalidad
pnpm candles:sync --symbol SOLUSDT --interval 1h --from 2024-01-01 --to 2024-12-31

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

## Si falla

- Argumento inválido (fecha mal escrita, `--from` faltante, `--symbol` que no termina en `USDT`, `--interval` fuera de `15m|1h|4h`): el comando imprime el motivo y el uso, y termina con error.
- Falla de red o de Binance: imprime `candles:sync falló: <motivo>`. Volvé a correr el mismo comando.
