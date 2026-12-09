import { describe, it, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

describe('smoke', () => {
  it('opens an in-memory node:sqlite database', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    db.prepare('INSERT INTO t (name) VALUES (?)').run('a');
    const row = db.prepare('SELECT COUNT(*) AS count FROM t').get() as { count: number };
    expect(row.count).toBe(1);
    db.close();
  });
});
