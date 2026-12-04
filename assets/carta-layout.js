/* SyncMed One · Motor de diseño de cartas y justificantes
   Lo usan la vista previa (navegador) y el PDF (api/generar-carta-pdf.js),
   así ambos acomodan el texto exactamente igual.
   Medidas en puntos PDF (1 pt = 1/72 in). La hoja NUNCA cambia de tamaño:
   si hay mucho texto se reduce la letra hasta un mínimo legible y,
   sólo si aun así no cabe, se pasa a una segunda hoja. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CartaLayout = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  var FIRMA_RATIO = 690 / 1546; // alto / ancho de assets/firma.png
  var NOMBRE_RATIO = 649 / 53;  // ancho / alto de assets/nombre-dr.png (recortado del membrete)
  var AZUL = '#1660A0';         // mismo azul de "Dr. Pablo Vidal González" en el membrete
  var INTERLINEADO = 1.8;       // 1.5 renglones (como en Word) con un poco más de aire

  var FORMATOS = {
    // Hoja membretada tamaño carta (Letter 8.5 x 11 in)
    carta: {
      nombre: 'Carta',
      W: 612, H: 792,
      fondo: 'membrete',            // header.jpg arriba + footer.jpg abajo
      headerH: 612 * 175 / 900,     // 119 pt
      footerH: 612 * 145 / 900,     // 98.6 pt
      x: 68, w: 612 - 136,
      top: 612 * 175 / 900 + 22,
      bottom: 792 - 612 * 145 / 900 - 14,
      fMax: 13, fMin: 9.5,
      firmaW: 175,
      vAlign: 0.3                  // casi arriba, como una carta normal
    },
    // Receta del Dr. Vidal (fondo escaneado en alta definición, 595 x 509 pt)
    receta: {
      nombre: 'Receta',
      W: 595, H: 509,
      fondo: 'receta',
      x: 44, w: 595 - 88,
      top: 112,
      bottom: 428,
      fMax: 12, fMin: 8,
      firmaW: 125,
      vAlign: 0.5                   // centrado en el espacio libre de la receta
    }
  };

  function formato(t) {
    if (t === 'media' || t === 'receta') return FORMATOS.receta;
    return FORMATOS.carta;
  }

  // Quita markdown, título repetido y despedida/firma que ya se imprimen solas
  function limpiarTexto(texto, titulo) {
    var t = String(texto || '').replace(/\r/g, '');
    t = t.replace(/\*\*(.*?)\*\*/g, '$1').replace(/__(.*?)__/g, '$1')
         .replace(/(^|\s)\*(\S[^*]*?)\*/g, '$1$2').replace(/^#+\s*/gm, '')
         .replace(/^\s*[-*•]\s+/gm, '• ');
    t = t.replace(/\n\s*(Atentamente|Sin otro particular[^\n]*\n\s*Atentamente)[\s\S]*$/i, '');
    t = t.replace(/\n\s*Dr\.?\s*Pablo\s+Vidal[\s\S]*$/i, '');
    var lineas = t.split('\n');
    var tt = String(titulo || '').trim().toUpperCase();
    while (lineas.length && !lineas[0].trim()) lineas.shift();
    if (tt && lineas.length && lineas[0].trim().toUpperCase().replace(/[.:]$/, '') === tt) lineas.shift();
    return lineas.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function partirLinea(palabras, ancho, medir) {
    var out = [], actual = '';
    for (var i = 0; i < palabras.length; i++) {
      var p = palabras[i];
      var prueba = actual ? actual + ' ' + p : p;
      if (actual && medir(prueba) > ancho) { out.push(actual); actual = p; }
      else actual = prueba;
    }
    if (actual) out.push(actual);
    return out;
  }

  // Convierte el texto en renglones ya partidos al ancho disponible
  // Encabezado de sección tipo "1. Dieta:" o "MEDICAMENTOS:" -> negritas
  function esEncabezado(p) {
    return p.length < 70 && /:$/.test(p) && (/^\d+[.)-]+\s/.test(p) || p === p.toUpperCase());
  }

  function renglones(texto, ancho, medir, medirB, compacto) {
    var res = [];
    var parrafos = texto.split(/\n/);
    for (var i = 0; i < parrafos.length; i++) {
      var p = parrafos[i].trim();
      if (!p) { res.push({ gap: true }); continue; }
      // Encabezados y medicamentos de receta ("1.- NOMBRE...") en negritas azules
      var neg = esEncabezado(p) || /^\d+\.-\s/.test(p) || (compacto && p.length < 40 && /:$/.test(p));
      var vineta = /^[-•]\s/.test(p);
      var ls = partirLinea(p.split(/\s+/), vineta ? ancho - 10 : ancho, neg ? medirB : medir);
      for (var j = 0; j < ls.length; j++) {
        res.push({ text: ls[j], justify: j < ls.length - 1, bold: neg, sangria: vineta && j > 0 ? 10 : 0 });
      }
      // En listas (compacto) los renglones van seguidos; sólo la línea en blanco separa
      res.push(compacto ? { parEnd: true, cero: true } : { parEnd: true });
    }
    // sin espacios al final
    while (res.length && (res[res.length - 1].gap || res[res.length - 1].parEnd)) res.pop();
    return res;
  }

  /* medir(texto, tamaño, negrita) -> ancho en pt
     Regresa { formato, fontSize, pages: [ { items: [...] } ] }
     item: {type:'text', text, x, y, size, bold, color, align, w, justify}
           {type:'firma'|'nombre', x, y, w, h}  (y = borde superior; text y = línea base) */
  function calcular(opts, medir) {
    var F = formato(opts.tamano);
    var titulo = String(opts.titulo || '').trim();
    var cuerpo = limpiarTexto(opts.texto, titulo);
    var fecha = String(opts.fechaTexto || '').trim();
    var avail = F.bottom - F.top;

    function medidas(f, il) {
      var lh = f * (il || INTERLINEADO);
      var m = function (s) { return medir(s, f, false); };
      var mb = function (s) { return medir(s, f + 1.5, true); };
      var titLines = titulo ? partirLinea(titulo.split(/\s+/), F.w, mb) : [];
      var mB = function (s) { return medir(s, f, true); };
      var body = renglones(cuerpo, F.w, m, mB, opts.compacto);
      var firmaH = F.firmaW * FIRMA_RATIO;
      // Nombre del médico bajo la firma: el mismo del membrete, más grande que el texto
      var NOMBRE_DR = f * 0.9;
      var cabecera = (fecha ? f + f * 2.2 : 0) + (titLines.length ? titLines.length * (f + 1.5) * 1.4 + f * 1.8 : 0);
      var bodyH = 0;
      // Un renglón en blanco entre párrafos (ej. después de "A quien corresponda:")
      body.forEach(function (r) { bodyH += r.gap ? (opts.compacto ? lh * 0.5 : 0) : r.parEnd ? (r.cero ? 0 : lh * 0.75) : lh; });
      var firmaBloque = f * 1.0 + firmaH + NOMBRE_DR + 4;
      return { f: f, lh: lh, nombreDr: NOMBRE_DR, titLines: titLines, body: body, firmaH: firmaH,
               cabecera: cabecera, bodyH: bodyH, firmaBloque: firmaBloque,
               total: cabecera + bodyH + firmaBloque };
    }

    // 1º intenta con interlineado 1.5 bajando la letra; si no cabe,
    // aprieta un poco el interlineado antes de recurrir a una 2ª hoja
    var M = null;
    var interlineados = opts.compacto ? [1.5, 1.3] : [INTERLINEADO, 1.45];  // listas: renglones más juntos
    if (opts.compacto) {
      // Listas: primero la letra más grande posible, juntando renglones si hace falta
      buscarL:
      for (var f2 = F.fMax; f2 >= F.fMin - 0.001; f2 -= 0.25) {
        for (var n2 = 0; n2 < interlineados.length; n2++) {
          M = medidas(Math.round(f2 * 100) / 100, interlineados[n2]);
          if (M.total <= avail) break buscarL;
        }
      }
    } else {
      buscar:
      for (var n = 0; n < interlineados.length; n++) {
        for (var f = F.fMax; f >= F.fMin - 0.001; f -= 0.25) {
          M = medidas(Math.round(f * 100) / 100, interlineados[n]);
          if (M.total <= avail) break buscar;
        }
      }
    }
    var unaHoja = M.total <= avail;
    // Si de todos modos van a ser 2 hojas, mejor una letra más cómoda de leer
    if (!unaHoja) M = medidas(Math.round((F.fMax + F.fMin) / 2 * 4) / 4, opts.compacto ? 1.4 : INTERLINEADO);
    var pages = [];
    var page = { items: [] };
    pages.push(page);

    var y = F.top + (unaHoja ? Math.max(0, (avail - M.total) * F.vAlign) : 0);
    var fz = M.f;

    if (fecha) {
      page.items.push({ type: 'text', text: fecha, x: F.x, y: y + fz, size: fz, bold: false,
                        color: '#111111', align: 'right', w: F.w });
      y += fz + fz * 2.2;   // aire entre la fecha y el título
    }
    M.titLines.forEach(function (t) {
      page.items.push({ type: 'text', text: t, x: F.x, y: y + fz + 1.5, size: fz + 1.5, bold: true,
                        color: AZUL, align: 'center', w: F.w });
      y += (fz + 1.5) * 1.4;
    });
    if (M.titLines.length) y += fz * 1.8;

    // Si va a ocupar 2 hojas, reservar lugar para el número de página
    var limite = unaHoja ? F.bottom : F.bottom - 12;
    for (var i = 0; i < M.body.length; i++) {
      var r = M.body[i];
      if (r.gap) { if (opts.compacto) y += M.lh * 0.5; continue; }
      if (r.parEnd) { if (!r.cero) y += M.lh * 0.75; continue; }
      // ¿Quedan pocos renglones? que la firma no quede sola en otra hoja
      var restantes = 0;
      for (var k = i; k < M.body.length; k++) if (M.body[k].text) restantes++;
      var necesita = restantes <= 2 ? restantes * M.lh + M.firmaBloque : M.lh;
      if (y + Math.min(necesita, limite - F.top) > limite && page.items.length) {
        page = { items: [] }; pages.push(page); y = F.top;
      }
      page.items.push({ type: 'text', text: r.text, x: F.x + (r.sangria || 0), y: y + fz, size: fz, bold: !!r.bold,
                        color: r.bold ? AZUL : '#111111', align: 'left', w: F.w - (r.sangria || 0), justify: r.justify });
      y += M.lh;
    }

    // Firma a la derecha, debajo del texto
    if (y + M.firmaBloque > limite) { page = { items: [] }; pages.push(page); y = F.top; }
    y += fz * 1.0;
    var fx = F.x + F.w - F.firmaW - 6;
    page.items.push({ type: 'firma', x: fx, y: y, w: F.firmaW, h: M.firmaH });
    var nh = M.nombreDr, nw = nh * NOMBRE_RATIO;
    var nx = Math.min(fx + F.firmaW / 2 - nw / 2, F.x + F.w - nw);
    page.items.push({ type: 'nombre', x: nx, y: y + M.firmaH + 2, w: nw, h: nh });

    if (pages.length > 1) {
      pages.forEach(function (p, n) {
        p.items.push({ type: 'text', text: 'Página ' + (n + 1) + ' de ' + pages.length, x: F.x,
                       y: F.bottom + 2, size: 7, bold: false, color: '#666666', align: 'center', w: F.w });
      });
    }
    return { formato: F, fontSize: fz, pages: pages };
  }

  return { FORMATOS: FORMATOS, formato: formato, limpiarTexto: limpiarTexto, calcular: calcular };
});
