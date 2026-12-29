const fs=require('fs');const os=require('os');const path=require('path');const sqlite3=require('sqlite3');
const {createNotificationService,DAY}=require('../../src/server/notifications/service');
const {readNotificationConfig,publicNotificationSettings}=require('../../src/server/notifications/config');
const env={NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_PRIVACY_CONTROLLER:'Test ficticio',NOTIFICATIONS_PRIVACY_CONTACT:'privacidad@example.invalid',NOTIFICATIONS_PRIVACY_PROVIDER:'Transporte simulado',NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:'Información de privacidad ficticia para prueba',NOTIFICATIONS_SECRET:Buffer.alloc(32,7).toString('base64'),NOTIFICATIONS_WORKER_TOKEN:'x'.repeat(48),NOTIFICATIONS_PUBLIC_BASE_URL:'https://example.invalid'};
const config=readNotificationConfig(env);const token=text=>text.match(/action=cancelar&token=([0-9a-f.]+)/)[1];
let db,service,dir,dbPath,now;
const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function done(err){err?reject(err):resolve(this.lastID)}));
const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(e,r)=>e?reject(e):resolve(r)));
const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
const vote=id=>run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(?,0)',[id]);
const claimEvent=(item,eventId)=>service.claim({kind:'event',subscriptionId:item.subscriptionId,eventId});
const claimClosure=item=>service.claim({kind:'closure',subscriptionId:item.subscriptionId});
const actionToken=text=>text.match(/choice=si&token=([0-9a-f.]+)/)[1];
const ack=(job,outcome='accepted')=>service.ack({jobId:job.jobId,claimId:job.claimId,outcome});
async function subscribed({id=1,email='vecina@example.invalid',ownerCode='owner'}={}){
 expect(await service.subscribe({incidenceId:id,email,ownerCode,requester:'test'})).toBe('queued');
 const stored=await get('SELECT id,consented_at FROM notification_subscriptions WHERE incidencia_id=?',[id]);
 return {subscriptionId:stored.id,consentedAt:stored.consented_at,emailVerified:false};
}
beforeEach(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-notification-test-'));dbPath=path.join(dir,'test.sqlite');db=new sqlite3.Database(dbPath);
 await exec(`PRAGMA foreign_keys=ON;CREATE TABLE tipos_incidencias(id INTEGER PRIMARY KEY,nombre TEXT);INSERT INTO tipos_incidencias VALUES(1,'Basura u objetos abandonados');CREATE TABLE incidencias(id INTEGER PRIMARY KEY,estado TEXT,codigo_unico TEXT,cierre_origen TEXT,tipo_id INTEGER DEFAULT 1,nombre TEXT DEFAULT 'María',direccion_json TEXT);CREATE TABLE imagenes_incidencias(id INTEGER PRIMARY KEY,incidencia_id INTEGER,ruta_imagen TEXT);CREATE TABLE reportes_solucion(id INTEGER PRIMARY KEY AUTOINCREMENT,incidencia_id INTEGER,es_autor INTEGER); INSERT INTO incidencias(id,estado,codigo_unico,cierre_origen) VALUES(1,'activa','owner',NULL),(2,'activa','other',NULL),(3,'activa','three',NULL),(4,'activa','four',NULL);`);
 await exec(fs.readFileSync(path.join(__dirname,'../../src/server/migrations/20261229_add_notifications.sql'),'utf8'));
 now=1000000000;const uploadsDir=path.join(dir,'uploads');fs.mkdirSync(uploadsDir);service=createNotificationService({dbPath,config:{...config,uploadsDir},clock:()=>now});
});
afterEach(async()=>{await service.close();await new Promise(r=>db.close(r));});
test('feature off unless configured; public config excludes secrets',()=>{
 expect(readNotificationConfig({}).enabled).toBe(false);expect(readNotificationConfig({...env,NOTIFICATIONS_PRIVACY_CONTROLLER:''}).enabled).toBe(false);expect(readNotificationConfig({...env,NOTIFICATIONS_PUBLIC_BASE_URL:'http://example.invalid'}).enabled).toBe(false);
 expect(publicNotificationSettings(config)).toEqual({NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_PRIVACY_CONTROLLER:env.NOTIFICATIONS_PRIVACY_CONTROLLER,NOTIFICATIONS_PRIVACY_CONTACT:env.NOTIFICATIONS_PRIVACY_CONTACT,NOTIFICATIONS_PRIVACY_PROVIDER:env.NOTIFICATIONS_PRIVACY_PROVIDER,NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:env.NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO});
 expect(readNotificationConfig({...env,NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:''}).enabled).toBe(false);
});
test('consent at creation is not address verification and does not enqueue or send a confirmation',async()=>{
 const item=await subscribed();expect(item.consentedAt).toBe(now);expect((await service.candidates()).items).toHaveLength(0);
 expect(await service.claim({kind:'verify'})).toBeNull();expect(await service.claim({kind:'event',subscriptionId:item.subscriptionId})).toBeNull();expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();
 expect((await get('SELECT COUNT(*) n FROM notification_jobs')).n).toBe(0);
 const stored=await get('SELECT email_ciphertext,email_fingerprint,requester_fingerprint FROM notification_subscriptions');expect(JSON.stringify(stored)).not.toContain('vecina@');
 expect(JSON.stringify(await service.candidates())).not.toMatch(/vecina@|email_ciphertext|fingerprint|token=/);
 expect(await service.subscribe({incidenceId:2,email:'bad\r\naddress',ownerCode:'other',requester:'ip'})).toBe('failed');
});
test('only author opt-in, one address per incidence',async()=>{
 expect(await service.subscribe({incidenceId:1,email:'vecino@example.invalid',requester:'test'})).toBe('failed');expect(await service.subscribe({incidenceId:1,email:'vecino@example.invalid',ownerCode:'other',requester:'test'})).toBe('failed');
 const item=await subscribed({email:'autora@example.invalid'});expect(await service.subscribe({incidenceId:1,email:'segundo@example.invalid',ownerCode:'owner',requester:'test'})).toBe('queued');expect((await get('SELECT COUNT(*) n FROM notification_subscriptions')).n).toBe(1);
 const job=await claimEvent(item,await vote(1));expect(job.email).toBe('autora@example.invalid');expect(await service.claim({kind:'verify'})).toBeNull();
});
test('first new non-author vote allows one event; 7-day reminder only while active',async()=>{
 await vote(1);const item=await subscribed();expect((await service.candidates()).items).toHaveLength(0);await run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(1,1)');expect((await service.candidates()).items).toHaveLength(0);
 const eventId=await vote(1);const candidate=(await service.candidates()).items[0];expect(candidate.firstNeighborVoteId).toBe(eventId);expect(candidate.emailVerified).toBe(false);expect(JSON.stringify(candidate)).not.toMatch(/vecina@|email_ciphertext|fingerprint|token=/);expect(await claimEvent(item,999)).toBeNull();const job=await claimEvent(item,eventId);expect(job.text).toContain('Alguien ha indicado');expect(job.text).toContain('¿No has creado este aviso o no quieres recibir más correos? Cancela las notificaciones aquí:');expect(job.text).not.toContain('confirmar&token');expect(job.html).toContain('Sí, ya se solucionó');expect(job.html).toContain('No, sigue ahí');expect(job.html).not.toContain('vecina@');await ack(job);expect(await claimEvent(item,eventId)).toBeNull();
 now+=7*DAY;const reminder=await service.claim({kind:'reminder',subscriptionId:item.subscriptionId});expect(reminder.kind).toBe('reminder');expect(reminder.text).toContain('Cancela las notificaciones aquí:');await ack(reminder);expect((await service.candidates()).items).toHaveLength(0);
 await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");const closure=await claimClosure(item);expect(closure.kind).toBe('closure');await ack(closure);expect((await service.candidates()).items).toHaveLength(0);expect((await get('SELECT state,email_ciphertext FROM notification_subscriptions')).state).toBe('retained');expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();expect(await claimClosure(item)).toBeNull();
});
test('event and reminder due together consolidate',async()=>{
 const item=await subscribed();now+=7*DAY;const eventId=await vote(1);expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();const event=await claimEvent(item,eventId);await ack(event);expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();expect((await service.candidates()).items).toHaveLength(0);
});
test('closure sends factual notice once; author closing own report not notified',async()=>{
 const item=await subscribed();await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");expect(await claimEvent(item)).toBeNull();const job=await claimClosure(item);expect(job.text).toContain('ha marcado como resuelto');await ack(job);expect((await service.candidates()).items).toHaveLength(0);
 const second=await subscribed({id:2,email:'otro@example.invalid',ownerCode:'other'});await run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(2,1)');await run("UPDATE incidencias SET estado='solucionada',cierre_origen='autor' WHERE id=2");expect(await claimClosure(second)).toBeNull();
});
test('unsubscribe from first real email removes contact and jobs, revokes further mail',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));await ack(job);
 expect(await service.cancel(token(job.text))).toBe(true);expect(await service.cancel(token(job.text))).toBe(true);expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeNull();expect((await get('SELECT COUNT(*) n FROM notification_jobs')).n).toBe(0);
 now+=7*DAY;expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();
});
test('contact remains associated after a year and no mail is enqueued until a real condition',async()=>{const item=await subscribed();now+=365*DAY;await service.cleanup();const kept=await get('SELECT state,email_ciphertext,expires_at,requester_fingerprint FROM notification_subscriptions');expect(kept.state).toBe('active');expect(kept.email_ciphertext).toBeTruthy();expect(kept.expires_at).toBeNull();expect(kept.requester_fingerprint).toBe('');expect((await get('SELECT COUNT(*) n FROM notification_jobs')).n).toBe(0);expect((await service.candidates()).items[0].subscriptionId).toBe(item.subscriptionId);});
 test('stop notices retains contact; erasure separately deletes and revokes even after closure',async()=>{const item=await subscribed();const job=await claimEvent(item,await vote(1));await ack(job);const t=token(job.text);expect(await service.cancel(t,'stop')).toBe(true);expect((await get('SELECT state FROM notification_subscriptions')).state).toBe('retained');expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();expect(await service.respond({token:actionToken(job.text),choice:'no'})).toBeNull();now+=400*DAY;await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");await service.cleanup();expect(await claimClosure(item)).toBeNull();expect(await service.cancel(t,'delete')).toBe(true);expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeNull();expect(await service.cancel(t,'delete')).toBe(true);});
 test('closing retains the contact even when reopening, deletion of report cascades',async()=>{const item=await subscribed();await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");const job=await claimClosure(item);await ack(job);now+=400*DAY;await service.cleanup();expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();await run("UPDATE incidencias SET estado='activa' WHERE id=1");expect(await claimEvent(item,await vote(1))).toBeNull();expect((await service.candidates()).items).toHaveLength(0);await run('DELETE FROM incidencias WHERE id=1');expect(await get('SELECT id FROM notification_subscriptions')).toBeUndefined();});

test('concurrent workers claim once; expired/unknown never re-sends and duplicate ack harmless',async()=>{
 const item=await subscribed();now+=7*DAY;const other=createNotificationService({dbPath,config,clock:()=>now});try{const results=await Promise.all([service.claim({kind:'reminder',subscriptionId:item.subscriptionId}),other.claim({kind:'reminder',subscriptionId:item.subscriptionId})]);const jobs=results.filter(Boolean);expect(jobs).toHaveLength(1);const job=jobs[0];now+=121;await service.cleanup();expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();expect(await ack(job)).toBe(true);expect(await ack(job,'not_accepted')).toBe(true);expect(await other.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();}finally{await other.close();}
});
test('one retry for certain nonacceptance; unknown never retries',async()=>{
 const item=await subscribed();const eventId=await vote(1);const first=await claimEvent(item,eventId);await ack(first,'not_accepted');expect(await claimEvent(item,eventId)).toBeNull();now+=300;const second=await claimEvent(item,eventId);expect(second.jobId).toBe(first.jobId);expect(second.claimId).not.toBe(first.claimId);expect(await service.ack({jobId:second.jobId,claimId:first.claimId,outcome:'accepted'})).toBe(false);await ack(second,'unknown');now+=300;expect(await claimEvent(item,eventId)).toBeNull();
});
test('one address cannot be spammed by many distinct author reports even after cancellations',async()=>{
 const a=await subscribed();const b=await subscribed({id:2,ownerCode:'other'});now+=DAY+1;const c=await subscribed({id:3,ownerCode:'three'});const d=await subscribed({id:4,ownerCode:'four'});
 for(const [item,id] of [[a,1],[b,2],[c,3]]){const job=await claimEvent(item,await vote(id));expect(job).toBeTruthy();await ack(job);await service.cancel(token(job.text));}
 const lastVote=await vote(4);expect(await claimEvent(d,lastVote)).toBeNull();now+=26*3600;expect(await claimEvent(d,lastVote)).toBeTruthy();
});


test('scoped response records a negative observation once, without changing state or privileges',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));await ack(job);const t=actionToken(job.text);
 expect(await service.respond({token:t,choice:'no'})).toEqual({ok:true,incidenciaId:1,choice:'no',state:'activa'});
 expect(await service.respond({token:t,choice:'si'})).toBeNull();expect(await service.respond({token:t,choice:'no'})).toBeNull();
 expect(await get('SELECT incidencia_id,observed_at FROM notification_observations')).toEqual({incidencia_id:1,observed_at:now});expect((await get('SELECT estado FROM incidencias WHERE id=1')).estado).toBe('activa');
});
test('affirmative response only returns public vote destination; no automatic vote or owner closure',async()=>{
 const item=await subscribed();const voteId=await vote(1);const job=await claimEvent(item,voteId);const t=actionToken(job.text);
 expect(await service.respond({token:t,choice:'si'})).toEqual({ok:true,incidenciaId:1,choice:'si',state:'activa'});
 expect((await get('SELECT COUNT(*) n FROM reportes_solucion')).n).toBe(1);expect((await get('SELECT estado FROM incidencias WHERE id=1')).estado).toBe('activa');expect(await get('SELECT id FROM notification_observations')).toBeUndefined();
});
test('closure action remains usable with retained email, cannot reopen from unverified inbox; expiry/baja revoke',async()=>{
 const item=await subscribed();await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");const job=await claimClosure(item);await ack(job);const t=actionToken(job.text);
 expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();expect(await service.respond({token:t,choice:'no'})).toEqual({ok:true,incidenciaId:1,choice:'no',state:'solucionada'});expect((await get('SELECT estado FROM incidencias WHERE id=1')).estado).toBe('solucionada');
 const second=await subscribed({id:2,email:'other@example.invalid',ownerCode:'other'});const event=await claimEvent(second,await vote(2));await service.cancel(token(event.text));expect(await service.respond({token:actionToken(event.text),choice:'no'})).toBeNull();
 const third=await subscribed({id:3,email:'three@example.invalid',ownerCode:'three'});const other=await claimEvent(third,await vote(3));now+=7*DAY+1;await service.cleanup();expect(await service.respond({token:actionToken(other.text),choice:'no'})).toBeNull();
});


test('claims serialise all categories for the subscription, not only identical jobs',async()=>{
 const item=await subscribed();now+=7*DAY;
 const reminder=await service.claim({kind:'reminder',subscriptionId:item.subscriptionId});expect(reminder).toBeTruthy();
 const eventId=await vote(1);expect(await claimEvent(item,eventId)).toBeNull();
 await run("UPDATE incidencias SET estado='solucionada',cierre_origen='votos' WHERE id=1");expect(await claimClosure(item)).toBeNull();
 await ack(reminder);const closure=await claimClosure(item);expect(closure.kind).toBe('closure');await ack(closure);expect(await claimEvent(item,eventId)).toBeNull();
});
