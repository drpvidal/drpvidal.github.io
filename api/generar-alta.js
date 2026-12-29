const claude = require('./_claude');
const { Resend } = require('resend');
const { edadTexto } = require('./_edad');
const {
  Document, Packer, Paragraph, TextRun, AlignmentType, UnderlineType, PageBreak
} = require('docx');

const AZUL  = '365F91';
const NEGRO = '000000';
const SZ    = 22;
const FONT  = 'Arial';

// Extrae y valida el JSON de secciones que devuelve la IA; null si no sirve.
function parseSecciones(texto) {
  const limpio = String(texto || '').replace(/```json|```/g, '');
  const ini = limpio.indexOf('['), fin = limpio.lastIndexOf(']');
  if (ini < 0 || fin <= ini) return null;
  let datos;
  try { datos = JSON.parse(limpio.slice(ini, fin + 1)); } catch (e) { return null; }
  if (!Array.isArray(datos) || !datos.length) return null;
  const ok = datos.every(s => s && typeof s.seccion === 'string' && Array.isArray(s.items) &&
    s.items.every(it => it && typeof it.instruccion === 'string' && (it.nombre === undefined || typeof it.nombre === 'string')));
  return ok ? datos : null;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { nombre, edad: edadRecibida, fechaNacimiento, procedimiento, fecha, fechaCita, indicacionesExtra, indicacionesEspeciales, previewOnly, seccionesRevisadas, hojaEspecialRevisada, soloDocumentos } = req.body;
    // La edad siempre se calcula aquí, venga o no de la app que llama.
    const edad = edadTexto(fechaNacimiento, edadRecibida);
    // Lo que el médico ya revisó en la vista previa se usa tal cual, sin volver a pedirlo a la IA.
    const revisadas = seccionesRevisadas ? parseSecciones(JSON.stringify(seccionesRevisadas)) : null;

    const INDICACIONES_BASE = [
      {
        seccion: 'MEDICAMENTOS',
        items: [
          { nombre: 'ULSEN (Omeprazol) cápsulas 40mg.',     instruccion: 'Tomar una cápsula vía oral cada 24 horas en ayuno por 15 días.' },
          { nombre: 'BIOMICS (Cefixima) cápsulas 400 mg.',  instruccion: 'Tomar una cápsula vía oral cada 24 horas después de la cena por 6 días.' },
          { nombre: 'TYLEX (Paracetamol) tabletas 750 mg.', instruccion: 'Tomar una tableta vía oral cada 8 horas por 5 días.' },
          { nombre: 'DOLAC (Ketorolaco) tableta 10 mg.',    instruccion: 'Tomar una tableta vía oral hasta cada 8 horas sólo en caso de dolor.' },
        ]
      },
      {
        seccion: 'MEDIDAS GENERALES',
        items: [
          { instruccion: 'Dieta blanda, sin grasas, lácteos, irritantes, ni condimentos por 10 días.' },
          { instruccion: 'No realizar esfuerzos físicos grandes, PROHIBIDO cargar, empujar y jalar objetos de más de 5 kg.' },
          { instruccion: 'No usar Isodine, merthiolate etc. en las heridas, solo lavado con agua y jabón durante el baño.' },
          { instruccion: 'No manejar automóvil por 7 días.' },
          { instruccion: 'No sumergirse en tinas, jacuzzi o albercas.' },
          { instruccion: 'Pueden existir moretones alrededor de las heridas, esto se considera normal.' },
          { instruccion: 'Hielo intermitente en heridas quirúrgicas y pared abdominal.' },
        ]
      },
      {
        seccion: 'AVISAR DE INMEDIATO EN CASO DE',
        items: [
          { instruccion: 'Fiebre.' },
          { instruccion: 'Dolor abdominal importante, distensión, náusea o vómito.' },
          { instruccion: 'Salida de secreción fétida, sangre o pus por las heridas.' },
          { instruccion: 'Alguna duda con algún síntoma o algún medicamento.' },
        ]
      }
    ];

    let seccionesFinales = INDICACIONES_BASE;
    let biomicsItem = INDICACIONES_BASE[0].items[1];

    // ── Llamada a IA para modificar medicamentos ──────────────────────────────
    // Si la IA no devuelve cambios válidos se avisa con un error: nunca se manda la base
    // en silencio como si los cambios se hubieran aplicado.
    let cambiosAplicados = false;
    if (revisadas) {
      seccionesFinales = revisadas;
      cambiosAplicados = true;
      const medSec = seccionesFinales.find(s => s.seccion === 'MEDICAMENTOS');
      const antibiotico = medSec && (medSec.items.find(it => /biomics|cefixima/i.test(it.nombre || '')) || medSec.items[1]);
      if (antibiotico) biomicsItem = antibiotico;
    } else if (indicacionesExtra && indicacionesExtra.trim()) {
      const baseTexto = INDICACIONES_BASE.map(s =>
        s.seccion + ':\n' + s.items.map((item, i) =>
          (i+1) + '.- ' + (item.nombre ? item.nombre + ' ' : '') + item.instruccion
        ).join('\n')
      ).join('\n\n');

      const prompt = 'Eres un asistente médico. Estas son las indicaciones de alta actuales:\n\n' + baseTexto +
        '\n\nEl médico pidió estos cambios (dictado, puede tener errores de transcripción):\n' + indicacionesExtra +
        '\n\nAplica TODOS los cambios pedidos: cambiar, quitar o agregar medicamentos, medidas o signos de alarma, y ajustar dosis, frecuencia o días. ' +
        'Conserva sin cambios todo lo que el médico no mencionó. Los medicamentos llevan "nombre" (MARCA (Genérico) forma concentración.) e "instruccion"; las demás secciones solo "instruccion". ' +
        'No inventes dosis que no se dictaron.\n\n' +
        'Devuelve SOLO un JSON array, sin texto antes ni después, con este formato exacto:\n' +
        '[{"seccion":"MEDICAMENTOS","items":[{"nombre":"ULSEN (Omeprazol) cápsulas 40mg.","instruccion":"Tomar..."}]},{"seccion":"MEDIDAS GENERALES","items":[{"instruccion":"Dieta..."}]},{"seccion":"AVISAR DE INMEDIATO EN CASO DE","items":[{"instruccion":"Fiebre."}]}]';
      let aiText = '';
      try { aiText = await claude.texto(prompt, 4000); }
      catch (e) { return res.status(502).json({ error: 'La IA no respondió para aplicar los cambios de medicamentos. Intenta de nuevo; no se envió nada.' }); }
      const parsed = parseSecciones(aiText);
      if (!parsed) {
        console.error('generar-alta: respuesta de IA no válida', aiText.slice(0, 500));
        return res.status(502).json({ error: 'No se pudieron aplicar los cambios pedidos a las indicaciones. Intenta de nuevo o escríbelos de otra forma; no se envió nada.' });
      }
      seccionesFinales = parsed;
      cambiosAplicados = true;
      const medSec = seccionesFinales.find(s => s.seccion === 'MEDICAMENTOS');
      const antibiotico = medSec && (medSec.items.find(it => /biomics|cefixima/i.test(it.nombre || '')) || medSec.items[1]);
      if (antibiotico) biomicsItem = antibiotico;
    }

    // ── Llamada a IA para indicaciones especiales ─────────────────────────────
    let hojaEspecial = null;
    if (typeof hojaEspecialRevisada === 'string' && hojaEspecialRevisada.trim()) {
      hojaEspecial = hojaEspecialRevisada.trim().slice(0, 8000);
    } else if (indicacionesEspeciales && indicacionesEspeciales.trim()) {
      try {
        hojaEspecial = await claude.texto('Eres un asistente médico cirujano. El médico quiere agregar una hoja de indicaciones específicas para este paciente postoperado de: ' + (procedimiento || '') + '.\n\nEl médico indicó los temas a incluir:\n' + indicacionesEspeciales + '\n\nGenera una página de indicaciones postoperatorias específicas. REGLAS DE FORMATO OBLIGATORIAS:\n- El título va en MAYÚSCULAS en la primera línea\n- Los subtítulos de sección terminan con dos puntos, ejemplo: Cuidados de la herida:\n- Cada punto empieza con formato 1.- texto\n- NO uses #, ##, **, *, ni ningún formato Markdown\n- Responde SOLO con las indicaciones, sin explicaciones adicionales', 2500);
      } catch (e) {
        return res.status(502).json({ error: 'La IA no respondió para la hoja de indicaciones específicas. Intenta de nuevo; no se envió nada.' });
      }
      if (!hojaEspecial) return res.status(502).json({ error: 'La IA devolvió la hoja de indicaciones específicas vacía. Intenta de nuevo; no se envió nada.' });
    }


    if (previewOnly) {
      return res.status(200).json({ status: 'ok', secciones: seccionesFinales, hojaEspecial, cambiosAplicados });
    }

    // ── Helpers ───────────────────────────────────────────────────────────────
    const t  = (text, opts) => new TextRun({ text: text || '', font: FONT, size: SZ, color: NEGRO, ...opts });
    const tb = (text, opts) => t(text, { bold: true, color: AZUL, ...opts });
    const sp = (after, before, line) => ({ spacing: { after: after||0, before: before||0, ...(line ? { line } : {}) } });
    const blank = (after) => new Paragraph({ children: [t('')], ...sp(after || 240) });

    // ── Hoja de indicaciones de alta ──────────────────────────────────────────
    function buildHojaAlta(addPageBreak) {
      const pp = [];
      pp.push(blank(240));
      pp.push(new Paragraph({ children: [t('CDMX a  ' + (fecha||''))], alignment: AlignmentType.RIGHT, ...sp(160) }));
      pp.push(new Paragraph({ children: [tb('Paciente:  '), tb((nombre||'').toUpperCase())], ...sp(40) }));
      pp.push(new Paragraph({
        children: [
          tb('Edad: '), t(edad),
          new TextRun({ text: '                                                                    ', font: FONT, size: SZ }),
          tb('FN: '), t(fechaNacimiento||''),
        ],
        ...sp(160)
      }));
      pp.push(new Paragraph({ children: [t('Indicaciones médicas para paciente post-operado de '), tb((procedimiento||'').toUpperCase())], ...sp(160) }));

      for (const seccion of seccionesFinales) {
        pp.push(new Paragraph({ children: [tb((seccion.seccion || '').toUpperCase() + ':')], ...sp(240, 120) }));
        seccion.items.forEach((item, idx) => {
          const num = (idx+1) + '.-  ';
          if (item.nombre) {
            pp.push(new Paragraph({ children: [tb(num), tb(item.nombre, { underline: { type: UnderlineType.SINGLE } })], ...sp(20) }));
            pp.push(new Paragraph({ children: [t(item.instruccion)], indent: { left: 360 }, ...sp(100) }));
          } else {
            pp.push(new Paragraph({ children: [t(num + item.instruccion)], ...sp(60) }));
          }
        });
      }

      pp.push(new Paragraph({ children: [t('Solicitar cita de revisión en consultorio para el '), tb(fechaCita||'', { underline: { type: UnderlineType.SINGLE } }), t('.')], ...sp(260, 320) }));
      pp.push(new Paragraph({ children: [tb('DR. PABLO VIDAL GONZÁLEZ')], alignment: AlignmentType.RIGHT, ...sp(0, 240) }));
      if (addPageBreak) pp.push(new Paragraph({ children: [new PageBreak()] }));
      return pp;
    }

    // ── Hojas 3 y 4 fijas ─────────────────────────────────────────────────────
    function buildIndicacionesGenerales() {
      const pp = [];

      pp.push(blank(480));
      pp.push(new Paragraph({ children: [tb('INDICACIONES GENERALES POSTERIORES A PROCEDIMIENTO DE LAPAROSCOPIA')], alignment: AlignmentType.CENTER, ...sp(240, 0, 276) }));
      pp.push(new Paragraph({ children: [t('Después de un procedimiento de laparoscopia, es normal que te sientas un poco incómodo y necesites tiempo para descansar y recuperarse. Aquí te dejo algunas indicaciones generales para el cuidado postoperatorio.')], ...sp(180, 0, 276) }));

      const items3 = [
        { sub: 'Descanso:', texto: 'En los primeros días después de la cirugía, descansa y evita actividades físicas extenuantes. No levantes objetos pesados.' },
        { sub: 'Alimentación:', texto: 'Comienza con líquidos y alimentos suaves, y avanza gradualmente a tu dieta normal cuando te sientas cómodo. Asegúrate de mantenerte hidratado.' },
        { sub: 'Manejo del dolor:', texto: 'Es probable que tengas algún dolor o molestia después de la cirugía. Toma el medicamento para el dolor según las instrucciones.' },
        { sub: 'Cuidado de la herida:', texto: 'Mantén la zona de la incisión limpia y seca. Lávela durante el baño con agua y jabón sin frotar y sécala posteriormente.' },
        { sub: 'Seguimiento:', texto: 'Programa y asiste a todas las citas de seguimiento, esto nos permite verificar la cicatrización y discutir cualquier resultado o paso siguiente en el tratamiento.' },
        { sub: 'Síntomas para tener en cuenta:', texto: 'Si experimentas fiebre, enrojecimiento o hinchazón alrededor de la incisión, dolor que no se alivia con medicamentos, vómitos persistentes, dificultad para orinar, falta de aire o cualquier otro síntoma inusual debes contactarnos de inmediato.' },
        { sub: 'Actividad física:', texto: 'Asegúrate de moverte regularmente después de la cirugía para ayudar a prevenir la formación de coágulos. Sin embargo, evita cualquier actividad física extenuante hasta que cumplas el tiempo que te sugerimos para evitar así complicaciones.' },
        { sub: 'Soporte emocional:', texto: 'Es normal tener una variedad de emociones después de la cirugía. Puedes sentir sueño, falta de energía, necesidad de tomar una siesta y en ocasiones puede haber algo de aplanamiento emocional en los siguientes días, esto es normal y poco a poco mejorará. Si esto no sucede no dudes en comentarlo para buscar una solución.' },
      ];

      for (const item of items3) {
        pp.push(new Paragraph({ children: [tb(item.sub), t(' ' + item.texto)], ...sp(140, 0, 276) }));
      }

      pp.push(new Paragraph({ children: [new PageBreak()] }));

      pp.push(blank(480));
      pp.push(new Paragraph({ children: [tb('INDICACIONES DIETA SALUDABLE PARA PACIENTE POSTOPERADO DE CIRUGÍA ABDOMINAL')], alignment: AlignmentType.CENTER, ...sp(200) }));

      const dieta = [
        { sub: '1. Hidratación:', items: ['Beber al menos 8-10 vasos de agua al día.', 'Incluir caldos claros, té de hierbas y jugos diluidos.'] },
        { sub: '2. Alimentos Permitidos:', items: ['Proteínas magras: Pollo y pavo sin piel, Pescado blanco, Huevos (preferiblemente cocidos o en tortilla sin grasa), Tofu y legumbres bien cocidas.', 'Carbohidratos complejos: Arroz integral y quinoa, Avena y cereales integrales sin azúcar, Pan integral y tortillas integrales.', 'Verduras cocidas y fáciles de digerir: Zanahorias, calabacines, espinacas, calabaza, brócoli y coliflor bien cocidos.', 'Frutas: Manzanas y peras sin piel, preferiblemente cocidas, Bananas maduras y papayas, Jugos de frutas naturales sin pulpa.', 'Lácteos bajos en grasa: Yogur natural o bajo en grasa, Queso cottage, Leche descremada o de almendras.'] },
        { sub: '3. Alimentos a Evitar:', items: ['Alimentos grasos y fritos: Evitar frituras, embutidos y cortes grasos de carne, Productos lácteos enteros.', 'Alimentos procesados y azúcares refinados: Dulces, pasteles y bollería industrial, Snacks salados y alimentos enlatados con alto contenido de sodio.', 'Alimentos que producen gases: Coles de Bruselas, repollo, cebolla y ajo, Bebidas carbonatadas y chicles.', 'Alimentos irritantes: Comida picante, café y alcohol, Bebidas con cafeína y chocolate.'] },
        { sub: '4. Recomendaciones Generales:', items: ['Frecuencia de comidas: Comer 5-6 pequeñas comidas al día en lugar de 3 grandes, Masticar bien los alimentos y comer despacio.', 'Técnicas de cocción: Preferir alimentos cocidos, al vapor, a la parrilla o al horno, Evitar los alimentos crudos o poco cocidos.', 'Suplementos: Considerar suplementos de fibra si la ingesta dietética no es suficiente, Consultar con el médico sobre el uso de suplementos vitamínicos y minerales.'] },
        { sub: '5. Seguimiento:', items: ['Monitorizar la tolerancia a los alimentos y ajustar la dieta según sea necesario.'] },
      ];

      for (const grupo of dieta) {
        pp.push(new Paragraph({ children: [tb(grupo.sub)], ...sp(60, 100) }));
        for (let i = 0; i < grupo.items.length; i++) {
          pp.push(new Paragraph({ children: [t((i+1) + '.- ' + grupo.items[i])], indent: { left: 360 }, ...sp(40) }));
        }
      }

      pp.push(new Paragraph({ children: [new PageBreak()] }));
      return pp;
    }

    // ── Hoja especial generada por IA ─────────────────────────────────────────
    function buildHojaEspecial(texto) {
      const pp = [];
      pp.push(blank(240));
      // Limpiar markdown que la IA pueda haber generado
      const limpio = texto
        .replace(/^#{1,3}\s*/gm, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .trim();
      const lineas = limpio.split('\n');
      let primero = true;
      let lista = 1;
      for (const linea of lineas) {
        const trimmed = linea.trim();
        if (!trimmed) { pp.push(new Paragraph({ children: [t('')], ...sp(60) })); continue; }
        // Título principal: primera línea o toda en mayúsculas
        if (primero || /^[A-ZÁÉÍÓÚÑ\s\-]{10,}$/.test(trimmed)) {
          pp.push(new Paragraph({ children: [tb(trimmed.toUpperCase())], alignment: AlignmentType.CENTER, ...sp(200, primero?0:160) }));
          primero = false;
          lista = 1;
        // Subtítulo de sección: termina en :
        } else if (/^[A-Za-záéíóúñÁÉÍÓÚÑ].{2,}:$/.test(trimmed)) {
          pp.push(new Paragraph({ children: [tb(trimmed.toUpperCase())], ...sp(80, 140) }));
          lista = 1;
        // Punto de lista
        } else if (/^([-•]|\d+\.-)/.test(trimmed)) {
          pp.push(new Paragraph({ children: [t((lista++) + '.- ' + trimmed.replace(/^([-•]|\d+\.-)\s*/, ''))], indent: { left: 360 }, ...sp(60) }));
        // Texto normal
        } else {
          pp.push(new Paragraph({ children: [t(trimmed)], ...sp(80) }));
        }
      }
      pp.push(new Paragraph({ children: [new PageBreak()] }));
      return pp;
    }

    // ── Receta (documento separado) ───────────────────────────────────────────
    function buildReceta() {
      return [
        blank(240),
        new Paragraph({ children: [t('CDMX a  ' + (fecha||''))], alignment: AlignmentType.RIGHT, ...sp(200) }),
        new Paragraph({ children: [tb('Paciente:  '), tb((nombre||'').toUpperCase())], ...sp(80) }),
        new Paragraph({
          children: [tb('Edad: '), t(edad), new TextRun({ text: '                                                                    ', font: FONT, size: SZ }), tb('FN: '), t(fechaNacimiento||'')],
          ...sp(280)
        }),
        new Paragraph({ children: [tb('1.-  '), tb(biomicsItem.nombre, { underline: { type: UnderlineType.SINGLE } })], ...sp(20) }),
        new Paragraph({ children: [t(biomicsItem.instruccion)], indent: { left: 360 }, ...sp(60) }),
        ...(biomicsItem === INDICACIONES_BASE[0].items[1] || /biomics|cefixima/i.test(biomicsItem.nombre || '')
          ? [new Paragraph({ children: [t('Favor de surtir una caja con 6 cápsulas')], indent: { left: 360 }, ...sp(400) })]
          : [blank(400)]),
        new Paragraph({ children: [tb('DR. PABLO VIDAL GONZÁLEZ')], alignment: AlignmentType.RIGHT, ...sp(0, 240) }),
      ];
    }

    // ── Documento 1: Indicaciones ─────────────────────────────────────────────
    const childrenIndicaciones = [
      ...buildHojaAlta(true),
      ...buildHojaAlta(true),
      ...buildIndicacionesGenerales(),
      ...(hojaEspecial ? buildHojaEspecial(hojaEspecial) : []),
    ];
    // Quitar el último PageBreak si no hay más hojas
    if (!hojaEspecial && childrenIndicaciones[childrenIndicaciones.length-1]) {
      // ya sin pagebreak final
    }

    const docIndicaciones = new Document({
      sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, children: childrenIndicaciones }]
    });

    // ── Documento 2: Receta ───────────────────────────────────────────────────
    const docReceta = new Document({
      sections: [{ properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 } } }, children: buildReceta() }]
    });

    const bufferInd   = await Packer.toBuffer(docIndicaciones);
    const bufferRec   = await Packer.toBuffer(docReceta);
    const base64Ind   = bufferInd.toString('base64');
    const base64Rec   = bufferRec.toString('base64');

    const nombreBase  = (nombre||'Paciente').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
    const fechaBase   = (fecha||'').replace(/[^A-Za-z0-9]+/g, '_');
    const adjuntos = [
      { filename: 'Indicaciones_' + nombreBase + '_' + fechaBase + '.docx', content: base64Ind },
      { filename: 'Receta_' + nombreBase + '_' + fechaBase + '.docx', content: base64Rec },
    ];

    // Solo descargar los Word, sin mandar correo.
    if (soloDocumentos) return res.status(200).json({ status: 'ok', cambiosAplicados, attachments: adjuntos });

    const resend = new Resend(process.env.RESEND_API_KEY);
    await resend.emails.send({
      from: 'Registro Quirurgico <onboarding@resend.dev>',
      to: ['drpablovidal@gmail.com'],
      subject: 'Alta: ' + (nombre||'Paciente') + ' — ' + (fecha||''),
      html: '<div style="font-family:Arial,sans-serif;max-width:600px"><h2 style="color:#365F91">SyncMed One — Indicaciones de Alta Dr. Pablo Vidal</h2><table cellpadding="7" border="1" style="border-collapse:collapse;width:100%;font-size:13px"><tr><td><b>Paciente</b></td><td>' + (nombre||'-') + '</td></tr><tr><td><b>Fecha</b></td><td>' + (fecha||'-') + '</td></tr><tr><td><b>Edad</b></td><td>' + (edad||'-') + '</td></tr><tr><td><b>FN</b></td><td>' + (fechaNacimiento||'-') + '</td></tr><tr><td><b>Procedimiento</b></td><td>' + (procedimiento||'-') + '</td></tr><tr><td><b>Cita</b></td><td>' + (fechaCita||'-') + '</td></tr></table><p style="font-size:12px;color:#555">📎 Adjunto 1: Indicaciones de alta<br>📎 Adjunto 2: Receta</p>' + (indicacionesExtra ? '<p><b>Cambios medicamentos:</b> ' + indicacionesExtra + '</p>' : '') + (indicacionesEspeciales ? '<p><b>Indicaciones especiales:</b> ' + indicacionesEspeciales + '</p>' : '') + '</div>',
      attachments: adjuntos
    });

    // Los Word también regresan a la app para descargarlos y editarlos.
    res.status(200).json({ status: 'ok', cambiosAplicados, attachments: adjuntos });

  } catch (error) {
    console.error('Error generar-alta:', error);
    res.status(500).json({ error: error.message });
  }
};
