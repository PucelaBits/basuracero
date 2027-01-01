const fs=require('fs');const os=require('os');const path=require('path');const sqlite3=require('sqlite3');
const {createNotificationService,DAY}=require('../../src/server/notifications/service');
const {readNotificationConfig,publicNotificationSettings}=require('../../src/server/notifications/config');
const env={NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_PRIVACY_CONTROLLER:'Test ficticio',NOTIFICATIONS_PRIVACY_CONTACT:'privacidad@example.invalid',NOTIFICATIONS_PRIVACY_PROVIDER:'Transporte simulado',NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:'Información de privacidad ficticia para prueba',NOTIFICATIONS_SECRET:Buffer.alloc(32,7).toString('base64'),NOTIFICATIONS_WORKER_TOKEN:'x'.repeat(48),NOTIFICATIONS_PUBLIC_BASE_URL:'https://example.invalid'};
const config=readNotificationConfig(env);const token=text=>text.match(/action=cancelar&token=([0-9a-f.]+)/)[1];
let db,service,dir,dbPath,now,runtimePolicy;
const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,function done(err){err?reject(err):resolve(this.lastID)}));
const get=(sql,args=[])=>new Promise((resolve,reject)=>db.get(sql,args,(e,r)=>e?reject(e):resolve(r)));
const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
const vote=id=>run('INSERT INTO reportes_solucion(incidencia_id,es_autor) VALUES(?,0)',[id]);
const claimEvent=(item,eventId)=>service.claim({kind:'event',subscriptionId:item.subscriptionId,eventId});
const claimClosure=item=>service.claim({kind:'closure',subscriptionId:item.subscriptionId});
const actionToken=text=>text.match(/choice=si&token=([0-9a-f.]+)/)[1];
const ack=(job,outcome='accepted')=>service.ack({jobId:job.jobId,claimId:job.claimId,outcome});
async function subscribed({id=1,email='vecina@example.invalid',ownerCode='owner',consentVersion,requester='test'}={}){
 expect(await service.subscribe({incidenceId:id,email,ownerCode,requester,consentVersion})).toBe('queued');
 const stored=await get('SELECT id,consented_at FROM notification_subscriptions WHERE incidencia_id=?',[id]);
 return {subscriptionId:stored.id,consentedAt:stored.consented_at,emailVerified:false};
}
beforeEach(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-notification-test-'));dbPath=path.join(dir,'test.sqlite');db=new sqlite3.Database(dbPath);
 await exec(`PRAGMA foreign_keys=ON;CREATE TABLE tipos_incidencias(id INTEGER PRIMARY KEY,nombre TEXT);INSERT INTO tipos_incidencias VALUES(1,'Basura u objetos abandonados');CREATE TABLE incidencias(id INTEGER PRIMARY KEY,estado TEXT,codigo_unico TEXT,cierre_origen TEXT,fecha_solucion DATETIME,fecha_spam DATETIME,tipo_id INTEGER DEFAULT 1,nombre TEXT DEFAULT 'María',direccion_json TEXT);CREATE TABLE imagenes_incidencias(id INTEGER PRIMARY KEY,incidencia_id INTEGER,ruta_imagen TEXT);CREATE TABLE external_report_events(id INTEGER PRIMARY KEY,incidencia_id INTEGER,channel TEXT);CREATE TABLE external_report_imports(id INTEGER PRIMARY KEY,incidencia_id INTEGER,channel TEXT,total INTEGER);CREATE TABLE reportes_solucion(id INTEGER PRIMARY KEY AUTOINCREMENT,incidencia_id INTEGER,es_autor INTEGER,ip TEXT,fecha DATETIME,usuario TEXT); INSERT INTO incidencias(id,estado,codigo_unico,cierre_origen) VALUES(1,'activa','owner',NULL),(2,'activa','other',NULL),(3,'activa','three',NULL),(4,'activa','four',NULL);`);
 const migrations=path.join(__dirname,'../../src/server/migrations');
 await exec(fs.readFileSync(path.join(migrations,'20261229_add_notifications.sql'),'utf8'));
 for(const name of fs.readdirSync(migrations).filter(name=>/^202612(?:30|31)_\d+_notification.*\.sql$/.test(name)||/^20270101_notification_municipal_.*\.sql$/.test(name)||/^20270102_\d+_notification_manual_v7_.*\.sql$/.test(name)||/^20270102_0[345]_.*\.sql$/.test(name)).sort())await exec(fs.readFileSync(path.join(migrations,name),'utf8'));
 await exec("CREATE TABLE activity_log(id INTEGER PRIMARY KEY,event_type TEXT,event_group TEXT,actor_type TEXT,incidencia_id INTEGER,created_at DATETIME,metadata_json TEXT);CREATE TABLE admin_audit_log(id INTEGER PRIMARY KEY,admin_user_id INTEGER,actor_role TEXT,action TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,created_at DATETIME);CREATE TABLE admin_users(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);INSERT INTO admin_users VALUES(1,'administrator',1),(2,'moderator',1),(3,'administrator',0);");
 now=1000000000;const uploadsDir=path.join(dir,'uploads');fs.mkdirSync(uploadsDir);runtimePolicy={...config,uploadsDir,manualEnabled:false};service=createNotificationService({dbPath,config:{...config,uploadsDir},clock:()=>now,readPolicy:async()=>runtimePolicy});
});
afterEach(async()=>{await service.close();await new Promise(r=>db.close(r));});
test('feature off unless configured; public config excludes secrets',()=>{
 expect(readNotificationConfig({}).enabled).toBe(false);expect(readNotificationConfig({...env,NOTIFICATIONS_PRIVACY_CONTROLLER:''}).enabled).toBe(false);expect(readNotificationConfig({...env,NOTIFICATIONS_PUBLIC_BASE_URL:'http://example.invalid'}).enabled).toBe(false);
 expect(publicNotificationSettings(config)).toMatchObject({NOTIFICATIONS_ENABLED:'true',NOTIFICATIONS_PRIVACY_CONTROLLER:env.NOTIFICATIONS_PRIVACY_CONTROLLER,NOTIFICATIONS_PRIVACY_CONTACT:env.NOTIFICATIONS_PRIVACY_CONTACT,NOTIFICATIONS_PRIVACY_PROVIDER:env.NOTIFICATIONS_PRIVACY_PROVIDER,NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO:env.NOTIFICATIONS_PRIVACY_ADDITIONAL_INFO});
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
test('all legitimately created reports can subscribe in one day, even over former recipient, requester and global quotas',async()=>{
 for(let id=5;id<=201;id++)await run("INSERT INTO incidencias(id,estado,codigo_unico) VALUES(?,'activa',?)",[id,`owner-${id}`]);
 for(let id=1;id<=201;id++)await subscribed({id,email:'many@example.invalid',requester:'same-origin',ownerCode:({1:'owner',2:'other',3:'three',4:'four'})[id]||`owner-${id}`});
 expect(await get("SELECT COUNT(*) n,COUNT(DISTINCT email_fingerprint) recipients,SUM(requester_fingerprint<>'') origins,SUM(email_verified_at IS NOT NULL) verified FROM notification_subscriptions")).toEqual({n:201,recipients:1,origins:0,verified:0});
 expect((await service.candidates()).items).toHaveLength(0);expect(await get('SELECT COUNT(*) n FROM notification_jobs')).toEqual({n:0});
 // A previously stored origin is still cleaned after its original retention window.
 await run("UPDATE notification_subscriptions SET requester_fingerprint='legacy-fixture' WHERE incidencia_id=1");
 await service.cleanup();expect((await get('SELECT requester_fingerprint FROM notification_subscriptions WHERE incidencia_id=1')).requester_fingerprint).toBe('legacy-fixture');
 now+=DAY+1;await service.cleanup();expect((await get('SELECT requester_fingerprint FROM notification_subscriptions WHERE incidencia_id=1')).requester_fingerprint).toBe('');
 expect(await get('SELECT COUNT(*) n FROM notification_subscriptions')).toEqual({n:201});
});
test('concurrent valid deliveries reserve only three per address, wait without losing eligible fourth and preserve opt-out',async()=>{
 const contacts=await Promise.all([subscribed(),subscribed({id:2,ownerCode:'other'}),subscribed({id:3,ownerCode:'three'}),subscribed({id:4,ownerCode:'four'})]);
 const events=[];for(let id=1;id<=4;id++)events.push(await vote(id));
 const other=createNotificationService({dbPath,config,clock:()=>now});try{
 const claims=await Promise.all(contacts.map((item,i)=>(i%2?service:other).claim({kind:'event',subscriptionId:item.subscriptionId,eventId:events[i]})));
 expect(claims.filter(Boolean)).toHaveLength(3);
 const wait=claims.findIndex(x=>!x),pending=contacts[wait];
 expect(await get("SELECT state FROM notification_jobs WHERE subscription_id=? AND kind='event'",[pending.subscriptionId])).toEqual({state:'pending'});
 for(const claim of claims.filter(Boolean))await ack(claim);
 expect(await service.claim({kind:'event',subscriptionId:pending.subscriptionId,eventId:events[wait]})).toBeNull();
 expect((await service.candidates()).items.some(x=>x.subscriptionId===pending.subscriptionId)).toBe(true);
 now+=26*3600;
 const job=await service.claim({kind:'event',subscriptionId:pending.subscriptionId,eventId:events[wait]});expect(job).toBeTruthy();await ack(job);
 expect(await service.claim({kind:'event',subscriptionId:pending.subscriptionId,eventId:events[wait]})).toBeNull();
 await service.cancel(token(job.text),'stop');expect(await get('SELECT state FROM notification_subscriptions WHERE id=?',[pending.subscriptionId])).toEqual({state:'retained'});
 await service.subscribe({incidenceId:wait+1,email:'vecina@example.invalid',ownerCode:['owner','other','three','four'][wait],requester:'test'});
 expect(await get('SELECT state FROM notification_subscriptions WHERE id=?',[pending.subscriptionId])).toEqual({state:'retained'});
 }finally{await other.close();}
});
test('one address cannot be spammed by many distinct author reports even after cancellations',async()=>{
 const a=await subscribed();const b=await subscribed({id:2,ownerCode:'other'});now+=DAY+1;const c=await subscribed({id:3,ownerCode:'three'});const d=await subscribed({id:4,ownerCode:'four'});
 for(const [item,id] of [[a,1],[b,2],[c,3]]){const job=await claimEvent(item,await vote(id));expect(job).toBeTruthy();await ack(job);await service.cancel(token(job.text));}
 const lastVote=await vote(4);expect(await claimEvent(d,lastVote)).toBeNull();now+=26*3600;expect(await claimEvent(d,lastVote)).toBeTruthy();
});


test('scoped response records a negative observation once, without changing state or privileges',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));await ack(job);const t=actionToken(job.text);
 expect(await service.respond({token:t,choice:'no'})).toEqual({ok:true,incidenciaId:1,choice:'no',state:'activa',closedByEmail:false,replayed:false});
 expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBe(now);
 expect(await service.respond({token:t,choice:'si'})).toBeNull();expect(await service.respond({token:t,choice:'no'})).toEqual({ok:true,incidenciaId:1,choice:'no',state:'activa',closedByEmail:false,replayed:true});
 expect(await get('SELECT incidencia_id,observed_at FROM notification_observations')).toEqual({incidencia_id:1,observed_at:now});expect((await get('SELECT estado FROM incidencias WHERE id=1')).estado).toBe('activa');
});
test('affirmative response closes via distinct email channel without a phantom vote',async()=>{
 const item=await subscribed();const voteId=await vote(1);const job=await claimEvent(item,voteId);const t=actionToken(job.text);
 expect(await service.respond({token:t,choice:'si'})).toEqual({ok:true,incidenciaId:1,choice:'si',state:'solucionada',closedByEmail:true,replayed:false});
 expect((await get('SELECT COUNT(*) n FROM reportes_solucion')).n).toBe(1);expect(await get('SELECT estado,cierre_origen,cierre_canal FROM incidencias WHERE id=1')).toEqual({estado:'solucionada',cierre_origen:null,cierre_canal:'correo'});expect(await get('SELECT id FROM notification_observations')).toBeUndefined();
});
test('closure action remains usable with retained email, cannot reopen from unverified inbox; expiry/baja revoke',async()=>{
 const item=await subscribed();await run("UPDATE incidencias SET estado='solucionada' WHERE id=1");const job=await claimClosure(item);await ack(job);const t=actionToken(job.text);
 expect((await get('SELECT email_ciphertext FROM notification_subscriptions')).email_ciphertext).toBeTruthy();expect(await service.respond({token:t,choice:'no'})).toEqual({ok:true,incidenciaId:1,choice:'no',state:'solucionada',closedByEmail:false,replayed:false});expect((await get('SELECT estado FROM incidencias WHERE id=1')).estado).toBe('solucionada');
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

const V5='v5-manual-extra';
const preview=incidenceIds=>service.previewManualBatch({incidenceIds,adminId:1});
const batch=(p,id='a'.repeat(32),incidenceIds=p.eligibleIds)=>service.scheduleManualBatch({incidenceIds,eligibleIds:p.eligibleIds,adminId:1,batchId:id});
const summary=incidenceId=>service.adminSummary({incidenceId,adminId:1});
async function grant(incidenceId,ownerCode='owner'){
 return service.enableManualConsent({incidenceId,ownerCode,consent:true,policyVersion:V5});
}
async function acceptedReminder(item){const reminder=await service.claim({kind:'reminder',subscriptionId:item.subscriptionId});expect(reminder?.kind).toBe('reminder');await ack(reminder);return reminder;}

test('v5 explicit marker only; no retroactive or stale consent, owner proof and role gate',async()=>{
 runtimePolicy.manualEnabled=true;
 const old=await subscribed();const fresh=await subscribed({id:2,ownerCode:'other',email:'fresh@example.invalid',consentVersion:V5});
 expect((await summary(1)).manualReason).toBe('no-consent');expect((await summary(2)).manualConsent).toBe(true);
 expect(await service.enableManualConsent({incidenceId:1,ownerCode:'owner',consent:true,policyVersion:'old'})).toBe(false);
 expect(await grant(1,'wrong')).toBe(false);expect(await grant(1)).toBe(true);
 expect((await summary(1)).manualConsent).toBe(true);expect((await summary(1)).manualReason).toBe('no-accepted-reminder');
 await expect(service.adminSummary({incidenceId:1,adminId:2})).rejects.toMatchObject({code:'FORBIDDEN'});
 await expect(service.adminStop({incidenceId:1,adminId:3})).rejects.toMatchObject({code:'FORBIDDEN'});
 await expect(service.previewManualBatch({incidenceIds:[1],adminId:2})).rejects.toMatchObject({code:'FORBIDDEN'});
 expect((await service.candidates()).items).toHaveLength(0);expect(await service.claim({kind:'manual',subscriptionId:old.subscriptionId})).toBeNull();
 expect(await service.claim({kind:'manual',subscriptionId:fresh.subscriptionId})).toBeNull();
});
test('cooldown consent snapshot, one manual, dynamic days in message, idempotent audit and private ledger',async()=>{
 runtimePolicy.manualEnabled=true;runtimePolicy.manualCooldownDays=60;
 const item=await subscribed({consentVersion:V5});
 expect(await summary(1)).toMatchObject({manualReason:'no-accepted-reminder',manualCooldownDays:60,manualEarliestAt:null});
 now+=7*DAY;await acceptedReminder(item);const firstAcceptedAt=now;
 runtimePolicy.manualCooldownDays=30;now+=30*DAY;
 expect(await summary(1)).toMatchObject({manualReason:'cooldown',manualCooldownDays:60,manualEarliestAt:firstAcceptedAt+60*DAY});
 now+=30*DAY-1;expect((await preview([1])).counts).toEqual({cooldown:1});now++;
 expect(await summary(1)).toMatchObject({manualReason:'eligible',manualCooldownDays:60,manualEarliestAt:firstAcceptedAt+60*DAY});
 const p=await preview([1,1]);expect(p.selected).toBe(1);expect(p.eligibleIds).toEqual([1]);expect(p.canConfirm).toBe(true);
 const result=await batch(p);expect(result.queued).toBe(1);expect(await batch(p)).toEqual(result);
 expect((await get('SELECT count(*) n FROM notification_admin_batches')).n).toBe(1);expect((await get('SELECT count(*) n FROM notification_admin_events')).n).toBe(1);
 expect((await summary(1)).manualReason).toBe('already-programmed');
 const c=(await service.candidates()).items[0];expect(c.manualEligible).toBe(true);expect(c.manualOrder).toBe(0);expect(JSON.stringify(c)).not.toMatch(/vecina@|email_ciphertext|fingerprint|token=/);
 const job=await service.claim({kind:'manual',subscriptionId:item.subscriptionId});expect(job.text).toContain('Han pasado 67 días');expect(job.html).toContain('Han pasado 67 días');await ack(job,'not_accepted');
 expect(await ack(job)).toBe(true);now+=DAY;expect(await service.claim({kind:'manual',subscriptionId:item.subscriptionId})).toBeNull();
 const resultSummary=await summary(1);expect(resultSummary.history.map(x=>[x.kind,x.state])).toEqual([['reminder','sent'],['manual','failed']]);expect(JSON.stringify(resultSummary)).not.toMatch(/vecina@|fingerprint|claim_id|token=/);
 const list=await service.adminListSummaries({incidenceIds:[1,2],adminId:1});expect(list[1].history).toBeUndefined();expect(list[2].hasEmail).toBe(false);
});
test('preview cannot expand after new consent; stale close/stop/erase and idempotent capacity rejection',async()=>{
 runtimePolicy.manualEnabled=true;
 const a=await subscribed({consentVersion:V5});const b=await subscribed({id:2,ownerCode:'other',email:'b@example.invalid'});const c=await subscribed({id:3,ownerCode:'three',email:'c@example.invalid',consentVersion:V5});
 now+=7*DAY;await acceptedReminder(a);await acceptedReminder(b);await acceptedReminder(c);now+=30*DAY;
 const p=await preview([1,2,3]);expect(p.eligibleIds).toEqual([1,3]);expect(await grant(2,'other')).toBe(true);await service.adminStop({incidenceId:3,adminId:1});
 const r=await batch(p,'b'.repeat(32),[1,2,3]);expect(r.counts).toEqual({'excluded-preview':1,'not-active':1,queued:1});expect(await batch(p,'b'.repeat(32),[1,2,3])).toEqual(r);expect((await get('SELECT count(*) n FROM notification_admin_events WHERE batch_id=?',['b'.repeat(32)])).n).toBe(1);
 expect((await summary(2)).manualEligible).toBe(true);
 runtimePolicy.manualDailyLimit=0;expect((await preview([2])).counts).toEqual({'manual-disabled':1});runtimePolicy.manualDailyLimit=10;runtimePolicy.manualQueueLimit=1;const p2=await preview([2]);expect(p2.capacity).toBe(0);expect(p2.canConfirm).toBe(false);const rejected=await batch(p2,'c'.repeat(32));expect(rejected.rejected).toBe(true);expect(rejected.queued).toBe(0);expect(await get('SELECT result FROM notification_admin_events WHERE batch_id=?',['c'.repeat(32)])).toBeUndefined();
 await service.adminErase({incidenceId:1,adminId:1});expect(await batch(p2,'c'.repeat(32))).toEqual(rejected);expect((await get("SELECT count(*) n FROM notification_jobs WHERE kind='manual'")).n).toBe(0);
});
test('claim revalidates cutoff, closure priority and erased jobs; retained metadata and no author powers',async()=>{
 runtimePolicy.manualEnabled=true;
 const a=await subscribed({consentVersion:V5});const b=await subscribed({id:2,ownerCode:'other',email:'vecina@example.invalid',consentVersion:V5});now+=7*DAY;await acceptedReminder(a);await acceptedReminder(b);now+=30*DAY;
 const p=await preview([1,2]);expect((await batch(p,'d'.repeat(32))).queued).toBe(2);
 await run("UPDATE incidencias SET estado='solucionada',cierre_origen='votos' WHERE id=2");
 expect(await service.claim({kind:'manual',subscriptionId:a.subscriptionId})).toBeNull();
 const c=await claimClosure(b);expect(c?.kind).toBe('closure');await ack(c);expect((await summary(2)).stoppedReason).toBe('closed');expect((await summary(2)).history.some(h=>h.kind==='manual'&&h.state==='skipped')).toBe(true);
 const j=await service.claim({kind:'manual',subscriptionId:a.subscriptionId});expect(j?.kind).toBe('manual');await service.adminStop({incidenceId:1,adminId:1});expect((await summary(1)).history.some(h=>h.kind==='manual'&&h.state==='unknown')).toBe(true);expect(await ack(j)).toBe(true);
 expect(await grant(1)).toBe(false);expect(await service.adminErase({incidenceId:1,adminId:1,email:'wrong@example.invalid'})).toEqual({ok:false,status:'not-available'});
 expect(await service.adminErase({incidenceId:1,adminId:1,email:'vecina@example.invalid'})).toEqual({ok:true,status:'erased'});expect((await summary(1)).history).toEqual([]);expect((await summary(1)).hasEmail).toBe(false);
 expect((await get('SELECT count(*) n FROM notification_actions WHERE subscription_id=?',[a.subscriptionId])).n).toBe(0);expect(await service.respond({token:actionToken(j.text),choice:'no'})).toBeNull();
});
test('runtime pause stops new claims and manual scheduling, admin erasure still works, queued work retained',async()=>{
 runtimePolicy.manualEnabled=true;const item=await subscribed({consentVersion:V5});now+=7*DAY;await acceptedReminder(item);now+=30*DAY;await batch(await preview([1]),'e'.repeat(32));
 runtimePolicy.enabled=false;expect((await service.candidates()).items).toEqual([]);expect(await service.claim({kind:'manual',subscriptionId:item.subscriptionId})).toBeNull();expect((await summary(1)).history.some(h=>h.kind==='manual'&&h.state==='pending')).toBe(true);
 expect(await service.adminErase({incidenceId:1,adminId:1})).toEqual({ok:true,status:'erased'});expect((await summary(1)).hasEmail).toBe(false);
});


test('250 unique dual-render IDs; atomic queue capacity, parallel idempotent confirmations and rollback on SQL error',async()=>{
 runtimePolicy.manualEnabled=true;
 // Seed synthetic rows in one fixture statement; no decryption or claims in this test.
 await exec(`WITH RECURSIVE seq(i) AS (SELECT 10 UNION ALL SELECT i+1 FROM seq WHERE i<260) INSERT INTO incidencias(id,estado,codigo_unico) SELECT i,'activa','owner-'||i FROM seq;
 INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,reminder_at,policy_version,manual_consented_at,manual_policy_version,manual_cooldown_days)
 SELECT printf('%032x',id),id,'fixture-cipher','fixture-'||id,'fixture',${now-40*DAY},${now-40*DAY},${now-33*DAY},'v4',${now-31*DAY},'${V5}',30 FROM incidencias WHERE id>=10;
 INSERT INTO notification_delivery_history(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts) SELECT id,'reminder','auto','sent',${now-33*DAY},${now-33*DAY},${now-33*DAY},${now-33*DAY},1 FROM notification_subscriptions;
 INSERT INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at,attempts,claimed_at,sent_at) SELECT 'old-'||id,id,'reminder','sent',${now-33*DAY},${now-33*DAY},1,${now-33*DAY},${now-33*DAY} FROM notification_subscriptions;`);
 const ids=Array.from({length:250},(_,i)=>i+10);const p=await preview([...ids,...ids.map(String)]);expect(p.selected).toBe(250);expect(p.eligibleIds).toHaveLength(250);expect(p.capacity).toBe(250);
 for(const invalid of [[0],[1.1],[true],['01'],['2x'],[...ids,260],Array(501).fill(10)])await expect(preview(invalid)).rejects.toMatchObject({code:'INVALID_SELECTION'});
 await exec("CREATE TRIGGER test_fail_manual BEFORE INSERT ON notification_jobs WHEN NEW.kind='manual' AND NEW.subscription_id=printf('%032x',135) BEGIN SELECT RAISE(ABORT,'fixture conflict'); END;");
 await expect(batch(p,'f'.repeat(32))).rejects.toThrow();expect((await get("SELECT count(*) n FROM notification_jobs WHERE kind='manual'")).n).toBe(0);expect((await get('SELECT count(*) n FROM notification_admin_batches')).n).toBe(0);expect((await get('SELECT count(*) n FROM notification_admin_events')).n).toBe(0);
 await exec('DROP TRIGGER test_fail_manual');
 const another=createNotificationService({dbPath,config,clock:()=>now,readPolicy:async()=>runtimePolicy});
 try{const args={incidenceIds:ids,eligibleIds:ids,adminId:1,batchId:'1'.repeat(32)};const [first,second]=await Promise.all([service.scheduleManualBatch(args),another.scheduleManualBatch(args)]);expect(first).toEqual(second);expect(first.queued).toBe(250);expect(await service.scheduleManualBatch(args)).toEqual(first);
 expect((await get("SELECT count(*) n FROM notification_jobs WHERE kind='manual'")).n).toBe(250);expect((await get('SELECT count(*) n FROM notification_admin_events')).n).toBe(250);expect((await get('SELECT count(*) n FROM notification_admin_batches')).n).toBe(1);
 const over=await preview([260]);expect(over.canConfirm).toBe(false);expect(over.capacity).toBe(0);expect((await batch(over,'2'.repeat(32))).rejected).toBe(true);
 expect(JSON.stringify(first)).not.toMatch(/fixture|cipher|fingerprint|subscription/);
 }finally{await another.close();}
 const list=await service.adminListSummaries({incidenceIds:Array.from({length:1537},(_,i)=>i+1),adminId:1});expect(Object.keys(list)).toHaveLength(1537);expect(list[260].manualEligible).toBe(true);expect(list[1000].hasEmail).toBe(false);expect(list[10].history).toBeUndefined();
});

test('FIFO 10 daily manual claims, recipient and aggregate closure reserves, no duplicates across workers',async()=>{
 runtimePolicy.manualEnabled=true;
 for(let id=10;id<22;id++)await run("INSERT INTO incidencias(id,estado,codigo_unico) VALUES(?,'activa',?)",[id,'owner-'+id]);
 const entries=[];for(let id=10;id<22;id++)entries.push(await subscribed({id,email:`fixture-${id}@example.invalid`,ownerCode:'owner-'+id,consentVersion:V5,requester:'request-'+id}));
 now+=7*DAY;for(const item of entries)await acceptedReminder(item);now+=30*DAY;
 const ids=Array.from({length:12},(_,i)=>i+10);const p=await preview(ids);expect((await batch(p,'3'.repeat(32))).queued).toBe(12);
 const firstPage=await service.candidates({limit:100});let manual=firstPage.items.filter(x=>x.manualEligible).sort((a,b)=>a.manualOrder-b.manualOrder);expect(manual).toHaveLength(10);
 expect(await service.claim({kind:'manual',subscriptionId:manual[1].subscriptionId})).toBeNull();
 const other=createNotificationService({dbPath,config,clock:()=>now,readPolicy:async()=>runtimePolicy});
 try{const claims=await Promise.all([service.claim({kind:'manual',subscriptionId:manual[0].subscriptionId}),other.claim({kind:'manual',subscriptionId:manual[0].subscriptionId})]);expect(claims.filter(Boolean)).toHaveLength(1);await ack(claims.find(Boolean));}finally{await other.close();}
 for(const c of manual.slice(1)){const j=await service.claim({kind:'manual',subscriptionId:c.subscriptionId});expect(j?.kind).toBe('manual');await ack(j);}
 expect((await service.candidates()).items.filter(x=>x.manualEligible)).toHaveLength(0);expect((await get("SELECT count(*) n FROM notification_jobs WHERE kind='manual' AND state='pending'")).n).toBe(2);
 now+=26*3600;manual=(await service.candidates()).items.filter(x=>x.manualEligible);expect(manual).toHaveLength(2);
 await run('INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims,manual_claims) VALUES(?,?,?,?)',['fixture-global',Math.floor(now/3600),180,0]);
 expect((await service.candidates()).items.filter(x=>x.manualEligible)).toHaveLength(0);
 // Automatic closure still has reserved global capacity.
 const closing=entries[0];await run("UPDATE incidencias SET estado='solucionada',cierre_origen='votos' WHERE id=10");expect((await claimClosure(closing))?.kind).toBe('closure');
});

test('same yes replay is idempotent and stops delivery without owner/voter fiction',async()=>{
 const item=await subscribed();expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBeNull();
 const job=await claimEvent(item,await vote(1));const t=actionToken(job.text);
 const result=await service.respond({token:t,choice:'si'});expect(result).toMatchObject({state:'solucionada',closedByEmail:true,replayed:false});
 const verified=now;now++;
 expect(await service.respond({token:t,choice:'si'})).toMatchObject({state:'solucionada',closedByEmail:true,replayed:true});
 expect(await service.respond({token:t,choice:'no'})).toBeNull();
 expect(await get("SELECT state,stopped_reason,email_verified_at FROM notification_subscriptions")).toEqual({state:'retained',stopped_reason:'email-closed',email_verified_at:verified});
 expect(await get("SELECT COUNT(*) n FROM activity_log WHERE event_type='incidencia_resuelta_por_correo'")).toEqual({n:1});
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion')).toEqual({n:1});
 expect((await service.candidates()).items).toHaveLength(0);expect(await claimClosure(item)).toBeNull();await ack(job);
 expect(await get('SELECT COUNT(*) n FROM notification_jobs')).toEqual({n:0});
 expect(await summary(1)).toMatchObject({emailVerified:true,emailVerifiedAt:verified,closedByEmail:true});
 await service.cancel(token(job.text),'stop');expect(await service.respond({token:t,choice:'si'})).toBeNull();expect((await summary(1)).emailVerified).toBe(true);
 await service.cancel(token(job.text),'delete');expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBeNull();
});
test('opposite choices concurrent are mutually exclusive',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));let t=actionToken(job.text);
 const both=await Promise.all([service.respond({token:t,choice:'si'}),service.respond({token:t,choice:'no'})]);expect(both.filter(Boolean)).toHaveLength(1);
 expect((await get('SELECT COUNT(*) n FROM activity_log')).n).toBe(1);expect((await get('SELECT COUNT(*) n FROM notification_observations')).n).toBe(0);
});
test('legacy consumed token replay does not verify address or close, and old actions revoked on reopening',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));let t=actionToken(job.text);
 await run("UPDATE notification_actions SET used_at=?,choice='si'",[now-20]);
 expect(await service.respond({token:t,choice:'si'})).toMatchObject({state:'activa',replayed:true,closedByEmail:false});
 expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBeNull();
 await run("UPDATE incidencias SET estado='solucionada',cierre_origen='admin' WHERE id=1");
 await run("UPDATE incidencias SET estado='activa' WHERE id=1");
 expect(await service.respond({token:t,choice:'si'})).toBeNull();
 expect((await get('SELECT COUNT(*) n FROM notification_actions')).n).toBe(0);
 expect((await get('SELECT estado,cierre_canal FROM incidencias WHERE id=1')).cierre_canal).toBeNull();
});
test('already closed by admin: yes confirms mailbox without changing provenance or activity',async()=>{
 const item=await subscribed();await run("UPDATE incidencias SET estado='solucionada',cierre_origen='admin' WHERE id=1");
 const job=await claimClosure(item);await ack(job);const t=actionToken(job.text);
 expect(await service.respond({token:t,choice:'si'})).toMatchObject({state:'solucionada',closedByEmail:false,replayed:false});
 expect(await get('SELECT cierre_origen,cierre_canal FROM incidencias WHERE id=1')).toEqual({cierre_origen:'admin',cierre_canal:null});
 expect(await get('SELECT COUNT(*) n FROM activity_log')).toEqual({n:0});
 expect((await summary(1)).emailVerified).toBe(true);
});
test('a later distinct negative reminder updates observation but not votes; expiry and bad token do not verify',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));const t=actionToken(job.text);await ack(job);
 expect(await service.respond({token:t+'x',choice:'no'})).toBeNull();expect((await summary(1)).emailVerified).toBe(false);
 expect(await service.respond({token:t,choice:'no'})).toMatchObject({state:'activa'});
 const first=now;now+=7*DAY+1;
 const reminder=await service.claim({kind:'reminder',subscriptionId:item.subscriptionId});expect(reminder).toBeTruthy();
 expect(await service.respond({token:actionToken(reminder.text),choice:'no'})).toMatchObject({state:'activa'});
 expect(await get('SELECT COUNT(*) n FROM notification_observations')).toEqual({n:2});
 expect(await summary(1)).toMatchObject({emailVerifiedAt:first,lastPendingObservedAt:now,closedByEmail:false});
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion')).toEqual({n:1});
});

test('email ciphertext replacement revokes all old actions, verified or not',async()=>{
 const item=await subscribed();const job=await claimEvent(item,await vote(1));const t=actionToken(job.text);
 await run("UPDATE notification_subscriptions SET email_ciphertext='replacement-fixture' WHERE incidencia_id=1");
 expect(await service.respond({token:t,choice:'si'})).toBeNull();expect((await summary(1)).emailVerified).toBe(false);
 expect(await get('SELECT COUNT(*) n FROM notification_actions')).toEqual({n:0});
 await run("UPDATE notification_subscriptions SET email_verified_at=?,email_ciphertext='second-replacement' WHERE incidencia_id=1",[now]);
 expect((await summary(1)).emailVerified).toBe(false);
 expect(await get('SELECT COUNT(*) n FROM notification_actions')).toEqual({n:0});
});

const MUNICIPAL='v6-municipal-24h';
const municipalToken=text=>text.match(/\/avisar#token=([0-9a-f.]+)/)[1];
async function municipalSubscribe(id=1,ownerCode='owner',email='municipal@example.invalid'){
 runtimePolicy={...runtimePolicy,municipalEnabled:true,municipalChannelEnabled:true,recipientName:'Organismo ficticio'};
 expect(await service.subscribe({incidenceId:id,ownerCode,email,municipalConsentVersion:MUNICIPAL})).toBe('queued');
 return {subscriptionId:(await get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?',[id])).id};
}
const claimMunicipal=item=>service.claim({kind:'municipal',subscriptionId:item.subscriptionId});
test('new explicit municipal consent due exactly one day, previews read-only, scoped mailbox ack idempotent',async()=>{
 const item=await municipalSubscribe();expect(await get('SELECT municipal_consented_at,municipal_due_at FROM notification_subscriptions')).toEqual({municipal_consented_at:now,municipal_due_at:now+DAY});
 expect((await service.candidates()).items).toHaveLength(0);now+=DAY-1;
 expect(await claimMunicipal(item)).toBeNull();now++;
 expect((await service.candidates()).items[0].municipalEligible).toBe(true);
 const job=await claimMunicipal(item);expect(job.kind).toBe('municipal');
 const token=municipalToken(job.text);
 const photo=await service.municipalPreview({token});
 expect(photo).toEqual({ok:true,incidenciaId:1,photo:null,street:'',type:'Basura u objetos abandonados',acknowledged:false,recipientName:'Organismo ficticio'});
 expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBeNull();
 expect(await service.preview({token})).toBeNull();expect(await service.respond({token,choice:'si'})).toBeNull();
 expect(await service.municipalConfirm({token:token+'x'})).toBeNull();
 const first=now;expect(await service.municipalConfirm({token})).toMatchObject({acknowledged:true,replayed:false});
 now++;expect(await service.municipalConfirm({token})).toMatchObject({acknowledged:true,replayed:true});
 expect(await get('SELECT confirmed_at,source FROM notification_municipal_acknowledgments')).toEqual({confirmed_at:first,source:'mailbox'});
 expect((await summary(1))).toMatchObject({municipalConfirmedAt:first,municipalConfirmedSource:'email_link',municipalConsent:true,emailVerifiedAt:first});
 expect((await get('SELECT estado FROM incidencias')).estado).toBe('activa');
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion')).toEqual({n:0});
 expect(await get('SELECT COUNT(*) n FROM external_report_events')).toEqual({n:0});
 expect(await get('SELECT COUNT(*) n FROM notification_observations')).toEqual({n:0});
 await ack(job);expect(await claimMunicipal(item)).toBeNull();
 expect(await service.cancel(tokenForCancel(job),'stop')).toBe(true);expect(await service.municipalPreview({token})).toBeNull();
});
function tokenForCancel(job){return job.text.match(/action=cancelar&token=([0-9a-f.]+)/)[1]}
test('previous existing consent or disabled WhatsApp cannot silently opt in',async()=>{
 runtimePolicy={...runtimePolicy,municipalEnabled:true};const old=await subscribed();
 expect(await get('SELECT municipal_consented_at FROM notification_subscriptions')).toEqual({municipal_consented_at:null});
 now+=DAY;expect(await claimMunicipal(old)).toBeNull();
 expect(readNotificationConfig({...env,NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED:'true'}).municipalEnabled).toBe(false);
 expect(readNotificationConfig({...env,NOTIFICATIONS_MUNICIPAL_REMINDER_ENABLED:'true',VITE_WHATSAPP_SHARE_ENABLED:'true',VITE_WHATSAPP_SHARE_PHONE:'123456789'}).municipalEnabled).toBe(true);
});
test('external opening or positive historical count suppress municipal; zero historical does not; scoped override expiry fails closed',async()=>{
 const a=await municipalSubscribe();const b=await municipalSubscribe(2,'other','two@example.invalid');const c=await municipalSubscribe(3,'three','three@example.invalid');const d=await municipalSubscribe(4,'four','four@example.invalid');
 await run("INSERT INTO external_report_events(incidencia_id,channel) VALUES(1,'whatsapp')");
 await run("INSERT INTO external_report_imports(incidencia_id,channel,total) VALUES(2,'other-channel',1),(3,'whatsapp',0),(4,'whatsapp',2)");
 now+=DAY;
 expect(await claimMunicipal(a)).toBeNull();expect(await claimMunicipal(b)).toBeNull();expect(await claimMunicipal(d)).toBeNull();
 const job=await claimMunicipal(c);expect(job).toBeTruthy();await ack(job);
 await run('UPDATE notification_subscriptions SET municipal_test_override_until=? WHERE incidencia_id=1',[now+2*DAY]);expect(await claimMunicipal(a)).toBeNull();
 await run('UPDATE notification_subscriptions SET municipal_test_override_until=? WHERE incidencia_id=2',[now-1]);expect(await claimMunicipal(b)).toBeNull();
 await run('UPDATE notification_subscriptions SET municipal_test_override_until=? WHERE incidencia_id=4',[now+60]);expect(await claimMunicipal(d)).toBeTruthy();
});
test('owner acknowledgement needs matching local code, does not verify address and stops pending municipal',async()=>{
 const item=await municipalSubscribe();
 expect(await service.municipalOwnerConfirm({incidenciaId:1,codigoUnico:'bad'})).toBeNull();
 expect(await service.municipalOwnerConfirm({incidenciaId:1,codigoUnico:'owner'})).toMatchObject({acknowledged:true,replayed:false});
 expect(await service.municipalOwnerConfirm({incidenciaId:1,codigoUnico:'owner'})).toMatchObject({acknowledged:true,replayed:true});
 expect((await summary(1))).toMatchObject({municipalConfirmedSource:'owner_local',emailVerified:false});
 now+=DAY;expect(await claimMunicipal(item)).toBeNull();
});
test('earlier normal event includes municipal CTA only once, standalone is suppressed; resolution preview no writes and remains after response',async()=>{
 const item=await municipalSubscribe();let job=await claimEvent(item,await vote(1));
 expect(job.kind).toBe('event');const municipal=municipalToken(job.text),resolution=actionToken(job.text);
 expect(await service.preview({token:resolution})).toMatchObject({state:'activa',usedChoice:null,closedByEmail:false});
 expect((await summary(1)).emailVerified).toBe(false);expect(await service.municipalPreview({token:municipal})).toMatchObject({acknowledged:false});
 await service.respond({token:resolution,choice:'no'});expect(await service.preview({token:resolution})).toMatchObject({usedChoice:'no',state:'activa'});
 await ack(job);now+=DAY;expect(await claimMunicipal(item)).toBeNull();
 expect(await service.municipalConfirm({token:municipal})).toMatchObject({acknowledged:true});
 now+=7*DAY;expect(await service.municipalPreview({token:municipal})).toBeNull();expect(await service.preview({token:resolution})).toBeNull();
});
test('normal first and 7-day reminders have priority over municipal; budget reserve preserved',async()=>{
 const item=await municipalSubscribe();now+=7*DAY;
 expect(await claimMunicipal(item)).toBeNull();
 const reminder=await service.claim({kind:'reminder',subscriptionId:item.subscriptionId});expect(reminder).toBeTruthy();expect(reminder.text).toContain('/avisar#token=');await ack(reminder);
 expect(await claimMunicipal(item)).toBeNull();
 const two=await municipalSubscribe(2,'other','two@example.invalid');await vote(2);now+=DAY;
 expect(await claimMunicipal(two)).toBeNull();
});
test('municipal reserve blocks third claim per address and deferred job survives until budget frees',async()=>{
 runtimePolicy={...runtimePolicy,municipalEnabled:true,municipalChannelEnabled:true,recipientName:'Test'};
 const a=await subscribed();const b=await subscribed({id:2,ownerCode:'other'});const c=await municipalSubscribe(3,'three','vecina@example.invalid');
 for(const [item,id] of [[a,1],[b,2]]){const job=await claimEvent(item,await vote(id));expect(job).toBeTruthy();await ack(job);}
 now+=DAY;expect(await claimMunicipal(c)).toBeNull();expect((await service.candidates()).items.some(x=>x.subscriptionId===c.subscriptionId)).toBe(true);
 now+=26*3600;const deferred=await claimMunicipal(c);expect(deferred).toBeTruthy();await ack(deferred);
 expect(await claimMunicipal(c)).toBeNull();
});
test('opt-out/expiry/email replacement revoke municipal token, no verification or stale consent',async()=>{
 const a=await municipalSubscribe();const b=await municipalSubscribe(2,'other','two@example.invalid');const c=await municipalSubscribe(3,'three','three@example.invalid');now+=DAY;
 const ja=await claimMunicipal(a),jb=await claimMunicipal(b),jc=await claimMunicipal(c);
 await service.cancel(tokenForCancel(ja),'stop');expect(await service.municipalConfirm({token:municipalToken(ja.text)})).toBeNull();
 await run("UPDATE notification_subscriptions SET email_ciphertext='replacement-fixture' WHERE incidencia_id=2");
 expect(await service.municipalConfirm({token:municipalToken(jb.text)})).toBeNull();
 expect(await get('SELECT municipal_consented_at,municipal_due_at,municipal_cta_job_id FROM notification_subscriptions WHERE incidencia_id=2')).toEqual({municipal_consented_at:null,municipal_due_at:null,municipal_cta_job_id:null});
 now+=7*DAY+1;expect(await service.municipalConfirm({token:municipalToken(jc.text)})).toBeNull();
 expect((await get('SELECT COUNT(*) n FROM notification_municipal_acknowledgments')).n).toBe(0);
 expect((await get('SELECT COUNT(*) n FROM notification_subscriptions WHERE email_verified_at IS NOT NULL')).n).toBe(0);
});
test('direct municipal claim cannot compete with another ordinary eligible contact of the same recipient',async()=>{
 const base=await subscribed();const municipal=await municipalSubscribe(2,'other','vecina@example.invalid');const other=await municipalSubscribe(3,'three','independent@example.invalid');
 const v=await vote(1);now+=DAY;expect(await claimMunicipal(municipal)).toBeNull();
 const independent=await claimMunicipal(other);expect(independent).toBeTruthy();await ack(independent);
 const first=await claimEvent(base,v);expect(first).toBeTruthy();expect(await claimMunicipal(municipal)).toBeNull();await ack(first);
 const allowed=await claimMunicipal(municipal);expect(allowed).toBeTruthy();await ack(allowed);
});
test('due ordinary reminder on a separate same-recipient subscription has priority',async()=>{
 const base=await subscribed();now+=6*DAY;const municipal=await municipalSubscribe(2,'other','vecina@example.invalid');
 now+=DAY;expect(await claimMunicipal(municipal)).toBeNull();
 const reminder=await service.claim({kind:'reminder',subscriptionId:base.subscriptionId});expect(reminder).toBeTruthy();await ack(reminder);
 expect(await claimMunicipal(municipal)).toBeTruthy();
});


test('explicit admin email reveal is scoped, audited without address, retained allowed, and fails closed',async()=>{
 await subscribed({email:'First+test@example.invalid'});
 await subscribed({id:2,email:'other@example.invalid',ownerCode:'other'});
 const reveal=(id=1,adminId=1)=>service.adminRevealEmail({incidenceId:id,adminId});
 expect(await reveal()).toEqual({ok:true,email:'First+test@example.invalid'});
 expect(await reveal(2)).toEqual({ok:true,email:'other@example.invalid'});
 expect(await reveal(3)).toBeNull();
 await expect(reveal(1,2)).rejects.toMatchObject({status:403});
 await expect(reveal(1,3)).rejects.toMatchObject({status:403});
 await expect(reveal(1,999)).rejects.toMatchObject({status:403});
 await expect(reveal('1x')).rejects.toMatchObject({status:400});
 expect(await get('SELECT COUNT(*) n FROM admin_audit_log')).toEqual({n:2});
 expect(await get('SELECT admin_user_id,actor_role,action,entity_type,entity_id,before_json,after_json FROM admin_audit_log ORDER BY id LIMIT 1')).toEqual({admin_user_id:1,actor_role:'administrator',action:'view_notification_email',entity_type:'incidencia',entity_id:'1',before_json:null,after_json:null});
 const before=await get('SELECT * FROM notification_subscriptions WHERE incidencia_id=1');
 expect(await reveal()).toEqual({ok:true,email:'First+test@example.invalid'});
 expect(await get('SELECT * FROM notification_subscriptions WHERE incidencia_id=1')).toEqual(before);
 expect(await get('SELECT COUNT(*) n FROM notification_jobs')).toEqual({n:0});
 await service.adminStop({incidenceId:1,adminId:1});
 expect(await reveal()).toEqual({ok:true,email:'First+test@example.invalid'});
 await service.adminErase({incidenceId:1,adminId:1});
 expect(await reveal()).toBeNull();
 await run("UPDATE notification_subscriptions SET email_ciphertext='invalid-ciphertext' WHERE incidencia_id=2");
 expect(await reveal(2)).toBeNull();
 expect(await get('SELECT COUNT(*) n FROM admin_audit_log')).toEqual({n:4});
});

test('email is never returned if privileged access cannot be audited',async()=>{
 await subscribed();
 await exec("CREATE TRIGGER reject_view_audit BEFORE INSERT ON admin_audit_log BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END;");
 await expect(service.adminRevealEmail({incidenceId:1,adminId:1})).rejects.toThrow();
 expect(await get('SELECT COUNT(*) n FROM admin_audit_log')).toEqual({n:0});
 expect(await get('SELECT COUNT(*) n FROM notification_jobs')).toEqual({n:0});
});

const V7=days=>`v7-manual-extra:${days}`;
const consentRow=id=>get("SELECT manual_consented_at,manual_policy_version,manual_cooldown_days,manual_v7_cooldown_days FROM notification_subscriptions WHERE incidencia_id=?",[id]);
test('v7 new consent day15 threshold; legacy v5 stays day37 and cannot be shortened',async()=>{
 runtimePolicy.manualEnabled=true;runtimePolicy.manualCooldownDays=30;
 const legacy=await subscribed({consentVersion:V5});
 const before=await consentRow(1);
 runtimePolicy.manualCooldownDays=8;
 const fresh=await subscribed({id:2,ownerCode:'other',email:'fresh@example.invalid',consentVersion:V7(8)});
 expect(await consentRow(1)).toEqual(before);
 expect(await consentRow(2)).toMatchObject({manual_policy_version:'v7-manual-extra',manual_cooldown_days:30,manual_v7_cooldown_days:8});
 expect(await service.enableManualConsent({incidenceId:1,ownerCode:'owner',consent:true,policyVersion:V7(8)})).toBe(true);
 expect(await consentRow(1)).toEqual(before);
 now+=7*DAY;await acceptedReminder(legacy);await acceptedReminder(fresh);
 const acceptedAt=now;
 now+=8*DAY-1;
 expect(await preview([1,2])).toMatchObject({eligibleIds:[],counts:{cooldown:2}});
 expect(await summary(2)).toMatchObject({manualCooldownDays:8,manualEarliestAt:acceptedAt+8*DAY});
 now++;
 expect(await summary(1)).toMatchObject({manualCooldownDays:30,manualEarliestAt:acceptedAt+30*DAY,manualEligible:false});
 expect(await preview([1,2])).toMatchObject({eligibleIds:[2],counts:{cooldown:1,eligible:1}});
 expect(await batch(await preview([2]),'f'.repeat(32))).toMatchObject({queued:1});
 expect(await service.claim({kind:'manual',subscriptionId:legacy.subscriptionId})).toBeNull();
 const extra=await service.claim({kind:'manual',subscriptionId:fresh.subscriptionId});expect(extra?.kind).toBe('manual');await ack(extra);
 expect(await service.claim({kind:'manual',subscriptionId:fresh.subscriptionId})).toBeNull();
 expect((await summary(2)).manualReason).toBe('already-programmed');
 now+=22*DAY;expect((await summary(1)).manualReason).toBe('eligible');
});
test('stale v5 and v7 marker preserves disclosed floor; new owner-code opt-in, invalid client and raised config',async()=>{
 runtimePolicy.manualEnabled=true;runtimePolicy.manualCooldownDays=8;
 await subscribed({consentVersion:V5});
 await subscribed({id:2,ownerCode:'other',email:'stale@example.invalid',consentVersion:V7(45)});
 const no=await subscribed({id:3,ownerCode:'three',email:'no@example.invalid',consentVersion:V7(7)});
 expect(await consentRow(1)).toMatchObject({manual_policy_version:V5,manual_cooldown_days:30,manual_v7_cooldown_days:null});
 expect(await consentRow(2)).toMatchObject({manual_policy_version:'v7-manual-extra',manual_cooldown_days:45,manual_v7_cooldown_days:45});
 expect(await consentRow(3)).toMatchObject({manual_policy_version:null,manual_v7_cooldown_days:null});
 expect(await service.enableManualConsent({incidenceId:3,ownerCode:'wrong',consent:true,policyVersion:V7(8)})).toBe(false);
 runtimePolicy.manualCooldownDays=12;
 expect(await service.enableManualConsent({incidenceId:3,ownerCode:'three',consent:true,policyVersion:V7(8)})).toBe(true);
 expect(await consentRow(3)).toMatchObject({manual_policy_version:'v7-manual-extra',manual_v7_cooldown_days:12});
 const snapshot=await consentRow(2);
 expect(await service.enableManualConsent({incidenceId:2,ownerCode:'other',consent:true,policyVersion:V7(8)})).toBe(true);
 expect(await consentRow(2)).toEqual(snapshot);
 now+=9*DAY;await acceptedReminder(no);const acceptedAt=now;
 runtimePolicy.manualCooldownDays=8;now+=12*DAY-1;
 expect(await summary(3)).toMatchObject({manualEarliestAt:acceptedAt+12*DAY,manualEligible:false});
 now++;
 expect(await summary(3)).toMatchObject({manualEligible:true});
 runtimePolicy.manualCooldownDays=60;
 expect(await summary(3)).toMatchObject({manualCooldownDays:60,manualEligible:false});
 expect(await service.enableManualConsent({incidenceId:3,ownerCode:'three',consent:true,policyVersion:V7(8)})).toBe(true);
 expect((await consentRow(3)).manual_v7_cooldown_days).toBe(12);
});
test('v7 clearing guard fails closed on email change and erasure; legacy rollback reserve keeps floor',async()=>{
 runtimePolicy.manualEnabled=true;runtimePolicy.manualCooldownDays=8;
 await subscribed({consentVersion:V7(8)});await subscribed({id:2,ownerCode:'other',email:'two@example.invalid',consentVersion:V7(60)});
 await run("UPDATE notification_subscriptions SET email_ciphertext='changed-fixture' WHERE incidencia_id=1");
 expect(await consentRow(1)).toMatchObject({manual_policy_version:'v7-manual-extra',manual_v7_cooldown_days:null});
 expect(await summary(1)).toMatchObject({manualConsent:false,manualReason:'no-consent'});
 await run("UPDATE notification_subscriptions SET manual_policy_version='v5-manual-extra' WHERE incidencia_id=2");
 expect(await consentRow(2)).toMatchObject({manual_policy_version:V5,manual_cooldown_days:60,manual_v7_cooldown_days:null});
 expect(await summary(2)).toMatchObject({manualCooldownDays:60});
 await service.adminErase({incidenceId:1,adminId:1});expect(await consentRow(1)).toMatchObject({manual_policy_version:null,manual_v7_cooldown_days:null});
});

async function communityClosure(item,id=1,closedAt='2027-01-01 12:00:00') {
 await vote(id);await vote(id);await vote(id);
 await run("UPDATE incidencias SET estado='solucionada',cierre_origen='votos',fecha_solucion=? WHERE id=?",[closedAt,id]);
 const job=await claimClosure(item);expect(job?.kind).toBe('closure');return job;
}
const reopen=(token,followup=false)=>service.respond({token,choice:'no',intent:'reopen',followup});
test('new exact community closure token reopens atomically once; no consent means no another mail',async()=>{
 runtimePolicy.reopenEmailEnabled=true;
 const item=await subscribed();const job=await communityClosure(item),t=actionToken(job.text);
 expect(job.text).toContain('No, reabrir incidencia:');expect(job.html).toContain('No, reabrir incidencia');
 await ack(job);
 expect(await service.preview({token:t})).toMatchObject({state:'solucionada',usedChoice:null,canReopen:true});
 expect((await get('SELECT email_verified_at FROM notification_subscriptions')).email_verified_at).toBeNull();
 const other=createNotificationService({dbPath,config,clock:()=>now,readPolicy:async()=>runtimePolicy});
 try{
   const [first,again]=await Promise.all([reopen(t),other.respond({token:t,choice:'no',intent:'reopen',followup:false})]);
   expect([first.replayed,again.replayed].sort()).toEqual([false,true]);
   for(const r of [first,again])expect(r).toMatchObject({ok:true,state:'activa',reopened:true,followup:false,newRound:2,archivedVotes:3});
 }finally{await other.close();}
 expect(await get("SELECT estado,ronda_resolucion,fecha_solucion,cierre_origen FROM incidencias WHERE id=1")).toEqual({estado:'activa',ronda_resolucion:2,fecha_solucion:null,cierre_origen:null});
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion')).toEqual({n:0});
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion_historicos')).toEqual({n:3});
 expect(await get('SELECT COUNT(*) n FROM notification_observations')).toEqual({n:1});
 expect(await get("SELECT COUNT(*) n FROM activity_log WHERE event_type='incidencia_reabierta_por_correo'")).toEqual({n:1});
 expect(await get('SELECT COUNT(*) n FROM notification_reopen_followups')).toEqual({n:0});
 expect(await get('SELECT state,stopped_reason,email_verified_at FROM notification_subscriptions')).toEqual({state:'retained',stopped_reason:'closed',email_verified_at:now});
 expect(await reopen(t,true)).toBeNull();expect(await service.respond({token:t,choice:'si'})).toBeNull();
 expect(await service.preview({token:t})).toMatchObject({usedChoice:'no',reopened:true,followup:false,newRound:2,canReopen:false});
 expect((await service.candidates()).items).toEqual([]);
 await run("UPDATE incidencias SET estado='solucionada',fecha_solucion='2027-01-02 12:00:00',cierre_origen='votos' WHERE id=1");
 expect((await service.candidates()).items).toEqual([]);expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
});
test('explicit consent adds only one scoped followup closure per round, retained history, dedupe and budget',async()=>{
 runtimePolicy.reopenEmailEnabled=true;
 const item=await subscribed();const j=await communityClosure(item);await ack(j);
 const oldHistory=await get("SELECT * FROM notification_delivery_history WHERE kind='closure'");
 const t=actionToken(j.text);expect(await reopen(t,true)).toMatchObject({reopened:true,followup:true,newRound:2});
 expect((await summary(1)).followupPending).toBe(true);expect((await service.adminListSummaries({incidenceIds:[1],adminId:1}))[1]).toMatchObject({followupPending:true,followupEnabled:true});
 now+=8*DAY;expect((await service.candidates()).items).toEqual([]);
 expect(await service.claim({kind:'reminder',subscriptionId:item.subscriptionId})).toBeNull();
 await vote(1);await vote(1);await vote(1);await run("UPDATE incidencias SET estado='solucionada',fecha_solucion='2027-01-09 12:00:00',cierre_origen='votos' WHERE id=1");
 const candidate=(await service.candidates()).items[0];expect(candidate).toMatchObject({subscriptionId:item.subscriptionId,state:'solucionada',followupRound:2,jobs:{closure:'pending'},consentedAt:(await get('SELECT consented_at FROM notification_reopen_followups WHERE round=2')).consented_at});
 expect(candidate.manualEligible).toBe(false);expect(candidate.municipalEligible).toBe(false);
 expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId})).toBeNull();
 expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:1})).toBeNull();
 expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:'2'})).toBeNull();
 const [a,b]=await Promise.all([service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2}),service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})]);
 expect([a,b].filter(Boolean)).toHaveLength(1);const closure=a||b;expect(closure.kind).toBe('closure');
 await ack(closure);await ack(closure);
 expect(await get('SELECT * FROM notification_delivery_history WHERE kind=\'closure\'')).toEqual(oldHistory);
 expect((await summary(1)).history).toEqual(expect.arrayContaining([expect.objectContaining({kind:'closure',state:'sent',round:2})]));
 expect((await summary(1)).followupPending).toBe(false);expect((await summary(1)).lastSentAt).toBe(now);
 expect((await service.candidates()).items).toEqual([]);expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
 const t2=actionToken(closure.text);expect(await service.preview({token:t2})).toMatchObject({canReopen:true});
 expect(await reopen(t2,false)).toMatchObject({reopened:true,newRound:3,archivedVotes:3,followup:false});
 expect(await get('SELECT COUNT(*) n FROM notification_reopen_followups')).toEqual({n:1});
 expect(await get('SELECT COUNT(*) n FROM reportes_solucion_historicos')).toEqual({n:6});
});
test('legacy/ordinary/admin/expired closure tokens cannot acquire reopen privileges',async()=>{
 const legacy=await subscribed();const j=await communityClosure(legacy),t=actionToken(j.text);await ack(j);
 runtimePolicy.reopenEmailEnabled=true;
 expect(await service.preview({token:t})).toMatchObject({canReopen:false});
 expect(await reopen(t,true)).toBeNull();
 expect(await service.respond({token:t,choice:'no'})).toMatchObject({state:'solucionada',choice:'no'});
 const admin=await subscribed({id:2,ownerCode:'other',email:'admin@example.invalid'});
 await run("UPDATE incidencias SET estado='solucionada',fecha_solucion='2027-01-01',cierre_origen='admin' WHERE id=2");
 const aj=await claimClosure(admin),at=actionToken(aj.text);await ack(aj);
 expect(await service.preview({token:at})).toMatchObject({canReopen:false});expect(await reopen(at,true)).toBeNull();
 const fresh=await subscribed({id:3,ownerCode:'three',email:'expired@example.invalid'});
 const fj=await communityClosure(fresh,3),ft=actionToken(fj.text);await ack(fj);
 expect(await service.preview({token:ft})).toMatchObject({canReopen:true});
 runtimePolicy.reopenEmailEnabled=false;expect(await reopen(ft,true)).toBeNull();
 runtimePolicy.reopenEmailEnabled=true;now+=7*DAY;expect(await reopen(ft,true)).toBeNull();expect(await service.preview({token:ft})).toBeNull();
});
test('wrong intent/old event/no opt-out, stale closure and admin round change are fail-closed',async()=>{
 runtimePolicy.reopenEmailEnabled=true;
 const item=await subscribed();const evId=await vote(1);const event=await claimEvent(item,evId);await ack(event);
 const et=actionToken(event.text);
 const j=await communityClosure(item);await ack(j);const t=actionToken(j.text);
 expect(await reopen(et,true)).toBeNull();
 expect(await service.respond({token:t,choice:'si',intent:'reopen',followup:true})).toBeNull();
 expect(await service.respond({token:t,choice:'no',intent:'reopen',followup:'true'})).toBeNull();
 expect(await service.respond({token:t,choice:'no',followup:true})).toBeNull();
 await run("UPDATE incidencias SET cierre_origen='admin' WHERE id=1");
 expect(await reopen(t,true)).toBeNull();
 await run("UPDATE incidencias SET cierre_origen='votos',fecha_solucion='2027-01-01 12:01:00' WHERE id=1");
 expect(await reopen(t,true)).toBeNull();
 // A new round revokes previous unresolved capability even if state unchanged.
 await run('UPDATE incidencias SET ronda_resolucion=2 WHERE id=1');
 expect(await service.preview({token:t})).toBeNull();expect(await reopen(t,true)).toBeNull();
});
test('retained followup opt-out, erasure, spam and late ack stop further sends',async()=>{
 runtimePolicy.reopenEmailEnabled=true;
 const item=await subscribed();const j=await communityClosure(item),t=actionToken(j.text);await ack(j);await reopen(t,true);
 expect(await service.cancel(token(j.text),'stop')).toBe(true);
 expect(await get('SELECT state FROM notification_reopen_followups')).toEqual({state:'skipped'});
 expect(await service.preview({token:t})).toBeNull();
 expect((await summary(1)).followupPending).toBe(false);
 const b=await subscribed({id:2,ownerCode:'other',email:'other@example.invalid'});const bj=await communityClosure(b,2),bt=actionToken(bj.text);await ack(bj);await reopen(bt,true);
 expect(await service.adminErase({incidenceId:2,adminId:1})).toMatchObject({ok:true});
 expect(await get('SELECT COUNT(*) n FROM notification_reopen_followups WHERE incidencia_id=2')).toEqual({n:0});
 const c=await subscribed({id:3,ownerCode:'three',email:'spam@example.invalid'});const cj=await communityClosure(c,3),ct=actionToken(cj.text);await ack(cj);await reopen(ct,true);
 now+=DAY*2;await run("UPDATE incidencias SET estado='solucionada',fecha_solucion='2027-01-03',cierre_origen='votos' WHERE id=3");
 const future=await service.claim({kind:'closure',subscriptionId:c.subscriptionId,round:2});expect(future?.kind).toBe('closure');
 await run("UPDATE incidencias SET estado='spam' WHERE id=3");await ack(future);
 expect(await get('SELECT state FROM notification_reopen_followups WHERE incidencia_id=3')).toEqual({state:'unknown'});
 expect(await service.preview({token:actionToken(future.text)})).toBeNull();expect((await service.candidates()).items).toEqual([]);
});
test('followup respects existing recipient/global delivery budgets, pause and retained admin stop',async()=>{
 runtimePolicy.reopenEmailEnabled=true;
 const item=await subscribed();const j=await communityClosure(item),t=actionToken(j.text);await ack(j);await reopen(t,true);
 now+=2*DAY;
 await run("UPDATE incidencias SET estado='solucionada',fecha_solucion='2027-01-03',cierre_origen='votos' WHERE id=1");
 const fp=(await get('SELECT email_fingerprint FROM notification_subscriptions WHERE id=?',[item.subscriptionId])).email_fingerprint;
 await run('INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims,manual_claims) VALUES(?,?,3,0)',[fp,Math.floor(now/3600)]);
 expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
 expect(await get('SELECT state,attempts FROM notification_reopen_followups')).toEqual({state:'pending',attempts:0});
 await run('DELETE FROM notification_send_limits WHERE email_fingerprint=?',[fp]);
 await run("INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims,manual_claims) VALUES('fixture-global',?,200,0)",[Math.floor(now/3600)]);
 expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
 now+=2*DAY;runtimePolicy.reopenEmailEnabled=false;
 expect((await summary(1))).toMatchObject({followupPending:true,followupEnabled:false});expect((await service.adminListSummaries({incidenceIds:[1],adminId:1}))[1]).toMatchObject({followupPending:true,followupEnabled:false});
 expect((await service.candidates()).items).toEqual([]);expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
 runtimePolicy.reopenEmailEnabled=true;
 expect((await service.candidates()).items[0]).toMatchObject({followupRound:2});
 expect(await service.preview({token:t})).toBeNull();expect(await reopen(t,true)).toBeNull(); // old receipt not usable once closed again
 expect(await service.adminStop({incidenceId:1,adminId:1})).toMatchObject({ok:true});
 expect(await get('SELECT state FROM notification_reopen_followups')).toEqual({state:'skipped'});expect(await service.claim({kind:'closure',subscriptionId:item.subscriptionId,round:2})).toBeNull();
});
