import type { Channel, OutgoingMessage } from '../models/notification.model';

const SIGNATURE = 'Cordialement, l\'équipe de l\'hôpital.';

function when(startsAtIso: string, tz: string): string {
  const d = new Date(startsAtIso);
  const day = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(d);
  const time = new Intl.DateTimeFormat('fr-FR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(d);
  return `le ${day} à ${time}`;
}

/** Messages volontairement génériques : aucune donnée médicale ne transite par e-mail ou SMS. */
export function renderTemplate(template: string, channel: Channel, payload: Record<string, unknown>, tz: string): Omit<OutgoingMessage, 'to'> {
  const startsAt = String(payload['startsAt'] ?? '');
  const date = startsAt ? when(startsAt, tz) : 'à la date convenue';
  const text: Record<string, { subject: string; body: string }> = {
    'rdv.confirmation': { subject: 'Confirmation de votre rendez-vous', body: `Votre rendez-vous est confirmé ${date}.` },
    'rdv.reminder': { subject: 'Rappel de votre rendez-vous', body: `Rappel : vous avez rendez-vous ${date}.` },
    'admission.called': { subject: 'Vous êtes appelé(e)', body: `Votre tour est venu : merci de vous présenter à ${String(payload['location'] ?? 'l\'accueil')}.` },
    'admission.wait_exceeded': {
      subject: 'Attente dépassée en salle d\'attente',
      body: `Admission ${String(payload['reference'] ?? '')} (priorité ${String(payload['priority'] ?? '')}) : ${String(payload['waitingMinutes'] ?? '?')} min d'attente pour une cible de ${String(payload['targetMin'] ?? '?')} min.`,
    },
    'urgences.delay_exceeded': {
      subject: 'Urgences : délai dépassé',
      body: `Passage ${String(payload['reference'] ?? '')} : ${payload['kind'] === 'TRIAGE' ? 'attente de triage' : `attente du médecin (niveau ${String(payload['level'] ?? '?')})`} de ${String(payload['waitingMinutes'] ?? '?')} min pour une cible de ${String(payload['targetMin'] ?? '?')} min.`,
    },
    'labo.result_ready': { subject: 'Résultats de laboratoire disponibles', body: `Les résultats de la demande ${String(payload['reference'] ?? '')} sont validés et consultables dans le dossier.` },
    'labo.critical': { subject: 'Résultat critique à traiter', body: `Résultat critique sur la demande ${String(payload['reference'] ?? '')} : contactez le laboratoire sans attendre.` },
    'labo.corrected': { subject: 'Compte rendu de laboratoire corrigé', body: `Le compte rendu de la demande ${String(payload['reference'] ?? '')} a été corrigé : consultez la nouvelle version dans le dossier.` },
    'labo.critical_unack': { subject: 'Résultat critique non pris en compte', body: `Demande ${String(payload['reference'] ?? '')} : résultat critique sans accusé de réception depuis ${String(payload['waitingMinutes'] ?? '?')} min. Joignez le prescripteur.` },
    'pharma.to_validate': { subject: 'Ordonnance à valider', body: `Une nouvelle ordonnance (${String(payload['reference'] ?? '')}) attend la validation pharmaceutique.` },
    'pharma.rejected': { subject: 'Ordonnance refusée par la pharmacie', body: `L'ordonnance ${String(payload['reference'] ?? '')} a été refusée : consultez le motif dans le dossier.` },
    'pharma.countersign': { subject: 'Contre-signature requise', body: `Une dispensation de stupéfiant (ordonnance ${String(payload['reference'] ?? '')}) attend une contre-signature.` },
    'pharma.stock_low': { subject: 'Stock bas', body: `Stock bas : ${String(payload['name'] ?? '')} (${String(payload['total'] ?? '?')} restant, seuil ${String(payload['minStock'] ?? '?')}).` },
    'rdv.cancelled': { subject: 'Annulation de votre rendez-vous', body: `Votre rendez-vous prévu ${date} a été annulé. Contactez-nous pour en fixer un nouveau.` },
  };
  const t = text[template];
  if (!t) throw new Error(`Modèle inconnu : ${template}`);
  return channel === 'EMAIL' ? { subject: t.subject, body: `${t.body}\n\n${SIGNATURE}` } : { body: t.body };
}
