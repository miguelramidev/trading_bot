# Conectar la base en Neon

Guía para dejar la base del bot en Neon (Postgres 16, plan Free), con una rama `dev` para trabajar y una rama `main` para el bot, y un acceso de solo lectura para que Claude pueda consultar. Es para el CEO: algunos pasos se hacen en la consola de Neon y otros en la terminal.

El porqué de cada decisión está en el [diseño de TB-24](design/TB-24-base-de-datos-en-la-nube.md). Si estás configurando otra PC y el proyecto de Neon ya existe, no repitas esta guía: seguí [setup.md](setup.md).

## Antes de empezar

- Una cuenta de Neon. Activá la verificación en dos pasos.
- El repo clonado y `pnpm install` hecho (ver [setup.md](setup.md)).
- Ninguna cadena de conexión ni contraseña se pega en el chat, en git ni en un documento. Solo van en `.env` y `.env.main`, que git ignora.
- En esta guía, `<...>` es un valor tuyo: no lo copies tal cual.

## Qué rama usa cada archivo

| Archivo | Rama de Neon | Quién lo usa |
|---|---|---|
| `.env` | `dev` | `pnpm dev`, `pnpm db:migrate`, `pnpm db:check` |
| `.env.main` | `main` | `pnpm dev:main`, `pnpm db:migrate:main`, `pnpm db:check:main`. Solo el CEO, solo en su PC |

La rama la decide la cadena del archivo, nunca una variable de la terminal.

## 1. Crear el proyecto

1. En la consola de Neon, creá un proyecto con estos valores:
   - Plan: **Free**.
   - Región: **AWS São Paulo** (`aws-sa-east-1`).
   - Versión de Postgres: **16**.
   - Nombre: `trading-bot`.
2. En la rama `main`, entrá a Compute y poné mínimo y máximo en **0,25 CU**, sin autoescalado. El "scale to zero" de 5 minutos se deja como está: en Free no se puede apagar.

## 2. Crear la rama `dev`

1. En Branches, elegí New branch, con `main` como origen y el nombre `dev`.
2. En Compute de `dev`, poné también **0,25 CU** fijos.

Si una migración falla en `dev` o se abandona un PR con una migración ya aplicada, usá "Reset from parent" en `dev`: copia `main` encima.

## 3. Crear el rol de solo lectura

Este rol es lo que usa el MCP de Neon (paso 7). Solo puede hacer `SELECT`.

1. En la consola, abrí el SQL Editor de la rama `main`, con el rol `neondb_owner` y la base `neondb`.
2. Ejecutá este SQL. Inventá la contraseña en el editor y no la escribas en ningún otro lado:

   ```sql
   CREATE ROLE claude_readonly WITH LOGIN PASSWORD '<contraseña larga elegida por vos>';
   ALTER ROLE claude_readonly SET default_transaction_read_only = on;
   ALTER ROLE claude_readonly SET statement_timeout = '15s';
   GRANT CONNECT ON DATABASE neondb TO claude_readonly;
   GRANT USAGE ON SCHEMA public TO claude_readonly;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO claude_readonly;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO claude_readonly;
   ```

   La última línea hace que las tablas que creen las migraciones futuras también se puedan leer.
3. Comprobá que el rol no es superusuario de Neon:

   ```sql
   SELECT pg_has_role('claude_readonly', 'neon_superuser', 'member');
   ```

   Tiene que dar `false`.

## 4. Bloquear `main` para los agentes

Hacelo **antes** de crear `.env.main`.

1. Abrí `.claude/settings.local.json` de la carpeta del proyecto.
2. En `permissions.deny`, agregá estas reglas, sin borrar las que ya haya:

   ```json
   "Bash(pnpm db:migrate:main*)",
   "Bash(pnpm db:check:main*)",
   "Bash(pnpm dev:main*)",
   "Bash(pnpm run *:main*)",
   "Bash(pnpm -s *:main*)",
   "Bash(*.env.main*)",
   "Bash(*DOTENV_CONFIG*)",
   "Read(./**/.env.main)"
   ```

Estas reglas son una barrera **parcial**: comparan el texto del comando, y uno escrito de otra forma puede pasar. Por eso los comandos `:main` los corrés solo vos. No crees `.claude/settings.json`: la oficina está en modo local y los permisos los editás solo vos.

## 5. Cargar las cadenas

1. Copiá el archivo de ejemplo:

   ```bash
   cp .env.example .env
   ```

2. En la consola de Neon, abrí Connect en la rama `dev`, con el rol `neondb_owner`:
   - La cadena **Pooled** (el host tiene `-pooler`) va en `DATABASE_URL`.
   - La cadena **directa** (sin `-pooler`) va en `DATABASE_URL_UNPOOLED`.
3. Repetí con la rama `main` en un archivo nuevo, `.env.main`, con las mismas dos variables.
4. En las cuatro cadenas, cambiá `sslmode=require` por `sslmode=verify-full`. Con `require` el bot no arranca ni migra: falla antes de conectar.
5. Dejá `channel_binding=require` como viene. No lo quites.

El formato de cada cadena es este (valores de ejemplo, no reales):

```
DATABASE_URL=postgres://<usuario>:<contraseña>@<host>-pooler.sa-east-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require
DATABASE_URL_UNPOOLED=postgres://<usuario>:<contraseña>@<host>.sa-east-1.aws.neon.tech/neondb?sslmode=verify-full&channel_binding=require
```

## 6. Aplicar las migraciones y comprobar

Cada comando por separado. Empezá por `dev`:

```bash
pnpm db:migrate
```

`pnpm db:migrate` imprime `db:migrate: host <host>` antes de conectar: ahí confirmás que es la rama correcta (`dev` o `main`).

```bash
pnpm db:check
```

`pnpm db:check` conecta y muestra el host después de conectar, en un log JSON de Pino con los campos `host`, `version` y `user`. Verifica que no falte ninguna migración. Termina en 0 si todo está bien y en 1 si no. Confirmá en el host que es el de la rama `dev`.

Después, con la rama `main` (los corrés solo vos, desde una terminal que no tenga variables `DATABASE_URL*` ni `DOTENV_CONFIG_*`):

```bash
pnpm db:migrate:main
```

Igual que `pnpm db:migrate`, imprime `db:migrate: host <host>` antes de conectar: confirmá que es el host de la rama `main`.

```bash
pnpm db:check:main
```

Los comandos `:main` pasan primero por un guard que falla si la terminal trae variables `DATABASE_URL*` o `DOTENV_CONFIG_*` (también en minúscula), o si `.env.main` no define `DATABASE_URL` y `DATABASE_URL_UNPOOLED`. Si falla, el mensaje dice qué quitar; abrí una terminal nueva.

Es la primera prueba de `channel_binding=require` contra Neon. Si la conexión falla por ese parámetro, no lo quites: avisá con el mensaje de error, sin la cadena, antes de seguir con `main`.

Las migraciones nunca se aplican solas: ni el bot ni la CI las corren. Cuando un PR trae una migración, la probás en `dev` con `pnpm db:migrate` antes de mergear, y en `main` con `pnpm db:migrate:main` después del merge y antes de arrancar la versión nueva.

## 7. Conectar el MCP de Neon (solo lectura)

Con el MCP, Claude Code puede consultar la rama `main` sin poder escribir.

1. Copiá el `projectId` de Settings del proyecto en Neon. No es un secreto.
2. En la terminal, en la carpeta del proyecto:

   ```bash
   claude mcp add --transport http --scope local neon "https://mcp.neon.tech/mcp?readonly=true&projectId=<projectId>&roleName=claude_readonly"
   ```

   Con `--scope local` la configuración queda en tu usuario para este proyecto y no va a git.
3. En Claude Code, corré `/mcp`, elegí `neon`, hacé el login OAuth y, si lo ofrece, elegí el alcance de solo lectura.

Las consultas del MCP también despiertan la base y gastan cuota.

## 8. Verificar que el MCP no escribe

Pedile a Claude, por el MCP y sobre la rama `main`:

1. `SELECT current_user;` tiene que dar `claude_readonly`.
2. `CREATE TABLE claude_probe (x int);` tiene que fallar ("read-only transaction" o "permission denied").
3. `SET default_transaction_read_only = off; CREATE TABLE claude_probe (x int);` tiene que seguir fallando ("permission denied").
4. Que cree una rama: tiene que rechazarlo.

Si alguna de las cuatro funciona, quitá el MCP y avisá:

```bash
claude mcp remove neon -s local
```

## Si el MCP no puede conectarse con el rol (plan B)

Neon no guarda la contraseña de los roles creados por SQL, y no está confirmado que el MCP pueda usarlos. Si el paso 8 falla por eso:

1. Borrá el rol, en el SQL Editor de `main`:

   ```sql
   DROP ROLE claude_readonly;
   ```

2. Creá el rol desde la consola, en la rama `main` (Roles, New role, `claude_readonly`), y ejecutá:

   ```sql
   REVOKE neon_superuser FROM claude_readonly;
   ```

3. Repetí el SQL del paso 3 desde `ALTER ROLE claude_readonly SET default_transaction_read_only = on;` (la segunda línea).
4. Repetí el paso 8.

## Mirar el consumo

El plan Free da 100 CU-horas por mes. La primera semana, mirá el consumo una vez por día: en la consola de Neon, Monitoring o Usage. Cada vez que la base se despierta gasta unas 0,021 CU-horas (5 minutos a 0,25 CU), así que alcanza para unos 160 despertares por día. El bot escribe solo cuando hay un evento y no hace consultas periódicas, por lo que queda muy por debajo.

Si la cuota se agota, el bot registra el evento `db_quota_exceeded` en el log y se queda sin base hasta fin de mes. Las salidas son pasar al plan Launch de Neon o a Supabase Free.

## Si se filtra una cadena

Reseteá la contraseña del rol de esa cadena en la consola (Roles, Reset password) y actualizá el archivo que corresponda: `.env` para `dev`, `.env.main` para `main`. Si sospechás del acceso de análisis, revocá el acceso OAuth del MCP en tu cuenta de Neon.

## Si algo falla

- **El comando falla antes de conectar y nombra la variable:** falta la cadena o no tiene `sslmode=verify-full` (con `require` no se acepta).
- **Un comando `:main` dice "Comando :main bloqueado":** la terminal trae variables `DATABASE_URL*` o `DOTENV_CONFIG_*`, o `.env.main` no existe o le falta una de las dos cadenas. Abrí una terminal nueva.
- **La primera conexión tarda:** la base estaba dormida y se está despertando. Probá de nuevo.
