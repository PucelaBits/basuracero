const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');
jest.mock('axios');
const mockSummary = { hasEmail: true, active: true, state: 'active', manualConsent: true, manualEligible: true, manualReason: 'eligible', history: [] };
const mockService = {
  adminListSummaries: jest.fn(async ({incidenceIds}) => Object.fromEntries(incidenceIds.map(id => [id, mockSummary]))),
  adminSummary: jest.fn(async () => mockSummary),
  previewManualBatch: jest.fn(async ({incidenceIds}) => ({selected:incidenceIds.length, eligibleIds:incidenceIds.filter(id=>id!==2), counts:{'no-consent':incidenceIds.includes(2)?1:0}, capacity:250,canConfirm:true})),
  scheduleManualBatch: jest.fn(async ({incidenceIds,eligibleIds}) => ({selected:incidenceIds.length,queued:eligibleIds.length,counts:{queued:eligibleIds.length},capacity:249})),
  adminStop: jest.fn(async () => ({ok:true})),
  adminErase: jest.fn(async () => ({ok:false}))
};
jest.mock('../../src/server/notifications/routes', () => ({...jest.requireActual('../../src/server/notifications/routes'), getNotificationService: ()=>mockService}));
let app, db, dir, admin, moderator;
const token = res => res.text.match(/name="_csrf" value="([^"]+)"/)?.[1];
const nonce = res => res.text.match(/name="batchId" value="([^"]+)"/)?.[1];
const base = '/admin/incidencias/notificaciones/lote';
const post = async (agent, route, data, source='/admin/incidencias') => { const csrf=token(await agent.get(source)); return agent.post(route).type('form').send({...data,_csrf:csrf}); };
async function login(agent,name,password) {return post(agent,'/admin/login',{username:name,password},'/admin/login');}
beforeAll(async()=>{
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-admin-notification-ui-'));
  Object.assign(process.env,{SQLITE_DB_PATH:path.join(dir,'fixture.sqlite'),UPLOADS_DIR:path.join(dir,'uploads'),SESSION_SECRET:'fixture-admin-session-32-characters-min',ADMIN_ENABLED:'true',ADMIN_BOOTSTRAP_PASSWORD:'FixtureBootstrap123456789',NODE_ENV:'test'});
  db=require('../../src/server/config/database');
  const service=require('../../src/server/admin/service');
  app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}});
  admin=request.agent(app);moderator=request.agent(app);
  await service.createAdminUser({username:'fixture-admin',password:'FixtureAdminNueva123456',role:'administrator',mustChangePassword:false},1);
  await service.createAdminUser({username:'fixture-moderator',password:'FixtureModerator123456',role:'moderator',mustChangePassword:false},1);
  expect((await login(admin,'fixture-admin','FixtureAdminNueva123456')).status).toBe(302);
  expect((await login(moderator,'fixture-moderator','FixtureModerator123456')).status).toBe(302);
});
afterAll(async()=>{
  await new Promise(resolve=>db.close(resolve)); fs.rmSync(dir,{recursive:true,force:true});
  for(const key of ['SQLITE_DB_PATH','UPLOADS_DIR','SESSION_SECRET','ADMIN_ENABLED','ADMIN_BOOTSTRAP_PASSWORD']) delete process.env[key];
});
test('administrator reviews deduped selected IDs; confirmation ignores any tampered new selection',async()=>{
  const res=await post(admin,base+'/preview',{selectedIds:['1','2','1']});
  expect(res.status).toBe(200);expect(res.text).toContain('2 seleccionadas · 1 elegibles · 1 excluidas');expect(nonce(res)).toHaveLength(32);
  expect(mockService.scheduleManualBatch).not.toHaveBeenCalled();
  const confirm=await post(admin,base+'/confirm',{batchId:nonce(res),selectedIds:['99']});
  expect(confirm.status).toBe(200);expect(mockService.scheduleManualBatch.mock.calls.at(-1)[0]).toMatchObject({incidenceIds:[1,2],eligibleIds:[1]});
  expect(confirm.text).toContain('1 programados');
});
test('strict 250 unique/500 raw boundary with no silent truncation',async()=>{
  const ids=Array.from({length:250},(_,i)=>String(i+1));
  expect((await post(admin,base+'/preview',{selectedIds:[...ids,...ids]})).status).toBe(200);
  expect((await post(admin,base+'/preview',{selectedIds:[...ids,'251']})).status).toBe(400);
  expect((await post(admin,base+'/preview',{selectedIds:['1x']})).status).toBe(400);
});
test('private actions block moderators, missing or cross-session CSRF and GET mutation',async()=>{
  expect((await post(moderator,base+'/preview',{selectedIds:['1']})).status).toBe(403);
  expect((await post(moderator,'/admin/incidencias/1/notificaciones/cancelar',{confirm:1})).status).toBe(403);
  expect((await admin.post(base+'/preview').type('form').send({selectedIds:['1']})).status).toBe(403);
  expect((await admin.post(base+'/preview').type('form').send({_csrf:token(await moderator.get('/admin/incidencias')),selectedIds:['1']})).status).toBe(403);
  expect((await admin.get(base+'/preview')).status).not.toBe(200);
  expect((await moderator.get('/admin/incidencias?notification=eligible')).text).not.toContain('Elegibles para recordatorio adicional');
});
test('nonce bound to session and actor, forged or new session cannot confirm',async()=>{
  const res=await post(admin,base+'/preview',{selectedIds:['1']});
  const other=request.agent(app);await login(other,'fixture-admin','FixtureAdminNueva123456');
  expect((await post(other,base+'/confirm',{batchId:nonce(res)})).status).toBe(400);
  expect((await post(admin,base+'/confirm',{batchId:'malformed'})).status).toBe(400);
});
test('admin erasure requires confirmation and only sends generic outcome, no email echo',async()=>{
  const erasure='/admin/incidencias/1/notificaciones/cotejar-y-eliminar';
  expect((await post(admin,erasure,{email:'fixture@example.invalid'})).status).toBe(400);
  const res=await post(admin,erasure,{email:'fixture@example.invalid',confirm:1});
  expect(res.status).toBe(302);expect(res.headers.location).not.toContain('fixture');expect(res.text).not.toContain('fixture@example.invalid');
});

test('blocked preview has no confirm nonce and invalidates previous preview',async()=>{
 const good=await post(admin,base+'/preview',{selectedIds:['1']});
 mockService.previewManualBatch.mockResolvedValueOnce({selected:1,eligibleIds:[1],counts:{eligible:1},capacity:0,canConfirm:false});
 const blocked=await post(admin,base+'/preview',{selectedIds:['1']});
 expect(blocked.status).toBe(200);expect(nonce(blocked)).toBeUndefined();
 expect((await post(admin,base+'/confirm',{batchId:nonce(good)})).status).toBe(400);
});

test('admin detail shows mailbox verification and observations without exposing address; moderator does not see private summary',async()=>{
 await new Promise((resolve,reject)=>db.run("INSERT INTO incidencias(id,tipo_id,descripcion,nombre,estado,latitud,longitud) VALUES(1,1,'Prueba ficticia','Vecina ficticia','solucionada',41.65,-4.73)",e=>e?reject(e):resolve()));
 const flags={...mockSummary,active:false,state:'retained',stoppedReason:'email-closed',emailVerified:true,emailVerifiedAt:1893456000,closedByEmail:true,lastPendingObservedAt:1893456001,municipalConfirmedAt:1893456002,municipalConfirmedSource:'email_link',municipalConsent:true,history:[{kind:'municipal',state:'sent',sentAt:1893456001}],email:'private@example.invalid'};
 mockService.adminSummary.mockResolvedValueOnce(flags);
 const detail=await admin.get('/admin/incidencias/1');
 expect(detail.status).toBe(200);expect(detail.text).toContain('Correo verificado');expect(detail.text).toContain('Cerrada desde enlace de correo');expect(detail.text).toContain('Última comprobación: sigue pendiente');expect(detail.text).toContain('Confirmó haber avisado al organismo');expect(detail.text).toContain('No acredita recepción');expect(detail.text).toContain('Recordatorio de aviso al organismo');expect(detail.text).not.toContain('private@example.invalid');
 const mod=await moderator.get('/admin/incidencias/1');expect(mod.text).not.toContain('Correo verificado');expect(mod.text).not.toContain('Última comprobación: sigue pendiente');expect(mod.text).not.toContain('Confirmó haber avisado al organismo');
 mockService.adminSummary.mockResolvedValueOnce({...mockSummary,emailVerified:false,closedByEmail:false});
 const unverified=await admin.get('/admin/incidencias/1');expect(unverified.text).toContain('Correo no verificado');
});
