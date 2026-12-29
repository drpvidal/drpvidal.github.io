// Edad cumplida a partir de la fecha de nacimiento (AAAA-MM-DD o DD/MM/AAAA), con la fecha de la Ciudad de México.
function edadDesdeNacimiento(fecha, ahora) {
  const s = String(fecha || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s), y, mes, d;
  if (m) { y = +m[1]; mes = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s))) { d = +m[1]; mes = +m[2]; y = +m[3]; }
  else return null;
  if (mes < 1 || mes > 12 || d < 1 || d > 31) return null;
  const [hy, hm, hd] = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(ahora || new Date()).split('-').map(Number);
  let e = hy - y;
  if (hm < mes || (hm === mes && hd < d)) e--;
  return e >= 0 && e <= 130 ? e : null;
}

// Texto listo para el documento. La fecha de nacimiento manda; la edad escrita sólo se usa si no hay fecha.
function edadTexto(fechaNacimiento, edadEscrita) {
  const e = edadDesdeNacimiento(fechaNacimiento);
  if (e !== null) return e + (e === 1 ? ' año' : ' años');
  const escrita = String(edadEscrita === undefined || edadEscrita === null ? '' : edadEscrita).trim();
  return /^\d+$/.test(escrita) ? escrita + (escrita === '1' ? ' año' : ' años') : escrita;
}

module.exports = { edadDesdeNacimiento, edadTexto };
