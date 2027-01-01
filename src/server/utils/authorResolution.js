const { normalizeRound, withResolutionTransaction } = require('./resolutionRound');

function requiredVotes(fecha, settings) {
  const ageDays = (Date.now() - new Date(fecha).getTime()) / (1000 * 60 * 60 * 24);
  const oldAfter = Number.parseInt(settings.DIAS_PARA_CONSIDERAR_ANTIGUA, 10) || 14;
  return ageDays > oldAfter
    ? Number.parseInt(settings.REPORTES_PARA_SOLUCIONAR_ANTIGUA, 10) || 2
    : Number.parseInt(settings.REPORTES_PARA_SOLUCIONAR, 10) || 3;
}

async function registerResolutionVote({
  dbPath, incidenciaId, codigoUnico, ip, nombre, expectedRound, settings = {}, ownerOnly = false
}) {
  const supplied = expectedRound !== undefined;
  const round = supplied ? normalizeRound(expectedRound) : 1;
  if (!round) return { status: 'invalid' };
  return withResolutionTransaction(dbPath, async ({ get, run }) => {
    const current = await get(`
      SELECT id,estado,fecha,codigo_unico,ronda_resolucion FROM incidencias WHERE id=?`, [incidenciaId]);
    if (!current) return { status: 'notFound' };
    if (current.ronda_resolucion !== round) return { status: 'stale', round: current.ronda_resolucion };
    if (current.estado !== 'activa') return { status: 'closed', round };
    const esAutor = Boolean(current.codigo_unico && codigoUnico && current.codigo_unico === codigoUnico);
    if (ownerOnly && !esAutor) return { status: 'invalidOwner' };
    if (!esAutor) {
      const existing = await get('SELECT id FROM reportes_solucion WHERE incidencia_id=? AND ip IS ?', [incidenciaId, ip]);
      if (existing) return { status: 'duplicate', round };
    }
    await run(`
      INSERT INTO reportes_solucion (incidencia_id,ip,fecha,usuario,es_autor)
      VALUES(?,?,datetime('now','localtime'),?,?)`, [incidenciaId, ip, nombre, esAutor ? 1 : 0]);
    const { count } = await get('SELECT COUNT(*) AS count FROM reportes_solucion WHERE incidencia_id=?', [incidenciaId]);
    const close = esAutor || count >= requiredVotes(current.fecha, settings);
    let origin = null;
    if (close) {
      origin = esAutor ? 'autor' : 'votos';
      const closed = await run(`
        UPDATE incidencias SET estado='solucionada',fecha_solucion=datetime('now','localtime'),
          cierre_origen=?,cierre_canal=NULL
        WHERE id=? AND estado='activa' AND ronda_resolucion=?`, [origin, incidenciaId, round]);
      if (closed.changes !== 1) throw new Error('La ronda de resolución ha cambiado.');
    }
    return { status: 'ok', round, esAutor, solucionada: close, reportes_solucion: count, origin };
  });
}

// Backward-compatible direct owner helper; omitted round works only for round 1.
async function resolveWithOwnerCode(args) {
  const result = await registerResolutionVote({ ...args, ownerOnly: true });
  return result.status === 'ok' && result.solucionada;
}
module.exports = { resolveWithOwnerCode, registerResolutionVote };
