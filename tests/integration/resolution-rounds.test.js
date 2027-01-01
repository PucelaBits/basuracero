const fs=require('fs');
const os=require('os');
const path=require('path');
const request=require('supertest');
jest.mock('axios');
const cfg={
 NODE_ENV:'test',ADMIN_ENABLED:'true',ADMIN_BOOTSTRAP_PASSWORD:'ResolutionFixturePassword12345',
 SESSION_SECRET:'resolution-fixture-session-secret-long',friendlycaptcha_enabled:'false',NOTIFICATIONS_ENABLED:'false'
};
let temp,db,sql,app,service,utils,register,dbPath;
const opts={DIAS_PARA_CONSIDERAR_ANTIGUA:'14',REPORTES_PARA_SOLUCIONAR_ANTIGUA:'2',REPORTES_PARA_SOLUCIONAR:'3'};
async function incident(name='Round fixture'){
 const {lastID}=await sql.run(`INSERT INTO incidencias(tipo_id,descripcion,nombre,fecha,estado,codigo_unico)
   VALUES(1,?, 'Test owner',datetime('now','localtime','-100 days'),'activa','owner-fixture-code')`,[name]);
 return lastID;
}
const current=id=>sql.get('SELECT id,estado,fecha_solucion,cierre_origen,cierre_canal,ronda_resolucion FROM incidencias WHERE id=?',[id]);
const vote=(id,ip,expectedRound,nombre='Vecino Uno',codigoUnico)=>register({dbPath,incidenciaId:id,ip,nombre,expectedRound,codigoUnico,settings:opts});
async function reopen(id,requireCommunity=true){
 const before=await current(id);
 return utils.withResolutionTransaction(dbPath,({get,run})=>utils.archiveAndReopen({get,run,incidenceId:id,expectedRound:before.ronda_resolucion,expectedClosedAt:before.fecha_solucion,requireCommunity}));
}
const count=(table,id)=>sql.get(`SELECT COUNT(*) count FROM ${table} WHERE incidencia_id=?`,[id]).then(x=>x.count);
beforeAll(async()=>{
 temp=fs.mkdtempSync(path.join(os.tmpdir(),'bc-round-fixture-'));dbPath=path.join(temp,'empty.sqlite');
 Object.assign(process.env,cfg,{SQLITE_DB_PATH:dbPath,UPLOADS_DIR:path.join(temp,'uploads')});
 db=require('../../src/server/config/database');sql=require('../../src/server/utils/dbAsync');
 await require('../../scripts/runMigrations').runMigrations({logger:{log:()=>{}}});
 app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}});
 app.set('trust proxy',1);
 service=require('../../src/server/admin/service');utils=require('../../src/server/utils/resolutionRound');register=require('../../src/server/utils/authorResolution').registerResolutionVote;
});
afterAll(async()=>{
 await require('../../src/server/notifications/routes').closeNotificationService?.();if(db)await new Promise(r=>db.close(r));if(temp)fs.rmSync(temp,{recursive:true,force:true});
 for(const key of [...Object.keys(cfg),'SQLITE_DB_PATH','UPLOADS_DIR'])delete process.env[key];
});
test('atomic threshold across concurrent votes; reopening preserves exact historical IDs, timestamps, origin and current votes only',async()=>{
 const id=await incident('concurrent');
 const results=await Promise.all(Array.from({length:9},(_,i)=>vote(id,'fixture-'+i,1)));
 expect(results.filter(x=>x.status==='ok')).toHaveLength(2);
 expect(results.filter(x=>x.status==='ok'&&x.solucionada)).toHaveLength(1);
 expect(results.filter(x=>x.status==='closed')).toHaveLength(7);
 const old=await current(id);expect(old).toMatchObject({estado:'solucionada',cierre_origen:'votos',ronda_resolucion:1});
 const prior=await sql.all('SELECT id,incidencia_id,ip,fecha,usuario,es_autor FROM reportes_solucion WHERE incidencia_id=? ORDER BY id',[id]);
 expect(await reopen(id)).toEqual({ok:true,newRound:2,archivedVotes:2});
 expect(await current(id)).toMatchObject({estado:'activa',fecha_solucion:null,cierre_origen:null,cierre_canal:null,ronda_resolucion:2});
 expect(await count('reportes_solucion',id)).toBe(0);
 expect(await sql.all('SELECT id,incidencia_id,ip,fecha,usuario,es_autor FROM reportes_solucion_historicos WHERE incidencia_id=? ORDER BY id',[id])).toEqual(prior);
 expect(await sql.get('SELECT ronda,fecha_cierre,cierre_origen FROM rondas_cerradas WHERE incidencia_id=?',[id])).toEqual({ronda:1,fecha_cierre:old.fecha_solucion,cierre_origen:'votos'});
 expect(await vote(id,prior[0].ip,1)).toMatchObject({status:'stale',round:2});
 expect(await vote(id,prior[0].ip,undefined)).toMatchObject({status:'stale',round:2});
 const v=await vote(id,prior[0].ip,2);expect(v).toMatchObject({status:'ok',solucionada:false,reportes_solucion:1});
 expect(await vote(id,prior[0].ip,2)).toMatchObject({status:'duplicate'});
 expect(await count('reportes_solucion_historicos',id)).toBe(2);
});
test('real API accepts legacy only round1, refreshes round after reopen, author closes current round and is immune to community reopen',async()=>{
 const id=await incident('real API');
 const post=(ip,data)=>request(app).post('/api/incidencias/'+id+'/solucionada').set('X-Forwarded-For',ip).send({nombre:'Vecino API',...data});
 expect((await post('192.0.2.1',{})).status).toBe(200);
 expect((await post('192.0.2.2',{ronda_resolucion:1})).body.solucionada).toBe(true);
 expect(await reopen(id)).toMatchObject({newRound:2});
 const detail=await request(app).get('/api/incidencias/'+id);expect(detail.body).toMatchObject({ronda_resolucion:2,reportes_solucion:0,estado:'activa'});
 const list=await request(app).get('/api/incidencias');expect(list.body.incidencias.find(x=>x.id===id)).toMatchObject({ronda_resolucion:2,reportes_solucion:0});
 for(const value of [undefined,1,'1']){const res=await post('192.0.2.3',value===undefined?{}:{ronda_resolucion:value});expect(res.status).toBe(409);expect(res.body.ronda_resolucion).toBe(2);}
 for(const value of [null,0,-1,'2.1','02',true,{},[]])expect((await post('192.0.2.3',{ronda_resolucion:value})).status).toBe(400);
 expect(await count('reportes_solucion',id)).toBe(0);
 expect((await post('192.0.2.1',{ronda_resolucion:'2',codigoUnico:'owner-fixture-code'})).body).toMatchObject({solucionada:true,esAutor:true,ronda_resolucion:2});
 expect(await reopen(id)).toBeNull();expect(await current(id)).toMatchObject({estado:'solucionada',cierre_origen:'autor'});
 expect(await count('reportes_solucion',id)).toBe(1);
});
test('archive failure rolls back closure and leaves original vote rows; stale closure guard does not change anything',async()=>{
 const id=await incident('rollback');await vote(id,'a',1);await vote(id,'b',1);
 const before=await current(id);
 await expect(utils.withResolutionTransaction(dbPath,async({get,run})=>{
  const failing=async(s,p)=>{if(s.includes('DELETE FROM reportes_solucion'))throw new Error('injected failure');return run(s,p)};
  return utils.archiveAndReopen({get,run:failing,incidenceId:id,expectedRound:1,expectedClosedAt:before.fecha_solucion});
 })).rejects.toThrow('injected failure');
 expect(await current(id)).toEqual(before);expect(await count('reportes_solucion',id)).toBe(2);expect(await count('rondas_cerradas',id)).toBe(0);
 expect(await utils.withResolutionTransaction(dbPath,({get,run})=>utils.archiveAndReopen({get,run,incidenceId:id,expectedRound:1,expectedClosedAt:'1999-01-01'}))).toBeNull();
 expect(await current(id)).toEqual(before);
});
test('admin direct and editable reopen preserve votes, archived detail, ranking and current-only bulk; explicit historical delete/erase monotonic',async()=>{
 const id=await incident('Admin archive');await vote(id,'a',1,'Vecino Ranking');await service.updateIncidenciaState(id,'solucionada',null);
 expect(await reopen(id)).toBeNull();
 await service.updateIncidenciaState(id,'activa',null);
 let detail=await service.getIncidenciaDetail(id);
 expect(detail).toMatchObject({ronda_resolucion:2,reabierta:1,reportes_solucion:0});
 expect(detail.rondasCerradas[0]).toMatchObject({ronda:1,votos:1,cierre_origen:'admin'});
 expect(detail.historicalSolutionReports[0]).toMatchObject({ronda:1,usuario:'Vecino Ranking'});
 expect(detail.historicalSolutionReports[0]).not.toHaveProperty('ip');
 const ranking=await request(app).get('/api/incidencias/usuarios/ranking?minIncidencias=1&minVotos=1&periodo=total');
 expect(ranking.status).toBe(200);const payload=JSON.stringify(ranking.body);expect(payload).toContain('Vecino Ranking');
 expect((await service.getPendingSolutionIncidencias()).some(r=>r.id===id)).toBe(false);
 expect((await service.previewOldSolvable({days:10,votes:1})).some(r=>r.id===id)).toBe(false);
 expect((await service.getAdminIncidenciasList({search:'Admin archive'}))[0]).toMatchObject({reabierta:1,ronda_resolucion:2});
 await vote(id,'a',2,'Vecino Ranking');await service.updateIncidenciaState(id,'solucionada',null);
 await service.updateIncidencia(id,{descripcion:'Admin archive',nombre:'Test owner',direccion:'',barrio:'',latitud:'',longitud:'',estado:'activa',tipoId:1,fecha:detail.fecha.slice(0,10)},null);
 detail=await service.getIncidenciaDetail(id);expect(detail.rondasCerradas.map(r=>r.ronda)).toEqual([2,1]);expect(detail.ronda_resolucion).toBe(3);
 await service.deleteSolutionReport(detail.historicalSolutionReports[0].id,null);expect(await count('reportes_solucion_historicos',id)).toBe(1);
 await vote(id,'c',3);await service.clearSolutionReports(id,null);
 expect(await current(id)).toMatchObject({estado:'activa',ronda_resolucion:4});
 expect(await count('reportes_solucion',id)).toBe(0);expect(await count('reportes_solucion_historicos',id)).toBe(0);expect(await count('rondas_cerradas',id)).toBe(0);
 expect(await vote(id,'c',3)).toMatchObject({status:'stale',round:4});
});
test('spam transition archives solved round without public reactivation; ordinary spam reactivation keeps existing votes but increments round',async()=>{
 const id=await incident('spam archive');await vote(id,'x',1);await vote(id,'y',1);
 for(let i=1;i<=3;i++)expect((await request(app).post('/api/incidencias/'+id+'/inadecuado').set('X-Forwarded-For','198.51.100.'+i).send({})).status).toBe(200);
 expect(await current(id)).toMatchObject({estado:'spam',ronda_resolucion:2});
 expect(await count('reportes_solucion_historicos',id)).toBe(2);expect(await count('reportes_solucion',id)).toBe(0);
 await service.updateIncidenciaState(id,'activa',null);expect(await current(id)).toMatchObject({estado:'activa',ronda_resolucion:3});
 const other=await incident('ordinary spam');await vote(other,'only',1);await service.updateIncidenciaState(other,'spam',null);await service.updateIncidenciaState(other,'activa',null);
 expect(await current(other)).toMatchObject({estado:'activa',ronda_resolucion:2});expect(await count('reportes_solucion',other)).toBe(1);expect(await count('rondas_cerradas',other)).toBe(0);
});
test('explicit incidence deletion removes archived rows with foreign keys intact',async()=>{
 const id=await incident('delete archive');await vote(id,'a',1);await vote(id,'b',1);await reopen(id);
 await service.deleteIncidencia(id,null,'ELIMINAR');expect(await current(id)).toBeUndefined();
 expect(await count('reportes_solucion_historicos',id)).toBe(0);expect(await count('rondas_cerradas',id)).toBe(0);
 expect(await sql.all('PRAGMA foreign_key_check')).toEqual([]);
});
