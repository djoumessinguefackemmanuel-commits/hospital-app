import type { PrismaClient } from '@prisma/client';
import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import type { AuditWriter, ContactDirectory, EncounterLookup, PatientDirectory, StaffContact, StaffDirectory } from './shared/contracts';
import type { UnitOfWork } from './shared/contracts';
import type { Cache } from './core/cache/cache';
import { EventBus } from './core/events/event-bus';
import type { Logger } from './core/logger/logger';
import { createErrorHandler, createMiddlewares, notFoundHandler, requestContext } from './core/middlewares';
import { JwtService } from './core/security/jwt';
import { createAuthModule } from './modules/auth';
import { PrismaAuthRepository, type AuthRepository } from './modules/auth/repositories/auth.repository';
import { createAdmissionModule, PrismaAdmissionRepository } from './modules/admission';
import type { AdmissionRepository } from './modules/admission/repositories/admission.repository';
import { createConsultationModule, PrismaConsultationRepository } from './modules/consultation';
import type { ConsultationRepository } from './modules/consultation/repositories/consultation.repository';
import { createNotificationsModule, PrismaNotificationRepository, type NotificationSender } from './modules/notifications';
import type { NotificationRepository } from './modules/notifications/repositories/notification.repository';
import { createPatientModule, PrismaPatientRepository } from './modules/patients';
import type { PatientRepository } from './modules/patients/repositories/patient.repository';
import { createPharmacieModule, PrismaPharmacieRepository } from './modules/pharmacie';
import type { PharmacieRepository } from './modules/pharmacie/repositories/pharmacie.repository';
import { createLaboratoireModule, PrismaLaboratoireRepository } from './modules/laboratoire';
import type { LaboratoireRepository } from './modules/laboratoire/repositories/laboratoire.repository';
import { createUrgencesModule, PrismaUrgencesRepository } from './modules/urgences';
import type { UrgencesRepository } from './modules/urgences/repositories/urgences.repository';
import { createHospitalisationModule, PrismaHospitalisationRepository } from './modules/hospitalisation';
import type { HospitalisationRepository } from './modules/hospitalisation/repositories/hospitalisation.repository';
import { createPersonnelModule, PrismaPersonnelRepository } from './modules/personnel';
import type { PersonnelRepository } from './modules/personnel/repositories/personnel.repository';
import { createParametrageModule } from './modules/parametrage';
import { PrismaParametrageRepository, type ParametrageRepository } from './modules/parametrage/repositories/parametrage.repository';

export interface AppDeps {
  logger: Logger;
  bus: EventBus;
  uow: UnitOfWork;
  cache: Cache;
  audit: AuditWriter;
  jwtSecret: string;
  encryptionKey: string;
  corsOrigins: string[];
  /** Dépôts : Prisma en production, doublures en mémoire dans les tests. */
  authRepo: AuthRepository;
  parametrageRepo: ParametrageRepository;
  patientRepo: PatientRepository;
  consultationRepo: ConsultationRepository;
  notificationRepo: NotificationRepository;
  admissionRepo: AdmissionRepository;
  personnelRepo: PersonnelRepository;
  hospitalisationRepo: HospitalisationRepository;
  urgencesRepo: UrgencesRepository;
  laboratoireRepo: LaboratoireRepository;
  pharmacieRepo: PharmacieRepository;
  /** Canaux d'envoi réels ; par défaut un canal « journal » qui n'envoie rien. */
  senders?: NotificationSender[];
}

export function prismaRepositories(prisma: PrismaClient) {
  return { authRepo: new PrismaAuthRepository(prisma), parametrageRepo: new PrismaParametrageRepository(prisma), patientRepo: new PrismaPatientRepository(prisma), consultationRepo: new PrismaConsultationRepository(prisma), notificationRepo: new PrismaNotificationRepository(prisma), admissionRepo: new PrismaAdmissionRepository(prisma), personnelRepo: new PrismaPersonnelRepository(prisma), hospitalisationRepo: new PrismaHospitalisationRepository(prisma), urgencesRepo: new PrismaUrgencesRepository(prisma), laboratoireRepo: new PrismaLaboratoireRepository(prisma), pharmacieRepo: new PrismaPharmacieRepository(prisma) };
}

/**
 * Racine de composition : seul endroit où les modules sont branchés entre eux
 * (jamais d'import direct d'un module vers un autre, docs/00-conventions.md §5).
 */
export function buildApp(deps: AppDeps): Express {
  return buildContainer(deps).app;
}

export function buildContainer(deps: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(cors({ origin: deps.corsOrigins, credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(requestContext);

  const jwt = new JwtService(deps.jwtSecret);

  const parametrage = createParametrageModule({
    repo: deps.parametrageRepo,
    uow: deps.uow,
    events: deps.bus,
    bus: deps.bus,
    cache: deps.cache,
  });
  const auth = createAuthModule({
    repo: deps.authRepo,
    uow: deps.uow,
    events: deps.bus,
    settings: parametrage.service,
    cache: deps.cache,
    jwt,
    encryptionKey: deps.encryptionKey,
  });

  const patient = createPatientModule({
    repo: deps.patientRepo,
    uow: deps.uow,
    events: deps.bus,
    settings: parametrage.service,
    encryptionKey: deps.encryptionKey,
  });

  // Contrat PatientDirectory : branché ici pour que consultation n'importe jamais patients.
  const patientDirectory: PatientDirectory = {
    isAccessible: async (patientId, actor) => {
      const p = await deps.patientRepo.findById(patientId);
      if (!p || p.etablissementId !== actor.etablissementId || !p.active || p.mergedIntoId) return false;
      return p.confidentiality === 'NORMAL' || actor.permissions.includes('PATIENT_DOSSIER_READ_RESTRICTED');
    },
  };
  const consultation = createConsultationModule({
    repo: deps.consultationRepo,
    uow: deps.uow,
    events: deps.bus,
    bus: deps.bus,
    settings: parametrage.service,
    access: auth.access,
    patients: patientDirectory,
  });

  const contactDirectory: ContactDirectory = {
    getContact: async (patientId, etablissementId) => {
      let p = await deps.patientRepo.findById(patientId);
      if (p?.mergedIntoId) p = await deps.patientRepo.findById(p.mergedIntoId); // suit un dossier fusionné
      if (!p || p.etablissementId !== etablissementId) return null;
      return { email: p.email ?? undefined, phone: p.phone ?? undefined };
    },
  };
  const personnel = createPersonnelModule({ repo: deps.personnelRepo });
  /**
   * Agents à prévenir pour une permission : comptes actifs (module auth) + profil de contact (module personnel).
   * Sans profil : e-mail du compte. Profil avec alertes coupées : agent ignoré. Adresse d'alerte du profil prioritaire.
   */
  const staffDirectory: StaffDirectory = {
    contactsWithPermission: async (permission, etablissementId) => {
      const users = await auth.userDirectory.activeUsersWithPermission(permission, etablissementId);
      const profiles = new Map((await personnel.service.profilesFor(users.map((u) => u.userId), etablissementId)).map((p) => [p.userId, p]));
      return users.flatMap<StaffContact>((u) => {
        const p = profiles.get(u.userId);
        if (!p) return [{ userId: u.userId, email: u.email, channels: ['EMAIL'] }];
        if (!p.alertsEnabled) return [];
        return [{ userId: u.userId, email: p.alertEmail ?? u.email, phone: p.phone, channels: p.channels }];
      });
    },
    contactForUser: async (userId, etablissementId) => {
      const u = await auth.userDirectory.findActiveUser(userId, etablissementId);
      if (!u) return null;
      const [p] = await personnel.service.profilesFor([userId], etablissementId);
      if (!p) return { userId, email: u.email, channels: ['EMAIL'] };
      return p.alertsEnabled ? { userId, email: p.alertEmail ?? u.email, phone: p.phone, channels: p.channels } : null;
    },
  };
  const notifications = createNotificationsModule({
    repo: deps.notificationRepo,
    bus: deps.bus,
    settings: parametrage.service,
    contacts: contactDirectory,
    staff: staffDirectory,
    logger: deps.logger,
    senders: deps.senders,
  });

  const admission = createAdmissionModule({
    repo: deps.admissionRepo,
    uow: deps.uow,
    events: deps.bus,
    bus: deps.bus,
    settings: parametrage.service,
    patients: patientDirectory,
    appointments: {
      findForCheckIn: async (appointmentId, etablissementId) => {
        const a = await deps.consultationRepo.findAppointment(appointmentId);
        return a && a.etablissementId === etablissementId ? { patientId: a.patientId, startsAt: a.startsAt, status: a.status } : null;
      },
    },
  });

  const hospitalisation = createHospitalisationModule({ repo: deps.hospitalisationRepo, uow: deps.uow, events: deps.bus, bus: deps.bus, settings: parametrage.service });

  const urgences = createUrgencesModule({ repo: deps.urgencesRepo, uow: deps.uow, events: deps.bus, bus: deps.bus, patients: patientDirectory, settings: parametrage.service });

  const encounters: EncounterLookup = {
    belongsTo: async (type, id, patientId, etablissementId) => {
      const e = type === 'CONSULTATION' ? await deps.consultationRepo.findAppointment(id) : type === 'STAY' ? await deps.hospitalisationRepo.findStay(id) : await deps.urgencesRepo.find(id);
      return !!e && e.etablissementId === etablissementId && e.patientId === patientId;
    },
  };
  const pharmacie = createPharmacieModule({ repo: deps.pharmacieRepo, uow: deps.uow, events: deps.bus, bus: deps.bus, patients: patientDirectory, encounters, settings: parametrage.service });
  const laboratoire = createLaboratoireModule({
    repo: deps.laboratoireRepo,
    uow: deps.uow,
    events: deps.bus,
    bus: deps.bus,
    patients: patientDirectory,
    demographics: {
      get: async (patientId, etablissementId) => {
        const p = await deps.patientRepo.findById(patientId);
        return p && p.etablissementId === etablissementId ? { birthDate: p.birthDate, sex: p.sex, lastName: p.lastName, firstName: p.firstName, mrn: p.mrn } : null;
      },
    },
    encounters,
    settings: parametrage.service,
  });

  const middlewares = createMiddlewares({
    jwt,
    access: auth.access,
    settings: parametrage.service,
    audit: deps.audit,
    cache: deps.cache,
    logger: deps.logger,
  });

  // Limite globale par IP, en amont de tout le reste.
  app.use(middlewares.rateLimit({ name: 'global', windowSec: 60, max: 600 }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/v1/auth', auth.createRouter(middlewares));
  app.use('/api/v1/patients', patient.createRouter(middlewares));
  app.use('/api/v1/admissions', admission.createRouter(middlewares));
  app.use('/api/v1/consultation', consultation.createRouter(middlewares));
  app.use('/api/v1/notifications', notifications.createRouter(middlewares));
  app.use('/api/v1/urgences', urgences.createRouter(middlewares));
  app.use('/api/v1/laboratoire', laboratoire.createRouter(middlewares));
  app.use('/api/v1/pharmacie', pharmacie.createRouter(middlewares));
  app.use('/api/v1/hospitalisation', hospitalisation.createRouter(middlewares));
  app.use('/api/v1/personnel', personnel.createRouter(middlewares));
  app.use('/api/v1/parametrage', parametrage.createRouter(middlewares));

  app.use(notFoundHandler);
  app.use(createErrorHandler(deps.logger));
  return { app, notifications: notifications.service, admission: admission.service, urgences: urgences.service, laboratoire: laboratoire.service };
}
