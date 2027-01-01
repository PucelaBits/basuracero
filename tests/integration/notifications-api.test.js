const fs=require('fs');const os=require('os');const path=require('path');const request=require('supertest');
let app,internal,db,dbAsync,closeNotifications;
const configEnv={NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_PRIVACY_CONTROLLER:'Controlador de prueba ficticio',NOTIFICATIONS_PRIVACY_CONTACT:'privacidad@example.invalid',NOTIFICATIONS_PRIVACY_PROVIDER:'Transporte falso',NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:'Información ficticia de prueba',NOTIFICATIONS_SECRET:Buffer.alloc(32,3).toString('base64'),NOTIFICATIONS_WORKER_TOKEN:'test-token-'.repeat(5),NOTIFICATIONS_PUBLIC_BASE_URL:'https://example.invalid'};
const auth=`Bearer ${configEnv.NOTIFICATIONS_WORKER_TOKEN}`;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
beforeAll(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-notif-api-'));
 Object.assign(process.env,configEnv,{SQLITE_DB_PATH:path.join(dir,'test.sqlite'),UPLOADS_DIR:path.join(dir,'uploads'),friendlycaptcha_enabled:'false',EXTERNAL_REPORT_FINGERPRINT_SECRET:'',NODE_ENV:'test'});
 db=require('../../src/server/config/database');dbAsync=require('../../src/server/utils/dbAsync');
 await require('../../scripts/runMigrations').runMigrations({logger:{log:()=>{}}});
 app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}});
 const routes=require('../../src/server/notifications/routes');internal=routes.createInternalApp();closeNotifications=routes.closeNotificationService;
});
afterAll(async()=>{await closeNotifications();await new Promise(r=>db.close(r));Object.keys(configEnv).forEach(k=>delete process.env[k]);delete process.env.SQLITE_DB_PATH;delete process.env.UPLOADS_DIR;});
function postReport(email){let r=request(app).post('/api/incidencias').field('tipo_id','1').field('descripcion','Aviso ficticio').field('latitud','41.652').field('longitud','-4.728').field('nombre','María').field('direccion_json',JSON.stringify({road:'Calle de Santiago',house_number:'123',city:'Valladolid',postcode:'00000'}));if(email!==undefined)r=r.field('notificationEmail',email);return r.attach('imagenes',png,{filename:'fake.png',contentType:'image/png'});}
test('alta without or invalid email succeeds; no initial email, public API safe, first real event and unsubscribe',async()=>{
 const off=await postReport();expect(off.status).toBe(200);expect(off.body.notificationStatus).toBeUndefined();
 const bad=await postReport('not-an-email');expect(bad.status).toBe(200);expect(bad.body.notificationStatus).toBe('failed');
 const email='vecina@example.invalid';const created=await postReport(email);expect(created.status).toBe(200);expect(created.body.notificationStatus).toBe('queued');expect(JSON.stringify(created.body)).not.toContain(email);
 const publicConfig=await request(app).get('/api/config');expect(publicConfig.body.NOTIFICATIONS_ENABLED).toBe('true');expect(JSON.stringify(publicConfig.body)).not.toContain(configEnv.NOTIFICATIONS_SECRET);expect(JSON.stringify(publicConfig.body)).not.toContain(configEnv.NOTIFICATIONS_WORKER_TOKEN);
 const publicReport=await request(app).get(`/api/incidencias/${created.body.id}`);expect(JSON.stringify(publicReport.body)).not.toContain(email);
 expect((await request(app).get('/internal/notifications/candidates').set('Authorization',auth)).status).toBe(404);
 expect((await request(internal).post('/internal/notifications/claim').send({kind:'verify'})).status).toBe(404);
 const noVerify=await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'verify'});expect(noVerify.body.job).toBeNull();
 expect((await dbAsync.get('SELECT COUNT(*) n FROM notification_jobs')).n).toBe(0);
 expect((await request(internal).get('/internal/notifications/candidates').set('Authorization',auth)).body.items).toHaveLength(0);
 const inserted=await dbAsync.run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(?,0)',[created.body.id]);
 const facts=await request(internal).get('/internal/notifications/candidates').set('Authorization',auth);expect(facts.body.items).toHaveLength(1);expect(facts.body.items[0].emailVerified).toBe(false);expect(JSON.stringify(facts.body)).not.toContain(email);
 const denied=await request(internal).get('/internal/notifications/candidates');expect(denied.status).toBe(404);expect(JSON.stringify(denied.body)).not.toContain(email);
 const raw=await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'event',subscriptionId:facts.body.items[0].subscriptionId,eventId:inserted.lastID});expect(raw.status).toBe(200);const job=raw.body.job;expect(job.email).toBe(email);expect(job.text).toContain('Cancela las notificaciones aquí:');expect(job.text).not.toContain('action=confirmar');expect(job.subject).toBe('María, ¿ya se ha resuelto tu aviso en Calle de Santiago?');expect(job.text).toContain('Basura u objetos abandonados');expect(job.text).toContain('Calle de Santiago, Valladolid');expect(job.text).not.toContain('Calle de Santiago 123');
 const photoUrl=job.html.match(/<img src="([^"]+)"/)[1];const parsedPhoto=new URL(photoUrl);expect(parsedPhoto.origin).toBe('https://example.invalid');expect(parsedPhoto.pathname).toMatch(/^\/uploads\/[0-9a-f-]+\.jpg$/);expect(parsedPhoto.search).toBe('');expect(parsedPhoto.hash).toBe('');expect((await request(app).get(parsedPhoto.pathname)).status).toBe(200);
 const prefetch=await request(app).get('/notificaciones');expect(prefetch.status).toBe(200);expect(prefetch.headers['referrer-policy']).toBe('no-referrer');expect((await dbAsync.get('SELECT state FROM notification_subscriptions')).state).toBe('active');
 const actionToken=job.text.match(/choice=no&token=([0-9a-f.]+)/)[1];expect((await request(app).get('/comprobar')).headers['referrer-policy']).toBe('no-referrer');expect((await dbAsync.get('SELECT COUNT(*) n FROM notification_observations')).n).toBe(0);
 const negative=await request(app).post('/api/notificaciones/comprobar').send({token:actionToken,choice:'no'});expect(negative.body).toEqual({ok:true,incidenciaId:created.body.id,choice:'no',state:'activa',closedByEmail:false,replayed:false});expect((await request(app).post('/api/notificaciones/comprobar').send({token:actionToken,choice:'si'})).status).toBe(410);const detail=await request(app).get('/api/incidencias/'+created.body.id);expect(detail.body.ultima_comprobacion_pendiente).toMatch(/^\d{4}-\d{2}-\d{2}T/);expect(detail.body.estado).toBe('activa');
 const cancel=job.text.match(/action=cancelar&token=([0-9a-f.]+)/)[1];expect((await request(app).post('/api/notificaciones/cancelar').send({token:cancel,choice:'stop'})).status).toBe(200);expect((await dbAsync.get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();expect((await request(app).post('/api/notificaciones/cancelar').send({token:cancel,choice:'delete'})).status).toBe(200);expect((await dbAsync.get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeNull();expect((await request(app).post('/api/notificaciones/cancelar').send({token:cancel,choice:'delete'})).status).toBe(200);
 expect((await request(app).post('/api/notificaciones/confirmar').send({token:cancel})).status).toBe(404);
});


test('first closure origin and vote totals survive late votes',async()=>{
 const authored=await postReport('autor@example.invalid');expect(authored.status).toBe(200);
 const id=authored.body.id;
 const own=await request(app).post('/api/incidencias/'+id+'/solucionada').send({codigoUnico:authored.body.codigoUnico,nombre:'Vecina Test'});expect(own.status).toBe(200);expect(own.body.solucionada).toBe(true);
 expect((await dbAsync.get('SELECT cierre_origen FROM incidencias WHERE id=?',[id])).cierre_origen).toBe('autor');
 const count=(await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=?',[id])).n;
 const late=await request(app).post('/api/incidencias/'+id+'/solucionada').send({nombre:'Vecino Test'});expect(late.status).toBe(409);expect(JSON.stringify(late.body)).not.toContain('autor@example.invalid');const ownerSub=await dbAsync.get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?',[id]);expect((await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'closure',subscriptionId:ownerSub.id})).body.job).toBeNull();expect((await dbAsync.get('SELECT state,email_ciphertext FROM notification_subscriptions WHERE incidencia_id=?',[id])).state).toBe('retained');
 expect((await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=?',[id])).n).toBe(count);
 expect((await dbAsync.get('SELECT cierre_origen FROM incidencias WHERE id=?',[id])).cierre_origen).toBe('autor');
 const managed=await postReport('admin@example.invalid');await dbAsync.run("UPDATE incidencias SET estado='solucionada',cierre_origen='admin' WHERE id=?",[managed.body.id]);
 expect((await request(app).post('/api/incidencias/'+managed.body.id+'/solucionada').send({codigoUnico:managed.body.codigoUnico,nombre:'Vecina Test'})).status).toBe(409);
 expect((await dbAsync.get('SELECT cierre_origen FROM incidencias WHERE id=?',[managed.body.id])).cierre_origen).toBe('admin');
});


test('two simultaneous author requests commit exactly one owner vote and one first closure',async()=>{
 const report=await postReport('parallel@example.invalid');const id=report.body.id;
 const call=()=>request(app).post('/api/incidencias/'+id+'/solucionada').send({codigoUnico:report.body.codigoUnico,nombre:'Vecina Test'});
 const pair=await Promise.all([call(),call()]);expect(pair.map(r=>r.status).sort()).toEqual([200,409]);
 expect(await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=? AND es_autor=1',[id])).toEqual({n:1});
 expect((await dbAsync.get('SELECT cierre_origen FROM incidencias WHERE id=?',[id])).cierre_origen).toBe('autor');
});


test('concurrent neighbor below threshold cannot count a just-inserted author vote as a neighbor closure',async()=>{
 const report=await postReport('parallel-neighbor@example.invalid');const id=report.body.id;
 await dbAsync.run('INSERT INTO reportes_solucion(incidencia_id,ip,usuario,es_autor) VALUES(?,?,?,0)',[id,'fixture-prior','Vecino Anterior']);
 const author=request(app).post('/api/incidencias/'+id+'/solucionada').send({codigoUnico:report.body.codigoUnico,nombre:'Vecina Test'});
 const neighbor=request(app).post('/api/incidencias/'+id+'/solucionada').send({nombre:'Vecino Test'});
 const replies=await Promise.all([author,neighbor]);expect(replies[0].status).toBe(200);expect([200,409]).toContain(replies[1].status);
 expect((await dbAsync.get('SELECT cierre_origen FROM incidencias WHERE id=?',[id])).cierre_origen).toBe('autor');
 expect((await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=? AND es_autor=1',[id])).n).toBe(1);
});

test('direct email closure via explicit POST; GET scanner harmless and no owner credential/vote',async()=>{
 const report=await postReport('direct-close@example.invalid');const id=report.body.id;
 const sub=await dbAsync.get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?',[id]);const v=await dbAsync.run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(?,0)',[id]);
 const job=(await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'event',subscriptionId:sub.id,eventId:v.lastID})).body.job;
 const token=job.text.match(/choice=si&token=([0-9a-f.]+)/)[1];
 expect((await request(app).get('/comprobar')).status).toBe(200);
 await request(app).get('/api/notificaciones/comprobar'); // SPA fallback may answer 200, but cannot mutate.
 expect(await dbAsync.get('SELECT estado,cierre_canal FROM incidencias WHERE id=?',[id])).toEqual({estado:'activa',cierre_canal:null});
 expect(await dbAsync.get('SELECT email_verified_at FROM notification_subscriptions WHERE id=?',[sub.id])).toEqual({email_verified_at:null});
 const response=await request(app).post('/api/notificaciones/comprobar').send({token,choice:'si'});
 expect(response.status).toBe(200);expect(response.body).toEqual({ok:true,incidenciaId:id,choice:'si',state:'solucionada',closedByEmail:true,replayed:false});expect(response.headers['cache-control']).toBe('no-store');
 expect(await dbAsync.get('SELECT estado,cierre_origen,cierre_canal FROM incidencias WHERE id=?',[id])).toEqual({estado:'solucionada',cierre_origen:null,cierre_canal:'correo'});
 expect(await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=?',[id])).toEqual({n:1});
 expect(await dbAsync.get("SELECT COUNT(*) n FROM activity_log WHERE incidencia_id=? AND event_type='incidencia_resuelta_por_correo'",[id])).toEqual({n:1});
 expect((await request(app).post('/api/notificaciones/comprobar').send({token,choice:'si'})).body.replayed).toBe(true);
 expect((await request(app).post('/api/notificaciones/comprobar').send({token,choice:'no'})).status).toBe(410);
 await dbAsync.run("UPDATE incidencias SET estado='activa',fecha_solucion=NULL WHERE id=?",[id]);
 expect((await request(app).post('/api/notificaciones/comprobar').send({token,choice:'si'})).status).toBe(410);
 expect((await dbAsync.get("SELECT COUNT(*) n FROM notification_actions WHERE incidencia_id=?",[id])).n).toBe(0);
});


test('all four actual public incident creations persist the same voluntary email, without initial mail or origin fingerprint',async()=>{
 const email='repeat-author@example.invalid',ids=[];for(let i=0;i<4;i++){const report=await postReport(email);expect(report.status).toBe(200);expect(report.body.notificationStatus).toBe('queued');expect(JSON.stringify(report.body)).not.toContain(email);ids.push(report.body.id);}
 const contacts=await dbAsync.all(`SELECT incidencia_id,email_ciphertext IS NOT NULL has_email,email_verified_at,requester_fingerprint FROM notification_subscriptions WHERE incidencia_id IN (${ids.map(()=>'?').join(',')}) ORDER BY incidencia_id`,ids);
 expect(contacts).toEqual(ids.map(incidencia_id=>({incidencia_id,has_email:1,email_verified_at:null,requester_fingerprint:''})));
 expect((await dbAsync.get(`SELECT COUNT(*) n FROM notification_jobs j JOIN notification_subscriptions s ON s.id=j.subscription_id WHERE s.incidencia_id IN (${ids.map(()=>'?').join(',')})`,ids)).n).toBe(0);
});
test('public previews are read-only and municipal link requires actual separate consent and POST',async()=>{
 app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}}); // new isolated HTTP limiter window
 for(const [key,value] of [['WHATSAPP_SHARE_ENABLED','true'],['WHATSAPP_SHARE_PHONE','123456789'],['WHATSAPP_SHARE_RECIPIENT_NAME','Organismo ficticio'],['NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED','true']])
   await dbAsync.run('INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',[key,value]);
 await require('../../src/server/admin/settings').getAppSettings({refresh:true});
 const cfg=(await request(app).get('/api/config')).body;expect(cfg.NOTIFICATIONS_MUNICIPAL_CONSENT_VERSION).toBe('v6-municipal-24h');
 const created=await postReport('municipal-actual@example.invalid').field('notificationMunicipalConsentVersion','v6-municipal-24h');
 expect(created.status).toBe(200);const id=created.body.id;
 const sub=await dbAsync.get('SELECT id,municipal_consented_at,municipal_due_at FROM notification_subscriptions WHERE incidencia_id=?',[id]);expect(sub.municipal_due_at-sub.municipal_consented_at).toBe(86400);
 const vote=await dbAsync.run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(?,0)',[id]);
 const job=(await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'event',subscriptionId:sub.id,eventId:vote.lastID})).body.job;
 const mt=job.text.match(/\/avisar#token=([0-9a-f.]+)/)[1],rt=job.text.match(/choice=si&token=([0-9a-f.]+)/)[1];
 await request(app).get('/avisar');await request(app).get('/api/notificaciones/ayuntamiento/confirmar');
 const pv=await request(app).post('/api/notificaciones/comprobar/preview').send({token:rt});
 expect(pv.status).toBe(200);expect(pv.headers['cache-control']).toBe('no-store');expect(pv.body).toMatchObject({incidenciaId:id,state:'activa',usedChoice:null,closedByEmail:false,street:'Calle de Santiago',type:'Basura u objetos abandonados'});expect(pv.body.photo).toMatch(/^\/uploads\/[0-9a-f-]+\.jpg$/);expect(JSON.stringify(pv.body)).not.toContain('María');
 const mp=await request(app).post('/api/notificaciones/ayuntamiento/preview').send({token:mt});expect(mp.body).toMatchObject({acknowledged:false,recipientName:'Organismo ficticio',incidenciaId:id});
 expect((await dbAsync.get('SELECT email_verified_at FROM notification_subscriptions WHERE id=?',[sub.id])).email_verified_at).toBeNull();
 expect((await request(app).post('/api/notificaciones/ayuntamiento/confirmar').send({token:rt})).status).toBe(410);
 const confirmed=await request(app).post('/api/notificaciones/ayuntamiento/confirmar').send({token:mt});
 expect(confirmed.status).toBe(200);expect(confirmed.body).toEqual({ok:true,incidenciaId:id,acknowledged:true,replayed:false});
 expect((await request(app).post('/api/notificaciones/ayuntamiento/confirmar').send({token:mt})).body.replayed).toBe(true);
 expect((await dbAsync.get('SELECT COUNT(*) n FROM external_report_events WHERE incidencia_id=?',[id])).n).toBe(0);
 expect((await dbAsync.get('SELECT estado FROM incidencias WHERE id=?',[id])).estado).toBe('activa');
 expect((await request(app).post('/api/notificaciones/comprobar').send({token:rt,choice:'no'})).status).toBe(200);
 expect((await request(app).post('/api/notificaciones/comprobar/preview').send({token:rt})).body.usedChoice).toBe('no');
});

test('community closure email reopen is an explicit POST scoped to the current round; followup is one new opted-in closure',async()=>{
 app=await require('../../src/server/app').createApp({logger:{log:()=>{},warn:()=>{},error:()=>{}}});
 await dbAsync.run("INSERT INTO app_settings(key,value) VALUES('NOTIFICATIONS_REOPEN_EMAIL_ENABLED','true') ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 await require('../../src/server/admin/settings').getAppSettings({refresh:true});
 const created=await postReport('reopen-fixture@example.invalid');expect(created.status).toBe(200);const id=created.body.id;
 const sub=await dbAsync.get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?',[id]);
 for(let iteration=0;iteration<3;iteration++)await dbAsync.run('INSERT INTO reportes_solucion(incidencia_id,ip,usuario,es_autor) VALUES(?,?,?,0)',[id,'fixture-voter-'+iteration,'Fixture']);
 await dbAsync.run("UPDATE incidencias SET estado='solucionada',fecha_solucion=datetime('now','localtime'),cierre_origen='votos' WHERE id=?",[id]);
 const job=(await request(internal).post('/internal/notifications/claim').set('Authorization',auth).send({kind:'closure',subscriptionId:sub.id})).body.job;
 expect(job?.kind).toBe('closure');expect(job.text).toContain('No, reabrir incidencia:');
 const token=job.text.match(/choice=no&token=([0-9a-f.]+)/)[1];
 expect((await request(internal).post('/internal/notifications/ack').set('Authorization',auth).send({jobId:job.jobId,claimId:job.claimId,outcome:'accepted'})).body.ok).toBe(true);
 await request(app).get('/comprobar');
 const preview=await request(app).post('/api/notificaciones/comprobar/preview').send({token});expect(preview.status).toBe(200);expect(preview.body).toMatchObject({incidenciaId:id,state:'solucionada',canReopen:true,usedChoice:null});
 expect((await dbAsync.get('SELECT estado FROM incidencias WHERE id=?',[id])).estado).toBe('solucionada');
 expect((await dbAsync.get('SELECT email_verified_at FROM notification_subscriptions WHERE id=?',[sub.id])).email_verified_at).toBeNull();
 const body={token,choice:'no',intent:'reopen',followup:true};
 const response=await request(app).post('/api/notificaciones/comprobar').send(body);expect(response.status).toBe(200);expect(response.headers['cache-control']).toBe('no-store');expect(response.body).toMatchObject({ok:true,state:'activa',reopened:true,replayed:false,followup:true,newRound:2,archivedVotes:3});
 expect((await request(app).post('/api/notificaciones/comprobar').send(body)).body.replayed).toBe(true);
 expect((await request(app).post('/api/notificaciones/comprobar').send({...body,followup:false})).status).toBe(410);
 expect((await request(app).post('/api/notificaciones/comprobar/preview').send({token})).body).toMatchObject({reopened:true,followup:true,usedChoice:'no',canReopen:false});
 expect(await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion WHERE incidencia_id=?',[id])).toEqual({n:0});
 expect(await dbAsync.get('SELECT COUNT(*) n FROM reportes_solucion_historicos WHERE incidencia_id=?',[id])).toEqual({n:3});
 expect(await dbAsync.get('SELECT state,round FROM notification_reopen_followups WHERE incidencia_id=?',[id])).toEqual({state:'pending',round:2});
 expect((await request(internal).get('/internal/notifications/candidates').set('Authorization',auth)).body.items.some(x=>x.subscriptionId===sub.id)).toBe(false);
 const publicDetail=await request(app).get('/api/incidencias/'+id);expect(publicDetail.body.estado).toBe('activa');expect(JSON.stringify(publicDetail.body)).not.toContain('reopen-fixture@example.invalid');
});
