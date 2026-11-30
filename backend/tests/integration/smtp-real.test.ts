import { randomUUID } from 'node:crypto';
import { SmtpSender } from '../../src/modules/notifications/senders/smtp.sender';

/**
 * Dialogue SMTP complet avec un serveur de messagerie réel et indépendant (Mailpit, lancé en service par la CI
 * ou par `docker compose up -d mailpit`). Activé par SMTP_TEST_HOST ; la lecture se fait via l'API HTTP de Mailpit.
 */
const host = process.env['SMTP_TEST_HOST'];
const api = process.env['MAILPIT_API'] ?? 'http://localhost:8025';
const maybe = host ? describe : describe.skip;

interface MailpitMessage { ID: string; Subject: string; To: { Address: string }[]; From: { Address: string } }

async function find(to: string): Promise<MailpitMessage | undefined> {
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
    const body = (await res.json()) as { messages: MailpitMessage[] };
    if (body.messages.length > 0) return body.messages[0];
    await new Promise((r) => setTimeout(r, 250));
  }
  return undefined;
}

maybe('SmtpSender contre un vrai serveur SMTP (Mailpit)', () => {
  const sender = new SmtpSender({ host: host ?? 'localhost', port: Number(process.env['SMTP_TEST_PORT'] ?? 1025), secure: false, from: 'Hôpital <no-reply@hopital.test>' });
  afterAll(() => sender.close());

  it('livre un message complet : expéditeur, destinataire, objet et corps accentués', async () => {
    const to = `real-${randomUUID().slice(0, 8)}@mail.test`;
    await sender.send({ to, subject: 'Rappel de votre rendez-vous', body: 'Rappel : vous avez rendez-vous le mardi à 09:00. Cordialement, l\'équipe de l\'hôpital.' });
    const msg = await find(to);
    expect(msg).toBeDefined();
    expect(msg!.Subject).toBe('Rappel de votre rendez-vous');
    expect(msg!.From.Address).toBe('no-reply@hopital.test');
    const full = (await (await fetch(`${api}/api/v1/message/${msg!.ID}`)).json()) as { Text: string };
    expect(full.Text).toContain('rendez-vous le mardi à 09:00');
  });

  it('refuse une adresse invalide avant tout envoi réseau', async () => {
    await expect(sender.send({ to: 'pas une adresse', body: 'x' })).rejects.toThrow('Adresse e-mail invalide');
  });
});
