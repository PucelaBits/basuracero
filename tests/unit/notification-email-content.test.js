const fs=require('fs');const os=require('os');const path=require('path');
const {incidentContext,notificationEmail,publicImageURL}=require('../../src/server/notifications/emailContent');
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const config={baseURL:'https://example.invalid',appName:'Basura Cero',primaryColor:'#4b3481',includePublicPhoto:true};
const links={incident:'https://example.invalid/i/1',yes:'https://example.invalid/comprobar#choice=si&token=fixture',no:'https://example.invalid/comprobar#choice=no&token=fixture',cancel:'https://example.invalid/notificaciones#action=cancelar&token=fixture'};
let root;
beforeEach(()=>{root=fs.mkdtempSync(path.join(os.tmpdir(),'bc-mailctx-'));config.uploadsDir=root;fs.writeFileSync(path.join(root,'foto-ejemplo.png'),png);fs.writeFileSync(path.join(root,'broken.jpg'),'not-image');fs.symlinkSync(path.join(root,'foto-ejemplo.png'),path.join(root,'external.png'));});
function context(){return incidentContext({nombre:'María',tipo:'Basura u objetos abandonados',direccion_json:JSON.stringify({road:'Calle de Santiago',city:'Valladolid',house_number:'123',postcode:'99999',email:'private@example.invalid'})},[{ruta_imagen:'foto-ejemplo.png'}],config);}
test('all three subjects are identifiable without sensitive address fields and display public context/photo',()=>{
 const expected={event:'María, ¿ya se ha resuelto tu aviso en Calle de Santiago?',reminder:'María, ¿sigue pendiente tu aviso en Calle de Santiago?',closure:'María, tu aviso en Calle de Santiago figura resuelto'};
 for(const kind of Object.keys(expected)){
  const mail=notificationEmail({kind,context:context(),links,config});expect(mail.subject).toBe(expected[kind]);
  expect(mail.text).toContain('Basura u objetos abandonados');expect(mail.text).toContain('Calle de Santiago, Valladolid');
  expect(mail.html).toContain('src="https://example.invalid/uploads/foto-ejemplo.png"');expect(mail.html).toContain('Cancela las notificaciones aquí.');
  expect(mail.text).not.toMatch(/123|99999|private@example/);expect(mail.html).not.toMatch(/123|99999|private@example/);
 }
});
test('only same-origin existing public images with safe filename and matching header',()=>{
 for(const name of ['../foto-ejemplo.png','/uploads/foto-ejemplo.png','https://other.invalid/img.png','foto-ejemplo.png?token=secret','a%2fb.png','missing.png','broken.jpg','external.png','foto..png','fake.svg'])expect(publicImageURL(name,config)).toBeNull();
 expect(publicImageURL('foto-ejemplo.png',config)).toBe('https://example.invalid/uploads/foto-ejemplo.png');
 expect(publicImageURL('foto-ejemplo.png',{...config,includePublicPhoto:false})).toBeNull();
});
test('fallback with missing structured location/photo and safe escaping; long subject stays readable',()=>{
 const empty=incidentContext({nombre:'' ,tipo:'<img src=x>',direccion_json:'bad',direccion:'PRIVATE 123'},[{ruta_imagen:'missing.png'}],config);
 const mail=notificationEmail({kind:'event',context:empty,links,config});expect(mail.subject).toBe('¿Ya se ha resuelto tu aviso?');expect(mail.html).toContain('&lt;img src=x&gt;');expect(mail.html).not.toContain('<img src=x>');expect(mail.html).not.toContain('PRIVATE');expect(mail.html).not.toContain('<img src=');expect(mail.html).toContain('Ubicación disponible en el aviso');
 const long=incidentContext({nombre:'Vecina\r\nBcc:someone',tipo:'Tipo',direccion_json:JSON.stringify({road:'Calle con un nombre extremadamente largo que no cabe en el asunto del correo'})},[],config);
 const subject=notificationEmail({kind:'event',context:long,links,config}).subject;expect(Array.from(subject).length).toBeLessThanOrEqual(68);expect(subject).not.toMatch(/[\r\n]/);expect(subject.endsWith('?')).toBe(true);
});


test('manual reminder uses real incident age and identical privacy-safe actions/context',()=>{
 const mail=notificationEmail({kind:'manual',context:context(),links,config,ageDays:67});
 expect(mail.subject).toBe('María, ¿sigue pendiente tu aviso en Calle de Santiago?');expect(mail.text).toContain('Han pasado 67 días');expect(mail.html).toContain('Han pasado 67 días');
 expect(mail.text).not.toContain('Han pasado 7 días');expect(mail.html).toContain('Cancela las notificaciones aquí.');expect(mail.html).toContain('src="https://example.invalid/uploads/foto-ejemplo.png"');expect(mail.text).not.toMatch(/123|99999|private@example/);
});


test('municipal-only reminder and low-emphasis existing-email CTA use scoped same-origin links, no false delivery claim',()=>{
 const scoped={...links,municipal:'https://example.invalid/avisar#token='+ 'a'.repeat(32)+'.'+'b'.repeat(64)};
 const args={context:context(),links:scoped,config,municipalNotify:true,recipientName:'Ayuntamiento de ejemplo'};
 const m=notificationEmail({kind:'municipal',...args});
 expect(m.subject).toBe('María, ¿has avisado al Ayuntamiento de ejemplo en Calle de Santiago?');expect(m.text).toContain('Ya has publicado esta incidencia en Basura Cero. Para que el Ayuntamiento de ejemplo pueda actuar, tienes que avisarle también.');expect(m.html).toContain('¿Has avisado al Ayuntamiento de ejemplo?');expect(m.text).toContain('Ayuntamiento de ejemplo');expect(m.text).toContain('Avisar al Ayuntamiento de ejemplo: https://example.invalid/i/1?avisarAyuntamiento=1');expect(m.text).not.toContain('&choice=now');expect(m.html).toContain('href="https://example.invalid/i/1?avisarAyuntamiento=1"');expect(m.text).toContain('&choice=done');expect(m.text).not.toContain('Sí, ya se solucionó');expect(m.html).not.toContain('/comprobar');expect(m.html).toContain('Ya he avisado');expect(m.html).toContain('Cancela las notificaciones aquí.');expect(m.text).not.toMatch(/123|99999|private@example/);
 const regular=notificationEmail({kind:'event',...args});expect(regular.html).toContain('Sí, ya se solucionó');expect(regular.html).toContain('Avisar al Ayuntamiento de ejemplo');expect(regular.text).toContain('¿Has avisado al Ayuntamiento de ejemplo?');expect(regular.text).toContain('Avisar al Ayuntamiento de ejemplo: https://example.invalid/i/1?avisarAyuntamiento=1');expect(regular.text).toContain('&choice=done');
 for(const a of [{...args,municipalNotify:false},{...args,links:{...scoped,municipal:'https://evil.invalid/avisar#token='+ 'a'.repeat(32)+'.'+'b'.repeat(64)}}]){const mail=notificationEmail({kind:'reminder',...a});expect(mail.text).not.toContain('Avisar al Ayuntamiento de ejemplo');expect(mail.html).not.toContain('evil.invalid');}
 expect(notificationEmail({kind:'closure',...args}).text).not.toContain('Avisar al Ayuntamiento de ejemplo');expect(()=>notificationEmail({kind:'municipal',...args,municipalNotify:false})).toThrow('Municipal notification missing safe action');
 const escaped=notificationEmail({kind:'municipal',...args,recipientName:'<script>fake</script>'});expect(escaped.html).not.toContain('<script>');
});


test('direct municipal dialog never sends token or arbitrary route to the public CTA',()=>{
 const scoped='https://example.invalid/avisar#token='+ 'a'.repeat(32)+'.'+'b'.repeat(64);
 const args={kind:'municipal',context:context(),config,municipalNotify:true,recipientName:'Ayuntamiento'};
 const mail=notificationEmail({...args,links:{...links,municipal:scoped}});
 const publicUrl=mail.text.match(/Avisar al Ayuntamiento: ([^\s]+)/)[1],ackUrl=mail.text.match(/Ya he avisado: ([^\s]+)/)[1];
 expect(new URL(publicUrl).href).toBe('https://example.invalid/i/1?avisarAyuntamiento=1');expect(new URL(publicUrl).hash).toBe('');expect(publicUrl).not.toContain('token');expect(ackUrl).toContain('#token=');
 for(const incident of ['https://evil.invalid/i/1','https://example.invalid/i/1?x=1','https://example.invalid/i/1#token=foo','https://example.invalid/admin','https://example.invalid/i/0','https://example.invalid/i/1/other'])expect(()=>notificationEmail({...args,links:{...links,municipal:scoped,incident}})).toThrow('Municipal notification missing safe action');
});


test('recipient copy is explicit, generic, escaped and bounded without changing notification scope',()=>{
 const scoped='https://example.invalid/avisar#token='+ 'a'.repeat(32)+'.'+'b'.repeat(64),args={kind:'municipal',context:context(),links:{...links,municipal:scoped},config,municipalNotify:true};
 const municipal=notificationEmail({...args,recipientName:'Ayuntamiento de Valladolid'});expect(municipal.html).toContain('¿Has avisado al Ayuntamiento de Valladolid?');expect(municipal.text).toContain('Para que el Ayuntamiento de Valladolid pueda actuar');expect(municipal.text).toContain('Avisar al Ayuntamiento de Valladolid:');expect(Array.from(municipal.subject).length).toBeLessThanOrEqual(68);
 const other=notificationEmail({...args,config:{...config,appName:'InformaBarrio'},recipientName:'la Agencia local'});expect(other.text).toContain('Ya has publicado esta incidencia en InformaBarrio.');expect(other.html).toContain('¿Has avisado a la Agencia local?');expect(other.text).not.toContain('Avisar al Ayuntamiento:');
 const long=notificationEmail({...args,recipientName:'X'.repeat(80)});expect(Array.from(long.subject).length).toBeLessThanOrEqual(68);expect(long.subject.endsWith('?')).toBe(true);
 const xss=notificationEmail({...args,recipientName:'<script>fake</script>'});expect(xss.html).not.toContain('<script>');expect(xss.html).toContain('&lt;script&gt;fake&lt;/script&gt;');
});
