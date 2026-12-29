const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../config/database');
const { readNotificationConfig, secureEqual, disableNotificationsRuntime } = require('./config');
const { createNotificationService } = require('./service');
let singleton;
function service() {
  if (!singleton) singleton = createNotificationService({ dbPath: db.dbPath, config: readNotificationConfig() });
  return singleton;
}
async function queueReportNotification({ incidenceId, email, ownerCode, requester }) {
  if (!readNotificationConfig().enabled) return 'skipped';
  if (typeof email !== 'string' || !email.trim()) return 'skipped';
  try { return await service().subscribe({incidenceId,email,ownerCode,requester}); }
  catch (_) { return 'failed'; } // Never log address, token, body or SQL error values.
}
function publicRoutes() {
  const router=express.Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');res.set('Referrer-Policy','no-referrer');next();});
  router.use(rateLimit({windowMs:60000,max:12,standardHeaders:true,legacyHeaders:false}));
  router.post('/comprobar',async(req,res)=>{
    if(readNotificationConfig().key.length!==32)return res.status(404).json({ok:false});
    try {const result=await service().respond({token:req.body?.token,choice:req.body?.choice});return res.status(result?200:410).json(result||{ok:false});}
    catch(_){return res.status(503).json({ok:false});}
  });
  router.post('/cancelar',async(req,res)=>{
    // Withdrawal remains available while disabled, provided the original key is retained.
    if(readNotificationConfig().key.length!==32)return res.status(404).json({ok:false});
    try {const ok=await service().cancel(req.body?.token,req.body?.choice);return res.status(ok?200:410).json({ok});}
    catch(_){return res.status(503).json({ok:false});}
  });
  return router;
}
function createInternalApp({ config=readNotificationConfig(), notifications=service() }={}) {
  const app=express(); app.disable('x-powered-by');
  app.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  app.use((req,res,next)=>{
    if(!config.enabled || !secureEqual(req.get('Authorization'),`Bearer ${config.workerToken}`))return res.status(404).json({ok:false});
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
async function startNotifications({ logger=console }={}) {
  // In an installation that has never used the feature, no second connection or timer.
  const initialConfig=readNotificationConfig();
  if(!initialConfig.enabled){
    const hasData=await new Promise(resolve=>db.get('SELECT 1 FROM notification_subscriptions UNION ALL SELECT 1 FROM notification_actions UNION ALL SELECT 1 FROM notification_send_limits LIMIT 1',(_error,row)=>resolve(Boolean(row))));
    if(!hasData)return null;
  }
  // Startup/periodic erasure remains active even when the optional feature is off.
  const maintenance=()=>service().cleanup().then(()=>true).catch(()=>false);
  if(!await maintenance()&&initialConfig.enabled){disableNotificationsRuntime();logger.error('Servicio de notificaciones desactivado: migraciones pendientes o base no disponible.');}

  const timer=setInterval(maintenance,3600000);timer.unref();
  const config=readNotificationConfig();
  if(!config.enabled)return null;
  try {
    return await new Promise((resolve,reject)=>{
      const server=createInternalApp({config}).listen(config.port,'0.0.0.0',()=>resolve(server));server.once('error',reject);
    });
  }catch(_){disableNotificationsRuntime();logger.error('Servicio de notificaciones desactivado: no se pudo abrir el puerto interno.');return null;}
}
async function closeNotificationService(){if(singleton){await singleton.close();singleton=undefined;}}
module.exports={queueReportNotification,publicRoutes,createInternalApp,startNotifications,closeNotificationService};
