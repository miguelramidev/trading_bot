# Caché de velas en SQLite con better-sqlite3

- **Fecha:** 2026-12-09
- **Ticket:** TB-6
- **Rama:** task/TB-6-descargar-y-guardar-en-cache-local

El CEO pidió SQLite en vez de CSV por mes: la PK (symbol, interval, open_time) evita duplicados y cada lote va en una transacción. Se eligió better-sqlite3 13 y no node:sqlite: en Node 22 node:sqlite sigue experimental y obligaba a subir el mínimo a 22.13; better-sqlite3 trae binarios precompilados (no pide builds en pnpm). La caché es local (data/candles/candles.db), no Neon, y no usa Drizzle.
Huecos: kind 'gap' (Binance no tiene velas) o 'listing' (el par no existía); un listing se reclasifica a gap si aparecen velas antes. Una respuesta vacía no es hueco, por eso cada corrida repite un pedido por serie. Pendiente: un par deslistado nunca se completa.
