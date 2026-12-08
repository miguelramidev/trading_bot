# TypeScript 6 y pnpm 12 con esbuild bloqueado

- **Fecha:** 2026-12-08
- **Ticket:** TB-20
- **Rama:** task/TB-24-base-de-datos-en-la-nube-neon

Se quedó en TypeScript 6 porque typescript-eslint 8.75 no soporta TS 7 (el lint falla con "does not support TS 7.0"). Subir TS cuando typescript-eslint lo soporte, junto con el lint con tipos (recommendedTypeChecked + projectService).
pnpm 12 hace fallar `pnpm install` con ERR_PNPM_IGNORED_BUILDS si una dependencia trae script de build: por eso pnpm-workspace.yaml tiene `allowBuilds: esbuild: false` (esbuild no lo necesita; tsx y vitest andan igual).
Cuidado con projectService: un .ts nuevo fuera de src/, tests/ y *.config.ts rompe el lint; sumá la carpeta al include del tsconfig.
