# Dejar el proyecto andando en otra PC

Guía para clonar `trading_bot` y dejarlo funcionando en una PC nueva (Windows con WSL2, o macOS). Al terminar, `pnpm db:check` conecta a la base de desarrollo y los tests, el typecheck y el lint pasan.

## Requisitos

- **Node.js 22.12 o superior.** El archivo `.nvmrc` fija la versión 22: con nvm, `nvm install` y `nvm use` dentro de la carpeta del proyecto la toman.
- **pnpm**, en la versión de `packageManager` de `package.json` (hoy `pnpm@12.10.1`). Con Corepack se activa sola:

  ```bash
  corepack enable
  ```

  Si `pnpm --version` no da 12.x, falta correr `corepack enable`.

- **git.**
- **gh** (GitHub CLI), opcional: solo para abrir PR desde la terminal.
- En Windows, trabajá dentro de WSL2 (la carpeta del proyecto en el disco de Linux, no en `/mnt/c`).

Verificá las versiones:

```bash
node --version
```

```bash
pnpm --version
```

## 1. Clonar e instalar

```bash
git clone <url-del-repo> trading_bot
```

```bash
cd trading_bot
```

```bash
pnpm install
```

## 2. Crear el archivo de entorno

1. Copiá el ejemplo:

   ```bash
   cp .env.example .env
   ```

2. Completá `DATABASE_URL` y `DATABASE_URL_UNPOOLED` con las cadenas de la rama `dev` de Neon. **No crees otro proyecto de Neon:** el proyecto ya existe. Copiá las cadenas desde la consola de Neon (Connect, rama `dev`, rol `neondb_owner`) y cambiá `sslmode=require` por `sslmode=verify-full`. El detalle está en [neon.md](neon.md), paso 5.
3. El resto de las variables (`TELEGRAM_*`, `BINANCE_*`) se dejan vacías por ahora. `.env` no va a git.

`.env.main`, el archivo de la rama `main`, lo crea solo el CEO en su PC. Los comandos `:main` los corre solo el CEO.

## 3. Comprobar la conexión

```bash
pnpm db:check
```

Conecta a la base, muestra el host, la versión de Postgres y el usuario (sale como log JSON de Pino), y verifica que no falte ninguna migración. Termina en 0 si todo está bien. Si faltan migraciones, corré antes `pnpm db:migrate`.

Si falla antes de conectar y nombra una variable, falta la cadena o no tiene `sslmode=verify-full`. Si tarda la primera vez, la base estaba dormida: probá de nuevo.

## 4. Verificar que todo anda

Cada comando por separado. Los tests no usan red ni la base de Neon:

```bash
pnpm test
```

```bash
pnpm typecheck
```

```bash
pnpm lint
```

## 5. Arrancar el bot

```bash
pnpm dev
```

Lee `.env`, valida el entorno y escribe un log. Por ahora no hace más: el modo papel llega más adelante.

## Sin internet (opcional)

Para trabajar sin conexión a Neon, usá Postgres local con Docker:

1. En `.env`, poné la misma cadena en las dos variables:

   ```
   DATABASE_URL=postgres://trading:trading@127.0.0.1:5432/trading_bot
   DATABASE_URL_UNPOOLED=postgres://trading:trading@127.0.0.1:5432/trading_bot
   ```

2. Levantá la base y migrá:

   ```bash
   docker compose up -d db
   ```

   ```bash
   pnpm db:migrate
   ```

Los datos de Neon no se copian solos a la base local.

## La oficina dev-office en modo local

El proyecto se trabaja con [dev-office](https://github.com/miguelramidev/dev-office) en modo local: parte de su configuración está en `.claude/` y **no viaja con git**. En una PC nueva, hacé lo siguiente.

1. Instalá Claude Code y los plugins de dev-office (ver el repositorio de dev-office).
2. Abrí Claude Code en la carpeta del proyecto y corré `/office:office-setup`. Vuelve a crear la configuración de la oficina.
3. Volvé a agregar lo que no viaja con git:
   - `.claude/settings.local.json`, con las reglas `deny` que bloquean los comandos `:main` y la lectura de `.env.main` (la lista está en [neon.md](neon.md), paso 4).
   - `.claude/rules/office-project.md`: el sitio de Jira (`ippo-team.atlassian.net`) y las reglas de la oficina.
   - El MCP de Atlassian, con `--scope local`.
   - El MCP de Neon, con `--scope local`: ver [neon.md](neon.md), paso 7. Usa el rol de solo lectura que ya existe, no hace falta crear otro.
4. Abrí el agente PM:

   ```bash
   claude --agent office:pm
   ```
