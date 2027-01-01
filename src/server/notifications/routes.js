const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../config/database');
const { getCachedAppSettings } = require('../admin/settings');
const { readNotificationConfig, readNotificationPolicyFromDb, secureEqual, parseManualConsentMarker, MUNICIPAL_POLICY_VERSION, NOTIFICATION_SETTING_KEYS } = require('./config');
const { createNotificationService } = require('./service');
let singleton;
let listener;
let maintenanceTimer;
// In production server.js attempts binding before starting the public HTTP listener.
// Direct createApp()/createInternalApp() fixtures can exercise the contract without a socket here.
let runtimeState = 'not-started';
function withRuntimeReadiness(config) {
  if (runtimeState === 'failed' || runtimeState === 'unavailable') return { ...config, enabled:false, manualEnabled:false,municipalEnabled:false };
  return config;
}
function getNotificationRuntimeConfig(settings = getCachedAppSettings()) {
  return withRuntimeReadiness(readNotificationConfig(process.env, settings));
}
// Deliberately only nonsecret booleans/labels; safe to pass to the administrator renderer.
function notificationRuntimeStatus(settings = getCachedAppSettings()) {
  const config = getNotificationRuntimeConfig(settings);
  const infraReady=config.infraReady && runtimeState !== 'failed' && runtimeState !== 'unavailable';
  const listenerReady=runtimeState==='listening';
  const effectiveEnabled=config.enabled&&listenerReady;
  const message=!infraReady?'Falta la configuración técnica o el canal privado no está disponible.'
    :!listenerReady?'La configuración técnica está preparada; el canal privado aún no está comprobado.'
    :!config.privacyReady?'Canal privado preparado. Completa la información de privacidad.'
    :effectiveEnabled?'Avisos habilitados. El transporte de correo debe estar operativo.'
    :'Canal privado preparado. Avisos pausados.';
  return {infraReady,listenerReady,privacyReady:config.privacyReady,effectiveEnabled,state:runtimeState,message};
}
function getNotificationService() {
  if (!singleton) {
    // Snapshot technical credentials for the lifetime of the service. Changes to infra require restart.
    const envKeys=[...NOTIFICATION_SETTING_KEYS,'NOTIFICATIONS_SECRET','NOTIFICATIONS_WORKER_TOKEN','NOTIFICATIONS_PUBLIC_BASE_URL','NOTIFICATIONS_INTERNAL_PORT','PORT','UPLOADS_DIR','APP_NAME','VITE_APP_NAME','APP_PRIMARY_COLOR','VITE_WHATSAPP_SHARE_ENABLED','VITE_WHATSAPP_SHARE_PHONE','VITE_WHATSAPP_SHARE_RECIPIENT_NAME'];
    const env=Object.fromEntries(envKeys.filter(key=>Object.prototype.hasOwnProperty.call(process.env,key)).map(key=>[key,process.env[key]]));
    const config = readNotificationConfig(env, getCachedAppSettings());
    singleton = createNotificationService({ dbPath: db.dbPath, config,
      readPolicy: async all => withRuntimeReadiness(await readNotificationPolicyFromDb(all,env)) });
  }
  return singleton;
}
async function queueReportNotification({ incidenceId, email, ownerCode, requester, consentVersion, municipalConsentVersion }) {
  if (!getNotificationRuntimeConfig().enabled) return 'skipped';
  if (typeof email !== 'string' || !email.trim()) return 'skipped';
  try { return await getNotificationService().subscribe({incidenceId,email,ownerCode,requester,consentVersion:parseManualConsentMarker(consentVersion)?consentVersion:undefined,municipalConsentVersion:municipalConsentVersion===MUNICIPAL_POLICY_VERSION?municipalConsentVersion:undefined}); }
  catch (_) { return 'failed'; } // Never log address, token, body or SQL error values.
}
function publicRoutes() {
  const router=express.Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next();});
  const mutationLimiter=rateLimit({windowMs:60000,max:12,standardHeaders:true,legacyHeaders:false});
  const previewLimiter=rateLimit({windowMs:60000,max:30,standardHeaders:true,legacyHeaders:false});
  router.use((req,res,next)=>req.method!=='POST'?next():(req.path.endsWith('/preview')?previewLimiter:mutationLimiter)(req,res,next));
  router.post('/comprobar',async(req,res)=>{
    if(getNotificationRuntimeConfig().key.length!==32)return res.status(404).json({ok:false});
    try {const result=await getNotificationService().respond({token:req.body?.token,choice:req.body?.choice,intent:req.body?.intent,followup:req.body?.followup});return res.status(result?200:410).json(result||{ok:false});}
    catch(_){return res.status(503).json({ok:false});}
  });
  const scoped=fn=>async(req,res)=>{
    if(getNotificationRuntimeConfig().key.length!==32)return res.status(404).json({ok:false});
    try{const result=await fn(req.body||{});return res.status(result?200:410).json(result||{ok:false});}
    catch(_){return res.status(503).json({ok:false});}
  };
  router.post('/comprobar/preview',scoped(body=>getNotificationService().preview({token:body.token})));
  router.post('/ayuntamiento/preview',scoped(body=>getNotificationService().municipalPreview({token:body.token})));
  router.post('/ayuntamiento/confirmar',scoped(body=>getNotificationService().municipalConfirm({token:body.token})));
  router.post('/ayuntamiento/autor',async(req,res)=>{
    try{const result=await getNotificationService().municipalOwnerConfirm({incidenciaId:req.body?.incidenciaId,codigoUnico:req.body?.codigoUnico});return res.status(result?200:404).json(result||{ok:false});}
    catch(_){return res.status(503).json({ok:false});}
  });
  router.post('/cancelar',async(req,res)=>{
    // Withdrawal remains available while paused, provided the original key is retained.
    if(getNotificationRuntimeConfig().key.length!==32)return res.status(404).json({ok:false});
    try {const ok=await getNotificationService().cancel(req.body?.token,req.body?.choice);return res.status(ok?200:410).json({ok});}
    catch(_){return res.status(503).json({ok:false});}
  });
  router.post('/consentir-adicional',async(req,res)=>{
    // No implicit consent from an old UI or from just having an author email on file.
    const {incidenciaId,codigoUnico,consent,policyVersion}=req.body||{};
    if(!['number','string'].includes(typeof incidenciaId)||!/^\d+$/.test(String(incidenciaId))||!Number.isSafeInteger(Number(incidenciaId))||Number(incidenciaId)<1||typeof codigoUnico!=='string'||!codigoUnico||codigoUnico.length>256||consent!==true||!parseManualConsentMarker(policyVersion))return res.status(400).json({ok:false});
    if(!getNotificationRuntimeConfig().manualEnabled)return res.status(404).json({ok:false});
    try {
      const granted=await getNotificationService().enableManualConsent({incidenceId:Number(incidenciaId),ownerCode:codigoUnico,consent:true,policyVersion});
      const ok=granted===true||granted?.ok===true;
      return res.status(ok?200:404).json({ok});
    } catch(_){return res.status(503).json({ok:false});}
  });
  return router;
}
function createInternalApp({ config=readNotificationConfig(process.env,getCachedAppSettings()), notifications=getNotificationService() }={}) {
  const app=express(); app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  app.use((req,res,next)=>{
    // The listener's infrastructure/authentication is independent of the product pause.
    // In-flight ACK must be accepted while paused; candidates/claim are gated inside the service transaction.
    if(!config.infraReady || !secureEqual(req.get('Authorization'),`Bearer ${config.workerToken}`))return res.status(404).json({ok:false});
    next();
  });
  app.use(express.json({limit:'8kb'}));
  const handle=fn=>async(req,res)=>{try{return res.json(await fn(req));}catch(_){return res.status(503).json({ok:false});}};
  app.get('/internal/notifications/candidates',handle(req=>notifications.candidates({after:req.query.after,limit:req.query.limit})));
  app.post('/internal/notifications/claim',handle(async req=>({job:await notifications.claim(req.body||{})})));
  app.post('/internal/notifications/ack',handle(async req=>({ok:await notifications.ack(req.body||{})})));
  app.use((_err,_req,res,_next)=>res.status(400).json({ok:false}));
  return app;
}
async function startNotifications({ logger=console, host='0.0.0.0' }={}) {
  if (listener) return listener;
  const initialConfig=readNotificationConfig(process.env,getCachedAppSettings());
  // In an installation that has never used the feature and has no valid infrastructure,
  // no second connection or timer. Obligations/expiry still maintained if data exists.
  if (!initialConfig.infraReady) {
    runtimeState='unavailable';
    const hasData=await new Promise(resolve=>db.get('SELECT 1 FROM notification_subscriptions UNION ALL SELECT 1 FROM notification_actions UNION ALL SELECT 1 FROM notification_send_limits LIMIT 1',(_error,row)=>resolve(Boolean(row))));
    if(!hasData)return null;
  }
  const maintenance=()=>getNotificationService().cleanup().then(()=>true).catch(()=>false);
  if(!await maintenance()&&initialConfig.infraReady){runtimeState='failed';logger.error('Servicio de notificaciones desactivado: migraciones pendientes o base no disponible.');}
  if(!maintenanceTimer){maintenanceTimer=setInterval(maintenance,3600000);maintenanceTimer.unref();}
  if(!initialConfig.infraReady||runtimeState==='failed')return null;
  try {
    listener=await new Promise((resolve,reject)=>{
      const server=createInternalApp({config:initialConfig}).listen(initialConfig.port,host,()=>{server.removeListener('error',reject);resolve(server);});server.once('error',reject);
    });
    runtimeState='listening';
    listener.on('error',()=>{runtimeState='failed';logger.error('Servicio de notificaciones desactivado: error del puerto interno.');});
    return listener;
  }catch(_){runtimeState='failed';logger.error('Servicio de notificaciones desactivado: no se pudo abrir el puerto interno.');return null;}
}
async function closeNotificationService(){
  if(maintenanceTimer){clearInterval(maintenanceTimer);maintenanceTimer=undefined;}
  if(listener){const current=listener;listener=undefined;await new Promise(resolve=>current.close(()=>resolve()));}
  if(singleton){await singleton.close();singleton=undefined;}
  runtimeState='not-started';
}
module.exports={queueReportNotification,publicRoutes,createInternalApp,startNotifications,closeNotificationService,getNotificationService,getNotificationRuntimeConfig,notificationRuntimeStatus};
