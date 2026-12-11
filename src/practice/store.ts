// Sesiones del panel de práctica guardadas en un SQLite local aparte de la caché de velas (TB-46): `data/practice/practice.db`.
// Esquema versionado con `PRAGMA user_version` (estos datos no se regeneran), una sola sesión abierta a la vez (decisión 12) y
// actualización con `expectedStep` para el 409 por doble clic. Sincrónico, sin red ni Neon. Tiempos en ms UTC.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { NewPracticeSession, PracticeSession, SeenSpan } from './session.js';

const DAY_MS = 86_400_000;

/** Pasos del esquema, en orden: el paso `n` lleva la base de la versión `n-1` a la `n`. Solo se agregan al final. */
const MIGRATIONS: readonly string[] = [
  `CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     symbol TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('open','finished')),
     start_time INTEGER NOT NULL,
     cursor_time INTEGER NOT NULL,
     anchor_time INTEGER NOT NULL,
     step INTEGER NOT NULL DEFAULT 0,
     config_json TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     finished_at INTEGER
   );
   CREATE INDEX sessions_created_at ON sessions (created_at DESC, id DESC);
   CREATE UNIQUE INDEX sessions_one_open ON sessions (status) WHERE status = 'open';`,
  // Paso 2: `seq` (número de sesión, por `created_at, id`), estado `discarded` y `repeated`. SQLite no cambia un CHECK sin rehacer la tabla.
  // No pierde ni transforma datos: las filas viejas quedan con `repeated = 0`.
  `CREATE TABLE sessions_v2 (
     id TEXT PRIMARY KEY,
     seq INTEGER NOT NULL UNIQUE,
     symbol TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('open','finished','discarded')),
     repeated INTEGER NOT NULL DEFAULT 0 CHECK (repeated IN (0,1)),
     start_time INTEGER NOT NULL,
     cursor_time INTEGER NOT NULL,
     anchor_time INTEGER NOT NULL,
     step INTEGER NOT NULL DEFAULT 0,
     config_json TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     finished_at INTEGER
   );
   INSERT INTO sessions_v2 (id, seq, symbol, status, start_time, cursor_time, anchor_time, step, config_json, created_at, finished_at)
     SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id), symbol, status, start_time, cursor_time, anchor_time, step, config_json, created_at, finished_at
     FROM sessions;
   DROP TABLE sessions;
   ALTER TABLE sessions_v2 RENAME TO sessions;
   CREATE INDEX sessions_created_at ON sessions (created_at DESC, id DESC);
   CREATE UNIQUE INDEX sessions_one_open ON sessions (status) WHERE status = 'open';`,
];

/** Filtros de `list`: página de a `limit`, de la más nueva a la más vieja, desde después del cursor `before`. */
export interface ListSessionsQuery {
  limit: number;
  /** Última fila de la página anterior; la siguiente página son las más viejas que ella. */
  before?: { createdAt: number; id: string };
  status?: PracticeSession['status'];
}

/** Resultado de `insert`: la sesión con su `seq`, `OPEN_SESSION_EXISTS` si ya hay otra sesión abierta o `ID_EXISTS` si el id ya está usado. */
export type InsertResult = { ok: true; session: PracticeSession } | { ok: false; code: 'OPEN_SESSION_EXISTS' | 'ID_EXISTS' };

/** Sesiones guardadas. */
export interface PracticeStore {
  /** Guarda una sesión nueva con la configuración con la que se creó (`configJson`) y le asigna el siguiente `seq`. Solo una puede estar abierta. */
  insert(session: NewPracticeSession, configJson: string): InsertResult;
  get(id: string): PracticeSession | null;
  /** La sesión abierta, si hay. */
  getOpen(): PracticeSession | null;
  /** Reemplaza el estado mutable (cursor, paso, estado, fin) solo si la fila sigue en `expectedStep`; `false` es un conflicto (409). */
  update(session: PracticeSession, expectedStep: number): boolean;
  list(query: ListSessionsQuery): PracticeSession[];
  /** Tramos vistos de todas las sesiones (cualquier estado): `[inicio − initialHistoryDays, cursor]`, ms UTC. Una consulta. */
  seenSpans(initialHistoryDays: number): SeenSpan[];
  close(): void;
}

interface Row {
  id: string;
  seq: number;
  symbol: string;
  status: PracticeSession['status'];
  repeated: 0 | 1;
  start_time: number;
  cursor_time: number;
  anchor_time: number;
  step: number;
  created_at: number;
  finished_at: number | null;
}

const COLUMNS = 'id, seq, symbol, status, repeated, start_time, cursor_time, anchor_time, step, created_at, finished_at';

function toSession(row: Row): PracticeSession {
  return {
    id: row.id,
    seq: row.seq,
    symbol: row.symbol,
    status: row.status,
    repeated: row.repeated === 1,
    startTime: row.start_time,
    cursorTime: row.cursor_time,
    anchorTime: row.anchor_time,
    step: row.step,
    createdAt: row.created_at,
    finishedAt: row.finished_at,
  };
}

/** Aplica los pasos que faltan en una transacción. Una base con versión más nueva que la del código no se abre. */
function migrate(db: Database.Database): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > MIGRATIONS.length) {
    throw new Error(`La base de práctica es de una versión más nueva (${current}) que la que entiende este código (${MIGRATIONS.length})`);
  }
  db.transaction(() => {
    for (let version = current; version < MIGRATIONS.length; version++) {
      db.exec(MIGRATIONS[version] ?? '');
      db.pragma(`user_version = ${version + 1}`);
    }
  })();
}

/** Abre (y crea si falta, con su carpeta) el store en `path`; `':memory:'` para los tests. Lanza si la versión del archivo es más nueva. */
export function openPracticeStore(path: string): PracticeStore {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  try {
    migrate(db);
  } catch (error) {
    db.close();
    throw error;
  }

  const insertStmt = db.prepare(
    `INSERT INTO sessions (${COLUMNS}, config_json)
     VALUES (@id, (SELECT COALESCE(MAX(seq), 0) + 1 FROM sessions), @symbol, @status, @repeated, @startTime, @cursorTime, @anchorTime, @step,
             @createdAt, @finishedAt, @configJson)`,
  );
  const spansStmt = db.prepare('SELECT start_time, cursor_time FROM sessions');
  const getStmt = db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE id = ?`);
  const getOpenStmt = db.prepare(`SELECT ${COLUMNS} FROM sessions WHERE status = 'open'`);
  const updateStmt = db.prepare(
    `UPDATE sessions SET status = @status, cursor_time = @cursorTime, step = @step, finished_at = @finishedAt
     WHERE id = @id AND step = @expectedStep AND status = 'open'`,
  );
  const listStmt = db.prepare(
    `SELECT ${COLUMNS} FROM sessions
     WHERE (@status IS NULL OR status = @status)
       AND (@beforeId IS NULL OR created_at < @beforeCreatedAt OR (created_at = @beforeCreatedAt AND id < @beforeId))
     ORDER BY created_at DESC, id DESC LIMIT @limit`,
  );

  return {
    insert(session, configJson) {
      if (getStmt.get(session.id) !== undefined) return { ok: false, code: 'ID_EXISTS' };
      if (session.status === 'open' && getOpenStmt.get() !== undefined) return { ok: false, code: 'OPEN_SESSION_EXISTS' };
      insertStmt.run({ ...session, repeated: session.repeated ? 1 : 0, configJson });
      const stored = getStmt.get(session.id) as Row;
      return { ok: true, session: toSession(stored) };
    },
    get(id) {
      const row = getStmt.get(id) as Row | undefined;
      return row === undefined ? null : toSession(row);
    },
    getOpen() {
      const row = getOpenStmt.get() as Row | undefined;
      return row === undefined ? null : toSession(row);
    },
    update(session, expectedStep) {
      return updateStmt.run({ ...session, expectedStep }).changes === 1;
    },
    list(query) {
      const rows = listStmt.all({
        status: query.status ?? null,
        beforeId: query.before?.id ?? null,
        beforeCreatedAt: query.before?.createdAt ?? null,
        limit: query.limit,
      }) as Row[];
      return rows.map(toSession);
    },
    seenSpans(initialHistoryDays) {
      const rows = spansStmt.all() as { start_time: number; cursor_time: number }[];
      return rows.map((row) => ({ from: row.start_time - initialHistoryDays * DAY_MS, to: row.cursor_time }));
    },
    close() {
      db.close();
    },
  };
}
