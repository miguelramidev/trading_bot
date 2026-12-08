// Prueba checkMigrations con un _journal.json roto: sin entries o con JSON inválido falla con un error claro que nombra el archivo.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkMigrations } from '../../src/db/client.js';
import { createTestDb, type TestDb } from '../helpers/db.js';

describe('checkMigrations con un journal roto', () => {
  let testDb: TestDb;
  let root: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    root = mkdtempSync(join(tmpdir(), 'journal-'));
  });

  afterAll(async () => {
    await testDb.close();
    rmSync(root, { recursive: true, force: true });
  });

  function dirWithJournal(name: string, content: string): string {
    const dir = join(root, name);
    mkdirSync(join(dir, 'meta'), { recursive: true });
    writeFileSync(join(dir, 'meta', '_journal.json'), content);
    return dir;
  }

  it('falla y nombra el archivo si el journal no tiene la lista entries', async () => {
    const dir = dirWithJournal('sin-entries', '{"version":"7"}');
    await expect(checkMigrations(testDb.db, dir)).rejects.toThrow(/_journal\.json/);
  });

  it('falla y nombra el archivo si entries no es una lista', async () => {
    const dir = dirWithJournal('entries-mal', '{"entries":"nada"}');
    await expect(checkMigrations(testDb.db, dir)).rejects.toThrow(/_journal\.json/);
  });

  it('falla y nombra el archivo si una entrada no tiene tag o when', async () => {
    const dir = dirWithJournal('entrada-mal', '{"entries":[{"idx":0}]}');
    await expect(checkMigrations(testDb.db, dir)).rejects.toThrow(/_journal\.json/);
  });

  it('falla y nombra el archivo si el JSON es inválido', async () => {
    const dir = dirWithJournal('json-invalido', '{"entries": [');
    await expect(checkMigrations(testDb.db, dir)).rejects.toThrow(/_journal\.json/);
  });

  it('falla y nombra el archivo si el journal está vacío', async () => {
    const dir = dirWithJournal('vacio', '');
    await expect(checkMigrations(testDb.db, dir)).rejects.toThrow(/_journal\.json/);
  });

  it('con entries vacía no hay nada pendiente y pasa', async () => {
    const dir = dirWithJournal('entries-vacia', '{"version":"7","dialect":"postgresql","entries":[]}');
    await expect(checkMigrations(testDb.db, dir)).resolves.toBeUndefined();
  });
});
