const sqlite3 = require('sqlite3');

// The existing author code is the sole authority here. A separate connection
// avoids interleaving BEGIN/COMMIT with other asynchronous statements on the API's main connection.
async function resolveWithOwnerCode({ dbPath, incidenciaId, codigoUnico, ip, nombre }) {
  const conn = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE);
  conn.configure('busyTimeout', 5000);
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    conn.run(sql, params, function done(error) { error ? reject(error) : resolve(this.changes); });
  });
  try {
    await run('PRAGMA foreign_keys=ON');
    await run('BEGIN IMMEDIATE');
    try {
      const changed = await run(`UPDATE incidencias SET estado='solucionada',fecha_solucion=datetime('now','localtime'),cierre_origen='autor' WHERE id=? AND estado='activa' AND codigo_unico=?`, [incidenciaId,codigoUnico]);
      if (changed) await run(`INSERT INTO reportes_solucion(incidencia_id,ip,fecha,usuario,es_autor) VALUES(?,?,datetime('now','localtime'),?,1)`,[incidenciaId,ip,nombre]);
      await run('COMMIT');
      return changed===1;
    } catch (error) {
      await run('ROLLBACK').catch(()=>{});
      throw error;
    }
  } finally {
    await new Promise((resolve,reject)=>conn.close(error=>error?reject(error):resolve()));
  }
}
module.exports={resolveWithOwnerCode};
