import { jsPDF } from 'jspdf';
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from 'docx';
import PptxGenJS from 'pptxgenjs';
import type { PresentationData } from '../types/learning';

function safeFileSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'study-export'
  );
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stripMarkdownToPlain(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''))
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
}

export function exportToTXT(title: string, content: string, subtitle?: string) {
  const header = [
    title,
    subtitle ? subtitle : '',
    '='.repeat(Math.min(title.length + 6, 72)),
    '',
  ]
    .filter((line, idx) => idx !== 1 || Boolean(line))
    .join('\n');
  const blob = new Blob([`${header}${stripMarkdownToPlain(content)}\n`], {
    type: 'text/plain;charset=utf-8',
  });
  triggerDownload(blob, `${safeFileSlug(title)}.txt`);
}

export function exportToPDF(title: string, content: string, subtitle?: string) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const marginX = 48;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const usableWidth = pageWidth - marginX * 2;
  let y = 56;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 52) {
      doc.addPage();
      y = 54;
    }
  };

  // Title banner
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(29, 78, 216);
  const titleLines = doc.splitTextToSize(title, usableWidth);
  doc.text(titleLines, marginX, y);
  y += titleLines.length * 22 + 4;

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    const subLines = doc.splitTextToSize(subtitle, usableWidth);
    doc.text(subLines, marginX, y);
    y += subLines.length * 14 + 10;
  }

  doc.setDrawColor(226, 232, 240);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 18;

  const rawLines = content.split('\n');
  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      y += 8;
      continue;
    }
    if (/^#{1,3}\s+/.test(trimmed)) {
      const headingText = trimmed.replace(/^#{1,3}\s+/, '');
      ensureSpace(28);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      const wrapped = doc.splitTextToSize(headingText, usableWidth);
      doc.text(wrapped, marginX, y);
      y += wrapped.length * 17 + 6;
    } else if (/^[-*•]\s+/.test(trimmed)) {
      const bulletText = `•  ${stripMarkdownToPlain(trimmed.replace(/^[-*•]\s+/, ''))}`;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.5);
      doc.setTextColor(30, 41, 59);
      const wrapped = doc.splitTextToSize(bulletText, usableWidth - 12);
      ensureSpace(wrapped.length * 15 + 4);
      doc.text(wrapped, marginX + 8, y);
      y += wrapped.length * 15 + 3;
    } else {
      const clean = stripMarkdownToPlain(trimmed);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10.5);
      doc.setTextColor(30, 41, 59);
      const wrapped = doc.splitTextToSize(clean, usableWidth);
      ensureSpace(wrapped.length * 15 + 6);
      doc.text(wrapped, marginX, y);
      y += wrapped.length * 15 + 5;
    }
  }

  doc.save(`${safeFileSlug(title)}.pdf`);
}

export async function exportToDOCX(title: string, content: string, subtitle?: string) {
  const paragraphs: Paragraph[] = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 140 },
    }),
  ];

  if (subtitle) {
    paragraphs.push(
      new Paragraph({
        children: [new TextRun({ text: subtitle, italics: true, color: '64748B', size: 20 })],
        spacing: { after: 240 },
      })
    );
  }

  const lines = content.split('\n');
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('### ')) {
      paragraphs.push(
        new Paragraph({
          text: trimmed.replace(/^###\s+/, ''),
          heading: HeadingLevel.HEADING_3,
          spacing: { before: 180, after: 80 },
        })
      );
    } else if (trimmed.startsWith('## ')) {
      paragraphs.push(
        new Paragraph({
          text: trimmed.replace(/^##\s+/, ''),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 220, after: 100 },
        })
      );
    } else if (trimmed.startsWith('# ')) {
      paragraphs.push(
        new Paragraph({
          text: trimmed.replace(/^#\s+/, ''),
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 260, after: 120 },
        })
      );
    } else if (/^[-*•]\s+/.test(trimmed)) {
      paragraphs.push(
        new Paragraph({
          text: stripMarkdownToPlain(trimmed.replace(/^[-*•]\s+/, '')),
          bullet: { level: 0 },
          spacing: { after: 60 },
        })
      );
    } else {
      paragraphs.push(
        new Paragraph({
          children: [new TextRun({ text: stripMarkdownToPlain(trimmed), size: 22 })],
          spacing: { after: 120 },
        })
      );
    }
  }

  const document = new Document({
    sections: [{ properties: {}, children: paragraphs }],
  });

  const blob = await Packer.toBlob(document);
  triggerDownload(blob, `${safeFileSlug(title)}.docx`);
}

export async function exportPresentationToPPTX(deck: PresentationData) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.deckTitle;

  // Title slide
  const cover = pptx.addSlide();
  cover.background = { color: '0F172A' };
  cover.addText(deck.deckTitle, {
    x: 0.8,
    y: 2.0,
    w: 11.6,
    h: 1.5,
    fontSize: 34,
    bold: true,
    color: 'FFFFFF',
    fontFace: 'Calibri',
  });
  if (deck.subtitle) {
    cover.addText(deck.subtitle, {
      x: 0.8,
      y: 3.6,
      w: 11.0,
      h: 1.0,
      fontSize: 18,
      color: '93C5FD',
      fontFace: 'Calibri',
    });
  }

  for (const s of deck.slides) {
    const slide = pptx.addSlide();
    slide.background = { color: 'F8FAFC' };
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: 13.33,
      h: 0.9,
      fill: { color: '1D4ED8' },
    });
    slide.addText(`${s.slideNumber}. ${s.title}`, {
      x: 0.6,
      y: 0.15,
      w: 12.1,
      h: 0.6,
      fontSize: 22,
      bold: true,
      color: 'FFFFFF',
      fontFace: 'Calibri',
    });

    const bulletObjects = s.bullets.map((b) => ({
      text: b,
      options: { bullet: true, fontSize: 16, color: '1E293B', paraSpaceAfter: 10 },
    }));

    slide.addText(bulletObjects, {
      x: 0.7,
      y: 1.3,
      w: 11.8,
      h: 4.8,
      valign: 'top',
      fontFace: 'Calibri',
    });

    if (s.visualIdea) {
      slide.addText(`Visual cue: ${s.visualIdea}`, {
        x: 0.7,
        y: 6.4,
        w: 11.8,
        h: 0.5,
        fontSize: 11,
        italic: true,
        color: '64748B',
        fontFace: 'Calibri',
      });
    }

    if (s.speakerNotes) {
      slide.addNotes(s.speakerNotes);
    }
  }

  await pptx.writeFile({ fileName: `${safeFileSlug(deck.deckTitle)}.pptx` });
}

export async function exportMarkdownAsPPTX(title: string, content: string, subtitle?: string) {
  const sections = content
    .split(/\n(?=#{1,3}\s+)/)
    .map((block) => block.trim())
    .filter(Boolean);

  const slides = sections.slice(0, 12).map((sec, idx) => {
    const lines = sec.split('\n').map((l) => l.trim()).filter(Boolean);
    const heading = lines[0].replace(/^#{1,3}\s+/, '') || `Section ${idx + 1}`;
    const bullets = lines
      .slice(1)
      .map((l) => stripMarkdownToPlain(l.replace(/^[-*•]\s+/, '')))
      .filter(Boolean)
      .slice(0, 6);
    return {
      slideNumber: idx + 1,
      title: heading,
      bullets: bullets.length > 0 ? bullets : [stripMarkdownToPlain(sec).slice(0, 260)],
      speakerNotes: '',
      visualIdea: '',
    };
  });

  await exportPresentationToPPTX({
    deckTitle: title,
    subtitle: subtitle || 'Universal AI Learning Assistant Export',
    slides:
      slides.length > 0
        ? slides
        : [
            {
              slideNumber: 1,
              title,
              bullets: [stripMarkdownToPlain(content).slice(0, 400)],
              speakerNotes: '',
              visualIdea: '',
            },
          ],
  });
}

export function exportAudioWav(base64Audio: string, title: string) {
  const binary = atob(base64Audio);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: 'audio/wav' });
  triggerDownload(blob, `${safeFileSlug(title)}.wav`);
}

export function exportSvgDiagram(svgMarkup: string, title: string) {
  const clean = sanitizeSvg(svgMarkup);
  if (!clean) return;
  const blob = new Blob([clean], { type: 'image/svg+xml;charset=utf-8' });
  triggerDownload(blob, `${safeFileSlug(title)}-diagram.svg`);
}

export function exportDataUrlImage(dataUrl: string, title: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  const ext = dataUrl.includes('image/png')
    ? 'png'
    : dataUrl.includes('image/webp')
      ? 'webp'
      : 'jpg';
  a.download = `${safeFileSlug(title)}.${ext}`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function sanitizeSvg(svg: string | undefined | null): string {
  if (!svg || !svg.trim()) return '';
  const match = svg.match(/<svg[\s\S]*<\/svg>/i);
  if (!match) return '';
  return match[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .replace(/href\s*=\s*["']\s*(?:https?:|data:)[^"']*["']/gi, '');
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function shareSummaryText(title: string, text: string): Promise<'shared' | 'copied'> {
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({ title, text: text.slice(0, 4000) });
      return 'shared';
    } catch {
      // Fallback to clipboard if user cancels or iframe restricts Web Share
    }
  }
  await copyToClipboard(`${title}\n\n${text}`);
  return 'copied';
}
