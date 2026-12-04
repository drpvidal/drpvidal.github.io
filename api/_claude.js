// SyncMed One · Configuración central del modelo de IA (Claude)
// Si Anthropic retira un modelo, sólo hay que cambiarlo aquí.
// (Los archivos de /api que empiezan con "_" no se publican como endpoints.)
const MODELO = 'claude-sonnet-5-5';

// Ajusta cualquier petición a /v1/messages para que funcione con el modelo actual
function prepararPeticion(body) {
  const b = Object.assign({}, body || {});
  b.model = MODELO;               // ignora modelos viejos/retirados que pida el navegador
  delete b.temperature;           // los modelos nuevos ya no aceptan estos ajustes
  delete b.top_p;
  delete b.top_k;
  return b;
}

async function llamar(body) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(prepararPeticion(body))
  });
  const data = await r.json();
  return { ok: r.ok, status: r.status, data };
}

async function texto(prompt, maxTokens) {
  const { ok, status, data } = await llamar({ max_tokens: maxTokens || 1000, messages: [{ role: 'user', content: prompt }] });
  if (!ok || !Array.isArray(data.content)) {
    throw new Error((data && data.error && data.error.message) || ('Error ' + status));
  }
  return data.content.map(i => i.text || '').join('').trim();
}

module.exports = { MODELO, prepararPeticion, llamar, texto };
