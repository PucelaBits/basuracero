jest.mock('../../src/server/admin/settings', () => ({ getCachedAppSettings: () => ({}) }));
const { renderAuditPage } = require('../../src/server/admin/html');

const accepted = {
  event_type: 'correo_aceptado_municipal',
  event_group: 'correo',
  actor_type: 'system',
  notification_status: 'accepted',
  notification_origin: 'auto',
  incidencia_id: 123,
  incidencia_descripcion: 'Aviso ficticio',
  incidencia_nombre: 'Vecina ficticia',
  created_at: '2026-01-01 10:00:00'
};
const associated = { ...accepted, event_type: 'correo_asociado', notification_status: 'associated', notification_origin: null };
const render = (entries, role = 'administrator') => renderAuditPage({
  currentAdmin: { id: 1, role, username: 'fixture' },
  entries,
  eventTypes: entries.map(entry => entry.event_type),
  filters: { tab: 'system' },
  csrfToken: 'a'.repeat(64)
});

test('accepted notification shows type, linked incident, current author and accepted status without claiming delivery', () => {
  const html = render([accepted, associated]);
  expect(html).toContain('Recordatorio para avisar al organismo');
  expect(html).toContain('href="/admin/incidencias/123">Incidencia #123');
  expect(html).toContain('Autor actual: Vecina ficticia');
  expect(html.match(/Sistema · Aceptado/g)).toHaveLength(1);
  expect(html.match(/Aceptado por el servicio no confirma entrega\./g)).toHaveLength(1);
  expect(html).toContain('Correo asociado');
});

test('association or unknown status never gets acceptance badge or legend', () => {
  const html = render([associated, { ...accepted, notification_status: 'unknown' }]);
  expect(html).not.toContain('Sistema · Aceptado');
  expect(html).not.toContain('Aceptado por el servicio no confirma entrega.');
});

test('private email activity and filter options are never rendered for moderators', () => {
  const html = render([accepted, associated], 'moderator');
  for (const value of ['Correo asociado', 'correo_aceptado_municipal', 'Recordatorio para avisar al organismo', 'Autor actual: Vecina ficticia', 'Sistema · Aceptado']) {
    expect(html).not.toContain(value);
  }
});

test('current author is safely escaped, missing or email-shaped names are not displayed', () => {
  expect(render([{ ...accepted, incidencia_nombre: '<test>' }])).toContain('Autor actual: &lt;test&gt;');
  expect(render([{ ...accepted, incidencia_nombre: null }])).not.toContain('Autor actual:');
  expect(render([{ ...accepted, incidencia_nombre: 'private@example.invalid' }])).not.toContain('private@example.invalid');
});

test('legacy association event is superseded by retained contact projection', () => {
  const legacy = { ...associated, event_type: 'correo_asociado_por_solicitud' };
  const html = render([legacy, associated]);
  expect(html).not.toContain('correo_asociado_por_solicitud');
  expect(html.match(/Autor actual: Vecina ficticia/g)).toHaveLength(1);
});
