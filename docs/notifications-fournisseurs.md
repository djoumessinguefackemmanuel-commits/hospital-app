# Notifications : brancher un fournisseur réel

Par défaut (`NOTIFY_EMAIL_DRIVER=log`, `NOTIFY_SMS_DRIVER=log`) rien n'est envoyé : une ligne de journal avec destinataire masqué.
Les secrets vivent uniquement dans les variables d'environnement (jamais dans le dépôt ni dans le module `parametrage`).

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

## Vérifier avant la mise en service
1. Essai à blanc avec Mailtrap (e-mail) et un compte d'essai Twilio (numéro vérifié).
2. Vérifier la plage de silence (`notif.quiet_hours`) et les canaux actifs (`notif.channels.enabled`).
3. Conformité : le contenu est volontairement sans donnée médicale ; valider avec le DPO la base légale et le consentement aux rappels.
