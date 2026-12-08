# Base en Neon sin velas y costo cero

- **Fecha:** 2026-12-08
- **Ticket:** TB-24
- **Rama:** task/TB-24-base-de-datos-en-la-nube-neon

El CEO quiere el MVP con costo cero. Se descartaron MongoDB Atlas y DynamoDB (cambiar el stack y analizar en SQL vale más) y Docker como base principal (ata el bot a una PC). Neon Free alcanza porque la base guarda solo señales con su contexto de mercado, operaciones y estado de riesgo: las velas las da Binance y el backtest usa una caché local (TB-6). Plan B: Supabase Free (cambiar las URL).
Sorprendió: Docker Hub falló varias veces al bajar postgres:16.6-alpine (error de red EOF del CDN), así que Docker local nunca se probó en esta sesión. PGlite 0.6.2 trae Postgres 19, no 16: toda migración pasa por la rama dev de Neon antes de main.
