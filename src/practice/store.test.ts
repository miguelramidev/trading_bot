// Prueba el store de sesiones de práctica (TB-46): insert/get con el número de sesión (`seq`) y `repeated`, una sola sesión abierta,
// update con expectedStep, lista paginada (también `discarded`), tramos vistos (`seenSpans`), persistencia en archivo, versión del
// esquema, migración de una base v1 con filas e inmutabilidad de los campos fijos.
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openPracticeStore, type PracticeStore } from './store.js';
import type { NewPracticeSession, PracticeSession } from './session.js';

/** Sesión recién sorteada, sin `seq`: es lo que recibe `insert`. */
function session(overrides: Partial<NewPracticeSession> = {}): NewPracticeSession {
  return {
    id: 'a',
    symbol: 'BTCUSDT',
    status: 'open',
    repeated: false,
    startTime: 1_700_000_000_000,
    cursorTime: 1_700_000_000_000,
    anchorTime: 1_699_920_000_000,
    step: 0,
    createdAt: 1_000,
    finishedAt: null,
    ...overrides,
  };
}

/** La misma sesión ya guardada, con el `seq` que le tocó. */
function stored(seq: number, overrides: Partial<NewPracticeSession> = {}): PracticeSession {
  return { ...session(overrides), seq };
}

const DAY_MS = 86_400_000;

describe('store de sesiones de práctica', () => {
  let store: PracticeStore;
  let tmp: string;

  beforeEach(() => {
    store = openPracticeStore(':memory:');
    tmp = mkdtempSync(join(tmpdir(), 'practice-store-'));
  });
  afterEach(() => {
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  describe('crear y leer', () => {
    it('devuelve lo mismo que se guardó, con finishedAt null', () => {
      const s = session({ id: 'x1', symbol: 'ETHUSDT', step: 0 });
      expect(store.insert(s, '{}')).toEqual({ ok: true, session: stored(1, { id: 'x1', symbol: 'ETHUSDT', step: 0 }) });
      expect(store.get('x1')).toEqual(stored(1, { id: 'x1', symbol: 'ETHUSDT', step: 0 }));
      expect(store.get('x1')?.finishedAt).toBeNull();
    });

    it('devuelve null con un id inexistente', () => {
      expect(store.get('nada')).toBeNull();
    });

    it('guarda una sesión terminada con su finishedAt', () => {
      const s = session({ id: 'f', status: 'finished', finishedAt: 5_000 });
      expect(store.insert(s, '{}')).toEqual({ ok: true, session: stored(1, { id: 'f', status: 'finished', finishedAt: 5_000 }) });
      expect(store.get('f')).toEqual(stored(1, { id: 'f', status: 'finished', finishedAt: 5_000 }));
    });
  });

  describe('una sola abierta', () => {
    it('rechaza una segunda abierta con OPEN_SESSION_EXISTS y no la guarda', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.insert(session({ id: 'b' }), '{}')).toEqual({ ok: false, code: 'OPEN_SESSION_EXISTS' });
      expect(store.get('b')).toBeNull();
      expect(store.getOpen()?.id).toBe('a');
    });

    it('rechaza un id repetido con ID_EXISTS', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.insert(session({ id: 'a', symbol: 'ETHUSDT' }), '{}')).toEqual({ ok: false, code: 'ID_EXISTS' });
      expect(store.get('a')?.symbol).toBe('BTCUSDT');
    });

    it('da ID_EXISTS también para un id terminado repetido', () => {
      store.insert(session({ id: 'a', status: 'finished', finishedAt: 2 }), '{}');
      expect(store.insert(session({ id: 'a' }), '{}')).toEqual({ ok: false, code: 'ID_EXISTS' });
    });

    it('permite abrir otra después de terminar la primera', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.update(stored(1, { id: 'a', status: 'finished', step: 1, finishedAt: 9 }), 0)).toBe(true);
      expect(store.getOpen()).toBeNull();
      expect(store.insert(session({ id: 'b', createdAt: 2_000 }), '{}')).toMatchObject({ ok: true });
      expect(store.getOpen()?.id).toBe('b');
    });

    it('permite varias terminadas a la vez', () => {
      for (const id of ['t1', 't2', 't3']) {
        expect(store.insert(session({ id, status: 'finished', finishedAt: 1 }), '{}')).toMatchObject({ ok: true });
      }
      expect(store.list({ limit: 10, status: 'finished' })).toHaveLength(3);
      expect(store.getOpen()).toBeNull();
    });

    it('getOpen devuelve null sin sesiones', () => {
      expect(store.getOpen()).toBeNull();
    });

    it('permite una terminada junto a una abierta', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.insert(session({ id: 'z', status: 'finished', finishedAt: 1 }), '{}')).toMatchObject({ ok: true });
    });
  });

  describe('concurrencia con expectedStep', () => {
    it('con el paso correcto devuelve true y guarda; repetirlo devuelve false sin cambiar nada', () => {
      store.insert(session(), '{}');
      const next = stored(1, { cursorTime: 1_700_000_900_000, step: 1 });
      expect(store.update(next, 0)).toBe(true);
      expect(store.get('a')).toEqual(next);
      const other = stored(1, { cursorTime: 1_800_000_000_000, step: 1 });
      expect(store.update(other, 0)).toBe(false);
      expect(store.get('a')).toEqual(next);
    });

    it('devuelve false con un id inexistente', () => {
      expect(store.update(stored(1, { id: 'nope', step: 1 }), 0)).toBe(false);
    });

    it('devuelve false si expectedStep adelanta al guardado', () => {
      store.insert(session(), '{}');
      expect(store.update(stored(1, { step: 6 }), 5)).toBe(false);
      expect(store.get('a')?.step).toBe(0);
    });

    it('terminar guarda finishedAt y el estado', () => {
      store.insert(session(), '{}');
      expect(store.update(stored(1, { status: 'finished', step: 1, finishedAt: 123_456 }), 0)).toBe(true);
      const got = store.get('a');
      expect(got?.status).toBe('finished');
      expect(got?.finishedAt).toBe(123_456);
      expect(got?.step).toBe(1);
    });
  });

  describe('una sesión cerrada no se reabre (update solo sobre abiertas)', () => {
    it.each([
      ['finished', 'finished' as const, 5_000],
      ['discarded', 'discarded' as const, 6_000],
    ])('update sobre una sesión %s devuelve false aunque el step coincida y la fila queda igual', (_name, status, finishedAt) => {
      store.insert(session({ status, step: 3, finishedAt, cursorTime: 1_700_000_500_000 }), '{}');
      const before = store.get('a');
      const reopen = stored(1, { status: 'open', step: 4, finishedAt: null, cursorTime: 1_700_009_000_000 });
      expect(store.update(reopen, 3)).toBe(false);
      expect(store.get('a')).toEqual(before);
      expect(store.get('a')?.status).toBe(status);
      expect(store.get('a')?.finishedAt).toBe(finishedAt);
      expect(store.getOpen()).toBeNull();
    });

    it('update sobre una terminada con otro estado final tampoco cambia nada', () => {
      store.insert(session({ status: 'finished', step: 1, finishedAt: 77 }), '{}');
      expect(store.update(stored(1, { status: 'discarded', step: 2, finishedAt: 99 }), 1)).toBe(false);
      expect(store.get('a')).toEqual(stored(1, { status: 'finished', step: 1, finishedAt: 77 }));
    });

    it('terminar desde open devuelve true', () => {
      store.insert(session(), '{}');
      expect(store.update(stored(1, { status: 'finished', step: 1, finishedAt: 10 }), 0)).toBe(true);
      expect(store.get('a')).toMatchObject({ status: 'finished', finishedAt: 10 });
    });

    it('descartar desde open devuelve true', () => {
      store.insert(session(), '{}');
      expect(store.update(stored(1, { status: 'discarded', step: 1, finishedAt: 11 }), 0)).toBe(true);
      expect(store.get('a')).toMatchObject({ status: 'discarded', finishedAt: 11 });
    });

    it('caso de QA: dos stores sobre el mismo archivo; A termina y el avance viejo de B devuelve false sin reabrirla', () => {
      const file = join(tmp, 'shared', 'practice.db');
      const a = openPracticeStore(file);
      const b = openPracticeStore(file);
      try {
        a.insert(session(), '{}');
        const seenByB = b.get('a');
        expect(seenByB).toMatchObject({ status: 'open', step: 0 });
        expect(a.update(stored(1, { status: 'finished', step: 0, finishedAt: 4_242 }), 0)).toBe(true);
        const advance = stored(1, { status: 'open', step: 1, cursorTime: 1_700_000_900_000, finishedAt: null });
        expect(b.update(advance, 0)).toBe(false);
        expect(a.get('a')).toMatchObject({ status: 'finished', finishedAt: 4_242, step: 0, cursorTime: 1_700_000_000_000 });
        expect(b.get('a')).toMatchObject({ status: 'finished', finishedAt: 4_242 });
        expect(b.getOpen()).toBeNull();
      } finally {
        a.close();
        b.close();
      }
    });
  });

  describe('inmutabilidad', () => {
    it('update no cambia id, seq, repeated, symbol, startTime, anchorTime ni createdAt aunque la sesión los traiga distintos', () => {
      const original = session({ id: 'a', createdAt: 77 });
      store.insert(original, '{"k":1}');
      const tampered: PracticeSession = {
        ...stored(99, { id: 'a', symbol: 'SOLUSDT', startTime: 1, anchorTime: 2, createdAt: 3, cursorTime: 1_700_000_900_000, step: 1 }),
        repeated: true,
      };
      expect(store.update(tampered, 0)).toBe(true);
      expect(store.get('a')).toEqual({ ...original, seq: 1, cursorTime: 1_700_000_900_000, step: 1 });
    });
  });

  describe('lista', () => {
    function seed(): void {
      store.insert(session({ id: 'old', status: 'finished', finishedAt: 1, createdAt: 100 }), '{}');
      store.insert(session({ id: 'mid', status: 'finished', finishedAt: 1, createdAt: 200 }), '{}');
      store.insert(session({ id: 'new', createdAt: 300 }), '{}');
    }

    it('ordena del más nuevo al más viejo', () => {
      seed();
      expect(store.list({ limit: 10 }).map((s) => s.id)).toEqual(['new', 'mid', 'old']);
    });

    it('devuelve lista vacía sin sesiones', () => {
      expect(store.list({ limit: 10 })).toEqual([]);
    });

    it('desempata por id descendente cuando createdAt es igual', () => {
      for (const id of ['b', 'c', 'a']) {
        store.insert(session({ id, status: 'finished', finishedAt: 1, createdAt: 500 }), '{}');
      }
      expect(store.list({ limit: 10 }).map((s) => s.id)).toEqual(['c', 'b', 'a']);
    });

    it('respeta limit', () => {
      seed();
      expect(store.list({ limit: 2 }).map((s) => s.id)).toEqual(['new', 'mid']);
      expect(store.list({ limit: 1 }).map((s) => s.id)).toEqual(['new']);
    });

    it('filtra por status', () => {
      seed();
      expect(store.list({ limit: 10, status: 'open' }).map((s) => s.id)).toEqual(['new']);
      expect(store.list({ limit: 10, status: 'finished' }).map((s) => s.id)).toEqual(['mid', 'old']);
    });

    it('before pagina sin repetir ni saltar filas, con empates de createdAt', () => {
      const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
      // createdAt: a,b,c = 10; d,e = 20; f,g = 30
      const created: Record<string, number> = { a: 10, b: 10, c: 10, d: 20, e: 20, f: 30, g: 30 };
      for (const id of ids) {
        store.insert(session({ id, status: 'finished', finishedAt: 1, createdAt: created[id] ?? 0 }), '{}');
      }
      const expected = ['g', 'f', 'e', 'd', 'c', 'b', 'a'];
      for (const limit of [1, 2, 3]) {
        const seen: string[] = [];
        let page = store.list({ limit });
        let guard = 0;
        while (page.length > 0 && guard++ < 20) {
          seen.push(...page.map((s) => s.id));
          const last = page[page.length - 1];
          if (last === undefined) break;
          page = store.list({ limit, before: { createdAt: last.createdAt, id: last.id } });
        }
        expect(seen).toEqual(expected);
      }
    });

    it('before combina con status', () => {
      seed();
      const page = store.list({ limit: 10, status: 'finished', before: { createdAt: 200, id: 'mid' } });
      expect(page.map((s) => s.id)).toEqual(['old']);
    });

    it('before con la fila más vieja devuelve vacío', () => {
      seed();
      expect(store.list({ limit: 10, before: { createdAt: 100, id: 'old' } })).toEqual([]);
    });
  });

  describe('persistencia y versión', () => {
    it('conserva la sesión al cerrar y reabrir el archivo', () => {
      const path = join(tmp, 'p.db');
      const s = openPracticeStore(path);
      const original = session({ id: 'persist', cursorTime: 5, step: 0 });
      s.insert(original, '{"a":"ñandú"}');
      s.close();
      const again = openPracticeStore(path);
      try {
        expect(again.get('persist')).toEqual({ ...original, seq: 1 });
        expect(again.getOpen()?.id).toBe('persist');
      } finally {
        again.close();
      }
    });

    it('crea la carpeta si no existe', () => {
      const path = join(tmp, 'no', 'existe', 'aun', 'p.db');
      expect(existsSync(join(tmp, 'no'))).toBe(false);
      const s = openPracticeStore(path);
      s.close();
      expect(existsSync(path)).toBe(true);
    });

    it('una base nueva queda en user_version 2', () => {
      const path = join(tmp, 'v.db');
      openPracticeStore(path).close();
      const db = new Database(path);
      expect(db.pragma('user_version', { simple: true })).toBe(2);
      db.close();
    });

    it('reabrir una base ya migrada no falla ni cambia la versión', () => {
      const path = join(tmp, 'v2.db');
      openPracticeStore(path).close();
      openPracticeStore(path).close();
      const db = new Database(path);
      expect(db.pragma('user_version', { simple: true })).toBe(2);
      db.close();
    });

    it('lanza error si la base es de una versión más nueva y no la toca', () => {
      const path = join(tmp, 'new.db');
      const db = new Database(path);
      db.pragma('user_version = 99');
      db.close();
      expect(() => openPracticeStore(path)).toThrow(/más nueva/);
      const check = new Database(path);
      expect(check.pragma('user_version', { simple: true })).toBe(99);
      const tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      expect(tables).toEqual([]);
      check.close();
    });
  });

  describe('seq y repeated', () => {
    it('numera 1, 2, 3 en el orden en que se guardan y lo devuelve insert', () => {
      const results = ['a', 'b', 'c'].map((id) => store.insert(session({ id, status: 'finished', finishedAt: 1 }), '{}'));
      expect(results.map((r) => (r.ok ? r.session.seq : -1))).toEqual([1, 2, 3]);
      expect(['a', 'b', 'c'].map((id) => store.get(id)?.seq)).toEqual([1, 2, 3]);
    });

    it('no reusa un número aunque se descarten sesiones, ni la última', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.update(stored(1, { id: 'a', status: 'discarded', finishedAt: 5 }), 0)).toBe(true);
      store.insert(session({ id: 'b' }), '{}');
      expect(store.update(stored(2, { id: 'b', status: 'discarded', finishedAt: 6 }), 0)).toBe(true);
      const third = store.insert(session({ id: 'c' }), '{}');
      expect(third).toMatchObject({ ok: true, session: { seq: 3 } });
      expect(store.get('a')?.seq).toBe(1);
      expect(store.get('b')?.seq).toBe(2);
    });

    it('un insert rechazado no gasta número', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.insert(session({ id: 'b' }), '{}')).toEqual({ ok: false, code: 'OPEN_SESSION_EXISTS' });
      expect(store.insert(session({ id: 'a' }), '{}')).toEqual({ ok: false, code: 'ID_EXISTS' });
      expect(store.insert(session({ id: 'c', status: 'finished', finishedAt: 1 }), '{}')).toMatchObject({ ok: true, session: { seq: 2 } });
    });

    it('guarda y devuelve repeated true y false', () => {
      store.insert(session({ id: 'r', repeated: true, status: 'finished', finishedAt: 1 }), '{}');
      store.insert(session({ id: 'n', repeated: false }), '{}');
      expect(store.get('r')?.repeated).toBe(true);
      expect(store.get('n')?.repeated).toBe(false);
      expect(store.list({ limit: 10 }).map((x) => [x.id, x.repeated])).toEqual([
        ['r', true], // mismo createdAt: desempata el id descendente
        ['n', false],
      ]);
    });
  });

  describe('estado discarded', () => {
    it('guarda una descartada con su finishedAt y permite abrir otra', () => {
      store.insert(session({ id: 'a' }), '{}');
      expect(store.update(stored(1, { id: 'a', status: 'discarded', finishedAt: 42 }), 0)).toBe(true);
      expect(store.get('a')).toMatchObject({ status: 'discarded', finishedAt: 42 });
      expect(store.getOpen()).toBeNull();
      expect(store.insert(session({ id: 'b' }), '{}')).toMatchObject({ ok: true });
    });

    it('list filtra por discarded', () => {
      store.insert(session({ id: 'd', status: 'discarded', finishedAt: 1, createdAt: 10 }), '{}');
      store.insert(session({ id: 'f', status: 'finished', finishedAt: 1, createdAt: 20 }), '{}');
      store.insert(session({ id: 'o', createdAt: 30 }), '{}');
      expect(store.list({ limit: 10, status: 'discarded' }).map((x) => x.id)).toEqual(['d']);
      expect(store.list({ limit: 10 }).map((x) => x.id)).toEqual(['o', 'f', 'd']);
    });

    it('rechaza un estado desconocido en la base (el CHECK sigue vigente)', () => {
      expect(() => store.insert(session({ id: 'z', status: 'archived' as PracticeSession['status'] }), '{}')).toThrow();
    });
  });

  describe('seenSpans', () => {
    it('sin sesiones no hay tramos', () => {
      expect(store.seenSpans(3)).toEqual([]);
    });

    it('cubre abiertas, terminadas y descartadas: desde inicio menos la historia hasta el cursor', () => {
      const start = 1_700_000_000_000;
      store.insert(session({ id: 'f', status: 'finished', finishedAt: 1, startTime: start, cursorTime: start + 5 * DAY_MS }), '{}');
      store.insert(session({ id: 'd', status: 'discarded', finishedAt: 1, startTime: start + 100 * DAY_MS, cursorTime: start + 100 * DAY_MS }), '{}');
      store.insert(session({ id: 'o', startTime: start + 200 * DAY_MS, cursorTime: start + 201 * DAY_MS }), '{}');
      const spans = store.seenSpans(3);
      expect(spans).toHaveLength(3);
      expect(spans).toContainEqual({ from: start - 3 * DAY_MS, to: start + 5 * DAY_MS });
      expect(spans).toContainEqual({ from: start + 97 * DAY_MS, to: start + 100 * DAY_MS });
      expect(spans).toContainEqual({ from: start + 197 * DAY_MS, to: start + 201 * DAY_MS });
    });

    it('usa el cursor actual: tras un avance el tramo crece', () => {
      const start = 1_700_000_000_000;
      store.insert(session({ id: 'a', startTime: start, cursorTime: start }), '{}');
      expect(store.seenSpans(1)).toEqual([{ from: start - DAY_MS, to: start }]);
      store.update(stored(1, { id: 'a', startTime: start, cursorTime: start + 900_000, step: 1 }), 0);
      expect(store.seenSpans(1)).toEqual([{ from: start - DAY_MS, to: start + 900_000 }]);
    });
  });

  describe('migración de una base v1', () => {
    /** Esquema v1 tal como lo dejó la versión anterior del código (escrito a mano: es historia, no se deriva del código actual). */
    const V1 = `CREATE TABLE sessions (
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
    CREATE UNIQUE INDEX sessions_one_open ON sessions (status) WHERE status = 'open';`;

    function makeV1(path: string): void {
      const db = new Database(path);
      db.exec(V1);
      db.pragma('user_version = 1');
      const insert = db.prepare(
        `INSERT INTO sessions (id, symbol, status, start_time, cursor_time, anchor_time, step, config_json, created_at, finished_at)
         VALUES (@id, 'BTCUSDT', @status, 1700000000000, @cursor, 1699920000000, @step, @config, @createdAt, @finishedAt)`,
      );
      // insertadas desordenadas a propósito; 'b' y 'c' empatan en created_at (desempata el id)
      insert.run({ id: 'z-new', status: 'open', cursor: 1_700_000_900_000, step: 1, config: '{"k":"ñandú"}', createdAt: 300, finishedAt: null });
      insert.run({ id: 'c', status: 'finished', cursor: 1_700_000_000_000, step: 0, config: '{"c":1}', createdAt: 200, finishedAt: 250 });
      insert.run({ id: 'a-old', status: 'finished', cursor: 1_700_000_000_000, step: 0, config: '{"a":1}', createdAt: 100, finishedAt: 150 });
      insert.run({ id: 'b', status: 'finished', cursor: 1_700_003_600_000, step: 4, config: '{"b":1}', createdAt: 200, finishedAt: 260 });
      db.close();
    }

    it('numera las filas por created_at y luego id, sin perder ni cambiar datos, con repeated en false', () => {
      const path = join(tmp, 'v1.db');
      makeV1(path);
      const migrated = openPracticeStore(path);
      try {
        expect(['a-old', 'b', 'c', 'z-new'].map((id) => migrated.get(id)?.seq)).toEqual([1, 2, 3, 4]);
        expect(migrated.list({ limit: 10 }).map((x) => x.repeated)).toEqual([false, false, false, false]);
        expect(migrated.get('z-new')).toEqual({
          id: 'z-new',
          seq: 4,
          symbol: 'BTCUSDT',
          status: 'open',
          repeated: false,
          startTime: 1_700_000_000_000,
          cursorTime: 1_700_000_900_000,
          anchorTime: 1_699_920_000_000,
          step: 1,
          createdAt: 300,
          finishedAt: null,
        });
        expect(migrated.get('b')).toMatchObject({ step: 4, cursorTime: 1_700_003_600_000, finishedAt: 260, status: 'finished' });
        expect(migrated.getOpen()?.id).toBe('z-new');
      } finally {
        migrated.close();
      }
      const raw = new Database(path);
      expect(raw.pragma('user_version', { simple: true })).toBe(2);
      expect(raw.prepare('SELECT config_json FROM sessions WHERE id = ?').get('z-new')).toEqual({ config_json: '{"k":"ñandú"}' });
      raw.close();
    });

    it('conserva el índice de una sola abierta y el orden de la lista; ahora admite descartadas', () => {
      const path = join(tmp, 'v1b.db');
      makeV1(path);
      const migrated = openPracticeStore(path);
      try {
        expect(migrated.insert(session({ id: 'otra', createdAt: 400 }), '{}')).toEqual({ ok: false, code: 'OPEN_SESSION_EXISTS' });
        expect(migrated.list({ limit: 10 }).map((x) => x.id)).toEqual(['z-new', 'c', 'b', 'a-old']);
        expect(migrated.insert(session({ id: 'desc', status: 'discarded', finishedAt: 1, createdAt: 400 }), '{}')).toMatchObject({
          ok: true,
          session: { seq: 5 },
        });
      } finally {
        migrated.close();
      }
      const raw = new Database(path);
      const indexes = (raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'").all() as { name: string }[]).map((r) => r.name);
      expect(indexes).toContain('sessions_one_open');
      expect(indexes).toContain('sessions_created_at');
      raw.close();
    });

    it('migrar una base v1 vacía deja una base v2 que numera desde 1', () => {
      const path = join(tmp, 'v1c.db');
      const db = new Database(path);
      db.exec(V1);
      db.pragma('user_version = 1');
      db.close();
      const migrated = openPracticeStore(path);
      try {
        expect(migrated.insert(session({ id: 'x' }), '{}')).toMatchObject({ ok: true, session: { seq: 1 } });
      } finally {
        migrated.close();
      }
    });

    it('reabrir la base ya migrada no vuelve a numerar', () => {
      const path = join(tmp, 'v1d.db');
      makeV1(path);
      openPracticeStore(path).close();
      const again = openPracticeStore(path);
      try {
        expect(again.get('a-old')?.seq).toBe(1);
        expect(again.get('z-new')?.seq).toBe(4);
      } finally {
        again.close();
      }
    });
  });
});
