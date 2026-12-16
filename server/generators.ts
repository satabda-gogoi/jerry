import fs from 'node:fs';
import path from 'node:path';
import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import type { GeneratedArtifact } from '../shared/types.js';
import { getOutputsDir, ensureDirs } from './storage.js';

function slugify(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 48) || 'jerry-output'
  );
}

export interface DocSectionInput {
  heading?: string;
  body: string;
}

export async function generateWordDoc(params: {
  title: string;
  subtitle?: string;
  sections: DocSectionInput[];
}): Promise<GeneratedArtifact> {
  ensureDirs();
  const id = `art-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const fileName = `${slugify(params.title)}-${id.slice(-4)}.docx`;
  const filePath = path.join(getOutputsDir(), fileName);

  const children: Paragraph[] = [
    new Paragraph({
      text: params.title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 160 },
    }),
  ];

  if (params.subtitle) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({
            text: params.subtitle,
            italics: true,
            color: '6B655D',
            size: 22,
          }),
        ],
        spacing: { after: 240 },
      }),
    );
  }

  for (const sec of params.sections) {
    if (sec.heading) {
      children.push(
        new Paragraph({
          text: sec.heading,
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 200, after: 100 },
        }),
      );
    }
    const lines = sec.body.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: line.trim(), size: 22 })],
          spacing: { after: 120 },
        }),
      );
    }
  }

  const doc = new Document({
    creator: 'Jerry Agentic Studio',
    title: params.title,
    sections: [{ children }],
  });

  const buffer = await Packer.toBuffer(doc);
  fs.writeFileSync(filePath, buffer);

  return {
    id,
    title: params.title,
    kind: 'docx',
    fileName,
    sizeBytes: buffer.length,
    createdAt: new Date().toISOString(),
    previewSummary: `${params.sections.length} section(s) • Google Docs / Word (.docx)`,
  };
}

export async function generateExcelSheet(params: {
  title: string;
  sheetName?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean>>;
}): Promise<GeneratedArtifact> {
  ensureDirs();
  const id = `art-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const fileName = `${slugify(params.title)}-${id.slice(-4)}.xlsx`;
  const filePath = path.join(getOutputsDir(), fileName);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Jerry Agentic Studio';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet((params.sheetName || 'Sheet1').slice(0, 31));
  const headerRow = sheet.addRow(params.headers);
  headerRow.font = { bold: true, color: { argb: 'FF24211D' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF5E6D8' },
  };

  for (const row of params.rows) {
    sheet.addRow(row);
  }

  sheet.columns.forEach((col) => {
    col.width = 22;
  });

  await workbook.xlsx.writeFile(filePath);
  const stat = fs.statSync(filePath);

  return {
    id,
    title: params.title,
    kind: 'xlsx',
    fileName,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
    previewSummary: `${params.headers.length} columns × ${params.rows.length} rows • Google Sheets / Excel (.xlsx)`,
  };
}
