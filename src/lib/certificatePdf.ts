/**
 * One-page landscape PDF of a course certificate, built in the browser (nothing is uploaded).
 * jsPDF is loaded on demand. Text outside the built-in fonts' range is transliterated (see toPdfSafeText).
 */
import { toPdfSafeText } from './actionCardPdf';

export interface CertificatePdfInput {
  name: string;
  courseTitle: string;
  /** Pre-formatted, e.g. "14 October 2026". Empty hides the line. */
  issuedLabel: string;
  certificateId: string;
  /** Where anyone can check this certificate. */
  verifyUrl: string;
}

const NAVY: [number, number, number] = [30, 58, 138];
const INK: [number, number, number] = [15, 23, 42];
const MUTED: [number, number, number] = [100, 116, 139];
const GOLD: [number, number, number] = [217, 119, 6];
const GOLD_LIGHT: [number, number, number] = [244, 185, 66];

const W = 297;
const H = 210;

export function certificateFileName(courseTitle: string): string {
  const slug = toPdfSafeText(courseTitle).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `Certificate-${slug || 'course'}.pdf`;
}

export async function buildCertificatePdf(input: CertificatePdfInput) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });

  const name = toPdfSafeText(input.name).trim() || 'Course participant';
  const course = toPdfSafeText(input.courseTitle).trim();

  // Frame
  doc.setDrawColor(...NAVY).setLineWidth(1.4).rect(8, 8, W - 16, H - 16);
  doc.setDrawColor(...GOLD_LIGHT).setLineWidth(0.5).rect(11, 11, W - 22, H - 22);

  // Brand
  doc.setFont('helvetica', 'bold').setFontSize(17).setTextColor(...NAVY);
  doc.text('MY LEARNING', W / 2 - 1, 34, { align: 'right' });
  doc.setTextColor(...GOLD).text('LAUNCHPAD', W / 2 + 1, 34, { align: 'left' });

  doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...GOLD);
  doc.text('C E R T I F I C A T E   O F   C O M P L E T I O N', W / 2, 52, { align: 'center' });

  doc.setFont('helvetica', 'italic').setFontSize(13).setTextColor(...MUTED);
  doc.text('This is to certify that', W / 2, 68, { align: 'center' });

  // Name: shrink to fit one line
  const maxNameWidth = W - 60;
  let nameSize = 38;
  doc.setFont('helvetica', 'bold');
  while (nameSize > 16) {
    doc.setFontSize(nameSize);
    if (doc.getTextWidth(name) <= maxNameWidth) break;
    nameSize -= 1;
  }
  doc.setTextColor(...INK).text(name, W / 2, 90, { align: 'center' });
  doc.setDrawColor(...GOLD_LIGHT).setLineWidth(0.9).line(W / 2 - 22, 96, W / 2 + 22, 96);

  doc.setFont('helvetica', 'italic').setFontSize(13).setTextColor(...MUTED);
  doc.text('has successfully completed the course', W / 2, 110, { align: 'center' });

  // Course title: wrap to at most two lines, shrinking if needed
  let courseSize = 24;
  let lines: string[] = [course];
  doc.setFont('helvetica', 'bold');
  for (; courseSize >= 14; courseSize -= 1) {
    doc.setFontSize(courseSize);
    lines = doc.splitTextToSize(course, W - 70) as string[];
    if (lines.length <= 2) break;
  }
  doc.setTextColor(...NAVY).text(lines.slice(0, 2), W / 2, 126, { align: 'center', lineHeightFactor: 1.2 });

  // Footer facts
  const y = 168;
  doc.setDrawColor(226, 232, 240).setLineWidth(0.3).line(30, y - 10, W - 30, y - 10);
  doc.setFont('helvetica', 'bold').setFontSize(8).setTextColor(...MUTED);
  if (input.issuedLabel) doc.text('ISSUED ON', 40, y);
  doc.text('CERTIFICATE ID', W - 40, y, { align: 'right' });
  doc.setFont('helvetica', 'bold').setFontSize(11).setTextColor(...INK);
  if (input.issuedLabel) doc.text(toPdfSafeText(input.issuedLabel), 40, y + 7);
  doc.setFont('courier', 'bold').setFontSize(8.5).text(toPdfSafeText(input.certificateId), W - 40, y + 7, { align: 'right' });

  doc.setFont('helvetica', 'normal').setFontSize(8.5).setTextColor(...MUTED);
  doc.text(`Verify this certificate: ${toPdfSafeText(input.verifyUrl)}`, W / 2, 190, { align: 'center' });
  doc.setFont('helvetica', 'normal').setFontSize(8).text('MyLearningLaunchpad AI Leadership Academy', W / 2, 196, { align: 'center' });

  return { doc, nameFontSize: nameSize, courseFontSize: courseSize };
}

/** Browser download. Throws if PDF generation fails so the caller can show an error. */
export async function downloadCertificatePdf(input: CertificatePdfInput): Promise<void> {
  const { doc } = await buildCertificatePdf(input);
  doc.save(certificateFileName(input.courseTitle));
}
