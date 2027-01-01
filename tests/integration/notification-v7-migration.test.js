const fs=require('fs');const os=require('os');const path=require('path');
const migrations=path.join(__dirname,'../../src/server/migrations');
let db,sql,runner,dir;
beforeAll(async()=>{
 dir=fs.mkdtempSync(path.join(os.tmpdir(),'bc-migrate-v7-'));
 Object.assign(process.env,{SQLITE_DB_PATH:path.join(dir,'fixture.sqlite'),UPLOADS_DIR:path.join(dir,'uploads')});
 db=require('../../src/server/config/database');
 sql=require('../../src/server/utils/dbAsync');
 runner=require('../../scripts/runMigrations');
 await db.ready;
 await sql.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY,applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
 const oldFiles=fs.readdirSync(migrations).filter(file=>file.endsWith('.sql')&&!file.startsWith('20270102_')).sort();
 expect(oldFiles).toHaveLength(35);
 for(const file of oldFiles){
   const text=fs.readFileSync(path.join(migrations,file),'utf8');
   const add=runner.parseAddColumnMigration(text);
   if(!add||!(await sql.all(`PRAGMA table_info("${add.table}")`)).some(row=>row.name===add.column))await sql.exec(text);
   await sql.run('INSERT INTO schema_migrations(name) VALUES(?)',[file]);
 }
});
afterAll(async()=>{if(db)await new Promise(resolve=>db.close(resolve));if(dir)fs.rmSync(dir,{recursive:true,force:true});delete process.env.SQLITE_DB_PATH;delete process.env.UPLOADS_DIR;});
test('schema35 upgrade is additive, exact old rows and jobs; schema40 repeat and rollback-compatible guard',async()=>{
 await sql.run("INSERT INTO incidencias(id,tipo_id,descripcion,nombre,estado,latitud,longitud) VALUES(1,1,'Ficticia','Prueba','activa',41.65,-4.73),(2,1,'Ficticia 2','Prueba','activa',41.65,-4.73)");
 for(const [id,days] of [[1,30],[2,null]]){
   await sql.run(`INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,reminder_at,policy_version,manual_consented_at,manual_policy_version,manual_cooldown_days)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,[`fixture-${id}`,id,'fake-cipher',`fp-${id}`,'',101,101,200,'v4',days?101:null,days?'v5-manual-extra':null,days]);
 }
 await sql.run("INSERT INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at,attempts,claimed_at,sent_at) VALUES('fixture-job','fixture-1','reminder','sent',200,200,1,200,201)");
 await sql.run("INSERT INTO notification_delivery_history(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts) VALUES('fixture-1','reminder','auto','sent',200,200,201,201,1)");
 const before=await sql.all('SELECT * FROM notification_subscriptions ORDER BY id'), jobs=await sql.all('SELECT * FROM notification_jobs'),history=await sql.all('SELECT * FROM notification_delivery_history');
 expect((await sql.get('SELECT COUNT(*) n FROM schema_migrations')).n).toBe(35);
 const results=await runner.runMigrations({logger:{log(){}}});
 expect(results.filter(x=>x.status==='applied')).toHaveLength(4);
 expect(results.find(x=>x.file==='20270102_03_resolution_round.sql')?.status).toBe('already-applied');
 expect((await sql.get('SELECT COUNT(*) n FROM schema_migrations')).n).toBe(40);
 const after=await sql.all('SELECT * FROM notification_subscriptions ORDER BY id');
 expect(after.map(({manual_v7_cooldown_days:_manual_v7_cooldown_days,...row})=>row)).toEqual(before);
 expect(after.every(row=>row.manual_v7_cooldown_days===null)).toBe(true);
 expect(await sql.all('SELECT * FROM notification_jobs')).toEqual(jobs);
 expect(await sql.all('SELECT * FROM notification_delivery_history')).toEqual(history);
 expect((await runner.runMigrations({logger:{log(){}}})).every(x=>x.status==='skipped')).toBe(true);
 // Old binary can read existing schema and v5 rows. New v7 marker deliberately
 // does not satisfy its v5-only classifier; legacy column remains >=30.
 await sql.run("UPDATE notification_subscriptions SET manual_policy_version='v7-manual-extra',manual_consented_at=100,manual_cooldown_days=30,manual_v7_cooldown_days=8 WHERE incidencia_id=2");
 expect(await sql.all("SELECT incidencia_id FROM notification_subscriptions WHERE manual_policy_version='v5-manual-extra'")).toEqual([{incidencia_id:1}]);
 await expect(sql.run('UPDATE notification_subscriptions SET manual_v7_cooldown_days=7 WHERE incidencia_id=2')).rejects.toThrow();
 await sql.run("UPDATE notification_subscriptions SET email_ciphertext=NULL,manual_policy_version=NULL,manual_consented_at=NULL,manual_cooldown_days=NULL,state='terminal' WHERE incidencia_id=2");
 expect((await sql.get('SELECT manual_v7_cooldown_days FROM notification_subscriptions WHERE incidencia_id=2')).manual_v7_cooldown_days).toBeNull();
 expect(await sql.get('PRAGMA quick_check')).toEqual({quick_check:'ok'});
 expect(await sql.all('PRAGMA foreign_key_check')).toEqual([]);
});
