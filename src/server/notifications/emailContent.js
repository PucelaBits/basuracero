const fs = require('fs');
const path = require('path');

// Only already public, structured identification fields. No description, number,
// coordinates, private contact or arbitrary uploaded URL in the email.
function clean(value, max) {
  return typeof value === 'string'
    ? Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g,' ').trim()).slice(0,max).join('')
    : '';
}
function truncate(value,max) {
  const chars=Array.from(value);
  return chars.length<=max ? value : chars.slice(0,Math.max(1,max-1)).join('').trimEnd()+'…';
}
const escapeHtml=value=>String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');

function publicImageURL(filename,config) {
  if(config.includePublicPhoto===false||typeof filename!=='string'||filename.includes('..')||!/^([A-Za-z0-9][A-Za-z0-9._-]{0,179})\.(?:jpe?g|png|webp)$/i.test(filename))return null;
  // Match the exact public upload layout. No redirects, traversal, symlinks, query or custom URL.
  // A bounded magic-byte read is enough to omit absent, corrupt-header and wrong-type files.
  let fd;
  try {
    fd=fs.openSync(path.join(config.uploadsDir,filename),fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
    if(!fs.fstatSync(fd).isFile())return null;
    const bytes=Buffer.alloc(12);const length=fs.readSync(fd,bytes,0,bytes.length,0);
    const ext=path.extname(filename).toLowerCase();
    const jpeg=(ext==='.jpg'||ext==='.jpeg')&&length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
    const png=ext==='.png'&&length>=8&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    const webp=ext==='.webp'&&length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
    if(!jpeg&&!png&&!webp)return null;
    const url=new URL('/uploads/'+encodeURIComponent(filename),config.baseURL);
    return url.origin===config.baseURL&&!url.search&&!url.hash?url.href:null;
  }catch(_){return null;}finally{if(fd!==undefined)try{fs.closeSync(fd);}catch(_){/* no payload logs */}}
}

function incidentContext(row,images,config) {
  let geo={};
  try{const parsed=JSON.parse(row?.direccion_json||'{}');if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))geo=parsed;}catch(_){/* No raw address fallback. */}
  const street=[geo.road,geo.pedestrian,geo.square,geo.residential,geo.footway,geo.neighbourhood,geo.suburb].map(v=>clean(v,100)).find(Boolean)||'';
  const municipality=[geo.city,geo.town,geo.village,geo.hamlet].map(v=>clean(v,80)).find(Boolean)||'';
  return {
    name:clean(row?.nombre,20),
    type:clean(row?.tipo,100)||'Incidencia',
    street,
    location:[street,municipality].filter(Boolean).join(', ')||'Ubicación disponible en el aviso',
    photo:images.map(x=>publicImageURL(x.ruta_imagen,config)).find(Boolean)||null
  };
}

function municipalLinks(value,incident,config) {
  try {
    const u=new URL(value); if(u.origin!==config.baseURL||u.pathname!=='/avisar'||u.search||u.username||u.password||!/^#token=[a-f0-9]{32}\.[a-f0-9]{64}$/.test(u.hash))return null;
    // Opening the public incident dialog is not a privileged action and needs no signed token.
    // Only the explicit "Ya he avisado" acknowledgment uses the scoped email token.
    const detail=new URL(incident);
    if(detail.origin!==config.baseURL||!/^\/i\/[1-9][0-9]*$/.test(detail.pathname)||detail.search||detail.hash||detail.username||detail.password)return null;
    detail.searchParams.set('avisarAyuntamiento','1');
    return {now:detail.href,done:`${u.href}&choice=done`};
  }catch(_){return null;}
}
// Use the configured recipient in Spanish copy, including the usual contraction for
// common public bodies, without assuming any installation or operator.
function recipientCopy(value) {
  const name=clean(value,80)||'organismo responsable';
  if(/^el\s+/i.test(name))return {to:`al ${name.replace(/^el\s+/i,'')}`,subject:name};
  if(/^(la|los|las)\s+/i.test(name))return {to:`a ${name}`,subject:name};
  if(/^(ayuntamiento|organismo|servicio municipal|consistorio)\b/i.test(name))return {to:`al ${name}`,subject:`el ${name}`};
  return {to:`a ${name}`,subject:name};
}
function notificationEmail({kind,context,links,config,ageDays,municipalNotify=false,canReopen=false,recipientName}) {
  const municipal=kind==='municipal';
  const city=kind!=='closure'&&municipalNotify===true?municipalLinks(links.municipal,links.incident,config):null;
  if(municipal&&!city)throw new Error('Municipal notification missing safe action');
  const recipient=recipientCopy(recipientName);
  const appLabel=clean(config.appName,80)||'Basura Cero';
  const cityTitle=`¿Has avisado ${recipient.to}?`;
  const cityLead=`Ya has publicado esta incidencia en ${appLabel}. Para que ${recipient.subject} pueda actuar, tienes que avisarle también.`;
  const cityAction=`Avisar ${recipient.to}`;

  const name=context.name?`${context.name}, `:'';
  const prefix=municipal?`¿has avisado ${truncate(recipient.to,Math.max(14,68-Array.from(name+'¿has avisado ?').length))}`:kind==='event'?'¿ya se ha resuelto tu aviso':['reminder','manual'].includes(kind)?'¿sigue pendiente tu aviso':'tu aviso';
  const end=kind==='closure'?' figura resuelto':'?';
  const lead=name+(!name?prefix.replace(/^¿?\p{L}/u,x=>x.toUpperCase()):prefix);
  const locationRoom=68-Array.from(lead+end+' en ').length;
  const suffix=context.street&&locationRoom>=5?` en ${truncate(context.street,locationRoom)}`:'';
  const subject=lead+suffix+end;
  const titles={event:'¿Se ha solucionado tu incidencia?',reminder:'¿Sigue ahí tu aviso?',manual:'¿Sigue ahí tu aviso?',closure:'Tu aviso se ha marcado como resuelto',municipal:cityTitle};
  const intro=municipal?cityLead:kind==='manual'?`Han pasado ${Number.isSafeInteger(ageDays)&&ageDays>=0?ageDays:0} días desde que publicaste el aviso. Si has pasado por allí, ¿puedes comprobarlo?`:kind==='reminder'?'Han pasado 7 días desde que publicaste el aviso. Si has pasado por allí, ¿puedes comprobarlo?':kind==='closure'?(canReopen?'Se ha marcado el aviso como resuelto por votación. Si lo has comprobado y sigue pendiente, puedes reabrirlo.':'Si has pasado por allí, ¿puedes confirmar cómo está?'):'Alguien ha indicado que tu incidencia se ha solucionado. Si has pasado por allí, ¿puedes comprobarlo?';
  const footer='¿No has creado este aviso o no quieres recibir más correos?';
  const cityActions=city?`${cityAction}: ${city.now}\nYa he avisado: ${city.done}\n`:'';
  const noLabel=kind==='closure'&&canReopen?'No, reabrir incidencia':'No, sigue ahí';
  const responseText=municipal?cityActions:`Sí, ya se solucionó: ${links.yes}\n${noLabel}: ${links.no}\n${city?`\n${cityTitle}\n${cityLead}\n${cityActions}`:''}`;
  const text=`${kind==='closure'?titles.closure+'\n\n':''}${intro}\n\n${context.type}\n${context.location}\n${context.photo?`Foto pública: ${context.photo}\n`:''}\n${responseText}\nVer aviso: ${links.incident}\n\n${footer} Cancela las notificaciones aquí: ${links.cancel}`;
  const color=config.primaryColor||'#4b3481';const brand=escapeHtml(config.appName||'Basura Cero');
  const button=(url,label,secondary=false)=>`<tr><td style="padding:0 0 12px 0"><a class="${secondary?'secondary':'primary'}" href="${escapeHtml(url)}" style="background:${secondary?'#ffffff':color};color:${secondary?color:'#ffffff'};border:1px solid ${color};display:block;text-decoration:none;text-align:center;padding:14px 12px;border-radius:4px;font-weight:bold;white-space:normal;overflow-wrap:anywhere;word-wrap:break-word">${escapeHtml(label)}</a></td></tr>`;
  const actions=municipal?`${button(city.now,cityAction)}${button(city.done,'Ya he avisado',true)}`:`${button(links.yes,'Sí, ya se solucionó')}${button(links.no,noLabel,true)}`;
  const cityBlock=city&&!municipal?`<div style="border-top:1px solid #c8c8c8;margin:10px 0 16px;padding-top:14px"><p style="font-weight:bold;margin:0 0 6px">${escapeHtml(cityTitle)}</p><p style="margin:0 0 10px">${escapeHtml(cityLead)}</p><p style="margin:0"><a class="text-link" href="${escapeHtml(city.now)}" style="font-weight:bold;color:${color}">${escapeHtml(cityAction)}</a> · <a class="text-link" href="${escapeHtml(city.done)}" style="color:${color}">Ya he avisado</a></p></div>`:'';
  const photo=context.photo?`<a href="${escapeHtml(links.incident)}" style="display:block"><img src="${escapeHtml(context.photo)}" alt="Foto pública del aviso" width="512" style="display:block;width:100%;max-width:512px;height:auto;border-radius:0 0 5px 5px;border:0" referrerpolicy="no-referrer"></a>`:'';
  const html=`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><style>@media(prefers-color-scheme:dark){body,.mail-body{background:#171717!important;color:#f1f1f1!important}.secondary{background:#221c2e!important;color:#e3ddfb!important;border-color:#aaa0d2!important}.text-link{color:#d8ccff!important}.mail-footer{border-color:#555!important}.incident-card{background:#29252f!important;border-color:#51485e!important}.location{color:#dbd5e0!important}}</style></head>
    <body style="margin:0;font:16px/1.5 Arial,sans-serif;background:#ffffff;color:#202020;overflow-wrap:anywhere;word-wrap:break-word"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;table-layout:fixed"><tr><td style="background:${color};color:#fff;padding:18px 24px;font-weight:bold;font-size:20px">${brand}</td></tr><tr><td class="mail-body" style="padding:24px"><h1 style="font-size:23px;margin:0 0 14px;line-height:1.28">${escapeHtml(titles[kind])}</h1><p style="margin:0 0 16px">${escapeHtml(intro)}</p>
    <div class="incident-card" style="border:1px solid #e0dae8;border-radius:5px;background:#f7f5fa;margin:0 0 20px"><div style="padding:12px 14px"><div style="font-size:17px;font-weight:bold;line-height:1.32">${escapeHtml(context.type)}</div><div class="location" style="color:#555;font-size:14px;margin-top:3px">${escapeHtml(context.location)}</div></div>${photo}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="table-layout:fixed">${actions}</table>${cityBlock}<p style="margin:8px 0 20px"><a class="text-link" href="${escapeHtml(links.incident)}" style="color:${color}">Ver aviso</a></p><p class="mail-footer" style="font-size:13px;border-top:1px solid #c8c8c8;padding-top:16px;margin:0">${footer} <a class="text-link" href="${escapeHtml(links.cancel)}" style="color:${color}">Cancela las notificaciones aquí.</a></p></td></tr></table></body></html>`;
  return {subject,text,html};
}

module.exports={incidentContext,notificationEmail,publicImageURL};
