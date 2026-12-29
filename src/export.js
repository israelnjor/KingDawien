'use strict';
// Report exporters with no external dependencies: CSV, Excel (.xlsx) and PDF.
const zlib = require('zlib');

const colFor = (c, row) => (row && row._pct && c.type === 'money') ? { ...c, type: 'pct' } : c;
const money = (v) => v == null || v === '' ? '' : Number(v).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function cellText(col, v) {
  if (v == null) return '';
  if (col.type === 'money') return typeof v === 'number' ? (v < 0 ? `(${money(-v)})` : money(v)) : String(v);
  if (col.type === 'pct') return typeof v === 'number' ? `${v.toFixed(1)}%` : String(v);
  if (col.type === 'number') return typeof v === 'number' ? v.toLocaleString('en-GH') : String(v);
  return String(v);
}

// ---------- CSV ----------
function toCSV(rep) {
  const esc = (s) => { s = String(s ?? ''); if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s))) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [[rep.title], [rep.subtitle || ''], []].map(r => r.map(esc).join(','));
  lines.push(rep.columns.map(c => esc(c.label)).join(','));
  for (const r of rep.rows) lines.push(rep.columns.map(c0 => { const c = colFor(c0, r); const v = r[c.key]; return esc(typeof v === 'number' && c.type !== 'number' ? v.toFixed(c.type === 'pct' ? 1 : 2) : v); }).join(','));
  return Buffer.from('﻿' + lines.join('\r\n'), 'utf8');
}

// ---------- XLSX (minimal OOXML in a zip) ----------
const xmlEsc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
function colName(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function toXLSX(rep) {
  // Styles: 0 default, 1 bold, 2 money, 3 bold money, 4 title, 5 header, 6 pct
  const rows = []; let r = 1;
  const cell = (c, ri, v, style, isNum) => isNum ? `<c r="${colName(c)}${ri}" s="${style}"><v>${v}</v></c>` : `<c r="${colName(c)}${ri}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(v)}</t></is></c>`;
  rows.push(`<row r="${r}">${cell(0, r, rep.title, 4)}</row>`); r++;
  if (rep.subtitle) { rows.push(`<row r="${r}">${cell(0, r, rep.subtitle, 0)}</row>`); r++; }
  r++;
  rows.push(`<row r="${r}">${rep.columns.map((c, i) => cell(i, r, c.label, 5)).join('')}</row>`); r++;
  for (const row of rep.rows) {
    const bold = ['total', 'grand', 'section', 'subtotal'].includes(row._type);
    rows.push(`<row r="${r}">${rep.columns.map((c0, i) => {
      const c = colFor(c0, row); const v = row[c.key];
      if (v == null || v === '') return '';
      if (typeof v === 'number' && ['money', 'number', 'pct'].includes(c.type)) return cell(i, r, c.type === 'pct' ? v / 100 : v, c.type === 'money' ? (bold ? 3 : 2) : c.type === 'pct' ? 6 : (bold ? 1 : 0), true);
      return cell(i, r, (i === 0 && row._indent ? '   '.repeat(row._indent) : '') + v, bold ? 1 : 0);
    }).join('')}</row>`); r++;
  }
  const widths = rep.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 0 ? 42 : c.type === 'money' ? 18 : 16}" customWidth="1"/>`).join('');
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="${rep.subtitle ? 4 : 3}" topLeftCell="A${rep.subtitle ? 5 : 4}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.00;(#,##0.00);\\-"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts><fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="14"/><color rgb="FF1B2A4A"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1B2A4A"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="7"><xf/><xf fontId="1" applyFont="1"/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" applyNumberFormat="1" applyFont="1"/><xf fontId="2" applyFont="1"/><xf fontId="3" fillId="2" applyFont="1" applyFill="1"/><xf numFmtId="165" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const sheetName = xmlEsc(rep.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': sheet, 'xl/styles.xml': styles,
  };
  return zip(files);
}

function zip(files) {
  const parts = [], central = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, 'utf8'); const comp = zlib.deflateRawSync(data); const crc = zlib.crc32(data) >>> 0; const nameBuf = Buffer.from(name);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(0, 10);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    parts.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(0, 12);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28); ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += 30 + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); const n = Object.keys(files).length;
  end.writeUInt16LE(n, 8); end.writeUInt16LE(n, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

// ---------- PDF (Helvetica, tabular, multi-page) ----------
// Helvetica glyph widths (1/1000 em) for ASCII 32..126.
const HW = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const HB = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
const ascii = (s) => String(s ?? '').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/₵/g, 'C').replace(/…/g, '...').replace(/×/g, 'x').replace(/[^\x20-\x7E]/g, '');
const width = (s, size, bold) => { let w = 0; for (const ch of s) { const c = ch.charCodeAt(0); w += (bold ? HB : HW)[c - 32] || 556; } return w * size / 1000; };
const pdfStr = (s) => '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')';
function fit(s, size, bold, max) { if (width(s, size, bold) <= max) return s; while (s.length > 1 && width(s + '..', size, bold) > max) s = s.slice(0, -1); return s + '..'; }

function toPDF(rep, meta = {}) {
  const landscape = rep.columns.length > 5;
  const W = landscape ? 842 : 595, H = landscape ? 595 : 842, M = 36;
  const usable = W - 2 * M;
  const firstW = Math.min(usable * 0.42, Math.max(150, usable - (rep.columns.length - 1) * 82));
  const otherW = rep.columns.length > 1 ? (usable - firstW) / (rep.columns.length - 1) : 0;
  const colX = rep.columns.map((c, i) => i === 0 ? M : M + firstW + (i - 1) * otherW);
  const colW = rep.columns.map((c, i) => i === 0 ? firstW : otherW);
  const pages = []; let ops = []; let y = 0; let pageNo = 0;
  const text = (x, yy, s, size = 8.5, bold = false, color = '0.11 0.16 0.29') => ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfStr(s)} Tj ET`);
  const rect = (x, yy, w, h, color) => ops.push(`${color} rg ${x} ${yy} ${w} ${h} re f`);
  const line = (x1, y1, x2, y2, color = '0.8 0.82 0.86', w = 0.5) => ops.push(`${color} RG ${w} w ${x1} ${y1} m ${x2} ${y2} l S`);
  const header = () => {
    pageNo++; ops = []; y = H - M;
    rect(0, H - 6, W, 6, '0.11 0.16 0.29');
    text(M, y - 10, ascii(meta.company || ''), 9, true, '0.35 0.4 0.5');
    text(M, y - 28, ascii(rep.title), 15, true);
    if (rep.subtitle) text(M, y - 42, ascii(rep.subtitle), 9, false, '0.35 0.4 0.5');
    y -= 60;
    rect(M, y - 4, usable, 16, '0.11 0.16 0.29');
    rep.columns.forEach((c, i) => { const s = fit(ascii(c.label), 8, true, colW[i] - 6); const right = c.type && c.type !== 'text' && c.type !== 'date'; text(right ? colX[i] + colW[i] - 3 - width(s, 8, true) : colX[i] + 3, y + 1, s, 8, true, '1 1 1'); });
    y -= 18;
  };
  const footer = () => {
    line(M, M - 4, W - M, M - 4);
    text(M, M - 16, ascii(`Generated ${meta.generated || ''}${meta.user ? ' by ' + meta.user : ''} - figures derived from posted ledger entries`), 7, false, '0.45 0.5 0.6');
    text(W - M - 40, M - 16, `Page ${pageNo}`, 7, false, '0.45 0.5 0.6');
    pages.push(ops.join('\n'));
  };
  header();
  for (const r of rep.rows) {
    if (y < M + 20) { footer(); header(); }
    const bold = ['total', 'grand', 'section', 'subtotal'].includes(r._type);
    if (r._type === 'section') rect(M, y - 4, usable, 14, '0.93 0.95 0.97');
    if (r._type === 'grand') rect(M, y - 4, usable, 14, '0.88 0.95 0.9');
    rep.columns.forEach((c0, i) => {
      const c = colFor(c0, r); let s = ascii(cellText(c, r[c.key]));
      if (!s) return;
      const right = c.type && c.type !== 'text' && c.type !== 'date';
      const indent = i === 0 && r._indent ? r._indent * 10 : 0;
      s = fit(s, 8.5, bold, colW[i] - 6 - indent);
      text(right ? colX[i] + colW[i] - 3 - width(s, 8.5, bold) : colX[i] + 3 + indent, y, s, 8.5, bold);
    });
    if (r._type === 'total' || r._type === 'grand') line(M, y + 10, W - M, y + 10, '0.55 0.6 0.7', 0.6);
    y -= 13;
  }
  if (rep.notes && rep.notes.length) { y -= 8; for (const n of rep.notes) { if (y < M + 20) { footer(); header(); } text(M, y, fit(ascii(n), 8, false, usable), 8, false, '0.35 0.4 0.5'); y -= 11; } }
  footer();

  // Assemble PDF objects.
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(null), pagesObj = add(null);
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = [];
  for (const content of pages) {
    const stream = zlib.deflateSync(Buffer.from(content, 'latin1'));
    const c = add({ stream, dict: `<< /Length ${stream.length} /Filter /FlateDecode >>` });
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${c} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title ${pdfStr(ascii(rep.title))} /Producer (Publishing House Accounts) >>`);
  const chunks = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')]; const offsets = []; let pos = chunks[0].length;
  objs.forEach((o, i) => {
    offsets.push(pos);
    let b;
    if (o && o.stream) b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o.dict}\nstream\n`, 'latin1'), o.stream, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    else b = Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
    chunks.push(b); pos += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

module.exports = { toCSV, toXLSX, toPDF, cellText };
