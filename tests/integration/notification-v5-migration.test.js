const fs=require('fs');const os=require('os');const path=require('path');const sqlite3=require('sqlite3');
const migrations=path.join(__dirname,'../../src/server/migrations');
const migration=name=>fs.readFileSync(path.join(migrations,name),'utf8');
const v5=fs.readdirSync(migrations).filter(name=>/^20261230_\d+_notification.*\.sql$/.test(name)).sort();
const oldStates=['pending','claimed','sent','failed','unknown','skipped'];
let db,dir;
const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
const all=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(e,r)=>e?reject(e):resolve(r)));
const get=async(sql,args=[])=>(await all(sql,args))[0];
const run=(sql,args=[])=>new Promise((resolve,reject)=>db.run(sql,args,e=>e?reject(e):resolve()));
beforeEach(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-migrate-v5-'));db=new sqlite3.Database(path.join(dir,'fixture.sqlite'));
 await exec('PRAGMA foreign_keys=ON;CREATE TABLE incidencias (id INTEGER PRIMARY KEY);');
 await exec(migration('20261229_add_notifications.sql'));
 for(let i=1;i<=8;i++){
   await run('INSERT INTO incidencias(id) VALUES(?)',[i]);
   await run('INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,expires_at,reminder_at,policy_version,state) VALUES(?,?,?,?,?,?,?,?,?,?,?)',[`fixture-${i}`,i,i===8?null:'fixture-cipher',`fp-${i}`,'request',101,101,i===8?102:null,200,'v4',i===7?'retained':i===8?'terminal':'active']);
 }
 for(const [idx,state] of oldStates.entries()){
   await run(`INSERT INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at,attempts,claim_id,claimed_at,lease_until,sent_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,[`fixture-job-${idx}`,`fixture-${idx+1}`,'reminder',state,200,201,state==='pending'?0:1,state==='pending'?null:'claim-fixture',state==='pending'?null:202,state==='claimed'?250:null,state==='sent'?203:null]);
 }
 await run("INSERT INTO notification_actions(id,job_id,subscription_id,incidencia_id,created_at,expires_at) VALUES('fixture-action','fixture-job-0','fixture-1',1,200,800)");
 await run("INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims) VALUES('fp-1',1,2)");
});
afterEach(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true});});
test('v4 to v5 preserves six job states, action references and cascades; repeat rebuild and backfill without marker',async()=>{
 const before=await all('SELECT * FROM notification_jobs ORDER BY id');
 for(const file of v5)await exec(migration(file));
 expect(await all('SELECT * FROM notification_jobs ORDER BY id')).toEqual(before);
 expect(await get("SELECT stopped_reason,stopped_at,manual_consented_at,manual_policy_version,manual_cooldown_days FROM notification_subscriptions WHERE id='fixture-7'")).toEqual({stopped_reason:'unknown',stopped_at:null,manual_consented_at:null,manual_policy_version:null,manual_cooldown_days:null});
 expect((await get("SELECT count(*) n FROM notification_subscriptions WHERE manual_consented_at IS NOT NULL")).n).toBe(0);
 expect((await get('SELECT count(*) n FROM notification_delivery_history')).n).toBe(6);
 expect(await get("SELECT state,sent_at,updated_at,attempts FROM notification_delivery_history WHERE subscription_id='fixture-3'")).toEqual({state:'sent',sent_at:203,updated_at:203,attempts:1});
 expect(await get("SELECT state,sent_at,updated_at FROM notification_delivery_history WHERE subscription_id='fixture-4'")).toEqual({state:'failed',sent_at:null,updated_at:null});
 expect((await get("SELECT manual_claims FROM notification_send_limits WHERE email_fingerprint='fp-1'")).manual_claims).toBe(0);
 expect((await get('SELECT count(*) n FROM notification_actions')).n).toBe(1);
 await run("INSERT INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at) VALUES('fixture-manual','fixture-1','manual','pending',500,500)");
 await exec(migration('20261230_06_notification_manual_jobs.sql'));await exec(migration('20261230_07_notification_history_admin.sql'));
 expect((await get('SELECT count(*) n FROM notification_jobs')).n).toBe(7);expect((await get('SELECT count(*) n FROM notification_delivery_history')).n).toBe(7);
 expect(await get('PRAGMA quick_check')).toEqual({quick_check:'ok'});expect(await all('PRAGMA foreign_key_check')).toEqual([]);
 await run('DELETE FROM incidencias WHERE id=1');
 expect((await get("SELECT count(*) n FROM notification_jobs WHERE subscription_id='fixture-1'")).n).toBe(0);
 expect((await get("SELECT count(*) n FROM notification_delivery_history WHERE subscription_id='fixture-1'")).n).toBe(0);
 expect((await get('SELECT count(*) n FROM notification_actions')).n).toBe(0);
});
