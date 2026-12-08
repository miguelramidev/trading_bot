# Base de datos en la nube (Neon)

- **Estado:** aprobado
- **Fecha:** 2026-12-08
- **Encargo:** TB-24. Pasar la base del bot a Neon (plan Free, São Paulo), con una rama `main` para el bot y otra `dev` para desarrollo, acceso de análisis de solo lectura para Claude y tests sin red con PGlite.

## Contexto

- Hoy la base es un Postgres 16 en Docker Compose (`db`, y `db-test` para tests). `src/db/schema.ts` está vacío y no hay migraciones (`_journal.json` sin entradas). Nada en el código se conecta todavía: `src/index.ts` solo valida el entorno.
- `drizzle.config.ts` usa `DATABASE_URL`, y lo exige aun para `db:generate`, que no se conecta. drizzle-kit carga dotenv por su cuenta (lee `.env` y respeta `DOTENV_CONFIG_PATH` y `DOTENV_CONFIG_OVERRIDE`), así que la base a la que apunta puede depender de variables que no se ven en el comando.
- La CI (`.github/workflows/ci.yml`) corre lint, typecheck y tests sin secretos ni base, con permisos `contents: read` y acciones fijadas por SHA. Las dos últimas corridas pasaron.
- La base técnica de este diseño es el informe verificado [docs/research/TB-24-base-de-datos-en-la-nube.md](../research/TB-24-base-de-datos-en-la-nube.md). No se repite acá.

## Alcance

**Incluye:** las variables de entorno, el cliente de base (`postgres.js` configurado para Neon), cómo se reconoce la cuota agotada, el flujo de migraciones en `dev` y `main`, el helper de tests con PGlite, la CI, el rol de solo lectura y el MCP, los pasos del CEO y los cambios en la documentación.

**Queda afuera:**
- Las tablas. Señales (incluidas las rechazadas, con su motivo y el contexto de mercado), bots abiertos con su resultado y el estado de riesgo diario se diseñan en el ticket de cada módulo, con dept-database.
- La caché de velas del backtest (TB-6). Solo se fija su ubicación: `data/candles/`, que ya está ignorada porque `.gitignore` tiene `data/`.
- El aviso por Telegram (TB-13). Acá solo queda el evento de log que TB-13 va a escuchar.
- El comportamiento de las señales sin base (decisión 2): se implementa en TB-12/TB-14, cuando existan las señales y el riesgo.
- El despliegue en el VPS (TB-21): ahí el `.env` del servidor apunta a `main`.
- Los respaldos periódicos con `pg_dump`: van en TB-25 (ver "Decisiones tomadas", 3).
- Postgres real en la CI. El CEO eligió PGlite. La rama `dev` de Neon funciona como prueba real antes de `main` (ver "Base de datos").

## Referentes

No hubo investigación de referentes: es configuración de infraestructura, no un producto. La base es el informe de proveedores citado en "Contexto".

## Entornos

| Entorno | Base | Archivo de entorno | Quién lo usa | Vuelta atrás |
|---|---|---|---|---|
| Desarrollo | Rama `dev` de Neon | `.env` | `pnpm dev`, `pnpm db:migrate`, agentes con permiso | En la consola de Neon, "Reset from parent" (copia `main` encima de `dev`) |
| Bot (papel o real) | Rama `main` de Neon | `.env.main` en la PC del CEO; `.env` en el VPS (TB-21) | `pnpm dev:main`, `pnpm db:migrate:main`, solo el CEO | Restaurar a un punto dentro de la ventana de 6 h (Free); revertir el PR del código |
| Sin internet | `db` de Docker Compose | `.env` con las URL locales | Cualquiera | No aplica |
| Tests y CI | PGlite en memoria | Ninguno | `pnpm test` | No aplica |

**Cómo se elige la rama:** por archivo, nunca por una variable que cambie el destino. Cada rama de Neon tiene su propio host, así que la rama la decide la URL. `.env` siempre apunta a `dev`, o a la base local. `.env.main` solo existe en la PC del CEO y ya está ignorado por la regla `.env.*` del `.gitignore`. Los scripts que terminan en `:main` cargan `.env.main` con `--env-file`, que falla si el archivo no existe. Eso solo no alcanza: con `--env-file`, Node da prioridad a las variables que ya trae la shell, y drizzle-kit además carga dotenv por su cuenta. Por eso cada script `:main` pasa primero por un guard (`src/db/main-guard.ts`) que falla si la shell trae alguna `DATABASE_URL*` o `DOTENV_CONFIG_*` (sin distinguir mayúsculas de minúsculas, porque en Windows las variables pueden venir en minúscula), y verifica que `.env.main` define `DATABASE_URL` y `DATABASE_URL_UNPOOLED`. Los comandos de migración y de check (`db:migrate`, `db:migrate:main`, `db:check`, `db:check:main`) muestran el host antes de conectar, y el bot lo registrará al arrancar cuando `src/index.ts` se conecte a la base (hoy no se conecta), siempre sin usuario ni contraseña, para saber a qué rama se conectan.

## Variables de entorno

| Variable | Qué es | Obligatoria | La lee |
|---|---|---|---|
| `DATABASE_URL` | Cadena **con pooler** (host `...-pooler...`), con `sslmode=verify-full` | Sí, para el bot | `src/config/env.ts` (Zod) |
| `DATABASE_URL_UNPOOLED` | Cadena **directa** (sin `-pooler`), con `sslmode=verify-full` | Solo para `db:migrate` | `drizzle.config.ts` |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Solo para el `db` de Compose | No | `docker-compose.yml` |
| ~~`DATABASE_URL_TEST`~~ | Se elimina: los tests usan PGlite | — | — |

Validación en `env.ts`:
- Si el host no es `localhost` ni `127.0.0.1`, la cadena tiene que traer `sslmode=verify-full`, y **solo** ese valor: `require` (o cualquier otro) se rechaza, porque en postgres.js `require` cifra pero no verifica el certificado. El error nombra la variable y dice exactamente eso. Neon usa certificados públicos, así que `verify-full` funciona sin configurar nada más.
- La misma regla vale para `DATABASE_URL_UNPOOLED`, que valida `drizzle.config.ts`.
- `channel_binding=require`, que trae la cadena de Neon, se deja como viene: postgres.js lo soporta (acepta `disable`, `prefer` y `require`). Todavía no se probó contra Neon; se comprueba en el paso 7 de las acciones del CEO.

`.env.example` (sin valores, con un comentario por línea):
- `DATABASE_URL=` (pooler de la rama `dev`, o `postgres://trading:trading@127.0.0.1:5432/trading_bot` para trabajar sin internet).
- `DATABASE_URL_UNPOOLED=` (directa de la misma rama; sin internet, la misma URL local).
- Las dos van vacías; una variable vacía cuenta como no definida, y el error la nombra.
- Un comentario con la regla: `.env` es `dev`, `.env.main` es `main` y solo lo tiene el CEO.
- Las demás variables (`POSTGRES_*`, `NODE_ENV`, `LOG_LEVEL`, `TELEGRAM_*`, `BINANCE_*`, `SYMBOLS`, `MODE`) siguen como están.

## Cliente de base (`src/db/client.ts`)

Es un módulo profundo: quien lo usa recibe un `db` de Drizzle y no tiene que saber nada del pooler, el SSL, el despertar de la compute ni la cuota. Su interfaz:

- `createDb(url, logger)` devuelve `{ db, run, close }`. Conecta recién con la primera consulta, porque postgres.js es perezoso. `run(op)` ejecuta una operación sobre la base con el reintento y el log de cuota; es el resultado de `createDbGuard(logger)`, que también se exporta.
- El tipo `Db` es el genérico `PgDatabase<..., typeof schema>`, compartido por postgres.js y PGlite. Los repositorios reciben un `Db`, y así los tests les pasan el de PGlite sin meterse por debajo de la interfaz.
- `classifyDbError(error)` devuelve `'quota' | 'connection' | 'other'`. `'quota'` corresponde al SQLSTATE `53000`.
- `checkMigrations(db)` compara las migraciones de `src/db/migrations/` con la tabla `drizzle.__drizzle_migrations`. Si falta alguna, falla con un mensaje claro. No aplica nada: solo verifica.
- Antes de comparar, valida el formato de `meta/_journal.json`; si está mal formado, falla con un mensaje que nombra el archivo, en vez de dar la base por al día.

Opciones de postgres.js:

| Opción | Valor | Por qué |
|---|---|---|
| `ssl` | La de la URL (`sslmode=verify-full`) | Viaja cifrado y con el certificado verificado |
| `max` | `2` | El bot escribe solo cuando hay un evento; el pooler de Neon hace el resto |
| `idle_timeout` | `20` s | Cierra las conexiones ociosas: no llega a usar una conexión que Neon ya cerró al dormir la compute |
| `max_lifetime` | `30 * 60` s | Recicla las conexiones aunque se usen seguido |
| `connect_timeout` | `15` s | Cubre el despertar y la latencia hasta São Paulo |
| `prepare` | `true` (el valor por defecto) | El pooler de Neon (PgBouncer ≥ 1.22) lo soporta. Con Supabase en modo transacción (puerto 6543) va `false` |
| `onnotice` | Al logger en `debug` | Sin ruido en la consola |

Reglas para que la compute pueda dormirse (van al CLAUDE.md):
- Transacciones cortas, una por evento (por ejemplo, guardar una señal con su contexto). Nunca una transacción abierta mientras se espera algo de la red; una conexión "idle in transaction" mantiene la compute encendida.
- Nada de consultas periódicas: ni keepalive, ni heartbeat, ni sondeo de la base. Los bots abiertos y el estado de riesgo del día viven en memoria; la base los guarda y se leen una sola vez, al arrancar.
- Por el pooler no se usan `SET`, `LISTEN`/`NOTIFY` ni advisory locks de sesión.

Errores:
- **`connection`:** se reintenta una vez, después de 2 s, **solo si el error ocurrió antes de enviar la consulta**: conexión rechazada, timeout de conexión, error de DNS o `57P03` (la compute se está despertando). Un corte a mitad de consulta (por ejemplo `ECONNRESET` o `57P01`) no se reintenta, porque la escritura pudo haberse aplicado y se duplicaría. Si no se reintenta o vuelve a fallar, se registra y el evento sigue su curso (ver "Decisiones tomadas", 2 y 4).
- **`quota`** (`53000`): log `error` con `event: 'db_quota_exceeded'` y sin la URL. Se registra como mucho una vez por hora, para no llenar el log. TB-13 escucha ese evento y avisa por Telegram.
- **`other`:** se registra con el código SQLSTATE y sin parámetros de la consulta.

## Base de datos y migraciones

- **Nada se migra solo.** El bot no aplica migraciones al arrancar. Cuando empiece a usar la base, va a llamar a `checkMigrations` al arrancar y, si falta alguna, va a terminar con un error que nombra `pnpm db:migrate:main`.
- **Generar:** `pnpm db:generate` no se conecta ni pide ninguna URL.
- **En `dev`:** `pnpm db:migrate` usa `DATABASE_URL_UNPOOLED` de `.env`. Lo corre el developer, solo si el encargo lo permite, o el CEO, antes de mergear el PR que trae la migración. Es la prueba contra un Neon real.
- **En `main`:** `pnpm db:migrate:main` usa `.env.main`, después de pasar el guard. Lo corre solo el CEO, después del merge y antes de arrancar la versión nueva del bot.
- **Compatibilidad:** las migraciones se hacen en dos pasos, primero expandir y después contraer. La migración que entra con un PR no puede romper el código que está corriendo: columnas nuevas nulas o con valor por defecto, y nada de borrar ni renombrar en el mismo PR que deja de usar la columna.
- **Si falla en `dev`:** no se mergea. Se corrige la migración y se hace "Reset from parent" en `dev`.
- **Si falla en `main`:** drizzle-kit aplica cada migración en una transacción, así que la base queda en la migración anterior. El bot viejo sigue andando, porque la migración es compatible. Si una migración ya aplicada rompe datos, se restaura `main` a un punto anterior desde la consola de Neon. En Free la ventana es de solo 6 h; para lo que quede afuera de esa ventana están los respaldos semanales de TB-25.
- **PR abandonado con una migración ya aplicada en `dev`:** se hace "Reset from parent" en `dev`.

## Tests con PGlite

- **Dependencia:** `@electric-sql/pglite`, como dependencia de desarrollo.
- **Helper:** `tests/helpers/db.ts` exporta `createTestDb()`, que devuelve `{ db, close }`:
  1. Crea `new PGlite()` en memoria.
  2. Arma `drizzle(client, { schema })` con `drizzle-orm/pglite`.
  3. Aplica `migrate(db, { migrationsFolder: 'src/db/migrations' })` con `drizzle-orm/pglite/migrator`. Son las mismas migraciones que van a Neon.
- **Uso:** una instancia por archivo de test (`beforeAll`), cerrada en `afterAll`. Dentro del archivo, cada test limpia con `TRUNCATE`. Se necesita así porque PGlite es de una sola conexión.
- **Plan B, si el migrador de PGlite falla:** el helper lee los `.sql` del journal en orden, los parte por `--> statement-breakpoint` y los ejecuta con `client.exec`. Sigue siendo el mismo SQL que va a Neon. Lo decide el developer de backend y lo deja escrito en el PR.
- **Versión:** el primer test registra `select version()` de PGlite (confirmada: PGlite 0.6.2 trae Postgres 19, según `select version()`). Neon y Compose quedan en Postgres 16. Lo que PGlite acepte y la 16 no, falla al migrar en `dev` antes de llegar a `main`.
- **Se eliminan:** `DATABASE_URL_TEST` de `env.ts` y de `.env.example`, y el servicio `db-test` de `docker-compose.yml`. Nadie más los usa. El servicio `db` queda para trabajar sin internet.

## CI

- No cambia nada funcional: sigue sin secretos, sin base real y con `contents: read`. PGlite corre dentro del proceso de Vitest.
- Se actualiza el comentario de la línea 4 de `ci.yml`, que hoy dice que hay que agregar un service container de Postgres: ahora los tests de base usan PGlite y no hace falta.
- La CI nunca recibe cadenas de Neon. Ningún workflow corre migraciones.

## Acceso de análisis (solo lectura)

El MCP lee la rama **`main`**: ahí se crea el rol `claude_readonly` (paso 4 de las acciones del CEO). Dos candados:
1. **El rol `claude_readonly`**, con solo `SELECT` y transacciones de solo lectura por defecto. Es la barrera real: la impone el motor de la base.
2. **El MCP oficial de Neon** con `readonly=true` y `roleName=claude_readonly`, configurado con alcance local: queda en la configuración del usuario para este proyecto y no va a git.

Las consultas del MCP también despiertan la compute y consumen CU-horas. El `statement_timeout` del rol corta las consultas largas.

## Acciones del CEO (en orden)

1. **Crear el proyecto en Neon:** plan Free, región **AWS São Paulo (`aws-sa-east-1`)**, **Postgres 16**, nombre `trading-bot`. Activar la verificación en dos pasos de la cuenta.
2. **Fijar la compute:** en la rama `main`, en Compute, mínimo y máximo **0,25 CU**, sin autoescalado. El "scale to zero" de 5 minutos se deja como está (en Free no se puede apagar).
3. **Crear la rama `dev`** desde `main` (Branches, New branch, nombre `dev`). Ponerle también 0,25 CU fijos.
4. **Crear el rol de solo lectura** en la rama `main`, desde el SQL Editor con el rol dueño (`neondb_owner`) y la base `neondb`. La contraseña la inventa el CEO en el editor y no la escribe en ningún otro lado:
   ```sql
   CREATE ROLE claude_readonly WITH LOGIN PASSWORD '<contraseña larga elegida por el CEO>';
   ALTER ROLE claude_readonly SET default_transaction_read_only = on;
   ALTER ROLE claude_readonly SET statement_timeout = '15s';
   GRANT CONNECT ON DATABASE neondb TO claude_readonly;
   GRANT USAGE ON SCHEMA public TO claude_readonly;
   GRANT SELECT ON ALL TABLES IN SCHEMA public TO claude_readonly;
   ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public GRANT SELECT ON TABLES TO claude_readonly;
   ```
   Comprobarlo, en el mismo editor:
   ```sql
   SELECT pg_has_role('claude_readonly', 'neon_superuser', 'member'); -- tiene que dar false
   ```
   La línea de `ALTER DEFAULT PRIVILEGES` hace que las tablas que creen las migraciones futuras (corridas como `neondb_owner`) se puedan leer sin repetir el `GRANT`.
5. **Bloquear `main` para los agentes,** antes de crear `.env.main`. A mano, en `C:\dev\trading_bot\.claude\settings.local.json`, agregar a `permissions.deny` (sin borrar lo que ya haya):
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
   Es una barrera **parcial, no absoluta**: las reglas comparan el texto del comando, y uno escrito de otra forma puede pasar. El guard de los scripts `:main` (`src/db/main-guard.ts`) solo revisa el entorno: protege contra usar otra base por error (variables de la terminal, también en minúscula en Windows), no contra los agentes, que corren en la misma PC y carpeta que `.env.main`. Contra los agentes, la barrera son estas reglas `deny`, que son parciales; por eso la regla de la oficina es que los comandos `:main` los corre solo el CEO.
   No se crea `.claude/settings.json`: la oficina está en modo local y los permisos los edita solo el CEO.
6. **Cargar las variables:** de Connect, en la rama `dev`, con el rol `neondb_owner`, copiar la cadena "Pooled" en `DATABASE_URL` y la cadena directa en `DATABASE_URL_UNPOOLED`, ambas en `.env`. Hacer lo mismo con la rama `main` en un archivo nuevo, `.env.main`. En las cuatro cadenas, cambiar `sslmode=require` por `sslmode=verify-full` (con `require` el bot no arranca). `channel_binding=require` se deja como viene. Ninguna cadena pasa por el chat.
7. **Aplicar las migraciones y verificar:** `pnpm db:migrate`, `pnpm db:check`, `pnpm db:migrate:main` y `pnpm db:check:main`. `db:migrate` muestra el host antes de conectar y `db:check` después, junto con la versión de Postgres y el estado de las migraciones: confirmar que es el de la rama esperada. Es la primera prueba de `channel_binding=require` contra Neon: si la conexión falla por ese parámetro, no quitarlo; avisar con el mensaje de error (sin la cadena) para revisarlo antes de seguir con `main`.
8. **Conectar el MCP** desde la terminal, en `C:\dev\trading_bot`. El `projectId` está en Settings del proyecto y no es secreto:
   ```
   claude mcp add --transport http --scope local neon "https://mcp.neon.tech/mcp?readonly=true&projectId=<projectId>&roleName=claude_readonly"
   ```
   Después, en Claude Code, `/mcp`, elegir `neon`, hacer el login OAuth y, si lo ofrece, elegir el alcance de solo lectura. Las consultas van a la rama `main`, donde está el rol.
9. **Verificar que el MCP no puede escribir.** Pedirle a Claude, por el MCP y sobre la rama `main`:
   - `SELECT current_user;` tiene que dar `claude_readonly`.
   - `CREATE TABLE claude_probe (x int);` tiene que fallar ("read-only transaction" o "permission denied").
   - `SET default_transaction_read_only = off; CREATE TABLE claude_probe (x int);` tiene que seguir fallando ("permission denied"; ahí actúa el `GRANT`).
   - Pedirle que cree una rama: tiene que rechazarlo (`readonly=true`).

   Si algo de esto funciona, quitar el MCP (`claude mcp remove neon -s local`) y avisar.
10. **Plan B del rol, si el paso 9 falla porque el MCP no puede conectarse con un rol creado por SQL.** Neon no guarda la contraseña de esos roles, y esto no está confirmado. Hacer lo siguiente:
    - Borrar el rol: `DROP ROLE claude_readonly;`.
    - Crearlo desde la consola, en la rama `main` (Roles, New role, `claude_readonly`) y ejecutar `REVOKE neon_superuser FROM claude_readonly;`.
    - Repetir desde la segunda línea del SQL del paso 4.
    - Repetir el paso 9.
11. **Medir el consumo** la primera semana: en la consola de Neon, Monitoring o Usage, mirar las CU-horas una vez por día.

## Seguridad

- Ningún secreto en git, en el chat ni en los logs. El cliente registra solo el host. `.env` y `.env.main` están ignorados (`.env`, `.env.*`).
- Fuera de local, la conexión exige `sslmode=verify-full` en las dos cadenas (`DATABASE_URL` en `env.ts`, `DATABASE_URL_UNPOOLED` en `drizzle.config.ts`); `require` se rechaza.
- Lo que usa `main` es solo del CEO. Contra errores de entorno (variables que trae la terminal, también en minúscula en Windows), la protección es el guard (`src/db/main-guard.ts`): corta cualquier script `:main` si la shell trae `DATABASE_URL*` o `DOTENV_CONFIG_*`, o si `.env.main` no define las dos variables. El guard no protege contra los agentes, que corren en la misma PC y carpeta que `.env.main`. Contra ellos, la única barrera son las reglas que el CEO agrega a mano en su `.claude/settings.local.json`, en `permissions.deny` (paso 5 de sus acciones). Esas reglas son **parciales, no absolutas**: comparan texto, y un comando escrito de otra forma puede pasar. Por eso los comandos `:main` los corre solo el CEO. No se crea `.claude/settings.json`: la oficina está en modo local y los permisos los edita el CEO.
- El análisis usa un rol distinto del bot (`claude_readonly`) y con solo `SELECT`. Si se filtra una cadena del bot (`DATABASE_URL` o `DATABASE_URL_UNPOOLED`, de `dev` o de `main`), el CEO resetea la contraseña del rol de esa cadena en la consola de Neon (Roles, Reset password) y actualiza el archivo que corresponda (`.env` para `dev`, `.env.main` para `main`). Si sospecha del acceso de análisis, revoca el OAuth del MCP en su cuenta de Neon.
- El plan Free no tiene lista de IPs permitidas: la protección es la contraseña y el TLS verificado.
- No hay datos personales: son datos de mercado y señales propias.

## Observabilidad

- Antes de conectar (comandos de migración y check) y al conectar (bot): un log `info` con el host. Nunca la URL completa.
- Con `53000`: `event: 'db_quota_exceeded'` (`error`, como mucho una vez por hora). TB-13 lo pasa a Telegram.
- Errores de conexión que siguen después del reintento, o cortes a mitad de consulta (que no se reintentan): `warn`, con el código.
- Consumo: el CEO lo mira en la consola de Neon (paso 11). No se agrega ninguna herramienta.

## Costos

- **Neon Free: US$0.** Cuenta de referencia: cada despertar son unos 5 min a 0,25 CU, o sea unas 0,021 CU-horas. Las 100 CU-horas del mes alcanzan para unos **4.800 despertares, unos 160 por día**. Escribiendo solo cuando hay un evento y sin consultas periódicas, el bot queda muy por debajo. Las consultas del MCP suman.
- **Almacenamiento:** muy por debajo de 1 GB, porque las velas no van a la base.
- **CI:** sin cambios. PGlite suma alrededor de 1 s por archivo de test de base.
- **Respaldos (TB-25):** US$0; el `pg_dump` lo corre el CEO.
- **Si se agota la cuota:** el bot se queda sin base hasta fin de mes. La salida es pasar a Launch (unos US$6 a 7 por mes según el informe, probablemente menos con este uso) o al plan B (Supabase Free).

## Cómo volver atrás

- **A la base local:** poner las URL de `127.0.0.1:5432` en `.env`, correr `docker compose up -d db` y `pnpm db:migrate`. Los datos de Neon no se copian solos; hace falta `pg_dump`.
- **A Supabase (plan B):** cambiar las dos URL. Si se usa su pooler en modo transacción (puerto 6543), el cliente necesita `prepare: false`: es una línea en `src/db/client.ts`. Sigue valiendo solo `sslmode=verify-full`; si su certificado no se valida, aceptar otro valor es una decisión nueva del CEO.
- **El código:** revertir el PR de TB-24. Vuelve `DATABASE_URL_TEST` y hay que reponer `db-test` en Compose.
- **El MCP:** `claude mcp remove neon -s local`, revocar el acceso OAuth en la cuenta de Neon y, en la consola, sobre la rama `main`: `REVOKE ALL ON ALL TABLES IN SCHEMA public FROM claude_readonly; ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public REVOKE SELECT ON TABLES FROM claude_readonly; REVOKE USAGE ON SCHEMA public FROM claude_readonly; REVOKE CONNECT ON DATABASE neondb FROM claude_readonly; DROP ROLE claude_readonly;`.

## Cambios en la documentación (los hace dept-docs; acá no se editan)

- **`CLAUDE.md`:**
  - Stack: "Postgres 16 en Neon (plan Free, São Paulo; ramas `main` y `dev`); Docker Compose solo para trabajar sin internet".
  - Estructura: la línea de `market/` pasa a decir "velas en memoria, relleno de huecos, caché local de velas para el backtest (`data/candles/`)". Ya no "guardado en Postgres".
  - Comandos: `docker compose up -d db` pasa a ser opcional. Se agregan `pnpm db:check` y se aclara que los comandos `:main` los corre solo el CEO. `candles:sync` escribe en la caché local, no en la base.
  - Tests: "los de base de datos usan PGlite (`tests/helpers/db.ts`)", en lugar del contenedor `db-test`.
  - Una regla nueva: la base se escribe solo cuando hay un evento, con transacciones cortas, sin consultas periódicas y sin migraciones al arrancar.
- **`README.md`:**
  - Línea 20: "registro en Postgres (Neon)".
  - Línea 28: Docker pasa a ser opcional.
  - Líneas 38 y 39: la puesta en marcha con Neon (copiar `.env.example`, pegar las cadenas de `dev`, `pnpm db:migrate`, `pnpm db:check`) y, como alternativa, Compose.
  - Un párrafo sobre el MCP de solo lectura que remite a este diseño.
- **`docs/project-map.md`:**
  - `docker-compose.yml` queda solo con `db`.
  - Se agregan `src/db/client.ts`, `src/db/check.ts`, `src/db/main-guard.ts`, `tests/helpers/db.ts` y `data/candles/` (caché local, ignorada).
  - Scripts: se suman `db:check`, `db:check:main`, `db:migrate:main` y `dev:main`.
- **`docs/binance.md`, línea 13:** "rellenar las velas que falten desde la última guardada" pasa a "pedir al arrancar las velas necesarias para los indicadores; para el backtest, completar la caché local".
- **`docs/glossary.md`:** no hay términos de negocio nuevos.

## Plan de implementación

Todo va en la rama `task/TB-24-base-de-datos-en-la-nube-neon`, en este orden. Cada parte se prueba sola.

**Orden estricto: backend → DevOps → docs, nunca a la vez.** Backend y DevOps tocan los dos el mismo `package.json` (y `pnpm-lock.yaml`), así que DevOps empieza recién cuando backend terminó, y docs al final, cuando los comandos y archivos ya existen.

**1. Backend (dept-backend):**
- `package.json`: agregar `@electric-sql/pglite` a `devDependencies` y el script `db:check` (`tsx --env-file-if-exists=.env src/db/check.ts`). Actualizar `pnpm-lock.yaml` con `pnpm install`.
- `src/config/env.ts`: quitar `DATABASE_URL_TEST` y agregar la regla de `sslmode` (solo `verify-full`) para hosts que no son locales.
- `src/config/env.test.ts`: una URL remota sin `sslmode` falla y nombra la variable; con `require` falla; con `verify-full` pasa; una URL local sin `sslmode` pasa.
- `src/db/client.ts`: `createDb`, el tipo `Db`, `classifyDbError` (con el reintento solo para errores previos a enviar la consulta y el log limitado de `53000`) y `checkMigrations` (con la validación del journal).
- `src/db/client.test.ts`: `classifyDbError` con errores falsos (`53000`, `ECONNREFUSED`, `57P03`, `ECONNRESET`, `57P01`, `23505`); se reintentan `ECONNREFUSED` y `57P03`, no `ECONNRESET` ni `57P01`.
- `src/db/check.ts`: conecta, muestra el host después de conectar, registra `version()` y `current_user`, corre `checkMigrations` y cierra. Termina en 0 o en 1.
- `tests/helpers/db.ts`: `createTestDb()`.
- `tests/db/migrations.test.ts`: PGlite aplica las migraciones (hoy ninguna), `checkMigrations` pasa, registra la versión de PGlite, y `checkMigrations` falla si se le pasa una carpeta con una migración de prueba sin aplicar (fixture en `tests/fixtures/migrations/`).
- `src/index.ts` no cambia: todavía no hay eventos que escribir, y `tests/index.test.ts` sigue sin red.

**2. DevOps (dept-devops), después de backend:**
- `drizzle.config.ts`: usa `DATABASE_URL_UNPOOLED`, con la misma regla de `sslmode=verify-full` que `env.ts`. `dbCredentials` y el error solo cuando el comando no es `generate`; el mensaje nombra la variable.
- `src/db/main-guard.ts`: falla si la shell trae alguna `DATABASE_URL*` o `DOTENV_CONFIG_*`, y verifica que `.env.main` define `DATABASE_URL` y `DATABASE_URL_UNPOOLED`.
- `package.json`, scripts:
  - `db:migrate`: `node --env-file-if-exists=.env ./node_modules/drizzle-kit/bin.cjs migrate`.
  - `db:migrate:main`: primero el guard y después lo mismo que `db:migrate`, con `--env-file=.env.main`.
  - `db:check:main`: el guard y después `tsx --env-file=.env.main src/db/check.ts`.
  - `dev:main`: el guard y después `tsx --env-file=.env.main src/index.ts`.
  - `db:migrate` y `db:migrate:main` muestran el host antes de conectar.
  - Antes de fijar las rutas, comprobar la del binario de drizzle-kit.
- `.env.example`: las variables y los comentarios de "Variables de entorno".
- `docker-compose.yml`: quitar `db-test` y actualizar el comentario del encabezado (`db` solo para trabajar sin internet).
- `.github/workflows/ci.yml`: solo el comentario de la línea 4.
- No toca `.claude/`: las reglas `deny` las agrega el CEO (paso 5 de sus acciones).

**3. Documentación (dept-docs), después de DevOps:** la lista de "Cambios en la documentación".

**4. CEO:** "Acciones del CEO", después del merge, o antes si quiere probar `dev` desde la rama. El paso 5 (reglas `deny`) va siempre antes de crear `.env.main`.

**QA:** `pnpm lint`, `pnpm typecheck` y `pnpm test` sin `.env` ni Docker. Revisar que `git grep -n "DATABASE_URL_TEST\|db-test"` no deje nada vivo.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| Se agotan las 100 CU-horas y el bot se queda sin base | Escribir solo cuando hay un evento, sin sondeos, compute fija en 0,25 CU, aviso con `53000` y medición la primera semana. La salida es Launch o Supabase |
| El MCP no conecta con un rol creado por SQL | Paso 10 (rol de consola más `REVOKE neon_superuser`), verificado en el paso 9 |
| `readonly=true` no bloquea todo en `run_sql` | El rol solo tiene `SELECT`: el motor rechaza la escritura igual (paso 9, tercera prueba) |
| El migrador de PGlite no aplica nuestras migraciones | Plan B del helper (los mismos `.sql` con `exec`) |
| PGlite 0.6.2 (Postgres 19, comprobado con `select version()`) acepta SQL que Postgres 16 no | Toda migración pasa por `dev` en Neon antes de `main` |
| `channel_binding=require` falla contra Neon (postgres.js lo soporta, pero no se probó contra Neon) | Se prueba primero en `dev` (paso 7); si falla, se avisa y se revisa antes de tocar `main` |
| Una migración rompe datos en `main` y la ventana de 6 h ya pasó | Expandir y contraer, probar en `dev`, y el respaldo semanal de TB-25 |
| El bot reinicia sin base y pierde los límites diarios | Al arrancar sin base no emite señales hasta leer el estado de riesgo del día (decisión 2, TB-12/TB-14) |
| Un reintento duplica una escritura | Solo se reintentan errores previos a enviar la consulta; las escrituras de TB-12/TB-14 llevan clave única con `ON CONFLICT DO NOTHING` (decisión 4) |
| Un agente usa `main` por error | El guard `src/db/main-guard.ts` corta los scripts `:main` si la shell trae `DATABASE_URL*` o `DOTENV_CONFIG_*` (también en minúscula en Windows): protege contra usar otra base por error, no contra los agentes, que corren en la misma PC y carpeta que `.env.main`. Contra ellos, la barrera son las reglas `deny` del paso 5, parciales (comparan texto); por eso los comandos `:main` los corre solo el CEO |

## Decisiones tomadas

1. **Postgres 16 en Neon,** igual que el CLAUDE.md y Compose.
2. **Sin base, mientras el bot corre, las señales salen igual** con la nota "no se pudo registrar": el estado de riesgo del día está en memoria, así que la regla 3 se sigue cumpliendo. **Al arrancar sin base, el bot no emite señales** hasta poder leer el estado de riesgo del día desde la base, para no reiniciar los límites diarios (regla 3). Se implementa cuando existan las señales y el riesgo (TB-12/TB-14); TB-24 no lo programa.
3. **Respaldos de `main`:** ticket aparte, TB-25 "[Operación] Respaldo semanal de la base main", con un `pg_dump` semanal que corre el CEO, guardado fuera de git. Gratis.
4. **Escrituras idempotentes:** las escrituras de TB-12/TB-14 (señales, bots abiertos, estado de riesgo) llevan una clave única e insertan con `ON CONFLICT DO NOTHING`, para que un reintento o un evento repetido no dupliquen filas. El cliente igual reintenta solo errores previos a enviar la consulta.
