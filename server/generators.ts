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
