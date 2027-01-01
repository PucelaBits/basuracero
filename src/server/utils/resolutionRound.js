const sqlite3 = require('sqlite3');

function normalizeRound(value) {
  if (typeof value === 'string') {
    if (!/^[1-9]\d*$/.test(value)) return null;
    value = Number(value);
  }
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

// Limit contending local SQLite resolution writes to one worker. BEGIN IMMEDIATE
// still guards against independent processes and the notification connection.
const tails = new Map();
function withResolutionTransaction(dbPath, callback) {
  const task = (tails.get(dbPath) || Promise.resolve()).then(() => runResolutionTransaction(dbPath, callback));
  const tail = task.catch(() => {});
  tails.set(dbPath, tail);
  tail.then(() => { if (tails.get(dbPath) === tail) tails.delete(dbPath); });
  return task;
}

// Dedicated connection prevents the main API connection interleaving its own
// async SQL statements in a resolution transaction.
async function runResolutionTransaction(dbPath, callback) {
  const conn = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE);
  conn.configure('busyTimeout', 5000);
  const run = (sql, params = []) => new Promise((resolve, reject) =>
    conn.run(sql, params, function done(error) {
      error ? reject(error) : resolve({ changes: this.changes, lastID: this.lastID });
    }));
  const get = (sql, params = []) => new Promise((resolve, reject) =>
    conn.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
  try {
    await run('PRAGMA foreign_keys=ON');
    await run('BEGIN IMMEDIATE');
    try {
      const result = await callback({ get, run });
      await run('COMMIT');
      return result;
    } catch (error) {
      await run('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    await new Promise((resolve, reject) => conn.close(error => error ? reject(error) : resolve()));
  }
}

// Must be called under the caller's existing BEGIN IMMEDIATE. No nested
// transaction. Community reopening is reserved to the exact closed vote round.
async function archiveAndReopen({
  get, run, incidenceId, expectedRound, expectedClosedAt, requireCommunity = true
}) {
  const round = normalizeRound(expectedRound);
  if (!round || round >= Number.MAX_SAFE_INTEGER || expectedClosedAt === undefined) return null;
  const current = await get(`
    SELECT id,estado,ronda_resolucion,fecha_solucion,cierre_origen,cierre_canal
    FROM incidencias WHERE id=?`, [incidenceId]);
  if (!current || current.estado !== 'solucionada' || current.ronda_resolucion !== round ||
      current.fecha_solucion !== expectedClosedAt ||
      (requireCommunity && (current.cierre_origen !== 'votos' || current.cierre_canal !== null || !current.fecha_solucion))) {
    return null;
  }
  await run(`
    INSERT INTO rondas_cerradas(incidencia_id,ronda,fecha_cierre,cierre_origen,cierre_canal,fecha_reapertura)
    VALUES(?,?,?,?,?,datetime('now','localtime'))`,
  [incidenceId, round, current.fecha_solucion, current.cierre_origen, current.cierre_canal]);
  const copied = await run(`
    INSERT INTO reportes_solucion_historicos(id,incidencia_id,ronda,ip,fecha,usuario,es_autor)
    SELECT id,incidencia_id,?,ip,fecha,usuario,es_autor FROM reportes_solucion WHERE incidencia_id=?`,
  [round, incidenceId]);
  const erased = await run('DELETE FROM reportes_solucion WHERE incidencia_id=?', [incidenceId]);
  if (copied.changes !== erased.changes) throw new Error('No se pudo conservar la ronda de votos.');
  const reopened = await run(`
    UPDATE incidencias SET estado='activa',fecha_solucion=NULL,fecha_spam=NULL,
      cierre_origen=NULL,cierre_canal=NULL,ronda_resolucion=ronda_resolucion+1
    WHERE id=? AND estado='solucionada' AND ronda_resolucion=? AND fecha_solucion IS ?`,
  [incidenceId, round, expectedClosedAt]);
  if (reopened.changes !== 1) throw new Error('La ronda de resolución ha cambiado.');
  return { ok: true, newRound: round + 1, archivedVotes: copied.changes };
}

// Explicit erase is different from reopening: it intentionally removes the
// current and archived votes and the closure archive. Do not reuse a round
// number; delayed browser/email requests from the erased round must fail.
async function eraseResolutionReports({ get, run, incidenceId }) {
  const current = await get('SELECT id,estado,ronda_resolucion FROM incidencias WHERE id=?', [incidenceId]);
  if (!current) return null;
  if (!normalizeRound(current.ronda_resolucion) || current.ronda_resolucion >= Number.MAX_SAFE_INTEGER) throw new Error('Ronda de resolución inválida.');
  const active = await run('DELETE FROM reportes_solucion WHERE incidencia_id=?', [incidenceId]);
  const historical = await run('DELETE FROM reportes_solucion_historicos WHERE incidencia_id=?', [incidenceId]);
  await run('DELETE FROM rondas_cerradas WHERE incidencia_id=?', [incidenceId]);
  const changed = await run(`
    UPDATE incidencias SET ronda_resolucion=ronda_resolucion+1,
      estado=CASE WHEN estado='solucionada' THEN 'activa' ELSE estado END,
      fecha_solucion=CASE WHEN estado='solucionada' THEN NULL ELSE fecha_solucion END,
      cierre_origen=CASE WHEN estado='solucionada' THEN NULL ELSE cierre_origen END,
      cierre_canal=CASE WHEN estado='solucionada' THEN NULL ELSE cierre_canal END
    WHERE id=? AND ronda_resolucion=?`, [incidenceId, current.ronda_resolucion]);
  if (changed.changes !== 1) throw new Error('La ronda de resolución ha cambiado.');
  return { activeVotes: active.changes, historicalVotes: historical.changes, newRound: current.ronda_resolucion + 1 };
}

module.exports = { normalizeRound, withResolutionTransaction, archiveAndReopen, eraseResolutionReports };
