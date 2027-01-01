const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const sqlite3 = require('sqlite3').verbose();

const migrationsDir = path.join(__dirname, '..', '..', 'src', 'server', 'migrations');
const expectedMigrationCount = fs.readdirSync(migrationsDir)
  .filter((file) => file.endsWith('.sql')).length;

function openDatabase(filename) {
  const db = new sqlite3.Database(filename);
  return {
    close: () => new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve())),
    exec: (sql) => new Promise((resolve, reject) => db.exec(sql, (error) => error ? reject(error) : resolve())),
    all: (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows))),
    get: (sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row)))
  };
}

function runMigrations(dbPath) {
  const result = spawnSync(process.execPath, ['scripts/runMigrations.js'], {
    cwd: path.join(__dirname, '..', '..'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      SQLITE_DB_PATH: dbPath
    },
    encoding: 'utf8'
  });
  if (result.status !== 0) {
    throw new Error(`Fallo de migracion:\n${result.stdout}\n${result.stderr}`);
  }
}

describe('Migraciones SQLite', () => {
  it('crea y repite de forma idempotente una instalacion limpia', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basuracero-migration-clean-'));
    const dbPath = path.join(tempDir, 'incidencias.sqlite');

    runMigrations(dbPath);
    runMigrations(dbPath);

    const db = openDatabase(dbPath);
    const tables = await db.all("SELECT name FROM sqlite_master WHERE type = 'table'");
    const migrations = await db.get('SELECT COUNT(*) AS total FROM schema_migrations');
    const indexes = await db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'");
    const importedReportColumns = await db.all('PRAGMA table_info(external_report_imports)');
    const integrity = await db.get('PRAGMA integrity_check');
    const foreignKeyErrors = await db.all('PRAGMA foreign_key_check');
    await db.close();

    expect(tables.map((item) => item.name)).toEqual(expect.arrayContaining([
      'incidencias', 'admin_users', 'admin_sessions', 'admin_audit_log', 'app_settings', 'schema_migrations',
      'external_report_events', 'external_report_imports'
    ]));
    expect(migrations.total).toBe(expectedMigrationCount);
    expect(indexes.map((item) => item.name)).toContain('idx_incidencias_estado_fecha');
    expect(importedReportColumns.map((item) => item.name)).toContain('first_reported_at');
    expect(integrity.integrity_check).toBe('ok');
    expect(foreignKeyErrors).toHaveLength(0);
  });

  it('actualiza una base anterior conservando sus datos', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basuracero-migration-upgrade-'));
    const dbPath = path.join(tempDir, 'incidencias.sqlite');
    const legacy = openDatabase(dbPath);
    await legacy.exec(`
      CREATE TABLE tipos_incidencias (id INTEGER PRIMARY KEY AUTOINCREMENT, nombre TEXT NOT NULL UNIQUE);
      CREATE TABLE incidencias (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tipo_id INTEGER NOT NULL,
        descripcion TEXT NOT NULL,
        fecha DATETIME DEFAULT CURRENT_TIMESTAMP,
        estado TEXT DEFAULT 'activa'
      );
      INSERT INTO tipos_incidencias (nombre) VALUES ('Legacy');
      INSERT INTO incidencias (tipo_id, descripcion) VALUES (1, 'Dato que debe conservarse');
    `);
    await legacy.close();

    runMigrations(dbPath);
    runMigrations(dbPath);

    const db = openDatabase(dbPath);
    const columns = await db.all('PRAGMA table_info(incidencias)');
    const preserved = await db.get('SELECT descripcion, tipo_id FROM incidencias WHERE id = 1');
    const migrations = await db.get('SELECT COUNT(*) AS total FROM schema_migrations');
    const integrity = await db.get('PRAGMA integrity_check');
    const foreignKeyErrors = await db.all('PRAGMA foreign_key_check');
    await db.close();

    expect(columns.map((item) => item.name)).toEqual(expect.arrayContaining(['direccion_json', 'fecha_spam']));
    expect(preserved).toEqual({ descripcion: 'Dato que debe conservarse', tipo_id: 1 });
    expect(migrations.total).toBe(expectedMigrationCount);
    expect(integrity.integrity_check).toBe('ok');
    expect(foreignKeyErrors).toHaveLength(0);
  });
});

test('adds round 1 without revising legacy votes, closure metadata or producing a false archive',async()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'bc-round-migration-fixture-'));
  const file=path.join(tmp,'prior.sqlite');
  const legacy=openDatabase(file);
  try {
    await legacy.exec(`CREATE TABLE tipos_incidencias(id INTEGER PRIMARY KEY AUTOINCREMENT,nombre TEXT NOT NULL UNIQUE);
      INSERT INTO tipos_incidencias(id,nombre) VALUES(1,'Legacy');
      CREATE TABLE incidencias(id INTEGER PRIMARY KEY AUTOINCREMENT,tipo_id INTEGER NOT NULL,descripcion TEXT NOT NULL,
        fecha DATETIME DEFAULT CURRENT_TIMESTAMP,estado TEXT DEFAULT 'activa',fecha_solucion DATETIME,
        cierre_origen TEXT,cierre_canal TEXT);
      INSERT INTO incidencias(id,tipo_id,descripcion,fecha,estado,fecha_solucion,cierre_origen,cierre_canal)
        VALUES(1,1,'legacy fixture','2026-01-01 09:00:00','solucionada','2026-03-01 12:34:56','votos',NULL);
      CREATE TABLE reportes_solucion(id INTEGER PRIMARY KEY AUTOINCREMENT,incidencia_id INTEGER,ip TEXT,
        fecha DATETIME,usuario TEXT,es_autor INTEGER,FOREIGN KEY(incidencia_id) REFERENCES incidencias(id));
      INSERT INTO reportes_solucion(id,incidencia_id,ip,fecha,usuario,es_autor) VALUES
      (17,1,'fixture-anon-a','2026-03-01 12:11:10','Fixture A',NULL),
      (42,1,'fixture-anon-b','2026-03-01 12:34:56','Fixture B',0);`);
    const old=await legacy.all('SELECT * FROM reportes_solucion ORDER BY id');
    await legacy.close();
    runMigrations(file);runMigrations(file);
    const upgraded=openDatabase(file);
    try {
      expect(await upgraded.all('SELECT * FROM reportes_solucion ORDER BY id')).toEqual(old);
      expect(await upgraded.get('SELECT estado,fecha_solucion,cierre_origen,cierre_canal,ronda_resolucion FROM incidencias WHERE id=1')).toEqual({estado:'solucionada',fecha_solucion:'2026-03-01 12:34:56',cierre_origen:'votos',cierre_canal:null,ronda_resolucion:1});
      expect(await upgraded.all('SELECT * FROM rondas_cerradas')).toEqual([]);
      expect(await upgraded.all('SELECT * FROM reportes_solucion_historicos')).toEqual([]);
      expect(await upgraded.all('PRAGMA foreign_key_check')).toEqual([]);
      expect(await upgraded.get('PRAGMA integrity_check')).toEqual({integrity_check:'ok'});
    } finally {await upgraded.close();}
  } finally {fs.rmSync(tmp,{recursive:true,force:true});}
});
