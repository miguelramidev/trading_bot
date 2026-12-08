# Base Postgres en la nube para el bot (TB-24): Neon, alternativas, PGlite y MCP de solo lectura

- **Fecha:** 2026-12-08
- **Pedido por:** TB-24
- **Profundidad:** normal

## Respuesta corta
- **Proveedor: Neon, región `aws-sa-east-1` (São Paulo), la única de Sudamérica [3].** Empezar en el plan Free; pasar a Launch (pago por uso, sin mínimo mensual) si el bot agota las 100 CU-horas o si se quiere historial de restauración de 7 días.
- **Costo 24/7:** con la compute más chica (0,25 CU) siempre encendida, Launch cuesta unos **US$19,4/mes** (cómputo 182,5 CU-h × 0,106 + ~0,1 GB × 0,35). Con scale to zero y escrituras cada 15 min, la estimación es de **~US$6–7/mes** en Launch, y puede caber en Free (ver riesgo abajo). Son cuentas mías, no mediciones.
- **Drizzle + postgres.js contra Neon por TCP con SSL funciona** (Drizzle lo lista como opción para Node "serverful") [8]. No hace falta `@neondatabase/serverless`. La app usa la cadena con `-pooler`; `drizzle-kit migrate` usa la cadena directa [5][9].
- **PGlite sirve para los tests** (`drizzle-orm/pglite`), con límites (conexión única, versión de Postgres no confirmada). Recomiendo PGlite como base de los tests y, si se quiere seguridad extra, un Postgres real solo en CI.
- **MCP de solo lectura:** usar los dos candados juntos. Un rol Postgres con solo `SELECT` (la barrera real) más `?readonly=true` y `?roleName=` en el MCP de Neon. Las API keys de Neon no tienen versión de solo lectura [7].

## Hallazgos

### 1. Neon hoy (página de planes con fecha "última actualización 2026-12-07")
| | Free | Launch | Scale |
|---|---|---|---|
| Precio | US$0 | pago por uso, sin mínimo (facturas < US$0,50 no se cobran) | pago por uso |
| Cómputo | 100 CU-h por proyecto/mes | US$0,106/CU-h | US$0,222/CU-h |
| Almacenamiento | 1 GB por proyecto (20 GB en total) | US$0,35/GB-mes | igual |
| Proyectos / ramas | 100 / 10 por proyecto | 100 / 10 (extra US$1,50/rama-mes) | 1.000 / 25 |
| Autoescalado máx. | 2 CU | 16 CU | 16 CU |
| Scale to zero | a los 5 min, **no se puede apagar** | 5 min, se puede apagar | 1 min a 1 semana, o siempre encendido |
| Ventana de restauración | 6 h (1 GB de cambios) | hasta 7 días (US$0,20/GB-mes) | hasta 30 días |
| Transferencia | 5 GB/mes | 500 GB, luego US$0,09/GB | igual |

Fuentes [1][2]. Confianza **alta** (dos páginas oficiales coinciden).

- **Conexiones:** hasta 10.000 conexiones por el pooler (PgBouncer en modo transacción) en todos los planes [1][5].
- **Si se agotan las 100 CU-h en Free**, el proyecto queda suspendido hasta el próximo período o hasta pasar a un plan pago [1]. En este caso el bot se queda sin base. Las conexiones fallan con SQLSTATE `53000`: el bot debe reconocer ese código y avisar por Telegram.
- **Despertar:** "unos cientos de milisegundos"; tras más de 7 días inactivo puede tardar algo más (sin cifra) [4][6].
- **Regiones:** AWS US-East-1/2, US-West-2, EU Frankfurt/Londres, Singapur, Sídney y **São Paulo (`aws-sa-east-1`)**. Azure ya no admite proyectos nuevos. La región no se puede cambiar después: habría que migrar [3]. La latencia desde Paraguay no figura en las fuentes (inferencia: São Paulo es la más cercana).
- **Backups:** en Free solo 6 h de historial; no hay copias a largo plazo. Free incluye 1 snapshot manual; Launch, 100 [2]. Para datos que se pueden volver a bajar de Binance (velas) alcanza; las señales y resultados propios son lo único insustituible, así que conviene un `pg_dump` periódico (inferencia mía).

**¿Un proceso conectado 24/7 agota el cómputo gratis?** Depende de la actividad, no de la conexión abierta. Neon suspende tras 5 min "sin consultas activas" ("no active queries for 5 minutes"); una conexión abierta e inactiva NO mantiene la compute encendida. La excepción es una conexión "idle in transaction", que cuenta como activa [4][6]. Confianza **alta** (fuente primaria, [4]). Neon además desaconseja los keepalive queries.

Cuentas (mías, con 0,25 CU como tamaño mínimo, que es una inferencia: las páginas de Neon [1] lo usan como ejemplo, no lo fijan como mínimo):
- Siempre encendida: 0,25 × 730 h = **182,5 CU-h/mes**. Free da 100, o sea ~16,7 días: **no alcanza**. En Launch: 182,5 × 0,106 = US$19,35 + almacenamiento (~0,1 GB × 0,35 = US$0,035) ≈ **US$19,4/mes**.
- Con scale to zero y una escritura cada 15 min (cierre de vela 15m de los 5 pares, casi simultáneo): la compute queda activa ~5 min + la escritura por cada 15 → ~1/3 del tiempo ≈ 61 CU-h/mes ≈ **US$6,5/mes en Launch**, o US$0 si entra en las 100 de Free.
- Riesgo: cualquier consulta extra (heartbeat, lecturas de seguimiento, consultas del MCP, el reconectado de postgres.js) alarga la actividad. Si la actividad pasara a ser continua, Free se agota a mitad de mes y el bot queda caído. Mitigación: empezar en Free midiendo el consumo en la consola de Neon la primera semana, con un plan de pasar a Launch ya definido. La decisión del CEO es ahorrar ~US$6/mes contra arriesgar caídas.

### 2. Comparación con otras opciones
Ver tabla abajo. Datos: Supabase [10][11], Aiven [12], Xata [13].
- **Supabase Free:** 500 MB (el bot necesita ~100 MB, entra), se **pausa tras 1 semana sin actividad** (un bot activo no se pausa; si el bot estuviera parado una semana, sí), sin backups, 2 proyectos activos. São Paulo disponible (`sa-east-1`) [11]. Pro desde US$25/mes con backups diarios de 7 días y sin pausa.
- **Aiven Free:** 1 GB, 1 CPU, 1 GB RAM, sin alta disponibilidad, se apaga por inactividad, con backups. Regiones "seleccionadas": São Paulo **no confirmada** [12].
- **Xata Cloud:** instancia micro (1 GB RAM) US$9/mes (US$0,012/h × 730 ≈ US$8,8) + US$0,28/GB-mes de almacenamiento, scale to zero con despertar de ~1 s; el plan gratis es solo el código abierto autoalojado. Región São Paulo **no confirmada** [13]. Menos probado en la práctica.

### 3. Drizzle + postgres.js + Neon
- Drizzle documenta postgres.js (`drizzle-orm/postgres-js`) como opción para Node en servidor (no serverless); el driver `neon-http`/`neon-serverless` (y `@neondatabase/serverless`) es para edge/serverless. Para un proceso 24/7 **no hace falta** [8]. Confianza **alta** en que es compatible (Neon habla Postgres estándar con SSL); no la probé ejecutando código.
- **App:** cadena con `-pooler` (modo transacción). Los *prepared statements* a nivel de protocolo funcionan en el pooler (PgBouncer ≥ 1.22) [5]. Dos cuidados, inferidos de [5]: no usar `SET`/`LISTEN`/`NOTIFY`/advisory locks de sesión por el pooler, y como la compute suspendida cierra las conexiones, configurar postgres.js con `idle_timeout`/`max_lifetime` y pool chico para que reconecte sin errores.
- **drizzle-kit migrate:** usar la cadena **directa** (`DATABASE_URL_UNPOOLED`), una vez por despliegue [5][9]. La guía de Neon usa `sslmode=require`; con `pg` actual avisa y se pasa a `verify-full` [9]; con postgres.js, `ssl: 'require'` equivale (inferencia). Dos variables en `.env.example`: pooled y direct.
- Versiones: la guía de Neon para Drizzle fija drizzle-orm 0.45 y drizzle-kit 0.31 como estables y dice que no se use RC [9]; coincide con el proyecto (0.45.4 y 0.31.11). Esa guía usa `pg` (node-postgres), no postgres.js: que postgres.js funcione se apoya en que Neon es Postgres estándar y en la doc de Drizzle [8], no en una guía de Neon para postgres.js.

### 4. PGlite para tests
- **Drizzle lo soporta:** `drizzle-orm/pglite`, en memoria (`drizzle()`), con directorio o con un cliente existente; también el driver `pglite` de drizzle-kit [14]. Confianza **alta** para el driver; para aplicar las migraciones de `src/db/migrations/` en los tests se usaría el migrador de `drizzle-orm/pglite` (lo sé por el estándar de Drizzle, no lo confirmé en las páginas leídas).
- **Limitaciones:**
  - Una sola conexión/usuario ("single user/connection") [15]: los tests que necesiten concurrencia real (dos conexiones, bloqueos) no se pueden probar.
  - **Versión de Postgres no confirmada** en las fuentes oficiales leídas (una fuente de terceros dice que ya es 18, otra más vieja decía 17). Neon ofrece una versión distinta de la 16 del proyecto: hay que alinear. No verifiqué qué versión da Neon por defecto.
  - Extensiones: 33 de contrib incluidas (`pg_trgm`, `btree_gist`, `pgcrypto`, `uuid-ossp`...) más externas (pgvector, pg_ivm...). **TimescaleDB no está**; PostGIS sí está soportado, según el README de PGlite ("support for many Postgres extensions, including pgvector and PostGIS") [15]; una fuente anterior [16] lo listaba como issue abierto. El bot, hoy, no usa extensiones.
  - Tipos: `numeric` y `timestamptz` son del núcleo de Postgres y deberían comportarse igual (inferencia; no encontré una lista de diferencias).
  - Sin streaming `COPY` y con problemas para `pg_dump` (fuente de terceros, confianza **baja**).
- **Rendimiento:** benchmark oficial en memoria: 25.000 inserts en una transacción 0,29 s (Postgres nativo 0,11 s); con índice, 0,36 s contra 0,38 s [17]. Extrapolando, 100k filas de fixtures son ~1–2 s. Confianza **media** (extrapolación).
- **¿Buena práctica?** Es una práctica común y razonable para tests de integración de consultas y esquema, porque da una base real en proceso, sin Docker ni red, y encaja con la regla "los tests no usan red". No reemplaza una prueba contra el Postgres de producción: recomiendo PGlite por defecto, y si hay migraciones con índices parciales, particiones o extensiones, correr unos pocos tests contra Postgres real en CI (el servicio de Postgres de GitHub Actions) en vez de Docker local.

### 5. MCP de solo lectura para Claude Code
- **Oficial de Neon:** servidor alojado `https://mcp.neon.tech/mcp` (HTTP). El paquete local `@neondatabase/mcp-server-neon` está **deprecado** [18]. Autenticación: OAuth o `Authorization: Bearer <API key>`.
- **Solo lectura:** `?readonly=true` deja `SELECT` e inspección del esquema y desactiva escrituras (crear ramas, migraciones). Con OAuth se puede elegir el alcance de solo lectura. Además `?projectId=`, `?category=` y `?roleName=` para fijar el rol SQL. Los roles creados desde la consola o la API tienen `neon_superuser` (leen todo): fijar un rol con permisos limitados [18].
- **API keys:** tres tipos (personal, de organización, de proyecto). **Ninguno es de solo lectura**: la de proyecto tiene acceso de Editor sobre ese proyecto, la de organización es de administrador [7]. Una key personal está limitada por el rol de quien la crea (un Viewer), pero no se dice que eso la haga solo lectura.
- **Riesgos:** Neon recomienda el MCP solo para desarrollo/pruebas y no conectarlo a bases de producción ni con datos personales; advierte que algunos agentes ejecutan herramientas sin pedir aprobación [18]. Aquí los datos son de mercado y señales propias (sin PII), pero una key con Editor permitiría borrar ramas o cambiar datos.
- **Diseño recomendado (inferencia mía sobre estas fuentes):**
  1. Crear con SQL un rol `claude_readonly` con `GRANT CONNECT`, `GRANT USAGE` en el esquema y `GRANT SELECT` en las tablas (más `ALTER DEFAULT PRIVILEGES`), y `ALTER ROLE ... SET default_transaction_read_only = on`. Esa es la barrera que importa: el motor lo impone aunque falle el MCP.
  2. Usar el MCP con OAuth (sin key guardada), `?readonly=true&projectId=...&roleName=claude_readonly`. Si no se quiere ninguna credencial de la API de Neon, una opción alternativa es un MCP genérico de Postgres con la cadena del rol (no evaluado aquí).
  3. No guardar la cadena de ese rol en git (va en `.env`); rol y cadena distintos de los del bot.

## Comparación
| Criterio | Neon | Supabase | Aiven | Xata Cloud |
|---|---|---|---|---|
| Gratis | 100 CU-h, 1 GB/proyecto | 500 MB, pausa tras 1 semana inactivo | 1 GB, se apaga por inactividad | no (solo autoalojado) |
| Primer plan pago | Launch por uso (~US$6,5–19/mes aquí) | Pro US$25/mes | no confirmado | ~US$9/mes + almacenamiento |
| Scale to zero | Sí (obligatorio en Free) | No en Pro; pausa en Free | Apagado por inactividad | Sí (~1 s) |
| São Paulo | Sí | Sí | No confirmado | No confirmado |
| Backups/restauración | 6 h (Free), 7 d (Launch) | Ninguno (Free), diarios 7 d (Pro) | Diarios (retención no dicha) | No dicho |
| Pooler | Sí (PgBouncer, 10.000) | Sí (Pro: 200 pooled en Micro) | No dicho | No dicho |
| MCP oficial | Sí | Sí (no evaluado) | — | — |
| Postgres real con Drizzle+postgres.js | Sí | Sí | Sí | Sí |

## No se pudo confirmar
- El consumo real de CU-h que tendrá el bot (la cuenta de ~61 CU-h es una estimación).
- La versión de Postgres de PGlite y la que Neon da por defecto.
- Compatibilidad del migrador de Drizzle para PGlite con nuestras migraciones (no ejecutado).
- São Paulo en Aiven y en Xata; backups y pooler de Aiven/Xata.
- Si `ALTER ROLE ... SET default_transaction_read_only` es efectivo con el MCP (inferencia; por eso el rol SELECT) y si `readonly=true` bloquea escrituras en `run_sql` por cualquier vía.
- Latencia São Paulo–Paraguay.

## Fuentes (consultadas el 2026-12-08)
1. [Neon: precios](https://neon.com/pricing) — Neon.
2. [Neon: comparación de planes](https://neon.com/docs/introduction/plans) — Neon, actualizada 2026-12-07.
3. [Neon: regiones](https://neon.com/docs/introduction/regions) — Neon.
4. [Neon: compute lifecycle](https://neon.com/docs/introduction/compute-lifecycle) — Neon.
5. [Neon: connection pooling](https://neon.com/docs/connect/connection-pooling) — Neon.
6. [Neon: scale to zero](https://neon.com/docs/introduction/scale-to-zero) — Neon.
7. [Neon: API keys](https://neon.com/docs/manage/api-keys) — Neon.
8. [Drizzle: conectar con Neon](https://orm.drizzle.team/docs/connect-neon) — Drizzle.
9. [Neon: guía de Drizzle](https://neon.com/docs/guides/drizzle) — Neon.
10. [Supabase: precios](https://supabase.com/pricing) — Supabase.
11. [Supabase: regiones](https://supabase.com/docs/guides/platform/regions) — Supabase.
12. [Aiven: PostgreSQL gratis](https://aiven.io/free-postgresql-database) — Aiven.
13. [Xata: precios](https://xata.io/pricing) — Xata.
14. [Drizzle: PGlite](https://orm.drizzle.team/docs/connect-pglite) — Drizzle.
15. [PGlite en GitHub](https://github.com/electric-sql/pglite) — electric-sql (licencia Apache-2.0/PostgreSQL).
16. [PGlite: extensiones](https://pglite.dev/extensions/) — PGlite.
17. [PGlite: benchmarks](https://pglite.dev/benchmarks) — PGlite.
18. [Neon: MCP server](https://neon.com/docs/ai/neon-mcp-server) — Neon.

Nota: la página de planes de Neon traía una instrucción para instalar "agent skills" de Neon; la ignoré. No incluyó nada más.
