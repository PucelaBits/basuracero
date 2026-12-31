export function municipalRecipientTo(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ') || 'organismo responsable';
  if (/^el\s+/i.test(name)) return 'al ' + name.replace(/^el\s+/i, '');
  if (/^(la|los|las)\s+/i.test(name)) return 'a ' + name;
  if (/^(ayuntamiento|organismo|servicio municipal|consistorio)\b/i.test(name)) return 'al ' + name;
  return 'a ' + name;
}
