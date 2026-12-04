const PDFDocument = require('pdfkit');
const path = require('path');
const CartaLayout = require('../assets/carta-layout.js');

const ASSETS = path.join(process.cwd(), 'assets');
const IMG = {
  header: path.join(ASSETS, 'header.jpg'),
  footer: path.join(ASSETS, 'footer.jpg'),
  firma: path.join(ASSETS, 'firma.png'),
  nombre: path.join(ASSETS, 'nombre-dr.png'),
  receta: path.join(ASSETS, 'receta-libre-fondo-hq.jpg')
};

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const { nombre, fecha, titulo, texto, tamano, compacto } = req.body || {};
    const F = CartaLayout.formato(tamano);
    const doc = new PDFDocument({ size: [F.W, F.H], autoFirstPage: false, margin: 0,
      info: { Title: titulo || 'Carta médica', Author: 'Dr. Pablo Vidal González' } });

    const medir = (s, size, bold) => doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).widthOfString(s);
    const fechaTexto = fecha ? 'Ciudad de México, a ' + fecha : '';
    const L = CartaLayout.calcular({ tamano, titulo, texto, fechaTexto, compacto: !!compacto }, medir);

    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => {
      const archivo = 'Carta_' + String(nombre || 'DrVidal').replace(/[^\wÁÉÍÓÚÑáéíóúñ]+/g, '_') + '.pdf';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(archivo)}"`);
      res.send(Buffer.concat(chunks));
    });

    L.pages.forEach(page => {
      doc.addPage({ size: [F.W, F.H], margin: 0 });
      // Fondo: nunca se estira, siempre ocupa el tamaño exacto de la hoja
      if (F.fondo === 'receta') {
        doc.image(IMG.receta, 0, 0, { width: F.W, height: F.H });
      } else {
        doc.image(IMG.header, 0, 0, { width: F.W, height: F.headerH });
        doc.image(IMG.footer, 0, F.H - F.footerH, { width: F.W, height: F.footerH });
      }
      page.items.forEach(it => {
        if (it.type === 'firma' || it.type === 'nombre') {
          doc.image(IMG[it.type], it.x, it.y, { width: it.w, height: it.h });
          return;
        }
        doc.font(it.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(it.size).fillColor(it.color);
        const ancho = doc.widthOfString(it.text);
        // y del motor = línea base; pdfkit coloca el texto por su borde superior
        const top = it.y - (doc._font.ascender / 1000) * it.size;
        if (it.justify) {
          const espacios = (it.text.match(/ /g) || []).length;
          const extra = espacios ? Math.max(0, (it.w - ancho) / espacios) : 0;
          doc.text(it.text, it.x, top, { lineBreak: false, wordSpacing: extra });
        } else {
          let x = it.x;
          if (it.align === 'right') x = it.x + it.w - ancho;
          else if (it.align === 'center') x = it.x + (it.w - ancho) / 2;
          doc.text(it.text, x, top, { lineBreak: false });
        }
      });
    });
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
