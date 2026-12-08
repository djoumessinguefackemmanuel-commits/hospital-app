# Notifications : brancher un fournisseur réel

Par défaut (`NOTIFY_EMAIL_DRIVER=log`, `NOTIFY_SMS_DRIVER=log`) rien n'est envoyé : une ligne de journal avec destinataire masqué.
Les secrets vivent uniquement dans les variables d'environnement (jamais dans le dépôt ni dans le module `parametrage`).

## Essai local sans aucun compte (e-mail)
`docker compose up -d mailpit` lance une boîte mail de développement qui capture tout (interface : http://localhost:8025).
```
NOTIFY_EMAIL_DRIVER=smtp
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_FROM="Hôpital <no-reply@hopital.local>"
```

## E-mail (SMTP)
Fonctionne avec tout fournisseur SMTP : Mailtrap (bac à sable, rien n'est livré), Brevo, Amazon SES, Mailjet, serveur interne.

```
NOTIFY_EMAIL_DRIVER=smtp
SMTP_HOST=sandbox.smtp.mailtrap.io
SMTP_PORT=587
SMTP_USER=...        SMTP_PASSWORD=...
SMTP_FROM="Hôpital <no-reply@votre-domaine.tld>"
```
En production, STARTTLS est exigé par défaut (`SMTP_REQUIRE_TLS`). Port 465 : `SMTP_SECURE=true`.
Prérequis délivrabilité : SPF, DKIM et DMARC sur le domaine d'expédition.

## SMS (Twilio)
```
NOTIFY_SMS_DRIVER=twilio
TWILIO_ACCOUNT_SID=AC...   TWILIO_AUTH_TOKEN=...   TWILIO_FROM=+1...
```
Les numéros patients sont normalisés au format international E.164 ; un numéro national (`06…`) est refusé.
Un autre fournisseur se branche en implémentant `NotificationSender` (voir `src/modules/notifications/senders/`).

## Tester contre les vrais fournisseurs
Trois niveaux, du moins au plus engageant :

1. **Chaque push (CI)** : `tests/integration/smtp-real.test.ts` dialogue en SMTP avec un vrai serveur indépendant (Mailpit, lancé comme service du workflow) et relit le message livré. Localement : `docker compose up -d mailpit` puis `SMTP_TEST_HOST=localhost npx jest tests/integration/smtp-real.test.ts`.
2. **À la demande, sans coût** : le workflow GitHub « provider-smoke » (onglet Actions → Run workflow) envoie un message d'essai avec VOS identifiants. Ajoutez d'abord dans *Settings → Secrets and variables → Actions* : `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`. Avec Mailtrap (bac à sable) rien n'est livré à un vrai destinataire ; avec les **identifiants d'essai** Twilio (*Account → API keys & tokens → Test credentials*) et `TWILIO_FROM=+15005550006`, l'API répond 201 sans envoyer ni facturer de SMS.
3. **Avant la production** : même workflow avec les identifiants réels et votre propre adresse/numéro (un SMS réel est facturé).

Le même essai se lance à la main : `SMTP_HOST=… SMOKE_EMAIL_TO=… npm run smoke:providers` (aucun secret n'est affiché).

### Pas à pas : lancer l'essai avec vos identifiants (à faire par vous, je n'y ai pas accès)
1. Sur GitHub : dépôt → *Settings* → *Secrets and variables* → *Actions* → *New repository secret*. Créez un secret par ligne :
   `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` — et, pour le SMS, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`.
   Pour un premier essai gratuit : Mailtrap *Email Testing* (identifiants dans *Inboxes → SMTP Settings*) et les *Test credentials* Twilio avec `TWILIO_FROM=+15005550006`.
2. Onglet *Actions* → workflow **provider-smoke** → *Run workflow* → renseignez `email_to` (votre adresse) et/ou `sms_to` (votre numéro au format +33…).
3. Lisez le résultat du job : `E-mail : OK (v***@…)` / `SMS : OK (+33*****…)`. Un échec affiche la cause (authentification, numéro non vérifié…), jamais le secret.
4. Ne collez jamais ces valeurs dans une conversation, un ticket ou le dépôt ; en production elles vivent dans les variables d'environnement du serveur (`SMTP_*`, `TWILIO_*`, `NOTIFY_EMAIL_DRIVER=smtp`, `NOTIFY_SMS_DRIVER=twilio`).

## Vérifier avant la mise en service
1. Essai à blanc avec Mailtrap (e-mail) et un compte d'essai Twilio (numéro vérifié).
2. Vérifier la plage de silence (`notif.quiet_hours`) et les canaux actifs (`notif.channels.enabled`).
3. Conformité : le contenu est volontairement sans donnée médicale ; valider avec le DPO la base légale et le consentement aux rappels.
