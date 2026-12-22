import PDFDocument from 'pdfkit';
import type { OrderRecord, ResultFlag } from '../models/laboratoire.model';

const FLAG: Record<ResultFlag, string> = { NORMAL: 'Normal', LOW: 'Bas', HIGH: 'Haut', CRITICAL_LOW: 'CRITIQUE (bas)', CRITICAL_HIGH: 'CRITIQUE (haut)' };
const fmt = (d: Date) => new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Paris' }).format(d);

/** Compte rendu d'analyses (PDF A4) : identité du patient, résultats interprétés, historique des corrections. */
export function renderReport(order: OrderRecord, patient: { lastName: string; firstName: string; mrn: string; birthDate: Date }, now: Date): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Compte rendu ${order.reference}`, Producer: 'HMS' } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(16).font('Helvetica-Bold').text('Compte rendu d\'analyses', { align: 'left' });
    doc.moveDown(0.5).fontSize(10).font('Helvetica');
    doc.text(`Demande : ${order.reference}    Priorité : ${order.priority}`);
    doc.text(`Patient : ${patient.lastName.toUpperCase()} ${patient.firstName}    Dossier : ${patient.mrn}    Né(e) le : ${new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC' }).format(patient.birthDate)}`);
    if (order.collectedAt) doc.text(`Prélevé le : ${fmt(order.collectedAt)}${order.sampleBarcode ? `    Échantillon : ${order.sampleBarcode}` : ''}`);
    if (order.validatedAt) doc.text(`Validé le : ${fmt(order.validatedAt)}${order.autoValidated ? ' (validation automatique)' : ''}`);
    doc.moveDown();

    const cols = [50, 230, 320, 380, 470];
    const row = (cells: string[], bold = false) => {
      const y = doc.y;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica');
      cells.forEach((c, i) => doc.text(c, cols[i]!, y, { width: (cols[i + 1] ?? 545) - cols[i]! - 5 }));
      doc.y = y + 16;
    };
    row(['Analyse', 'Résultat', 'Unité', 'Interprétation'], true);
    doc.moveTo(50, doc.y).lineTo(545, doc.y).stroke().moveDown(0.3);
    for (const i of order.items ?? []) {
      row([i.analyteName, i.value === null ? '—' : String(i.value), i.unit, i.flag ? FLAG[i.flag] : '—']);
      if (i.comment) doc.fontSize(9).fillColor('#444').text(`   ${i.comment}`, 50).fillColor('black').fontSize(10);
    }
    if (order.corrections?.length) {
      doc.moveDown().font('Helvetica-Bold').text('Corrections apportées après validation');
      doc.font('Helvetica');
      for (const c of order.corrections) doc.text(`${fmt(c.at)} — ${c.analyteCode} : ${c.oldValue} remplacé par ${c.newValue} (${c.reason})`);
    }
    doc.moveDown(2).fontSize(8).fillColor('#666').text(`Document édité le ${fmt(now)}. Confidentiel : secret médical.`);
    doc.end();
  });
}
