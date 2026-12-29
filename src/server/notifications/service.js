const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const { secureEqual } = require('./config');
const { incidentContext, notificationEmail } = require('./emailContent');

const DAY = 86400;
const LEASE_SECONDS = 120;
const FINAL = new Set(['sent', 'failed', 'unknown', 'skipped']);
const idPattern = /^[0-9a-f]{32}$/;
const newId = () => crypto.randomBytes(16).toString('hex');

function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  if (!email || email.length > 254 || !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(email)) return null;
  // No alias folding: never merge distinct plus-addresses.
  const [local, domain] = email.split('@');
  if(local.startsWith('.') || local.endsWith('.') || local.includes('..')) return null;
  return `${local}@${domain.toLowerCase()}`;
}

function createNotificationService({ dbPath, config, clock = () => Math.floor(Date.now() / 1000) }) {
  const connection = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE);
  connection.configure('busyTimeout', 750);
  const run = (sql, params = []) => new Promise((resolve, reject) => connection.run(sql, params, function done(error) { error ? reject(error) : resolve({ changes: this.changes, lastID: this.lastID }); }));
  const get = (sql, params = []) => new Promise((resolve, reject) => connection.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
  const all = (sql, params = []) => new Promise((resolve, reject) => connection.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)));
  const ready = run('PRAGMA foreign_keys = ON').then(() => run('PRAGMA secure_delete = ON'));
  // A dedicated connection + local serialisation avoids interleaving with the existing incident transaction.
  // BEGIN IMMEDIATE also serialises claims from other Node processes/connections.
  let tail = Promise.resolve();
  function transaction(fn) {
    const task = tail.then(async () => {
      await ready;
      await run('BEGIN IMMEDIATE');
      try { const result = await fn(); await run('COMMIT'); return result; }
      catch (error) { await run('ROLLBACK').catch(() => {}); throw error; }
    });
    tail = task.catch(() => {});
    return task;
  }
  const hmac = (label, value) => crypto.createHmac('sha256', config.key).update(label).update('\0').update(value).digest('hex');
  const encryptionKey = crypto.createHmac('sha256', config.key).update('notifications-email-aes-v1').digest();
  function seal(email, id) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
    cipher.setAAD(Buffer.from(id));
    const ciphertext = Buffer.concat([cipher.update(email, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), ciphertext].map(v => v.toString('base64url')).join('.');
  }
  function unseal(value, id) {
    const [iv, tag, body] = value.split('.').map(v => Buffer.from(v, 'base64url'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
    decipher.setAAD(Buffer.from(id)); decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  }
  function makeToken(action, id) { return `${id}.${hmac(`link-${action}-v1`, id)}`; }
  function findId(action, token) {
    if (typeof token !== 'string' || token.length !== 97) return null;
    const [id] = token.split('.');
    return idPattern.test(id) && secureEqual(token, makeToken(action, id)) ? id : null;
  }
  function link(action, id) { return `${config.baseURL}/notificaciones#action=${action}&token=${makeToken(action, id)}`; }

  async function terminal(id, now) {
    // Remove address and delivery state immediately; leave only keyed anti-abuse fingerprints
    // for the original 24h request-rate window (not contact information).
    await run('DELETE FROM notification_jobs WHERE subscription_id=?', [id]);
    await run(`UPDATE notification_subscriptions SET state='terminal', email_ciphertext=NULL, expires_at=MAX(?,created_at+?) WHERE id=?`, [now, DAY, id]);
  }
  async function stopDelivery(id, revokeActions=false) {
    if (revokeActions) await run('DELETE FROM notification_actions WHERE subscription_id=?', [id]);
    await run('DELETE FROM notification_jobs WHERE subscription_id=?', [id]);
    await run("UPDATE notification_subscriptions SET state='retained' WHERE id=? AND state='active'", [id]);
  }
  async function cleanup(now) {
    await run(`UPDATE notification_jobs SET state='unknown', lease_until=NULL WHERE state='claimed' AND lease_until<=?`, [now]);
    await run("DELETE FROM notification_subscriptions WHERE state='terminal' AND expires_at<=?", [now]);
    await run('DELETE FROM notification_send_limits WHERE hour_bucket<?', [Math.floor(now/3600)-24]);
    await run("UPDATE notification_subscriptions SET requester_fingerprint='' WHERE requester_fingerprint<>'' AND created_at<=?", [now-DAY]);
    await run('DELETE FROM notification_actions WHERE expires_at<=? OR incidencia_id IN (SELECT id FROM incidencias WHERE estado NOT IN (\'activa\',\'solucionada\'))', [now]);
    const inappropriate = await all(`SELECT s.id FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id WHERE s.state='active' AND i.estado NOT IN ('activa','solucionada') LIMIT 100`);
    for (const row of inappropriate) await stopDelivery(row.id);
    const finished = await all(`SELECT s.id FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id
      WHERE s.state='active' AND i.estado='solucionada' AND (
        EXISTS (SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='closure' AND j.state IN ('sent','failed','unknown','skipped')) OR
        i.cierre_origen='autor'
      ) LIMIT 100`);
    for (const row of finished) await stopDelivery(row.id);
  }
  function facts(row) {
    const jobs = Object.fromEntries((row.jobs || []).map(x => [x.kind, x.state]));
    return {
      subscriptionId: row.id,
      state: row.incident_state,
      consentedAt: row.consented_at,
      emailVerified: false,
      reminderAt: row.reminder_at,
      firstNeighborVoteId: row.first_vote || null,
      ownerClosed: Boolean(row.incident_state === 'solucionada' && row.closure_origin === 'autor'),
      jobs,
      policyVersion: row.policy_version
    };
  }
  const factSQL = `SELECT s.id,s.incidencia_id,s.created_at,s.consented_at,s.expires_at,s.reminder_at,s.policy_version,s.state,s.baseline_vote_id,i.estado incident_state,i.cierre_origen closure_origin,
    (SELECT MIN(r.id) FROM reportes_solucion r WHERE r.incidencia_id=s.incidencia_id AND r.id>s.baseline_vote_id AND r.es_autor=0) first_vote
    FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id`;
  async function getFacts(id) {
    const row = await get(`${factSQL} WHERE s.id=?`, [id]);
    if (!row) return null;
    row.jobs = await all('SELECT kind,state FROM notification_jobs WHERE subscription_id=?', [id]);
    return row;
  }
  function eventEligible(row) { return row.incident_state === 'activa' && Boolean(row.first_vote); }
  function closureEligible(row) { return row.incident_state === 'solucionada' && row.closure_origin !== 'autor'; }
  async function newJob(subId, kind, now, state = 'pending') {
    await run(`INSERT OR IGNORE INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at) VALUES (?,?,?,?,?,?)`, [newId(), subId, kind, state, now, now]);
  }

  async function subscribe({ incidenceId, email: rawEmail, requester, ownerCode }) {
    const email = normalizeEmail(rawEmail);
    if (!config.enabled || !email || !Number.isSafeInteger(Number(incidenceId)) || Number(incidenceId) < 1) return 'failed';
    return transaction(async () => {
      const now = clock(); await cleanup(now);
      const incidence = await get('SELECT estado,codigo_unico FROM incidencias WHERE id=?', [incidenceId]);
      if (!incidence || incidence.estado !== 'activa' || typeof ownerCode !== 'string' || !incidence.codigo_unico || !secureEqual(incidence.codigo_unico, ownerCode)) return 'failed';
      const fingerprint = hmac('email-rate-v1', email.toLowerCase());
      const requestId = hmac('requester-rate-v1', String(requester || 'unknown'));
      const duplicate = await get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?', [incidenceId]);
      if (duplicate) return 'queued'; // No disclosure about whether this address is already associated.
      const rates = await get(`SELECT SUM(email_fingerprint=?) email_count, SUM(requester_fingerprint=?) requester_count, COUNT(*) total FROM notification_subscriptions WHERE created_at>?`, [fingerprint, requestId, now - DAY]);
      // Reject without revealing which address hit a limit. The current report remains published.
      if (rates.email_count >= 3 || rates.requester_count >= 10 || rates.total >= 200) return 'queued';
      const id = newId();
      const baseline=await get('SELECT COALESCE(MAX(id),0) id FROM reportes_solucion WHERE incidencia_id=?',[incidenceId]);
      await run(`INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,expires_at,reminder_at,baseline_vote_id,policy_version) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [id, Number(incidenceId), seal(email,id), fingerprint, requestId, now, now, null, now + 7*DAY, baseline.id, config.policyVersion]);
      // Explicit voluntary field on author creation: consent, NOT proof of email ownership.
      // No mail or outbox job is created until an actual notification condition occurs.
      return 'queued';
    });
  }
  async function cancel(token, choice='delete') {
    const id = findId('cancelar',token);
    if (!id || !['stop','delete'].includes(choice)) return false;
    return transaction(async () => {
      const now=clock();
      if(choice==='delete'){await run('DELETE FROM notification_actions WHERE subscription_id=?',[id]); if(await get('SELECT id FROM notification_subscriptions WHERE id=?',[id])) await terminal(id,now);}
      else await stopDelivery(id,true);
      return true;
    });
  }
  async function candidates({ after = '', limit = 50 } = {}) {
    if (!config.enabled) return { items: [] };
    return transaction(async () => {
      const now=clock(); await cleanup(now);
      const cursor = idPattern.test(after) ? after : '';
      const size=Math.max(1,Math.min(100,Number.parseInt(limit,10)||50));
      const rows=await all(`${factSQL} WHERE s.state='active' AND s.id>? AND (
        (i.estado='solucionada' AND COALESCE(i.cierre_origen,'')!='autor' AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='closure' AND (j.state!='pending' OR j.due_at>?))) OR
        (i.estado='activa' AND ((s.reminder_at<=? AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='reminder' AND (j.state!='pending' OR j.due_at>?))) OR
          (EXISTS(SELECT 1 FROM reportes_solucion r WHERE r.incidencia_id=s.incidencia_id AND r.id>s.baseline_vote_id AND r.es_autor=0) AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='event' AND (j.state!='pending' OR j.due_at>?)))))
      ) ORDER BY s.id LIMIT ?`,[cursor,now,now,now,now,size]);
      const items=[];
      for(const row of rows) { row.jobs=await all('SELECT kind,state FROM notification_jobs WHERE subscription_id=?',[row.id]); items.push(facts(row)); }
      return {items,nextCursor: rows.length===size?rows[rows.length-1].id:null, now};
    });
  }
  async function ensureAction(row,job,now) {
    await run('INSERT OR IGNORE INTO notification_actions(id,job_id,subscription_id,incidencia_id,created_at,expires_at) VALUES(?,?,?,?,?,?)',[newId(),job.id,row.id,row.incidencia_id,now,now+7*DAY]);
    return get('SELECT id FROM notification_actions WHERE job_id=?',[job.id]);
  }
  async function payload(row, job, email, claimId, action) {
    // Identification is read only after an eligible delivery is claimed, never exposed in candidates.
    const incident=await get('SELECT i.nombre,i.direccion_json,t.nombre AS tipo FROM incidencias i JOIN tipos_incidencias t ON i.tipo_id=t.id WHERE i.id=?',[row.incidencia_id]);
    const images=config.includePublicPhoto===false?[]:await all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id=? ORDER BY id LIMIT 2',[row.incidencia_id]);
    const context=incidentContext(incident,images,config);
    const token=makeToken('comprobacion',action.id);
    const links={incident:`${config.baseURL}/i/${row.incidencia_id}`,cancel:link('cancelar',row.id),yes:`${config.baseURL}/comprobar#choice=si&token=${token}`,no:`${config.baseURL}/comprobar#choice=no&token=${token}`};
    return {jobId:job.id,claimId,kind:job.kind,email,...notificationEmail({kind:job.kind,context,links,config})};
  }
  async function respond({token,choice}={}) {
    const id=findId('comprobacion',token);
    if(!id||!['si','no'].includes(choice))return null;
    return transaction(async()=>{
      const now=clock();await cleanup(now);
      const a=await get(`SELECT a.id,a.incidencia_id,a.expires_at,a.used_at,i.estado FROM notification_actions a JOIN incidencias i ON i.id=a.incidencia_id WHERE a.id=?`,[id]);
      if(!a||a.expires_at<=now||a.used_at!==null||!['activa','solucionada'].includes(a.estado))return null;
      if((await run('UPDATE notification_actions SET used_at=?,choice=? WHERE id=? AND used_at IS NULL',[now,choice,id])).changes!==1)return null;
      if(choice==='no')await run('INSERT INTO notification_observations(incidencia_id,observed_at,action_id) VALUES(?,?,?)',[a.incidencia_id,now,id]);
      // A token received at an UNVERIFIED address is not proof of authorship. Positive responses
      // navigate to the normal public voting flow, and negative responses only record an observation.
      return {ok:true,incidenciaId:a.incidencia_id,choice,state:a.estado};
    });
  }
  async function claim({ subscriptionId,kind,eventId }={}) {
    if (!config.enabled || !['event','reminder','closure'].includes(kind) || !idPattern.test(String(subscriptionId||''))) return null;
    return transaction(async () => {
      const now=clock(); await cleanup(now);
      const id=subscriptionId;
      const row=await getFacts(id);
      if(!row||row.state!=='active'||!['activa','solucionada'].includes(row.incident_state))return null;
      if(await get("SELECT id FROM notification_jobs WHERE subscription_id=? AND state='claimed' AND kind<>?",[id,kind]))return null;
      if(kind==='event'){
        if(!eventEligible(row))return null;
        if(Number(eventId)!==row.first_vote)return null;
      } else if(kind==='closure'){
        if(!closureEligible(row))return null;
        const first=await get("SELECT state FROM notification_jobs WHERE subscription_id=? AND kind='event'",[id]);
        if(first?.state==='claimed')return null; // Finish the earlier claim, then report actual closure at most once.
        if(!first)await newJob(id,'event',now,'skipped');
        else if(first.state==='pending')await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='event' AND state='pending'",[id]);
      } else {
        if(row.incident_state!=='activa'||row.reminder_at>now)return null;
        const eventJob=await get(`SELECT state,claimed_at,sent_at FROM notification_jobs WHERE subscription_id=? AND kind='event'`,[id]);
        if(eventEligible(row)&&(!eventJob||!FINAL.has(eventJob.state)))return null;
        if(eventJob && ['sent','unknown'].includes(eventJob.state) && Math.max(eventJob.sent_at||0,eventJob.claimed_at||0)>now-DAY){await newJob(id,'reminder',now,'skipped');return null;}
      }
      await newJob(id,kind,now);
      const job=await get('SELECT * FROM notification_jobs WHERE subscription_id=? AND kind=?',[id,kind]);
      if(!job||job.state!=='pending'||job.due_at>now)return null;
      const contact=await get('SELECT email_ciphertext,email_fingerprint FROM notification_subscriptions WHERE id=?',[id]);
      if(!contact?.email_ciphertext)return null;
      const hour=Math.floor(now/3600);
      const budget=await get(`SELECT COALESCE(SUM(CASE WHEN email_fingerprint=? THEN claims ELSE 0 END),0) recipient,COALESCE(SUM(claims),0) total FROM notification_send_limits WHERE hour_bucket>=?`,[contact.email_fingerprint,hour-24]);
      // The unverified recipient can be mistyped; bound actual attempts even after prior subscriptions are erased.
      if(budget.recipient>=3||budget.total>=200)return null;
      const email=unseal(contact.email_ciphertext,id);
      const claimId=newId();
      const changed=await run(`UPDATE notification_jobs SET state='claimed',claim_id=?,claimed_at=?,lease_until=?,attempts=attempts+1 WHERE id=? AND state='pending'`,[claimId,now,now+LEASE_SECONDS,job.id]);
      if(changed.changes!==1)return null;
      await run(`INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims) VALUES(?,?,1) ON CONFLICT(email_fingerprint,hour_bucket) DO UPDATE SET claims=claims+1`,[contact.email_fingerprint,hour]);
      const action=await ensureAction(row,job,now);
      return await payload(row,job,email,claimId,action);
    });
  }
  async function ack({jobId,claimId,outcome}={}) {
    if(!idPattern.test(String(jobId||''))||!idPattern.test(String(claimId||''))||!['accepted','not_accepted','unknown'].includes(outcome))return false;
    return transaction(async () => {
      const now=clock(); await cleanup(now);
      const job=await get('SELECT * FROM notification_jobs WHERE id=?',[jobId]);
      if(!job)return true; // Expired/retired jobs never revive; repeat ack harmless.
      if(!secureEqual(job.claim_id,claimId))return false;
      if(job.state!=='claimed')return true; // Late or repeated ack cannot requeue or duplicate.
      const state=outcome==='accepted'?'sent':outcome==='unknown'?'unknown':job.attempts<2?'pending':'failed';
      await run(`UPDATE notification_jobs SET state=?,due_at=?,lease_until=NULL,sent_at=? WHERE id=? AND state='claimed'`,[state,now+300,state==='sent'?now:null,jobId]);
      if(['event','closure'].includes(job.kind) && ['sent','unknown'].includes(state)){
        const sub=await get('SELECT reminder_at FROM notification_subscriptions WHERE id=?',[job.subscription_id]);
        if(sub&&sub.reminder_at<=now){await newJob(job.subscription_id,'reminder',now,'skipped');await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='reminder' AND state='pending'",[job.subscription_id]);}
      }
      await cleanup(now);
      return true;
    });
  }
  return {subscribe,cancel,respond,candidates,claim,ack,cleanup:()=>transaction(()=>cleanup(clock())),close:async()=>{await ready;await tail;await new Promise((resolve,reject)=>connection.close(e=>e?reject(e):resolve()));}};
}

module.exports={ createNotificationService, normalizeEmail, DAY };
