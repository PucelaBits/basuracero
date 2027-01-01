const db = require('../src/server/config/database');
const readline = require('readline');
const { withResolutionTransaction, eraseResolutionReports } = require('../src/server/utils/resolutionRound');

async function borrarReportesSolucion(incidenciaId) {
  await db.ready;
  return withResolutionTransaction(db.dbPath, async ({get,run}) => {
    const deleted = await eraseResolutionReports({get,run,incidenceId:incidenciaId});
    if (!deleted) throw new Error('Incidencia no encontrada.');
    return deleted;
  });
}

async function main() {
  const incidenciaId = process.argv[2];
  try {
    if (!incidenciaId) {
      console.log('Debe proporcionar el ID de la incidencia como argumento.');
      return;
    }
    const rl = readline.createInterface({input:process.stdin,output:process.stdout});
    const confirmacion = await new Promise(resolve => rl.question(
      `¿Está seguro de que desea borrar todos los reportes de solución, actuales e históricos, de la incidencia ${incidenciaId}? (s/n): `, resolve));
    rl.close();
    if (confirmacion.toLowerCase() !== 's') {
      console.log('Operación cancelada.');
      return;
    }
    const deleted = await borrarReportesSolucion(incidenciaId);
    console.log(`Se han borrado ${deleted.activeVotes} votos actuales y ${deleted.historicalVotes} históricos.`);
    console.log('Operación completada con éxito.');
  } finally {
    await db.ready.catch(()=>{});
    await new Promise((resolve,reject) => db.close(error => error ? reject(error) : resolve()));
  }
}
if (require.main === module) main().catch(error => { console.error(error.message);process.exitCode=1; });
module.exports={borrarReportesSolucion};
