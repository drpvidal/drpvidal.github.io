// SyncMed One · Redacción de cartas y justificantes con IA (Claude)
// Recibe los datos del paciente + el dictado del médico y devuelve
// el cuerpo de la carta listo para imprimir (sin título, fecha ni firma,
// que la app agrega sola).

const MODELOS = ['claude-sonnet-5-5', 'claude-sonnet-4-5'];

const MEDICO = 'Dr. Pablo Vidal González, Cirujano General y Gastrointestinal, ' +
  'laparoscopía avanzada y bariatría, Centro Médico ABC Campus Observatorio, Ciudad de México';

const TIPOS = {
  incapacidad: {
    nombre: 'Constancia de incapacidad laboral',
    guia: 'Hace constar que el paciente requiere incapacidad/reposo. Incluye diagnóstico o motivo, ' +
      'periodo exacto de reposo (fecha de inicio y fin, o número de días) y fecha de reincorporación si se deduce del dictado. ' +
      'Cierra con "Se extiende la presente a petición del interesado para los fines que considere convenientes."'
  },
  escolar: {
    nombre: 'Justificante médico escolar',
    guia: 'Justifica la inasistencia escolar. Incluye motivo médico en términos sencillos, fechas de ausencia ' +
      'y, si aplica, restricciones (educación física, esfuerzos) y fecha de regreso a clases.'
  },
  salud: {
    nombre: 'Carta de buena salud',
    guia: 'Certifica que tras la valoración clínica el paciente se encuentra clínicamente sano / apto para la actividad ' +
      'que indique el dictado (trabajo, escuela, deporte, etc.). Menciona sólo hallazgos o estudios que estén en el dictado.'
  },
  referencia: {
    nombre: 'Carta de referencia a especialista',
    guia: 'Dirigida a un colega ("Estimado colega:" o al especialista/servicio si el dictado lo nombra). ' +
      'Resumen clínico breve, motivo de la referencia y lo que se solicita (valoración, manejo conjunto, estudios). ' +
      'Cierra agradeciendo la atención al paciente.'
  },
  viaje: {
    nombre: 'Carta médica para viaje',
    guia: 'Hace constar que el paciente puede viajar (o las condiciones para hacerlo). Si el dictado menciona medicamentos, ' +
      'material médico, implantes o cirugía reciente, enuméralos para presentarlos en aeropuerto/aduana. ' +
      'Incluye recomendaciones de viaje sólo si el dictado las sugiere.'
  },
  libre: {
    nombre: 'Carta médica',
    guia: 'Redacta la carta formal que pide el dictado, con la estructura que mejor corresponda a su propósito.'
  }
};

function construirPrompt(d) {
  const tipo = TIPOS[d.tipo] || TIPOS.libre;
  const receta = d.tamano === 'receta' || d.tamano === 'media';
  const extension = receta
    ? 'El documento se imprime en la RECETA del médico (media hoja), así que debe ser breve: entre 60 y 120 palabras, 2 a 4 párrafos cortos.'
    : 'Se imprime en hoja membretada tamaño carta: entre 90 y 230 palabras, 3 a 5 párrafos.';
  return `Eres el asistente de redacción médica del ${MEDICO}. Redactas, en su nombre y en primera persona, documentos médicos en español de México, con lenguaje formal, claro y técnico pero entendible.

Documento a redactar: ${tipo.nombre}.
Qué debe contener: ${tipo.guia}

Datos del paciente:
- Nombre: ${d.nombre || '(no indicado)'}
- Edad: ${d.edad && d.edad !== '-' ? d.edad + ' años' : '(no indicada)'}
- Fecha de nacimiento: ${d.fn || '(no indicada)'}
- Fecha del documento: ${d.fecha || '(no indicada)'}

Dictado del médico (puede venir de dictado por voz, con errores o sin puntuación; interprétalo):
"""
${d.dictado}
"""

Reglas obligatorias:
1. Usa SÓLO la información del dictado y de los datos del paciente. No inventes diagnósticos, estudios, medicamentos, dosis, fechas ni días que no estén ahí. Si el dictado dice "por 5 días a partir de hoy" u otra fecha relativa, calcula las fechas exactas tomando como hoy la fecha del documento.
2. Escribe el nombre del paciente en MAYÚSCULAS y menciona su edad si se conoce.
3. Comienza con "A quien corresponda:" (o "Estimado colega:" en referencias), salvo que el dictado indique otro destinatario.
4. NO escribas título, ciudad, fecha del documento, despedida ("Atentamente"), nombre del médico, firma ni cédula: la app ya los imprime.
5. Sólo texto plano: sin asteriscos, sin markdown, sin viñetas con símbolos. Separa los párrafos con una línea en blanco.
6. ${extension}
7. Corrige ortografía, acentos y términos médicos del dictado.

Devuelve únicamente el texto de la carta.`;
}

async function llamarClaude(prompt) {
  let ultimoError = null;
  for (const model of MODELOS) {
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model, max_tokens: 1200, temperature: 0.3, messages: [{ role: 'user', content: prompt }] })
      });
      const data = await r.json();
      if (r.ok && Array.isArray(data.content)) {
        const texto = data.content.map(i => i.text || '').join('').trim();
        if (texto) return texto;
      }
      ultimoError = new Error((data && data.error && data.error.message) || ('Error ' + r.status));
    } catch (e) { ultimoError = e; }
  }
  throw ultimoError || new Error('Sin respuesta de la IA');
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const body = req.body || {};
  // Compatibilidad: versiones anteriores mandaban el prompt ya armado
  const prompt = body.dictado ? construirPrompt(body) : body.prompt;
  if (!prompt) return res.status(400).json({ error: 'Falta el dictado' });
  if (!process.env.ANTHROPIC_API_KEY) return res.status(500).json({ error: 'Falta ANTHROPIC_API_KEY en Vercel' });
  try {
    const texto = await llamarClaude(prompt);
    res.status(200).json({ texto });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports.construirPrompt = construirPrompt;
