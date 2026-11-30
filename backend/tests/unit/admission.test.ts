import { NoopUnitOfWork } from '../../src/core/database/prisma';
import type { AdmissionRecord } from '../../src/modules/admission/models/admission.model';
import type { AdmissionRepository } from '../../src/modules/admission/repositories/admission.repository';
import { AdmissionService } from '../../src/modules/admission/services/admission.service';

const NOW = new Date('2026-06-01T10:00:00Z');
const actor = { userId: 'u1', etablissementId: 'e1', permissions: [] as string[] };
const values: Record<string, unknown> = {
  'admission.reasons': ['CONSULTATION', 'URGENCE'], 'admission.destinations': ['CONSULTATION', 'URGENCES'], 'admission.required_documents': ['PIECE_IDENTITE'], 'admission.checkin_early_min': 120, 'admission.wait_target_min': { NORMAL: 60, URGENT: 15, VITAL: 0 },
};

function adm(over: Partial<AdmissionRecord> = {}): AdmissionRecord {
  return {
    id: 'a1', etablissementId: 'e1', reference: 'ADM-2026-000001', patientId: 'p1', appointmentId: null, reason: 'CONSULTATION', priority: 'NORMAL', status: 'WAITING', destination: null,
    documentsProvided: [], note: null, arrivedAt: NOW, orientedAt: null, orientedBy: null, closedAt: null, cancelReason: null, calledAt: null, callCount: 0, callLocation: null, alertedAt: null, createdBy: 'u1', ...over,
  };
}

function setup(opts: { stored?: AdmissionRecord; active?: AdmissionRecord | null; queue?: AdmissionRecord[]; appt?: { patientId: string; startsAt: Date; status: string } | null; accessible?: boolean } = {}) {
  const repo = {
    nextSequence: jest.fn(async () => 42), lockPatient: jest.fn(async () => undefined), findActiveForPatient: jest.fn(async () => opts.active ?? null),
    create: jest.fn(async (i) => adm({ ...i, id: 'new' })), findById: jest.fn(async () => opts.stored ?? null), transition: jest.fn(async () => true),
    queue: jest.fn(async () => opts.queue ?? []), list: jest.fn(async () => []), recordCall: jest.fn(async () => true), listUnalerted: jest.fn(async () => opts.queue ?? []), markAlerted: jest.fn(async () => true), listAlerted: jest.fn(async () => opts.queue ?? []), reassignPatient: jest.fn(async () => 1),
  };
  const events = { publish: jest.fn(async () => ({}) as never) };
  const settings = { get: jest.fn(async (c: string) => values[c]) };
  const patients = { isAccessible: jest.fn(async () => opts.accessible ?? true) };
  const appointments = { findForCheckIn: jest.fn(async () => (opts.appt === undefined ? null : opts.appt)) };
  const svc = new AdmissionService(repo as unknown as AdmissionRepository, new NoopUnitOfWork(), events, settings as never, patients, appointments, () => NOW);
  return { svc, repo, events, appointments };
}
const input = { patientId: 'p1', reason: 'CONSULTATION', priority: 'NORMAL' as const, documentsProvided: [] as string[] };

describe('AdmissionService — enregistrement', () => {
  it('crée l\'admission avec une référence annuelle, signale les pièces manquantes, publie patient.admitted', async () => {
    const { svc, events } = setup();
    const a = await svc.admit(input, actor);
    expect(a.reference).toBe('ADM-2026-000042');
    expect(a.missingDocuments).toEqual(['PIECE_IDENTITE']);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'patient.admitted' }), undefined);
  });
  it('refuse patient inaccessible, motif inconnu et admission déjà en cours', async () => {
    await expect(setup({ accessible: false }).svc.admit(input, actor)).rejects.toMatchObject({ code: 'patient_not_found' });
    await expect(setup().svc.admit({ ...input, reason: 'AUTRE' }, actor)).rejects.toMatchObject({ code: 'invalid_reason' });
    await expect(setup({ active: adm() }).svc.admit(input, actor)).rejects.toMatchObject({ code: 'admission_active' });
  });
  it('check-in avec rendez-vous : fenêtre d\'arrivée, patient et statut contrôlés', async () => {
    const inWindow = { patientId: 'p1', startsAt: new Date(NOW.getTime() + 30 * 60_000), status: 'BOOKED' };
    expect((await setup({ appt: inWindow }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).appointmentId).toBe('r1');
    const early = { ...inWindow, startsAt: new Date(NOW.getTime() + 5 * 3_600_000) };
    await expect(setup({ appt: early }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).rejects.toMatchObject({ code: 'checkin_too_early' });
    const old = { ...inWindow, startsAt: new Date(NOW.getTime() - 13 * 3_600_000) };
    await expect(setup({ appt: old }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).rejects.toMatchObject({ code: 'checkin_too_late' });
    await expect(setup({ appt: { ...inWindow, patientId: 'autre' } }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).rejects.toMatchObject({ code: 'appointment_not_found' });
    await expect(setup({ appt: null }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).rejects.toMatchObject({ code: 'appointment_not_found' });
    await expect(setup({ appt: { ...inWindow, status: 'CANCELLED' } }).svc.admit({ ...input, appointmentId: 'r1' }, actor)).rejects.toMatchObject({ code: 'appointment_not_booked' });
  });
});

describe('AdmissionService — orientation et clôture', () => {
  it('bloque l\'orientation sans pièces, sauf urgence ; accepte avec les pièces', async () => {
    await expect(setup({ stored: adm() }).svc.orient('a1', { destination: 'CONSULTATION', documentsProvided: [] }, actor)).rejects.toMatchObject({ code: 'documents_missing', extensions: { missingDocuments: ['PIECE_IDENTITE'] } });
    await expect(setup({ stored: adm({ priority: 'URGENT' }) }).svc.orient('a1', { destination: 'URGENCES', documentsProvided: [] }, actor)).resolves.toMatchObject({ status: 'ORIENTED' });
    const ok = await setup({ stored: adm() }).svc.orient('a1', { destination: 'CONSULTATION', documentsProvided: ['PIECE_IDENTITE'] }, actor);
    expect(ok).toMatchObject({ status: 'ORIENTED', destination: 'CONSULTATION', documentsProvided: ['PIECE_IDENTITE'] });
  });
  it('refuse destination inconnue, admission absente, d\'un autre établissement ou déjà orientée', async () => {
    await expect(setup({ stored: adm({ documentsProvided: ['PIECE_IDENTITE'] }) }).svc.orient('a1', { destination: 'MORGUE', documentsProvided: [] }, actor)).rejects.toMatchObject({ code: 'invalid_destination' });
    await expect(setup().svc.orient('a1', { destination: 'CONSULTATION', documentsProvided: [] }, actor)).rejects.toMatchObject({ status: 404 });
    await expect(setup({ stored: adm({ etablissementId: 'autre' }) }).svc.orient('a1', { destination: 'CONSULTATION', documentsProvided: [] }, actor)).rejects.toMatchObject({ status: 404 });
    await expect(setup({ stored: adm({ status: 'ORIENTED' }) }).svc.orient('a1', { destination: 'CONSULTATION', documentsProvided: [] }, actor)).rejects.toMatchObject({ code: 'admission_not_waiting' });
  });
  it('transitions concurrentes : la perdante reçoit un conflit', async () => {
    const { svc, repo } = setup({ stored: adm({ priority: 'URGENT' }) });
    repo.transition.mockResolvedValue(false);
    await expect(svc.orient('a1', { destination: 'URGENCES', documentsProvided: [] }, actor)).rejects.toMatchObject({ code: 'admission_not_waiting' });
    await expect(svc.cancel('a1', 'Erreur de saisie', actor)).rejects.toMatchObject({ code: 'admission_closed' });
    await expect(svc.complete('a1', actor)).rejects.toMatchObject({ code: 'admission_not_oriented' });
  });
  it('clôture et annulation publient/retournent le bon état', async () => {
    const { svc, events } = setup({ stored: adm({ status: 'ORIENTED' }) });
    expect((await svc.complete('a1', actor)).status).toBe('COMPLETED');
    expect((await svc.cancel('a1', 'Patient parti', actor)).cancelReason).toBe('Patient parti');
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'admission.cancelled' }), undefined);
  });
});

describe('AdmissionService — file d\'attente et fusion', () => {
  it('trie par priorité puis ancienneté, calcule l\'attente et les pièces manquantes', async () => {
    const t = (min: number) => new Date(NOW.getTime() - min * 60_000);
    const queue = [adm({ id: 'n-old', arrivedAt: t(50) }), adm({ id: 'v', priority: 'VITAL', arrivedAt: t(5) }), adm({ id: 'u', priority: 'URGENT', arrivedAt: t(10), documentsProvided: ['PIECE_IDENTITE'] }), adm({ id: 'n-new', arrivedAt: t(20) })];
    const q = await setup({ queue }).svc.queue(undefined, 100, actor);
    expect(q.map((e) => e.id)).toEqual(['v', 'u', 'n-old', 'n-new']);
    expect(q[2]).toMatchObject({ waitingMinutes: 50, missingDocuments: ['PIECE_IDENTITE'] });
    expect(q[1]!.missingDocuments).toEqual([]);
  });
  it('liste et suit les dossiers fusionnés', async () => {
    const { svc, repo } = setup();
    await svc.list({}, 10, 0, actor);
    await svc.onPatientMerged({ eventId: 'e', type: 'patient.merged', occurredAt: '', data: { sourceId: 's', targetId: 't' } });
    expect(repo.reassignPatient).toHaveBeenCalledWith('s', 't');
  });
});

describe('AdmissionService — appel du patient', () => {
  it('appelle un patient en attente : trace et publie patient.called avec salle et urgence', async () => {
    const { svc, repo, events } = setup({ stored: adm({ priority: 'URGENT', callCount: 1 }) });
    const r = await svc.call('a1', 'Box 3', actor);
    expect(repo.recordCall).toHaveBeenCalledWith('a1', 'Box 3', NOW, undefined);
    expect(r).toMatchObject({ callCount: 2, callLocation: 'Box 3' });
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'patient.called', data: expect.objectContaining({ location: 'Box 3', urgent: true, attempt: 2 }) }), undefined);
  });
  it('refuse l\'appel d\'un patient qui n\'est plus en attente, ou introuvable', async () => {
    const { svc, repo } = setup({ stored: adm() });
    repo.recordCall.mockResolvedValue(false);
    await expect(svc.call('a1', 'Box 3', actor)).rejects.toMatchObject({ code: 'admission_not_waiting' });
    await expect(setup().svc.call('a1', 'Box 3', actor)).rejects.toMatchObject({ status: 404 });
  });
  it('écran : références seulement, appelés en tête, orientés exclus', async () => {
    const t = (min: number) => new Date(NOW.getTime() - min * 60_000);
    const queue = [adm({ id: 'x', reference: 'R1', arrivedAt: t(30) }), adm({ id: 'y', reference: 'R2', arrivedAt: t(5), calledAt: NOW, callLocation: 'Box 1' }), adm({ id: 'z', reference: 'R3', status: 'ORIENTED' })];
    const d = await setup({ queue }).svc.display(actor);
    expect(d.map((e) => e.reference)).toEqual(['R2', 'R1']);
    expect(d[0]).toEqual({ reference: 'R2', priority: 'NORMAL', status: 'WAITING', waitingMinutes: 5, called: true, location: 'Box 1' });
    expect(JSON.stringify(d)).not.toContain('patientId');
  });
});

describe('AdmissionService — durées cibles et alertes', () => {
  const t = (min: number) => new Date(NOW.getTime() - min * 60_000);
  it('la file indique cible et dépassement selon la priorité (orientés non comptés)', async () => {
    const queue = [adm({ id: 'a', arrivedAt: t(50) }), adm({ id: 'b', arrivedAt: t(75) }), adm({ id: 'c', priority: 'URGENT', arrivedAt: t(20) }), adm({ id: 'd', arrivedAt: t(200), status: 'ORIENTED' })];
    const q = await setup({ queue }).svc.queue(undefined, 100, actor);
    const by = Object.fromEntries(q.map((e) => [e.id, e]));
    expect(by['a']).toMatchObject({ waitTargetMin: 60, overdue: false, overdueByMin: 0 });
    expect(by['b']).toMatchObject({ overdue: true, overdueByMin: 15 });
    expect(by['c']).toMatchObject({ waitTargetMin: 15, overdue: true, overdueByMin: 5 });
    expect(by['d']).toMatchObject({ overdue: false });
  });
  it('checkWaitTargets publie une alerte par admission dépassée, une seule fois', async () => {
    const queue = [adm({ id: 'a', arrivedAt: t(50) }), adm({ id: 'b', arrivedAt: t(75) }), adm({ id: 'v', priority: 'VITAL', arrivedAt: t(1) })];
    const { svc, repo, events } = setup({ queue });
    expect(await svc.checkWaitTargets()).toBe(2);
    expect(events.publish).toHaveBeenCalledTimes(2);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'admission.wait_exceeded', data: expect.objectContaining({ priority: 'VITAL', targetMin: 0 }) }), undefined);
    repo.markAlerted.mockResolvedValue(false); // déjà alertée par une autre instance
    events.publish.mockClear();
    expect(await svc.checkWaitTargets()).toBe(0);
    expect(events.publish).not.toHaveBeenCalled();
  });
  it('liste les alertes en cours', async () => {
    expect(await setup({ queue: [adm({ alertedAt: NOW })] }).svc.alerts(actor)).toHaveLength(1);
  });
});
