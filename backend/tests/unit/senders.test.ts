import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SMTPServer } from 'smtp-server';
import { loadEnv } from '../../src/config/env';
import { createLogger } from '../../src/core/logger/logger';
import { createSenders } from '../../src/modules/notifications/senders/factory';
import { SmtpSender } from '../../src/modules/notifications/senders/smtp.sender';
import { TwilioSmsSender, toE164 } from '../../src/modules/notifications/senders/twilio.sender';
import { LogSender } from '../../src/modules/notifications/services/log.sender';

describe('SmtpSender (serveur SMTP local réel)', () => {
  let server: SMTPServer;
  let port: number;
  const received: { from: string; to: string[]; data: string; user?: string }[] = [];

  beforeAll(async () => {
    server = new SMTPServer({
      authOptional: false,
      allowInsecureAuth: true,
      disabledCommands: ['STARTTLS'],
      onAuth(auth, _s, cb) {
        if (auth.username === 'user' && auth.password === 'secret') cb(null, { user: auth.username });
        else cb(new Error('Identifiants refusés'));
      },
      onData(stream, session, cb) {
        const chunks: Buffer[] = [];
        stream.on('data', (c: Buffer) => chunks.push(c));
        stream.on('end', () => {
          received.push({ from: session.envelope.mailFrom ? session.envelope.mailFrom.address : '', to: session.envelope.rcptTo.map((r) => r.address), data: Buffer.concat(chunks).toString(), user: (session.user as string | undefined) });
          cb();
        });
      },
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const config = () => ({ host: '127.0.0.1', port, secure: false, user: 'user', pass: 'secret', from: 'Hôpital <no-reply@hopital.test>' });

  it('envoie un e-mail authentifié avec objet et corps', async () => {
    const sender = new SmtpSender(config());
    await sender.send({ to: 'patient@mail.test', subject: 'Rappel de votre rendez-vous', body: 'Rappel : rendez-vous le 3 juin à 09:00.' });
    sender.close();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ from: 'no-reply@hopital.test', to: ['patient@mail.test'], user: 'user' });
    expect(received[0]!.data).toContain('Subject: Rappel de votre rendez-vous');
    expect(received[0]!.data).toContain('rendez-vous le 3 juin');
  });

  it('refuse de mauvais identifiants et une adresse invalide (dont injection d\'en-tête)', async () => {
    const bad = new SmtpSender({ ...config(), pass: 'faux' });
    await expect(bad.send({ to: 'a@b.fr', body: 'x' })).rejects.toThrow();
    bad.close();
    const ok = new SmtpSender(config());
    await expect(ok.send({ to: 'pas-une-adresse', body: 'x' })).rejects.toThrow('invalide');
    await expect(ok.send({ to: 'a@b.fr\r\nBcc: autre@x.fr', body: 'x' })).rejects.toThrow('invalide');
    ok.close();
    expect(received).toHaveLength(1);
  });

  it('échoue proprement quand le serveur est injoignable', async () => {
    const down = new SmtpSender({ ...config(), port: 1 });
    await expect(down.send({ to: 'a@b.fr', body: 'x' })).rejects.toThrow();
    down.close();
  });
});

describe('TwilioSmsSender (passerelle HTTP locale)', () => {
  let server: Server;
  let baseUrl: string;
  const calls: { url: string; auth?: string; form: URLSearchParams }[] = [];
  let status = 201;

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        calls.push({ url: req.url ?? '', auth: req.headers.authorization, form: new URLSearchParams(body) });
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(status === 201 ? { sid: 'SM1' } : { code: 21211, message: 'Numéro +33612345678 invalide' }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  const sender = () => new TwilioSmsSender({ accountSid: 'AC123', authToken: 'tok', from: '+15005550006', baseUrl });

  it('normalise le numéro et appelle l\'API avec authentification Basic', async () => {
    status = 201;
    await sender().send({ to: '+33 6 12 34 56 78', body: 'Rappel de rendez-vous' });
    expect(calls[0]!.url).toBe('/2010-04-01/Accounts/AC123/Messages.json');
    expect(calls[0]!.auth).toBe(`Basic ${Buffer.from('AC123:tok').toString('base64')}`);
    expect(Object.fromEntries(calls[0]!.form)).toEqual({ To: '+33612345678', From: '+15005550006', Body: 'Rappel de rendez-vous' });
  });

  it('remonte une erreur sans divulguer le contenu de la réponse (numéro)', async () => {
    status = 400;
    const err = await sender().send({ to: '+33612345678', body: 'x' }).catch((e: Error) => e);
    expect((err as Error).message).toBe('Passerelle SMS : HTTP 400 (code 21211)');
    expect((err as Error).message).not.toContain('33612345678');
  });

  it('rejette un numéro non international sans appeler l\'API', async () => {
    const before = calls.length;
    await expect(sender().send({ to: '0612345678', body: 'x' })).rejects.toThrow('invalide');
    expect(calls).toHaveLength(before);
    expect(toE164('(+33) 6.12.34.56.78')).toBe('+33612345678');
  });
});

describe('configuration des canaux', () => {
  const base = { DATABASE_URL: 'postgresql://x', JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString('base64') };
  it('par défaut : canaux « journal », rien n\'est envoyé', () => {
    const env = loadEnv(base);
    expect(env.NOTIFY_EMAIL_DRIVER).toBe('log');
    const senders = createSenders({ email: { driver: 'log' }, sms: { driver: 'log' } }, createLogger('silent'));
    expect(senders.every((s) => s instanceof LogSender)).toBe(true);
  });
  it('exige les paramètres du fournisseur choisi', () => {
    expect(() => loadEnv({ ...base, NOTIFY_EMAIL_DRIVER: 'smtp' })).toThrow(/SMTP_HOST[\s\S]*SMTP_FROM/);
    expect(() => loadEnv({ ...base, NOTIFY_EMAIL_DRIVER: 'smtp', SMTP_HOST: 'h', SMTP_FROM: 'f@x.fr', SMTP_USER: 'u' })).toThrow(/SMTP_PASSWORD/);
    expect(() => loadEnv({ ...base, NOTIFY_SMS_DRIVER: 'twilio' })).toThrow(/TWILIO_ACCOUNT_SID/);
    expect(loadEnv({ ...base, NOTIFY_EMAIL_DRIVER: 'smtp', SMTP_HOST: 'h', SMTP_FROM: 'f@x.fr' }).SMTP_PORT).toBe(587);
  });
  it('construit les vrais canaux quand ils sont configurés', () => {
    const senders = createSenders(
      { email: { driver: 'smtp', host: 'h', port: 25, secure: false, from: 'f@x.fr' }, sms: { driver: 'twilio', accountSid: 'AC', authToken: 't', from: '+1500' } },
      createLogger('silent'),
    );
    expect(senders[0]).toBeInstanceOf(SmtpSender);
    expect(senders[1]).toBeInstanceOf(TwilioSmsSender);
    (senders[0] as SmtpSender).close();
  });
});
