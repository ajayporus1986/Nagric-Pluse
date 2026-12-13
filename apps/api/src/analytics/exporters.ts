/**
 * Zero-dependency Multi-Format BI Report Exporters (`CSV`, `XLSX`, `PDF`, `JSON`).
 *
 * Generates real binary `.xlsx` (OOXML STORE ZIP with `[Content_Types].xml`,
 * `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/worksheets/sheet1.xml`)
 * and real binary `.pdf` (PDF 1.4 with clean Helvetica monospace table layout)
 * without external binary dependencies or temp files.
 */
import { crc32 } from 'node:zlib';

function escapeXml(v: string): string {
  return v
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapePdfText(v: string): string {
  // Strip non-ASCII cleanly for built-in PDF Helvetica Base14 fallback while preserving printable text.
  return v.replace(/[^\x20-\x7E]/g, ' ').replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

/** Exports tabular rows to RFC 4180 UTF-8 CSV. */
export function buildCsvReport(headers: string[], rows: Array<Array<string | number | boolean | null>>): string {
  const esc = (v: unknown) => `"${String(v ?? '').replaceAll('"', '""')}"`;
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

/** Builds an uncompressed OOXML `.xlsx` ZIP workbook readable in Excel & LibreOffice Calc. */
export function buildXlsxReport(sheetName: string, headers: string[], rows: Array<Array<string | number | boolean | null>>): Buffer {
  const allRows = [headers, ...rows];
  const colName = (idx: number): string => {
    let n = idx + 1;
    let out = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  };
  const sheetRowsXml = allRows
    .map((r, rIdx) => {
      const cells = r
        .map((val, cIdx) => {
          const ref = `${colName(cIdx)}${rIdx + 1}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}" t="n"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(String(val ?? ''))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rIdx + 1}">${cells}</row>`;
    })
    .join('');

  const safeSheet = escapeXml(sheetName.slice(0, 31));
  const files: Array<{ name: string; content: Buffer }> = [
    {
      name: '[Content_Types].xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
          `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
          `<Default Extension="xml" ContentType="application/xml"/>` +
          `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
          `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
          `</Types>`,
        'utf8'
      )
    },
    {
      name: '_rels/.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
          `</Relationships>`,
        'utf8'
      )
    },
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
          `<sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
        'utf8'
      )
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
          `</Relationships>`,
        'utf8'
      )
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRowsXml}</sheetData></worksheet>`,
        'utf8'
      )
    }
  ];

  // Assemble clean ZIP archive (STORE compression method 0 with accurate CRC32).
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.content) >>> 0;
    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0, 6);
    localHdr.writeUInt16LE(0, 8);
    localHdr.writeUInt16LE(0, 10);
    localHdr.writeUInt16LE(0, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(f.content.length, 18);
    localHdr.writeUInt32LE(f.content.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    const cdirHdr = Buffer.alloc(46);
    cdirHdr.writeUInt32LE(0x02014b50, 0);
    cdirHdr.writeUInt16LE(20, 4);
    cdirHdr.writeUInt16LE(20, 6);
    cdirHdr.writeUInt16LE(0, 8);
    cdirHdr.writeUInt16LE(0, 10);
    cdirHdr.writeUInt16LE(0, 12);
    cdirHdr.writeUInt16LE(0, 14);
    cdirHdr.writeUInt32LE(crc, 16);
    cdirHdr.writeUInt32LE(f.content.length, 20);
    cdirHdr.writeUInt32LE(f.content.length, 24);
    cdirHdr.writeUInt16LE(nameBuf.length, 28);
    cdirHdr.writeUInt16LE(0, 30);
    cdirHdr.writeUInt16LE(0, 32);
    cdirHdr.writeUInt16LE(0, 34);
    cdirHdr.writeUInt16LE(0, 36);
    cdirHdr.writeUInt32LE(0, 38);
    cdirHdr.writeUInt32LE(offset, 42);

    localParts.push(localHdr, nameBuf, f.content);
    centralParts.push(cdirHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + f.content.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/** Builds a valid single-page/multi-line PDF 1.4 summary report. */
export function buildPdfReport(title: string, subtitle: string, lines: string[]): Buffer {
  const displayLines = [
    `BT /F1 14 Tf 40 760 Td (${escapePdfText(title)}) Tj ET`,
    `BT /F1 9 Tf 40 742 Td (${escapePdfText(subtitle)}) Tj ET`
  ];
  let y = 716;
  for (const line of lines.slice(0, 48)) {
    displayLines.push(`BT /F1 9 Tf 40 ${y} Td (${escapePdfText(line.slice(0, 110))}) Tj ET`);
    y -= 14;
  }
  const streamBody = displayLines.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(streamBody, 'utf8')} >> stream\n${streamBody}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj\n'
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += obj;
  }
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    out += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}
