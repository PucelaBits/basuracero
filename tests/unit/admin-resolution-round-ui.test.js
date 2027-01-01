jest.mock('../../src/server/admin/settings', () => ({ getCachedAppSettings: () => ({}) }));
const {renderIncidenciaDetailPage}=require('../../src/server/admin/html');
const base={currentAdmin:{id:1,role:'administrator',username:'fixture'},tipos:[],csrfToken:'a'.repeat(64),incidencia:{id:100,descripcion:'Aviso ficticio',estado:'activa',fecha:'2027-01-01 10:00:00',fecha_reapertura:'2027-01-02 10:00:00',reabierta:1,reportes_solucion:0,images:[],solutionReports:[],rondasCerradas:[{ronda:1,fecha_cierre:'2027-01-02 09:00:00',fecha_reapertura:'2027-01-02 10:00:00'}],historicalSolutionReports:[{id:7,ronda:1,usuario:'<test>',fecha:'2027-01-02 08:00:00',ip:'PRIVATE_FIXTURE'}]}};
test('closed round is historical, count stays current, archived vote not revealing IP and existing admin action available',()=>{
 const html=renderIncidenciaDetailPage(base);expect(html).toContain('Reabierta');expect(html).toContain('0 votos de solución');expect(html).toContain('Rondas anteriores');expect(html).toContain('&lt;test&gt;');expect(html).not.toContain('PRIVATE_FIXTURE');expect(html).toContain('/admin/incidencias/100/reportes-solucion/7/delete');
});
test('legacy or ordinary detail has no extra block',()=>{
 const html=renderIncidenciaDetailPage({...base,incidencia:{...base.incidencia,reabierta:0,rondasCerradas:[],historicalSolutionReports:[]}});expect(html).not.toContain('Rondas anteriores');
});
