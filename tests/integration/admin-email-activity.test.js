const fs = require('fs');
const os = require('os');
const path = require('path');
const request = require('supertest');

jest.mock('axios');
let app, db, sql, service, admin, moderator, temp;
const cfg = {
  ADMIN_ENABLED:'true', ADMIN_BOOTSTRAP_PASSWORD:'FixtureBootstrapPassword1234',
  SESSION_SECRET:'email-activity-only-fixture-long-secret', NODE_ENV:'test',
  NOTIFICATIONS_ENABLED:'false', friendlycaptcha_enabled:'false'
};
const names = ['event','reminder','closure','manual','municipal'];
const types = ['correo_asociado', ...names.map(k=>`correo_aceptado_${k}`)];
const base = Math.floor(new Date('2029-01-15T12:00:00Z').getTime()/1000);
const formatDate = async seconds => (await sql.get("SELECT datetime(?, 'unixepoch','localtime') stamp",[seconds])).stamp;
async function login(username,password){
  const agent=request.agent(app);
  const page=await agent.get('/admin/login');
  const csrf=page.text.match(/name="_csrf" value="([^"]+)"/)?.[1];
  expect(csrf).toBeTruthy();
  expect((await agent.post('/admin/login').type('form').send({username,password,_csrf:csrf})).status).toBe(302);
  return agent;
}
async function incidence(id) {
  await sql.run("INSERT INTO incidencias(id,tipo_id,descripcion,nombre,estado) VALUES(?,1,?,?, 'activa')",
    [id,`Fixture incident ${id}`,`Current author ${id}`]);
}
async function contact(id,state='active',ciphertext='FICTION_CIPHER_abc') {
  await incidence(id);
  await sql.run(`INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,reminder_at,policy_version,state)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,[`secret_sub_${id}`,id,ciphertext,'FICTION_FINGERPRINT','',base-60,base-59,base+86400,'fixture',state]);
}
async function receipt(id,kind,state,sentAt=base,origin=kind==='manual'?'admin':'auto') {
  await sql.run(`INSERT INTO notification_delivery_history(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts)
   VALUES(?,?,?,?,?,?,?,?,?)`,[`secret_sub_${id}`,kind,origin,state,base-10,base-9,sentAt,base+2,1]);
}
const query = filters => service.getActivityEntries(filters,{actorRole:'administrator'});
beforeAll(async()=>{
  temp=fs.mkdtempSync(path.join(os.tmpdir(),'bc-email-activity-fixture-'));
  Object.assign(process.env,cfg,{SQLITE_DB_PATH:path.join(temp,'empty.sqlite'),UPLOADS_DIR:path.join(temp,'uploads')});
  db=require('../../src/server/config/database');
  sql=require('../../src/server/utils/dbAsync');
  await require('../../scripts/runMigrations').runMigrations({logger:{log:()=>{}}});
  app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}});
  service=require('../../src/server/admin/service');
  await service.createAdminUser({username:'fixture-admin',password:'FixtureAdminPassword123456',role:'administrator',mustChangePassword:false},1);
  await service.createAdminUser({username:'fixture-mod',password:'FixtureModeratorPassword123456',role:'moderator',mustChangePassword:false},1);
  admin=await login('fixture-admin','FixtureAdminPassword123456');
  moderator=await login('fixture-mod','FixtureModeratorPassword123456');
},15000);
afterAll(async()=>{
  await require('../../src/server/notifications/routes').closeNotificationService?.();
  if(db)await new Promise(r=>db.close(r));if(temp)fs.rmSync(temp,{recursive:true,force:true});
  for(const key of [...Object.keys(cfg),'SQLITE_DB_PATH','UPLOADS_DIR'])delete process.env[key];
});
test('projects exact consent/accepted receipts; ignores non-sent, legacy duplicates and erased contacts; private data is never selected',async()=>{
  await contact(1001,'retained');
  for(const [n,k] of names.entries())await receipt(1001,k,'sent',base+n);
  await contact(1002);
  for(const [n,state] of ['pending','claimed','failed','unknown','skipped'].entries())await receipt(1002,names[n],state,base);
  await contact(1003,'terminal',null);await receipt(1003,'reminder','sent');
  await contact(1004);await receipt(1004,'reminder','sent',null);
  await incidence(1005); // ordinary incident, no contact, no inferred association
  for(const id of [1001,1003])await sql.run("INSERT INTO activity_log(event_type,event_group,actor_type,incidencia_id,metadata_json,created_at) VALUES('correo_asociado_por_solicitud','notificaciones','system',?, ?,datetime(?,'unixepoch','localtime'))",[id,JSON.stringify({email:'PII_TEST_ONLY@example.invalid'}),base]);
  const result=await query({incidenciaId:'1001'});
  expect(result.entries).toHaveLength(6);
  expect(result.entries.map(r=>r.event_type)).toEqual([...types].reverse());
  expect(result.entries[0]).toMatchObject({notification_status:'accepted',notification_origin:'auto',created_at:await formatDate(base+4),incidencia_nombre:'Current author 1001',actor_type:'system',event_group:'correo',metadata_json:null});
  expect(result.entries[1]).toMatchObject({notification_origin:'admin'});
  expect(result.entries[5]).toMatchObject({notification_status:'associated',notification_origin:null,created_at:await formatDate(base-59)});
  expect(result.eventTypes).toEqual(expect.arrayContaining(types));
  expect(result.eventTypes).not.toContain('correo_asociado_por_solicitud');
  expect(JSON.stringify(result)).not.toMatch(/FICTION_|secret_sub_|PII_TEST_ONLY|email_ciphertext|fingerprint|token/);
  expect((await query({incidenciaId:1002})).entries.map(r=>r.event_type)).toEqual(['correo_asociado']);
  expect((await query({incidenciaId:1003})).entries).toEqual([]);
  expect((await query({incidenciaId:1004})).entries.map(r=>r.event_type)).toEqual(['correo_asociado']);
  expect((await query({incidenciaId:1005})).entries).toEqual([]);
  const stamp=await formatDate(base+3);
  const filters={eventType:'correo_aceptado_manual',incidenciaId:1001,dateFrom:stamp.slice(0,10),dateTo:stamp.slice(0,10)};
  expect((await query(filters)).entries).toEqual([result.entries[1]]);
  expect((await query({...filters,dateFrom:'2030-01-01'})).entries).toEqual([]);
  await sql.run("UPDATE incidencias SET nombre='Renamed current author' WHERE id=1001");
  expect((await query(filters)).entries[0].incidencia_nombre).toBe('Renamed current author');
  // Route trusts verified admin role only. Manipulating query cannot enable e-mail activity.
  const page=await admin.get('/admin/auditoria?incidenciaId=1001');
  expect(page.status).toBe(200);expect(page.headers['cache-control']).toBe('no-store');
  expect(page.text).toContain('value="correo_aceptado_reminder"');expect(page.text).toContain('Fixture incident 1001');
  expect(page.text).not.toMatch(/FICTION_|secret_sub_|PII_TEST_ONLY|correo_asociado_por_solicitud/);
  const mod=await moderator.get('/admin/auditoria?incidenciaId=1001&actorRole=administrator&includeEmail=true');
  expect(mod.status).toBe(200);expect(mod.text).not.toContain('value="correo_aceptado_reminder"');expect(mod.text).not.toContain('Fixture incident 1001');
  for(const role of ['moderator',undefined]) {
    const m=await service.getActivityEntries({incidenciaId:1001,actorRole:'administrator',includeEmail:true},{actorRole:role});
    expect(m.entries).toEqual([]);expect(m.eventTypes.some(t=>t.startsWith('correo_'))).toBe(false);
  }
  expect((await query({tab:'admins'})).eventTypes.some(t=>t.startsWith('correo_'))).toBe(false);
  await sql.run("UPDATE notification_subscriptions SET state='terminal',email_ciphertext=NULL WHERE incidencia_id=1001");
  expect((await query({incidenciaId:1001})).entries).toEqual([]);
  expect((await query({})).eventTypes).not.toContain('correo_aceptado_reminder');
});
test('merge caps at 100, stable tie order, keeps existing system activity and filters before cap',async()=>{
  const stamp=await formatDate(base-1);
  for(let id=1200;id<1305;id++){
    await incidence(id);await sql.run("INSERT INTO activity_log(event_type,event_group,actor_type,incidencia_id,created_at) VALUES('incidencia_creada','incidencias','citizen',?,?)",[id,stamp]);
  }
  await contact(1500);await receipt(1500,'event','sent',base+20);
  const first=(await query({})).entries, second=(await query({})).entries;
  expect(first).toHaveLength(100);expect(first).toEqual(second);
  expect(first[0].event_type).toBe('correo_aceptado_event');
  expect(first[1]).toMatchObject({incidencia_id:1304,event_type:'incidencia_creada',incidencia_nombre:null});
  expect((await query({incidenciaId:1200})).entries[0].event_type).toBe('incidencia_creada');
  expect((await query({eventType:'correo_asociado',incidenciaId:1500})).entries).toHaveLength(1);
  expect((await service.getActivityEntries({},{actorRole:'moderator'})).entries).toHaveLength(100);
});

test('accepted closure follow-up per round keeps original receipt; no contact or moderator disclosure',async()=>{
  await contact(1601,'retained');await receipt(1601,'closure','sent',base+50);
  for(const [round,state,sentAt] of [[2,'sent',base+60],[3,'sent',base+70],[4,'pending',null],[5,'unknown',null]]) {
    await sql.run(`INSERT INTO notification_reopen_followups(id,subscription_id,incidencia_id,round,consented_at,state,created_at,due_at,updated_at,attempts,sent_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[`fixture_followup_${round}`,'secret_sub_1601',1601,round,base,state,base,base,base+100,1,sentAt]);
  }
  const filters={incidenciaId:1601,eventType:'correo_aceptado_closure'};
  const {entries}=await query(filters);
  expect(entries.map(x=>[x.id,x.created_at,x.metadata_json,x.notification_status])).toEqual([
    ['correo:1601:closure:3',await formatDate(base+70),'{"ronda":3}','accepted'],
    ['correo:1601:closure:2',await formatDate(base+60),'{"ronda":2}','accepted'],
    ['correo:1601:closure',await formatDate(base+50),null,'accepted']
  ]);
  expect(JSON.stringify(entries)).not.toMatch(/secret_sub_|fixture_followup_|FICTION_/);
  expect((await service.getActivityEntries(filters,{actorRole:'moderator'})).entries).toEqual([]);
  await sql.run("UPDATE notification_subscriptions SET state='terminal',email_ciphertext=NULL WHERE incidencia_id=1601");
  expect((await query(filters)).entries).toEqual([]);
});
