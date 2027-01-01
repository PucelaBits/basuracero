const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const { secureEqual, parseManualConsentMarker, MANUAL_POLICY_VERSION, LEGACY_MANUAL_POLICY_VERSION } = require('./config');
const { incidentContext, notificationEmail } = require('./emailContent');
const { archiveAndReopen } = require('../utils/resolutionRound');

const DAY = 86400;
const LEASE_SECONDS = 120;
const MUNICIPAL_POLICY = 'v6-municipal-24h';
const BASIC_POLICY = 'v4-7d-incidence-lifetime-3-public-context';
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

function createNotificationService({ dbPath, config, clock = () => Math.floor(Date.now() / 1000), readPolicy }) {
  const connection = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE);
  connection.configure('busyTimeout', 750);
  const run = (sql, params = []) => new Promise((resolve, reject) => connection.run(sql, params, function done(error) { error ? reject(error) : resolve({ changes: this.changes, lastID: this.lastID }); }));
  const get = (sql, params = []) => new Promise((resolve, reject) => connection.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
  const all = (sql, params = []) => new Promise((resolve, reject) => connection.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)));
  const ready = run('PRAGMA foreign_keys = ON').then(() => run('PRAGMA secure_delete = ON'));
  // A dedicated connection + local serialisation avoids interleaving with the existing incident transaction.
  // BEGIN IMMEDIATE also serialises claims from other Node processes/connections.
  let tail = Promise.resolve();
  function transaction(fn,{write=true}={}) {
    const task = tail.then(async () => {
      await ready;
      await run(write?'BEGIN IMMEDIATE':'BEGIN');
      try { const result = await fn(); await run('COMMIT'); return result; }
      catch (error) { await run('ROLLBACK').catch(() => {}); throw error; }
    });
    tail = task.catch(() => {});
    return task;
  }
  async function policy() {
    // Runtime settings are read on this connection, inside the same transaction as decisions.
    const dynamic=readPolicy?await readPolicy(all):config;
    const bounded=(value,min,max,fallback)=>Number.isInteger(value)?Math.min(max,Math.max(min,value)):fallback;
    return {...config,...dynamic,key:config.key,baseURL:config.baseURL,workerToken:config.workerToken,uploadsDir:config.uploadsDir,port:config.port,
      enabled:dynamic?.enabled===true,manualEnabled:dynamic?.enabled===true&&dynamic?.manualEnabled===true,
      municipalEnabled:dynamic?.enabled===true&&dynamic?.municipalEnabled===true,
      reopenEmailEnabled:dynamic?.enabled===true&&dynamic?.reopenEmailEnabled===true,
      manualCooldownDays:bounded(dynamic?.manualCooldownDays,8,365,30),
      manualDailyLimit:bounded(dynamic?.manualDailyLimit,0,10,10),
      manualBatchLimit:bounded(dynamic?.manualBatchLimit,1,250,250),
      manualQueueLimit:bounded(dynamic?.manualQueueLimit,1,250,250)};
  }
  function error(code,status) {const err=new Error(code);err.code=code;err.status=status;return err;}
  function strictId(value) {return (typeof value==='number'||typeof value==='string')&&/^[1-9][0-9]*$/.test(String(value))&&Number.isSafeInteger(Number(value))?Number(value):null;}
  function selection(values,max=250,allowEmpty=false) {
    if(!Array.isArray(values)||values.length>500||(!allowEmpty&&values.length===0))throw error('INVALID_SELECTION',400);
    const ids=values.map(strictId);if(ids.some(id=>id===null))throw error('INVALID_SELECTION',400);
    const unique=[...new Set(ids)].sort((a,b)=>a-b);if(unique.length>max)throw error('INVALID_SELECTION',400);
    return unique;
  }
  async function requireAdmin(adminId) {
    if(!strictId(adminId)||!await get("SELECT id FROM admin_users WHERE id=? AND role='administrator' AND is_active=1",[adminId]))throw error('FORBIDDEN',403);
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

  async function snapshot(id,now) {
    await run(`INSERT INTO notification_delivery_history(subscription_id,kind,origin,state,created_at,claimed_at,sent_at,updated_at,attempts)
      SELECT subscription_id,kind,CASE WHEN kind='manual' THEN 'admin' ELSE 'auto' END,state,created_at,claimed_at,sent_at,?,attempts
      FROM notification_jobs WHERE subscription_id=?
      ON CONFLICT(subscription_id,kind) DO UPDATE SET state=excluded.state,claimed_at=excluded.claimed_at,sent_at=excluded.sent_at,updated_at=excluded.updated_at,attempts=excluded.attempts
      WHERE notification_delivery_history.state IS NOT excluded.state OR notification_delivery_history.claimed_at IS NOT excluded.claimed_at OR notification_delivery_history.sent_at IS NOT excluded.sent_at OR notification_delivery_history.attempts IS NOT excluded.attempts`,[now,id]);
  }
  async function terminal(id, now) {
    // Remove address, private delivery history and action tokens, keeping only the short anti-abuse tombstone.
    await run('DELETE FROM notification_reopen_capabilities WHERE subscription_id=?',[id]);
    await run('DELETE FROM notification_reopen_followups WHERE subscription_id=?',[id]);
    await run('DELETE FROM notification_actions WHERE subscription_id=?',[id]);
    await run('DELETE FROM notification_delivery_history WHERE subscription_id=?',[id]);
    await run('DELETE FROM notification_jobs WHERE subscription_id=?', [id]);
    await run(`UPDATE notification_subscriptions SET state='terminal', email_ciphertext=NULL, email_verified_at=NULL, expires_at=MAX(?,created_at+?),manual_consented_at=NULL,manual_policy_version=NULL,manual_cooldown_days=NULL,manual_v7_cooldown_days=NULL,municipal_consented_at=NULL,municipal_due_at=NULL,municipal_test_override_until=NULL,municipal_cta_job_id=NULL,stopped_reason=NULL,stopped_at=NULL WHERE id=?`, [now, DAY, id]);
  }
  async function revokeReopen(id,now) {
    const removed=await run('DELETE FROM notification_reopen_capabilities WHERE subscription_id=?',[id]);
    const jobs=await run("UPDATE notification_reopen_followups SET state=CASE state WHEN 'claimed' THEN 'unknown' ELSE 'skipped' END,lease_until=NULL,updated_at=? WHERE subscription_id=? AND state IN ('pending','claimed')",[now,id]);
    return removed.changes+jobs.changes;
  }
  async function stopDelivery(id, now, reason, revokeActions=false) {
    const removed = revokeActions ? (await run('DELETE FROM notification_actions WHERE subscription_id=?', [id])).changes : 0;
    const revoked=revokeActions?await revokeReopen(id,now):0;
    const subscriber=await get("SELECT state FROM notification_subscriptions WHERE id=?",[id]);
    if(subscriber?.state!=='active'){
      if(subscriber?.state==='retained'&&revokeActions&&revoked>0)await run("UPDATE notification_subscriptions SET stopped_reason=?,stopped_at=? WHERE id=? AND state='retained'",[reason,now,id]);
      return removed+revoked>0;
    }
    await run(`UPDATE notification_jobs SET state=CASE state WHEN 'claimed' THEN 'unknown' ELSE 'skipped' END,lease_until=NULL WHERE subscription_id=? AND state IN ('pending','claimed')`,[id]);
    await snapshot(id,now);
    await run('DELETE FROM notification_jobs WHERE subscription_id=?', [id]);
    await run("UPDATE notification_subscriptions SET state='retained',stopped_reason=?,stopped_at=? WHERE id=? AND state='active'", [reason,now,id]);
    return true;
  }
  async function cleanup(now) {
    const expired=await all("SELECT DISTINCT subscription_id FROM notification_jobs WHERE state='claimed' AND lease_until<=?",[now]);
    await run(`UPDATE notification_jobs SET state='unknown', lease_until=NULL WHERE state='claimed' AND lease_until<=?`, [now]);
    for(const row of expired)await snapshot(row.subscription_id,now);
    await run("DELETE FROM notification_subscriptions WHERE state='terminal' AND expires_at<=?", [now]);
    await run('DELETE FROM notification_send_limits WHERE hour_bucket<?', [Math.floor(now/3600)-24]);
    await run("UPDATE notification_subscriptions SET requester_fingerprint='' WHERE requester_fingerprint<>'' AND created_at<=?", [now-DAY]);
    await run("DELETE FROM notification_actions WHERE expires_at<=? OR incidencia_id IN (SELECT id FROM incidencias WHERE estado NOT IN ('activa','solucionada'))", [now]);
    await run('DELETE FROM notification_reopen_capabilities WHERE expires_at<=?',[now]);
    await run("UPDATE notification_reopen_followups SET state='unknown',lease_until=NULL,updated_at=? WHERE state='claimed' AND lease_until<=?",[now,now]);
    await run(`UPDATE notification_reopen_followups SET state=CASE state WHEN 'claimed' THEN 'unknown' ELSE 'skipped' END,
      lease_until=NULL,updated_at=? WHERE state IN ('pending','claimed') AND NOT EXISTS(
        SELECT 1 FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id
        WHERE s.id=notification_reopen_followups.subscription_id AND s.state='retained' AND s.stopped_reason='closed'
        AND s.email_ciphertext IS NOT NULL AND i.ronda_resolucion=notification_reopen_followups.round
        AND (i.estado='activa' OR (i.estado='solucionada' AND COALESCE(i.cierre_origen,'')!='autor' AND COALESCE(i.cierre_canal,'')!='correo')))`,[now]);

    const inappropriate = await all(`SELECT s.id FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id WHERE s.state='active' AND i.estado NOT IN ('activa','solucionada') LIMIT 100`);
    for (const row of inappropriate) await stopDelivery(row.id,now,'not-public',true);
    const manualClosed=await all(`SELECT j.subscription_id FROM notification_jobs j JOIN notification_subscriptions s ON s.id=j.subscription_id JOIN incidencias i ON i.id=s.incidencia_id WHERE j.kind='manual' AND j.state='pending' AND i.estado!='activa' LIMIT 250`);
    for(const row of manualClosed){await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='manual' AND state='pending'",[row.subscription_id]);await snapshot(row.subscription_id,now);}
    const finished = await all(`SELECT s.id,i.cierre_origen,i.cierre_canal FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id
      WHERE s.state='active' AND i.estado='solucionada' AND (
        EXISTS (SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='closure' AND j.state IN ('sent','failed','unknown','skipped')) OR
        (i.cierre_origen='autor' OR i.cierre_canal='correo')
      ) LIMIT 100`);
    for (const row of finished) await stopDelivery(row.id,now,row.cierre_canal==='correo'?'email-closed':row.cierre_origen==='autor'?'owner-closed':'closed');
  }
  function facts(row) {
    const jobs = Object.fromEntries((row.jobs || []).map(x => [x.kind, x.state]));
    return {
      subscriptionId: row.id,
      state: row.incident_state,
      consentedAt: row.consented_at,
      emailVerified: row.email_verified_at!=null,
      reminderAt: row.reminder_at,
      firstNeighborVoteId: row.first_vote || null,
      ownerClosed: Boolean(row.incident_state === 'solucionada' && row.closure_origin === 'autor'),
      jobs,
      policyVersion: row.policy_version,
      manualEligible:row.manualEligible===true,
      manualOrder:row.manualEligible===true?row.manualOrder:null,
      municipalEligible:row.municipalEligible===true
    };
  }
  const factSQL = `SELECT s.id,s.incidencia_id,s.created_at,s.consented_at,s.expires_at,s.reminder_at,s.policy_version,s.manual_consented_at,s.manual_policy_version,s.manual_cooldown_days,s.manual_v7_cooldown_days,s.state,s.baseline_vote_id,s.email_verified_at,s.municipal_consented_at,s.municipal_due_at,s.municipal_test_override_until,s.municipal_cta_job_id,s.email_ciphertext IS NOT NULL has_email,s.email_fingerprint,i.estado incident_state,i.cierre_origen closure_origin,i.cierre_canal closure_channel,i.ronda_resolucion resolution_round,i.fecha_solucion closed_at,
    (SELECT MIN(r.id) FROM reportes_solucion r WHERE r.incidencia_id=s.incidencia_id AND r.id>s.baseline_vote_id AND r.es_autor=0) first_vote
    FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id`;
  async function getFacts(id) {
    const row = await get(`${factSQL} WHERE s.id=?`, [id]);
    if (!row) return null;
    row.jobs = await all('SELECT kind,state FROM notification_jobs WHERE subscription_id=?', [id]);
    return row;
  }
  function eventEligible(row) { return row.incident_state === 'activa' && Boolean(row.first_vote); }
  function closureEligible(row) { return row.incident_state === 'solucionada' && row.closure_origin !== 'autor' && row.closure_channel !== 'correo'; }
  async function newJob(subId, kind, now, state = 'pending') {
    const inserted=await run(`INSERT OR IGNORE INTO notification_jobs(id,subscription_id,kind,state,created_at,due_at) VALUES (?,?,?,?,?,?)`, [newId(), subId, kind, state, now, now]);
    if(inserted.changes) await snapshot(subId,now);
    return inserted.changes;
  }

  async function subscribe({ incidenceId, email: rawEmail, ownerCode, consentVersion, municipalConsentVersion }) {
    const email = normalizeEmail(rawEmail);
    if (!email || !strictId(incidenceId)) return 'failed';
    return transaction(async () => {
      const current=await policy();if(!current.enabled)return 'failed';
      const now = clock(); await cleanup(now);
      const incidence = await get('SELECT estado,codigo_unico FROM incidencias WHERE id=?', [incidenceId]);
      if (!incidence || incidence.estado !== 'activa' || typeof ownerCode !== 'string' || !incidence.codigo_unico || !secureEqual(incidence.codigo_unico, ownerCode)) return 'failed';
      const fingerprint = hmac('email-rate-v1', email.toLowerCase());
      const duplicate = await get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?', [incidenceId]);
      if (duplicate) return 'queued'; // No disclosure about whether this address is already associated.
      // Creation already has CAPTCHA/rate checks; each incidence may retain one voluntary contact.
      // Bound actual delivery attempts at claim time, not consent capture. Keep the legacy
      // requester column empty for new contacts; its existing retention cleanup remains in place.
      const id = newId();
      const baseline=await get('SELECT COALESCE(MAX(id),0) id FROM reportes_solucion WHERE incidencia_id=?',[incidenceId]);
      const manual=current.manualEnabled?parseManualConsentMarker(consentVersion):null;
      const manualDays=manual?Math.max(manual.days,current.manualCooldownDays):null;
      const municipal=current.municipalEnabled&&municipalConsentVersion===MUNICIPAL_POLICY;
      await run(`INSERT INTO notification_subscriptions(id,incidencia_id,email_ciphertext,email_fingerprint,requester_fingerprint,created_at,consented_at,expires_at,reminder_at,baseline_vote_id,policy_version,manual_consented_at,manual_policy_version,manual_cooldown_days,manual_v7_cooldown_days,municipal_consented_at,municipal_due_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id, Number(incidenceId), seal(email,id), fingerprint, '', now, now, null, now + 7*DAY, baseline.id, BASIC_POLICY,manual?now:null,manual?manual.version:null,manual?Math.max(30,manualDays):null,manual?.version===MANUAL_POLICY_VERSION?manualDays:null,municipal?now:null,municipal?now+DAY:null]);
      // Explicit voluntary field on author creation: consent, NOT proof of email ownership.
      // No mail or outbox job is created until an actual notification condition occurs.
      return 'queued';
    });
  }
  async function enableManualConsent({incidenceId,ownerCode,consent,policyVersion}={}) {
    const marker=parseManualConsentMarker(policyVersion);
    if(!strictId(incidenceId)||consent!==true||!marker||typeof ownerCode!=='string')return false;
    return transaction(async()=>{
      const current=await policy();if(!current.manualEnabled)return false;
      const incidence=await get("SELECT codigo_unico,estado FROM incidencias WHERE id=?",[incidenceId]);
      if(!incidence||incidence.estado!=='activa'||!incidence.codigo_unico||!secureEqual(incidence.codigo_unico,ownerCode))return false;
      const existing=await get("SELECT manual_consented_at,manual_policy_version,manual_cooldown_days,manual_v7_cooldown_days FROM notification_subscriptions WHERE incidencia_id=? AND state='active' AND email_ciphertext IS NOT NULL",[incidenceId]);
      if(!existing)return false;
      // Existing consent cannot be converted to a shorter policy by a repeat grant.
      if(existing.manual_consented_at!=null)return manualSnapshot(existing)!=null;
      const days=Math.max(marker.days,current.manualCooldownDays);
      return (await run("UPDATE notification_subscriptions SET manual_consented_at=?,manual_policy_version=?,manual_cooldown_days=?,manual_v7_cooldown_days=? WHERE incidencia_id=? AND state='active' AND email_ciphertext IS NOT NULL AND manual_consented_at IS NULL",[clock(),marker.version,Math.max(30,days),marker.version===MANUAL_POLICY_VERSION?days:null,incidenceId])).changes===1;
    });
  }
  async function cancel(token, choice='delete') {
    const id = findId('cancelar',token);
    if (!id || !['stop','delete'].includes(choice)) return false;
    return transaction(async () => {
      const now=clock();
      if(choice==='delete'){await run('DELETE FROM notification_actions WHERE subscription_id=?',[id]); if(await get('SELECT id FROM notification_subscriptions WHERE id=?',[id])) await terminal(id,now);}
      else await stopDelivery(id,now,'opt-out',true);
      return true;
    });
  }
  // Private admin-only projection. Correlated job predicates hit the UNIQUE(subscription_id,kind) index.
  const adminFactsSQL=`SELECT i.id incidence_id,i.estado incident_state,s.id,s.state,s.email_ciphertext IS NOT NULL has_email,i.cierre_canal closure_channel,s.email_verified_at,
      (SELECT MAX(observed_at) FROM notification_observations WHERE incidencia_id=i.id) last_pending_observed,
      s.created_at,s.stopped_reason,s.stopped_at,s.manual_consented_at,s.manual_policy_version,s.manual_cooldown_days,s.manual_v7_cooldown_days,s.municipal_consented_at,
      h.state reminder_state,h.sent_at reminder_sent,h.claimed_at reminder_claimed,
      (SELECT MAX(sent_at) FROM (SELECT sent_at FROM notification_delivery_history WHERE subscription_id=s.id AND state='sent'
        UNION ALL SELECT sent_at FROM notification_reopen_followups WHERE subscription_id=s.id AND state='sent')) last_sent_at,
      (s.state='retained' AND s.stopped_reason='closed' AND EXISTS(SELECT 1 FROM notification_reopen_followups f
        WHERE f.subscription_id=s.id AND f.round=i.ronda_resolucion AND f.state IN ('pending','claimed'))) followup_pending,
      EXISTS(SELECT 1 FROM notification_jobs WHERE subscription_id=s.id AND kind='manual') has_manual,
      EXISTS(SELECT 1 FROM notification_delivery_history WHERE subscription_id=s.id AND kind='manual') had_manual,
      EXISTS(SELECT 1 FROM notification_jobs WHERE subscription_id=s.id AND state='claimed') in_flight,
      (EXISTS(SELECT 1 FROM reportes_solucion r WHERE r.incidencia_id=i.id AND r.id>s.baseline_vote_id AND r.es_autor=0)
        AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='event' AND j.state IN ('sent','failed','unknown','skipped'))) event_priority
      FROM incidencias i LEFT JOIN notification_subscriptions s ON s.incidencia_id=i.id
      LEFT JOIN notification_delivery_history h ON h.subscription_id=s.id AND h.kind='reminder'`;
  async function adminRows(ids) {
    const rows=[];for(let n=0;n<ids.length;n+=250){const part=ids.slice(n,n+250);rows.push(...await all(`${adminFactsSQL} WHERE i.id IN (${part.map(()=>'?').join(',')})`,part));}
    return new Map(rows.map(row=>[row.incidence_id,row]));
  }
  function manualSnapshot(row) {
    if(!row||row.manual_consented_at==null)return null;
    if(row.manual_policy_version===LEGACY_MANUAL_POLICY_VERSION)return Math.max(30,row.manual_cooldown_days||30);
    if(row.manual_policy_version===MANUAL_POLICY_VERSION&&Number.isSafeInteger(row.manual_v7_cooldown_days)&&row.manual_v7_cooldown_days>=8&&row.manual_v7_cooldown_days<=365)return row.manual_v7_cooldown_days;
    return null;
  }
  function manualCooldown(row,current) {
    return Math.max(current.manualCooldownDays,manualSnapshot(row)??current.manualCooldownDays);
  }
  function classifyManual(row,now,current,{queued=false}={}) {
    if(!row)return 'not-found';
    if(row.incident_state!=='activa')return 'not-open';
    if(!row.has_email)return 'no-contact';
    if(row.state!=='active')return 'not-active';
    if(!current.manualEnabled||current.manualDailyLimit===0)return 'manual-disabled';
    if(manualSnapshot(row)==null||row.manual_consented_at>now)return 'no-consent';
    if(!queued&&(row.has_manual||row.had_manual))return 'already-programmed';
    if(row.reminder_state!=='sent'||row.reminder_sent==null)return 'no-accepted-reminder';
    if(now-Math.max(row.reminder_sent,row.reminder_claimed||0)<manualCooldown(row,current)*DAY)return 'cooldown';
    if(row.in_flight||row.event_priority)return 'automatic-priority';
    return 'eligible';
  }
  function summary(row,incidenceId,now,current) {
    const hasEmail=Boolean(row?.has_email),reason=classifyManual(row,now,current);
    return {incidenceId,hasEmail,active:hasEmail&&row.state==='active',state:hasEmail?row.state:'none',
      stoppedReason:hasEmail?row.stopped_reason:null,stoppedAt:hasEmail?row.stopped_at:null,createdAt:hasEmail?row.created_at:null,
      manualConsent:hasEmail&&manualSnapshot(row)!=null,
      manualEligible:reason==='eligible',manualReason:reason,lastSentAt:hasEmail?row.last_sent_at:null,
      followupPending:hasEmail&&Boolean(row.followup_pending),followupEnabled:hasEmail&&Boolean(row.followup_pending)&&current.reopenEmailEnabled};
  }
  async function adminSummary({incidenceId,adminId}={}) {
    if(!strictId(incidenceId))throw error('INVALID_SELECTION',400);
    return transaction(async()=>{await requireAdmin(adminId);const current=await policy();const row=(await adminRows([Number(incidenceId)])).get(Number(incidenceId));
      const result=summary(row,Number(incidenceId),clock(),current);
      // Private display-only projection: reflect the same effective cooldown and
      // receipt timestamp as classifyManual. This is a minimum date, not permission
      // to send; classification and the claim/queue guards remain authoritative.
      result.manualCooldownDays=result.hasEmail?manualCooldown(row,current):null;
      result.manualEarliestAt=result.hasEmail&&row.reminder_state==='sent'&&row.reminder_sent!=null
        ?Math.max(row.reminder_sent,row.reminder_claimed||0)+result.manualCooldownDays*DAY:null;
      result.emailVerified=result.hasEmail&&row.email_verified_at!=null;
      result.emailVerifiedAt=result.emailVerified?row.email_verified_at:null;
      result.closedByEmail=row?.incident_state==='solucionada'&&row?.closure_channel==='correo';
      result.lastPendingObservedAt=row?.last_pending_observed??null;
      const municipal=await get('SELECT confirmed_at,source FROM notification_municipal_acknowledgments WHERE incidencia_id=?',[incidenceId]);
      result.municipalConfirmedAt=municipal?.confirmed_at??null;
      result.municipalConfirmedSource=municipal?.source==='owner_code'?'owner_local':municipal?.source==='mailbox'?'email_link':null;
      result.municipalConsent=Boolean(row?.has_email&&row?.municipal_consented_at!=null);
      result.history=result.hasEmail?await all(`SELECT kind,origin,state,created_at createdAt,claimed_at claimedAt,sent_at sentAt,updated_at updatedAt,attempts FROM notification_delivery_history WHERE subscription_id=? ORDER BY created_at,kind`,[row.id]):[];
      const followups=result.hasEmail?await all(`SELECT 'closure' kind,'auto' origin,round,state,created_at createdAt,claimed_at claimedAt,sent_at sentAt,updated_at updatedAt,attempts FROM notification_reopen_followups WHERE subscription_id=? ORDER BY round`,[row.id]):[];
      result.history.push(...followups);
      result.history.sort((a,b)=>a.createdAt-b.createdAt||a.kind.localeCompare(b.kind));
      for(const f of followups)if(f.state==='sent'&&f.sentAt!=null)result.lastSentAt=Math.max(result.lastSentAt||0,f.sentAt);
      return result;},{write:false});
  }
  async function adminListSummaries({incidenceIds,adminId}={}) {
    if(!Array.isArray(incidenceIds)||incidenceIds.length>10000||incidenceIds.some(id=>!strictId(id)))throw error('INVALID_SELECTION',400);
    const ids=[...new Set(incidenceIds.map(Number))];
    return transaction(async()=>{await requireAdmin(adminId);const current=await policy(),now=clock(),rows=await adminRows(ids);
      return Object.fromEntries(ids.map(id=>[id,summary(rows.get(id),id,now,current)]));},{write:false});
  }
  async function audit(incidenceId,adminId,action,result,now,batchId=null) {
    await run(`INSERT INTO notification_admin_events(incidencia_id,actor_id,batch_id,action,result,created_at) VALUES(?,?,?,?,?,?)`,[incidenceId,adminId,batchId,action,result,now]);
  }
  // Explicit privileged reveal; only one address, and audit metadata without the address.
  async function adminRevealEmail({incidenceId,adminId}={}) {
    if(!strictId(incidenceId))throw error('INVALID_SELECTION',400);
    return transaction(async()=>{
      await requireAdmin(adminId);
      if(config.key.length!==32)return null;
      const row=await get("SELECT id,email_ciphertext FROM notification_subscriptions WHERE incidencia_id=? AND state IN ('active','retained') AND email_ciphertext IS NOT NULL",[incidenceId]);
      if(!row)return null;
      let email;
      try{email=normalizeEmail(unseal(row.email_ciphertext,row.id));}catch(_){return null;}
      if(!email)return null;
      // Do not return plaintext unless this actor/incident access is recorded.
      await run("INSERT INTO admin_audit_log(admin_user_id,actor_role,action,entity_type,entity_id,created_at) VALUES(?,'administrator','view_notification_email','incidencia',?,datetime('now','localtime'))",[adminId,String(incidenceId)]);
      return {ok:true,email};
    });
  }
  async function adminStop({incidenceId,adminId}={}) {
    if(!strictId(incidenceId))throw error('INVALID_SELECTION',400);
    return transaction(async()=>{await requireAdmin(adminId);const now=clock();
      const row=await get('SELECT id,state,email_ciphertext IS NOT NULL has_email FROM notification_subscriptions WHERE incidencia_id=?',[incidenceId]);
      if(!row?.has_email)return {ok:false,status:'not-available'};
      if(await stopDelivery(row.id,now,'admin-stop',true))await audit(incidenceId,adminId,'stop','stopped',now);
      return {ok:true,status:'stopped'};});
  }
  async function adminErase({incidenceId,adminId,email}={}) {
    if(!strictId(incidenceId))throw error('INVALID_SELECTION',400);
    return transaction(async()=>{await requireAdmin(adminId);const now=clock();
      const row=await get('SELECT id,email_ciphertext,state FROM notification_subscriptions WHERE incidencia_id=?',[incidenceId]);
      if(email!==undefined){const normalized=normalizeEmail(email);if(!normalized||!row?.email_ciphertext||!secureEqual(unseal(row.email_ciphertext,row.id),normalized))return {ok:false,status:'not-available'};}
      if(!row?.email_ciphertext)return {ok:true,status:'erased'};
      await terminal(row.id,now);await audit(incidenceId,adminId,email===undefined?'erase':'match_erase','erased',now);
      return {ok:true,status:'erased'};});
  }
  async function queueCapacity(current) {
    const {n}=await get("SELECT COUNT(*) n FROM notification_jobs WHERE kind='manual' AND state IN ('pending','claimed')");
    return Math.max(0,current.manualQueueLimit-n);
  }
  const addCount=(counts,reason,n=1)=>{if(n)counts[reason]=(counts[reason]||0)+n;};
  async function previewManualBatch({incidenceIds,adminId}={}) {
    return transaction(async()=>{await requireAdmin(adminId);const current=await policy(),now=clock();
      const ids=selection(incidenceIds,current.manualBatchLimit),rows=await adminRows(ids),counts={},eligibleIds=[];
      for(const id of ids){const reason=classifyManual(rows.get(id),now,current);addCount(counts,reason);if(reason==='eligible')eligibleIds.push(id);}
      const capacity=await queueCapacity(current);
      return {selected:ids.length,eligibleIds,counts,capacity,canConfirm:eligibleIds.length>0&&eligibleIds.length<=capacity};},{write:false});
  }
  async function scheduleManualBatch({incidenceIds,eligibleIds,adminId,batchId}={}) {
    if(typeof batchId!=='string'||!idPattern.test(batchId))throw error('INVALID_SELECTION',400);
    return transaction(async()=>{await requireAdmin(adminId);
      const previous=await get('SELECT actor_id,result_json FROM notification_admin_batches WHERE batch_id=?',[batchId]);
      if(previous){if(Number(previous.actor_id)!==Number(adminId))throw error('FORBIDDEN',403);return JSON.parse(previous.result_json);}
      const current=await policy(),now=clock(),ids=selection(incidenceIds,current.manualBatchLimit),preview=selection(eligibleIds,current.manualBatchLimit,true),selected=new Set(ids);
      if(preview.some(id=>!selected.has(id)))throw error('INVALID_SELECTION',400);
      const rows=await adminRows(preview),counts={},eligible=[];
      addCount(counts,'excluded-preview',ids.length-preview.length);
      for(const id of preview){const row=rows.get(id),reason=classifyManual(row,now,current);if(reason==='eligible')eligible.push(row);else addCount(counts,reason);}
      const capacity=await queueCapacity(current),rejected=eligible.length>capacity;
      if(rejected)addCount(counts,'queue-capacity',eligible.length);else addCount(counts,'queued',eligible.length);
      const result={selected:ids.length,counts,queued:rejected?0:eligible.length,rejected,capacity};
      // Save before child audit rows (FK); all changes roll back together on any failure.
      // Excluded attempts are aggregated only; keep no per-incident record of actions not taken.
      await run('INSERT INTO notification_admin_batches(batch_id,actor_id,created_at,result_json) VALUES(?,?,?,?)',[batchId,adminId,now,JSON.stringify(result)]);
      if(!rejected)for(const row of eligible){if(await newJob(row.id,'manual',now)!==1)throw error('QUEUE_CONFLICT',409);await audit(row.incidence_id,adminId,'schedule_manual','queued',now,batchId);}
      return result;});
  }
  async function budgetFor(fp,now) {
    return get(`SELECT COALESCE(SUM(CASE WHEN email_fingerprint=? THEN claims ELSE 0 END),0) recipient,
      COALESCE(SUM(CASE WHEN email_fingerprint=? THEN manual_claims ELSE 0 END),0) recipient_manual,
      COALESCE(SUM(claims),0) total,COALESCE(SUM(manual_claims),0) manual FROM notification_send_limits WHERE hour_bucket>=?`,[fp,fp,Math.floor(now/3600)-24]);
  }
  async function closurePriority(fp,current) {
    return Boolean(await get(`SELECT 1 FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id
      WHERE s.email_fingerprint=? AND i.estado='solucionada' AND COALESCE(i.cierre_origen,'')!='autor' AND COALESCE(i.cierre_canal,'')!='correo'
      AND ((s.state='active' AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='closure' AND j.state IN ('sent','failed','unknown','skipped')))
        OR (?=1 AND s.state='retained' AND s.stopped_reason='closed' AND EXISTS(SELECT 1 FROM notification_reopen_followups f WHERE f.subscription_id=s.id AND f.round=i.ronda_resolucion AND f.state IN ('pending','claimed')))) LIMIT 1`,[fp,current.reopenEmailEnabled?1:0]));
  }
  async function ordinaryPriority(fp,now){
    return Boolean(await get(`SELECT 1 FROM notification_subscriptions s JOIN incidencias i ON i.id=s.incidencia_id
      WHERE s.email_fingerprint=? AND s.state='active' AND i.estado='activa' AND (
        (s.reminder_at<=? AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='reminder' AND (j.state IN ('sent','failed','unknown','skipped') OR (j.state='pending' AND j.due_at>?)))) OR
        (EXISTS(SELECT 1 FROM reportes_solucion r WHERE r.incidencia_id=i.id AND r.id>s.baseline_vote_id AND r.es_autor=0)
          AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='event' AND (j.state IN ('sent','failed','unknown','skipped') OR (j.state='pending' AND j.due_at>?))))
      ) LIMIT 1`,[fp,now,now,now]));
  }
  async function manualCandidates(now,current) {
    if(!current.manualEnabled)return [];
    const overall=await budgetFor('',now),remaining=Math.min(current.manualDailyLimit-overall.manual,180-overall.total);
    if(remaining<=0)return [];
    const rows=await all(`SELECT j.subscription_id,s.incidencia_id,s.email_fingerprint FROM notification_jobs j JOIN notification_subscriptions s ON s.id=j.subscription_id WHERE j.kind='manual' AND j.state='pending' AND j.due_at<=? ORDER BY j.created_at,j.id LIMIT 250`,[now]);
    const projected=await adminRows(rows.map(r=>r.incidencia_id)),seen=new Set(),ids=[];
    for(const row of rows){const fp=row.email_fingerprint;if(seen.has(fp)||classifyManual(projected.get(row.incidencia_id),now,current,{queued:true})!=='eligible')continue;
      const b=await budgetFor(fp,now);if(b.recipient>=2||b.recipient_manual>=1||await closurePriority(fp,current))continue;
      ids.push(row.subscription_id);seen.add(fp);if(ids.length>=remaining)break;
    }
    return ids;
  }
  async function municipalAllowed(row,now,current,{jobId=null,forCTA=false}={}) {
    if(!current.municipalEnabled||row.state!=='active'||row.incident_state!=='activa'||!row.has_email||row.municipal_consented_at==null||row.municipal_consented_at>now)return false;
    if(!forCTA&&(row.municipal_due_at==null||row.municipal_due_at>now))return false;
    if(row.municipal_cta_job_id&&row.municipal_cta_job_id!==jobId)return false;
    if(await get('SELECT incidencia_id FROM notification_municipal_acknowledgments WHERE incidencia_id=?',[row.incidencia_id]))return false;
    const scopedOverride=Number.isSafeInteger(row.municipal_test_override_until)&&row.municipal_test_override_until>now&&row.municipal_test_override_until<=now+DAY;
    if(!scopedOverride&&await get(`SELECT 1 FROM external_report_events WHERE incidencia_id=? UNION ALL
      SELECT 1 FROM external_report_imports WHERE incidencia_id=? AND total>0 LIMIT 1`,[row.incidencia_id,row.incidencia_id]))return false;
    return true;
  }
  async function municipalReady(row,now,current){
    if(!current.municipalEnabled||row.municipal_consented_at==null||row.municipal_due_at==null||row.municipal_due_at>now)return false;
    const job=await get("SELECT id,state,due_at FROM notification_jobs WHERE subscription_id=? AND kind='municipal'",[row.id]);
    if(job&&(job.state!=='pending'||job.due_at>now))return false;
    if(!await municipalAllowed(row,now,current,{jobId:job?.id}))return false;
    // Leave priority to normal reminders and fresh neighbor votes. A completed
    // normal attempt that already included this CTA prevents a separate day-1.
    const jobs=Object.fromEntries((row.jobs||await all('SELECT kind,state FROM notification_jobs WHERE subscription_id=?',[row.id])).map(j=>[j.kind,j.state]));
    if(eventEligible(row)&&!FINAL.has(jobs.event))return false;
    if(row.reminder_at<=now&&!FINAL.has(jobs.reminder))return false;
    if(Object.entries(jobs).some(([kind,state])=>kind!=='municipal'&&state==='claimed'))return false;
    return true;
  }
  async function candidates({ after = '', limit = 50 } = {}) {
    return transaction(async () => {
      const current=await policy();if(!current.enabled)return {items:[]};
      const now=clock(); await cleanup(now);
      const manualIds=await manualCandidates(now,current);const manualSet=new Map(manualIds.map((id,i)=>[id,i]));
      const cursor = idPattern.test(after) ? after : '';
      const size=Math.max(1,Math.min(100,Number.parseInt(limit,10)||50));
      const rows=await all(`${factSQL} WHERE s.id>? AND ((s.state='active' AND (
        (i.estado='solucionada' AND COALESCE(i.cierre_origen,'')!='autor' AND COALESCE(i.cierre_canal,'')!='correo' AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='closure' AND (j.state!='pending' OR j.due_at>?))) OR
        (i.estado='activa' AND ((s.reminder_at<=? AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='reminder' AND (j.state!='pending' OR j.due_at>?))) OR
          (EXISTS(SELECT 1 FROM reportes_solucion r WHERE r.incidencia_id=s.incidencia_id AND r.id>s.baseline_vote_id AND r.es_autor=0) AND NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='event' AND (j.state!='pending' OR j.due_at>?)))))
        ${current.municipalEnabled?`OR (i.estado='activa' AND s.municipal_consented_at IS NOT NULL AND s.municipal_due_at<=? AND
          NOT EXISTS(SELECT 1 FROM notification_jobs j WHERE j.subscription_id=s.id AND j.kind='municipal' AND (j.state!='pending' OR j.due_at>?))
          AND (s.municipal_cta_job_id IS NULL OR EXISTS(SELECT 1 FROM notification_jobs j WHERE j.id=s.municipal_cta_job_id AND j.kind='municipal'))
          AND NOT EXISTS(SELECT 1 FROM notification_municipal_acknowledgments a WHERE a.incidencia_id=i.id)
          AND ((s.municipal_test_override_until>? AND s.municipal_test_override_until<=?) OR (NOT EXISTS(SELECT 1 FROM external_report_events e WHERE e.incidencia_id=i.id) AND NOT EXISTS(SELECT 1 FROM external_report_imports e WHERE e.incidencia_id=i.id AND e.total>0))))`:''}
        ${manualIds.length?`OR s.id IN (${manualIds.map(()=>'?').join(',')})`:''}
      )) ${current.reopenEmailEnabled?`OR (s.state='retained' AND s.stopped_reason='closed' AND i.estado='solucionada'
        AND COALESCE(i.cierre_origen,'')!='autor' AND COALESCE(i.cierre_canal,'')!='correo' AND EXISTS(
          SELECT 1 FROM notification_reopen_followups f WHERE f.subscription_id=s.id AND f.round=i.ronda_resolucion AND f.state='pending' AND f.due_at<=?))`:''}
      ) ORDER BY s.id LIMIT ?`,[cursor,now,now,now,now,...(current.municipalEnabled?[now,now,now,now+DAY]:[]),...manualIds,...(current.reopenEmailEnabled?[now]:[]),size]);
      const items=[];
      for(const row of rows) {
        if(row.state==='retained'){
          const consent=await get("SELECT consented_at FROM notification_reopen_followups WHERE subscription_id=? AND round=? AND state='pending' AND consented_at<=?",[row.id,row.resolution_round,now]);
          if(consent)items.push({...facts({...row,consented_at:consent.consented_at,jobs:[{kind:'closure',state:'pending'}],first_vote:null}),followupRound:row.resolution_round});
          continue;
        }
        row.jobs=await all('SELECT kind,state FROM notification_jobs WHERE subscription_id=?',[row.id]);row.manualEligible=manualSet.has(row.id);row.manualOrder=manualSet.get(row.id);row.municipalEligible=await municipalReady(row,now,current);items.push(facts(row));
      }
      return {items,nextCursor: rows.length===size?rows[rows.length-1].id:null, now};
    });
  }
  async function ensureAction(row,job,now,current) {
    const inserted=await run('INSERT OR IGNORE INTO notification_actions(id,job_id,subscription_id,incidencia_id,created_at,expires_at) VALUES(?,?,?,?,?,?)',[newId(),job.id,row.id,row.incidencia_id,now,now+7*DAY]);
    const action=await get('SELECT id FROM notification_actions WHERE job_id=?',[job.id]);
    // Never retrofit reopening privileges onto an existing pre-upgrade token.
    if(inserted.changes===1&&current.reopenEmailEnabled&&job.kind==='closure'&&row.closure_origin==='votos'&&row.closure_channel===null&&row.closed_at&&Number.isSafeInteger(row.resolution_round)&&row.resolution_round>=1){
      await run('INSERT INTO notification_reopen_capabilities(action_id,subscription_id,incidencia_id,closure_round,closed_at,expires_at) VALUES(?,?,?,?,?,?)',[action.id,row.id,row.incidencia_id,row.resolution_round,row.closed_at,now+7*DAY]);
    }
    const capability=await get('SELECT closure_round,closed_at,consumed_at FROM notification_reopen_capabilities WHERE action_id=?',[action.id]);
    return {...action,canReopen:current.reopenEmailEnabled&&row.closure_origin==='votos'&&row.closure_channel===null&&capability?.consumed_at===null&&capability.closure_round===row.resolution_round&&capability.closed_at===row.closed_at};
  }
  async function payload(row, job, email, claimId, action,current,now) {
    // Identification is read only after an eligible delivery is claimed, never exposed in candidates.
    const incident=await get('SELECT i.nombre,i.direccion_json,t.nombre AS tipo FROM incidencias i JOIN tipos_incidencias t ON i.tipo_id=t.id WHERE i.id=?',[row.incidencia_id]);
    const images=current.includePublicPhoto===false?[]:await all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id=? ORDER BY id LIMIT 2',[row.incidencia_id]);
    const context=incidentContext(incident,images,current);
    const token=makeToken('comprobacion',action.id);
    const municipalNotify=job.kind!=='closure'&&await municipalAllowed(row,now,current,{jobId:job.id,forCTA:true});
    if(municipalNotify)await run('UPDATE notification_subscriptions SET municipal_cta_job_id=COALESCE(municipal_cta_job_id,?) WHERE id=?',[job.id,row.id]);
    const links={incident:`${config.baseURL}/i/${row.incidencia_id}`,cancel:link('cancelar',row.id),yes:`${config.baseURL}/comprobar#choice=si&token=${token}`,no:`${config.baseURL}/comprobar#choice=no&token=${token}`,municipal:municipalNotify?`${config.baseURL}/avisar#token=${makeToken('aviso-organismo',action.id)}`:null};
    return {jobId:job.id,claimId,kind:job.kind,email,...notificationEmail({kind:job.kind,context,links,config:current,municipalNotify,canReopen:action.canReopen,recipientName:current.recipientName,ageDays:Math.max(0,Math.floor((now-row.created_at)/DAY))})};
  }
  async function findAction(id){
      return get(`SELECT a.id,a.incidencia_id,a.subscription_id,a.expires_at,a.used_at,a.choice,a.job_id,i.estado,i.cierre_canal,i.cierre_origen,i.ronda_resolucion,i.fecha_solucion
        FROM notification_actions a JOIN incidencias i ON i.id=a.incidencia_id
        JOIN notification_subscriptions s ON s.id=a.subscription_id AND s.incidencia_id=a.incidencia_id
        WHERE a.id=? AND s.state IN ('active','retained') AND s.email_ciphertext IS NOT NULL
          AND COALESCE(s.stopped_reason,'') NOT IN ('opt-out','admin-stop','not-public')`,[id]);
  }
  async function previewFields(a,current){
    const incident=await get('SELECT i.direccion_json,t.nombre AS tipo FROM incidencias i JOIN tipos_incidencias t ON i.tipo_id=t.id WHERE i.id=?',[a.incidencia_id]);
    if(!incident)return null;
    const images=current.includePublicPhoto===false?[]:await all('SELECT ruta_imagen FROM imagenes_incidencias WHERE incidencia_id=? ORDER BY id LIMIT 2',[a.incidencia_id]);
    const c=incidentContext(incident,images,current);
    return {ok:true,incidenciaId:a.incidencia_id,photo:c.photo?new URL(c.photo).pathname:null,street:c.street,type:c.type};
  }
  async function reopenCapability(id,now) {
    return get(`SELECT c.*,i.estado,i.cierre_origen,i.cierre_canal,i.ronda_resolucion,i.fecha_solucion,s.state subscription_state
      FROM notification_reopen_capabilities c JOIN incidencias i ON i.id=c.incidencia_id
      JOIN notification_subscriptions s ON s.id=c.subscription_id AND s.incidencia_id=c.incidencia_id
      WHERE c.action_id=? AND c.expires_at>? AND i.estado IN ('activa','solucionada')
      AND s.email_ciphertext IS NOT NULL AND s.state IN ('active','retained')
      AND COALESCE(s.stopped_reason,'') NOT IN ('opt-out','admin-stop','not-public')`,[id,now]);
  }
  function canReopen(a,c,current) {
    return Boolean(current.reopenEmailEnabled&&a&&a.used_at===null&&c&&c.consumed_at===null&&
      a.incidencia_id===c.incidencia_id&&a.subscription_id===c.subscription_id&&a.estado==='solucionada'&&
      a.cierre_origen==='votos'&&a.cierre_canal===null&&a.ronda_resolucion===c.closure_round&&a.fecha_solucion===c.closed_at);
  }
  function reopenResponse(c,replayed) {
    return {ok:true,incidenciaId:c.incidencia_id,choice:'no',state:c.estado||'activa',closedByEmail:c.estado==='solucionada'&&c.cierre_canal==='correo',replayed,reopened:true,followup:c.followup===1,newRound:c.new_round,archivedVotes:c.archived_votes};
  }
  async function preview({token}={}){
    const id=findId('comprobacion',token);if(!id)return null;
    return transaction(async()=>{
      const now=clock(),current=await policy(),c=await reopenCapability(id,now),a=await findAction(id);
      if(c?.consumed_at!=null){
        if(c.ronda_resolucion!==c.new_round||c.estado!=='activa')return null;
        const fields=await previewFields(c,current);if(!fields)return null;
        return {...fields,state:c.estado,usedChoice:'no',closedByEmail:c.estado==='solucionada'&&c.cierre_canal==='correo',canReopen:false,reopened:true,followup:c.followup===1,newRound:c.new_round,archivedVotes:c.archived_votes};
      }
      if(!a||a.expires_at<=now||!['activa','solucionada'].includes(a.estado))return null;
      const fields=await previewFields(a,current);if(!fields)return null;
      return {...fields,state:a.estado,usedChoice:a.used_at===null?null:a.choice,closedByEmail:a.estado==='solucionada'&&a.cierre_canal==='correo',canReopen:canReopen(a,c,current)};
    },{write:false});
  }
  async function municipalAction(token){
    const id=findId('aviso-organismo',token);if(!id)return null;
    const a=await findAction(id);
    if(!a||a.expires_at<=clock()||a.estado!=='activa')return null;
    const s=await get('SELECT municipal_consented_at,municipal_cta_job_id FROM notification_subscriptions WHERE id=?',[a.subscription_id]);
    if(s?.municipal_consented_at==null||s.municipal_cta_job_id!==a.job_id)return null;
    return a;
  }
  async function municipalPreview({token}={}){
    return transaction(async()=>{
      const a=await municipalAction(token);if(!a)return null;
      const current=await policy();const fields=await previewFields(a,current);if(!fields)return null;
      const acknowledged=Boolean(await get('SELECT incidencia_id FROM notification_municipal_acknowledgments WHERE incidencia_id=?',[a.incidencia_id]));
      return {...fields,acknowledged,recipientName:current.recipientName||'Ayuntamiento'};
    },{write:false});
  }
  async function acknowledgeMunicipal(incidenciaId,source,now){
    const inserted=await run('INSERT OR IGNORE INTO notification_municipal_acknowledgments(incidencia_id,confirmed_at,source) VALUES(?,?,?)',[incidenciaId,now,source]);
    if(inserted.changes){
      const sub=await get('SELECT id FROM notification_subscriptions WHERE incidencia_id=?',[incidenciaId]);
      if(sub){await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='municipal' AND state='pending'",[sub.id]);await snapshot(sub.id,now);}
    }
    return {ok:true,incidenciaId,acknowledged:true,replayed:!inserted.changes};
  }
  async function municipalConfirm({token}={}){
    return transaction(async()=>{
      const a=await municipalAction(token);if(!a)return null;
      const now=clock(),result=await acknowledgeMunicipal(a.incidencia_id,'mailbox',now);
      if(!result.replayed)await run('UPDATE notification_subscriptions SET email_verified_at=COALESCE(email_verified_at,?) WHERE id=?',[now,a.subscription_id]);
      return result;
    });
  }
  async function municipalOwnerConfirm({incidenciaId,codigoUnico}={}){
    const id=strictId(incidenciaId);
    if(!id||typeof codigoUnico!=='string'||!codigoUnico||codigoUnico.length>256)return null;
    return transaction(async()=>{
      const i=await get("SELECT codigo_unico FROM incidencias WHERE id=? AND estado='activa'",[id]);
      if(!i?.codigo_unico||!secureEqual(i.codigo_unico,codigoUnico))return null;
      return acknowledgeMunicipal(id,'owner_code',clock());
    });
  }
  async function respondReopen(id,followup,now) {
    const current=await policy(),c=await reopenCapability(id,now);
    if(c?.consumed_at!=null)return c.ronda_resolucion===c.new_round&&c.estado==='activa'&&c.followup===Number(followup)?reopenResponse(c,true):null;
    const a=await findAction(id);
    if(!canReopen(a,c,current)||a.expires_at<=now)return null;
    // Mark consumed before the round transition revokes all old actions. All
    // writes including archive, observation, receipt and followup roll back together.
    if((await run('UPDATE notification_actions SET used_at=?,choice=? WHERE id=? AND used_at IS NULL',[now,'no',id])).changes!==1)return null;
    if((await run('UPDATE notification_reopen_capabilities SET consumed_at=?,followup=? WHERE action_id=? AND consumed_at IS NULL',[now,Number(followup),id])).changes!==1)throw error('REOPEN_CONFLICT',409);
    const result=await archiveAndReopen({get,run,incidenceId:a.incidencia_id,expectedRound:c.closure_round,expectedClosedAt:c.closed_at,requireCommunity:true});
    if(!result?.ok)throw error('REOPEN_CONFLICT',409);
    await run('UPDATE notification_subscriptions SET email_verified_at=COALESCE(email_verified_at,?) WHERE id=?',[now,a.subscription_id]);
    await run('INSERT INTO notification_observations(incidencia_id,observed_at,action_id) VALUES(?,?,?)',[a.incidencia_id,now,id]);
    await stopDelivery(a.subscription_id,now,'closed');
    await run('UPDATE notification_reopen_capabilities SET new_round=?,archived_votes=? WHERE action_id=?',[result.newRound,result.archivedVotes,id]);
    await run(`INSERT INTO activity_log(event_type,event_group,actor_type,incidencia_id,metadata_json,created_at) VALUES('incidencia_reabierta_por_correo','resolucion','citizen',?,?,datetime('now','localtime'))`,[a.incidencia_id,JSON.stringify({archivedVotes:result.archivedVotes,newRound:result.newRound})]);
    if(followup)await run('INSERT INTO notification_reopen_followups(id,subscription_id,incidencia_id,round,consented_at,created_at,due_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',[newId(),a.subscription_id,a.incidencia_id,result.newRound,now,now,now,now]);
    return reopenResponse({...c,estado:'activa',new_round:result.newRound,archived_votes:result.archivedVotes,followup:Number(followup)},false);
  }
  async function respond({token,choice,intent,followup}={}) {
    const id=findId('comprobacion',token);
    if(!id||!['si','no'].includes(choice)|| (intent!==undefined&&(intent!=='reopen'||choice!=='no'||typeof followup!=='boolean')) || (intent===undefined&&followup!==undefined))return null;
    return transaction(async()=>{
      const now=clock();
      if(intent==='reopen')return respondReopen(id,followup,now);
      // A signed action grants only a limited one-time decision, not author
      // identity or access to the private incident management code.
      const a=await findAction(id);
      if(!a||a.expires_at<=now||!['activa','solucionada'].includes(a.estado))return null;
      const response=(estado,closedByEmail,replayed)=>({ok:true,incidenciaId:a.incidencia_id,choice,state:estado,closedByEmail,replayed});
      // Exact replay is read-only and cannot verify an old consumed token or
      // repeat side effects. An opposite response is a rejected conflict.
      if(a.used_at!==null)return a.choice===choice?response(a.estado,a.cierre_canal==='correo'&&a.estado==='solucionada',true):null;
      if((await run('UPDATE notification_actions SET used_at=?,choice=? WHERE id=? AND used_at IS NULL',[now,choice,id])).changes!==1)return null;
      // Confirms access to the receiving mailbox, not the reporter's identity.
      await run('UPDATE notification_subscriptions SET email_verified_at=COALESCE(email_verified_at,?) WHERE id=?',[now,a.subscription_id]);
      if(choice==='no'){
        await run('INSERT INTO notification_observations(incidencia_id,observed_at,action_id) VALUES(?,?,?)',[a.incidencia_id,now,id]);
        return response(a.estado,a.cierre_canal==='correo'&&a.estado==='solucionada',false);
      }
      if(a.estado==='solucionada'){
        // A prior neighbor/admin closure may not yet have sent its mail. The
        // recipient has now confirmed the state; avoid a redundant send.
        await stopDelivery(a.subscription_id,now,a.cierre_canal==='correo'?'email-closed':a.cierre_origen==='autor'?'owner-closed':'closed');
        return response(a.estado,a.cierre_canal==='correo',false);
      }
      // Lock covers token consumption, incident transition, activity, and
      // stopping/removing queued or in-flight delivery. Roll back together.
      const closed=await run(`UPDATE incidencias SET estado='solucionada',fecha_solucion=datetime('now','localtime'),cierre_origen=NULL,cierre_canal='correo' WHERE id=? AND estado='activa'`,[a.incidencia_id]);
      if(closed.changes!==1)throw error('CLOSURE_CONFLICT',409);
      await run(`INSERT INTO activity_log(event_type,event_group,actor_type,incidencia_id,created_at)
        VALUES('incidencia_resuelta_por_correo','resolucion','citizen',?,datetime('now','localtime'))`,[a.incidencia_id]);
      await stopDelivery(a.subscription_id,now,'email-closed');
      return response('solucionada',true,false);
    });
  }
  async function claimFollowup(row,round,now,current) {
    if(!current.reopenEmailEnabled||!row||row.state!=='retained'||!closureEligible(row)||row.resolution_round!==round||!row.has_email)return null;
    const job=await get("SELECT f.*,s.email_ciphertext,s.email_fingerprint FROM notification_reopen_followups f JOIN notification_subscriptions s ON s.id=f.subscription_id WHERE f.subscription_id=? AND f.round=? AND f.state='pending' AND f.due_at<=? AND f.consented_at<=? AND s.stopped_reason='closed' AND s.state='retained'",[row.id,round,now,now]);
    if(!job?.email_ciphertext)return null;
    const budget=await budgetFor(job.email_fingerprint,now);if(budget.recipient>=3||budget.total>=200)return null;
    const email=unseal(job.email_ciphertext,row.id),claimId=newId(),hour=Math.floor(now/3600);
    if((await run("UPDATE notification_reopen_followups SET state='claimed',claim_id=?,claimed_at=?,lease_until=?,attempts=attempts+1,updated_at=? WHERE id=? AND state='pending'",[claimId,now,now+LEASE_SECONDS,now,job.id])).changes!==1)return null;
    await run(`INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims,manual_claims) VALUES(?,?,1,0) ON CONFLICT(email_fingerprint,hour_bucket) DO UPDATE SET claims=claims+excluded.claims`,[job.email_fingerprint,hour]);
    const closureJob={...job,kind:'closure'},action=await ensureAction(row,closureJob,now,current);
    return payload(row,closureJob,email,claimId,action,current,now);
  }
  async function claim({ subscriptionId,kind,eventId,round }={}) {
    if (!['event','reminder','closure','manual','municipal'].includes(kind) || !idPattern.test(String(subscriptionId||''))) return null;
    return transaction(async () => {
      const current=await policy();if(!current.enabled)return null;
      const now=clock(); await cleanup(now);
      const id=subscriptionId;
      const row=await getFacts(id);
      if(round!==undefined)return kind==='closure'&&Number.isSafeInteger(round)&&round>=2?claimFollowup(row,round,now,current):null;
      if(!row||row.state!=='active'||!['activa','solucionada'].includes(row.incident_state))return null;
      if(await get("SELECT id FROM notification_jobs WHERE subscription_id=? AND state='claimed' AND kind<>?",[id,kind]))return null;
      if(kind==='municipal'){
        if(!await municipalReady(row,now,current))return null;
      } else if(kind==='manual'){
        if((await manualCandidates(now,current))[0]!==id)return null;
      } else if(kind==='event'){
        if(!eventEligible(row))return null;
        if(Number(eventId)!==row.first_vote)return null;
      } else if(kind==='closure'){
        if(!closureEligible(row))return null;
        const first=await get("SELECT state FROM notification_jobs WHERE subscription_id=? AND kind='event'",[id]);
        if(first?.state==='claimed')return null; // Finish the earlier claim, then report actual closure at most once.
        if(!first)await newJob(id,'event',now,'skipped');
        else if(first.state==='pending'){await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='event' AND state='pending'",[id]);await snapshot(id,now);}
      } else {
        if(row.incident_state!=='activa'||row.reminder_at>now)return null;
        const eventJob=await get(`SELECT state,claimed_at,sent_at FROM notification_jobs WHERE subscription_id=? AND kind='event'`,[id]);
        if(eventEligible(row)&&(!eventJob||!FINAL.has(eventJob.state)))return null;
        if(eventJob && ['sent','unknown'].includes(eventJob.state) && Math.max(eventJob.sent_at||0,eventJob.claimed_at||0)>now-DAY){await newJob(id,'reminder',now,'skipped');return null;}
      }
      if(kind!=='manual')await newJob(id,kind,now);
      const job=await get('SELECT * FROM notification_jobs WHERE subscription_id=? AND kind=?',[id,kind]);
      if(!job||job.state!=='pending'||job.due_at>now)return null;
      const contact=await get('SELECT email_ciphertext,email_fingerprint FROM notification_subscriptions WHERE id=?',[id]);
      if(!contact?.email_ciphertext)return null;
      const hour=Math.floor(now/3600);
      const budget=await budgetFor(contact.email_fingerprint,now);
      // The unverified recipient can be mistyped; bound actual attempts even after prior subscriptions are erased.
      if(budget.recipient>=3||budget.total>=200)return null;
      if(kind==='municipal'&&(budget.recipient>=2||budget.total>=180||await closurePriority(contact.email_fingerprint,current)||await ordinaryPriority(contact.email_fingerprint,now)))return null;
      if(kind==='manual'&&(budget.recipient>=2||budget.recipient_manual>=1||budget.total>=180||budget.manual>=current.manualDailyLimit||await closurePriority(contact.email_fingerprint,current)))return null;
      const email=unseal(contact.email_ciphertext,id);
      const claimId=newId();
      const changed=await run(`UPDATE notification_jobs SET state='claimed',claim_id=?,claimed_at=?,lease_until=?,attempts=attempts+1 WHERE id=? AND state='pending'`,[claimId,now,now+LEASE_SECONDS,job.id]);
      if(changed.changes!==1)return null;
      await run(`INSERT INTO notification_send_limits(email_fingerprint,hour_bucket,claims,manual_claims) VALUES(?,?,1,?) ON CONFLICT(email_fingerprint,hour_bucket) DO UPDATE SET claims=claims+1,manual_claims=manual_claims+excluded.manual_claims`,[contact.email_fingerprint,hour,kind==='manual'?1:0]);
      await snapshot(id,now);
      const action=await ensureAction(row,job,now,current);
      return await payload(row,job,email,claimId,action,current,now);
    });
  }
  async function ack({jobId,claimId,outcome}={}) {
    if(!idPattern.test(String(jobId||''))||!idPattern.test(String(claimId||''))||!['accepted','not_accepted','unknown'].includes(outcome))return false;
    return transaction(async () => {
      const now=clock(); await cleanup(now);
      const job=await get('SELECT * FROM notification_jobs WHERE id=?',[jobId]);
      if(!job){
        const f=await get('SELECT * FROM notification_reopen_followups WHERE id=?',[jobId]);
        if(!f)return true;
        if(!secureEqual(f.claim_id,claimId))return false;
        if(f.state!=='claimed')return true;
        const state=outcome==='accepted'?'sent':outcome==='unknown'?'unknown':f.attempts<2?'pending':'failed';
        await run("UPDATE notification_reopen_followups SET state=?,due_at=?,lease_until=NULL,sent_at=?,updated_at=? WHERE id=? AND state='claimed'",[state,now+300,state==='sent'?now:null,now,jobId]);
        return true;
      } // Expired/retired jobs never revive; repeat ack harmless.
      if(!secureEqual(job.claim_id,claimId))return false;
      if(job.state!=='claimed')return true; // Late or repeated ack cannot requeue or duplicate.
      const state=outcome==='accepted'?'sent':outcome==='unknown'?'unknown':job.kind!=='manual'&&job.attempts<2?'pending':'failed';
      await run(`UPDATE notification_jobs SET state=?,due_at=?,lease_until=NULL,sent_at=? WHERE id=? AND state='claimed'`,[state,now+300,state==='sent'?now:null,jobId]);
      if(['event','closure'].includes(job.kind) && ['sent','unknown'].includes(state)){
        const sub=await get('SELECT reminder_at FROM notification_subscriptions WHERE id=?',[job.subscription_id]);
        if(sub&&sub.reminder_at<=now){await newJob(job.subscription_id,'reminder',now,'skipped');await run("UPDATE notification_jobs SET state='skipped' WHERE subscription_id=? AND kind='reminder' AND state='pending'",[job.subscription_id]);}
      }
      await snapshot(job.subscription_id,now);
      await cleanup(now);
      return true;
    });
  }
  return {subscribe,cancel,respond,preview,municipalPreview,municipalConfirm,municipalOwnerConfirm,candidates,claim,ack,enableManualConsent,adminSummary,adminListSummaries,adminRevealEmail,adminStop,adminErase,previewManualBatch,scheduleManualBatch,cleanup:()=>transaction(()=>cleanup(clock())),close:async()=>{await ready;await tail;await new Promise((resolve,reject)=>connection.close(e=>e?reject(e):resolve()));}};
}

module.exports={ createNotificationService, normalizeEmail, DAY };
