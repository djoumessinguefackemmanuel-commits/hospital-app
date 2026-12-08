import type { UrgencesActor, VisitRecord, VisitStatus } from '../../src/modules/urgences/models/urgences.model';
import type { UrgencesRepository } from '../../src/modules/urgences/repositories/urgences.repository';
import { UrgencesService } from '../../src/modules/urgences/services/urgences.service';

const NOW = new Date('2026-06-01T10:00:00Z');
const t = (min: number) => new Date(NOW.getTime() - min * 60_000);
const actor: UrgencesActor = { userId: 'u1', etablissementId: 'e1', permissions: [] };
const visit = (over: Partial<VisitRecord> = {}): VisitRecord => ({
  id: 'v1', etablissementId: 'e1', reference: 'URG-2026-000001', patientId: 'p1', provisionalIdentity: null, complaint: 'douleur', vital: false, status: 'WAITING_TRIAGE',
  triageLevel: null, triagedAt: null, triagedBy: null, location: null, careStartedAt: null, careBy: null, outcome: null, outcomeNote: null, closedAt: null, closedBy: null,
  arrivedAt: t(5), triageAlertedAt: null, careAlertedAt: null, createdBy: 'u1', ...over,
});

function setup(opts: { visit?: VisitRecord; active?: VisitRecord[]; untriaged?: VisitRecord[]; awaiting?: VisitRecord[]; accessible?: boolean } = {}) {
  const repo = {
    nextSequence: jest.fn(async () => 42),
    create: jest.fn(async (i: Record<string, unknown>) => visit({ ...(i as Partial<VisitRecord>), id: 'new' })),
    find: jest.fn(async () => opts.visit ?? null),
    list: jest.fn(async () => []),
    listActive: jest.fn(async () => opts.active ?? []),
    applyTriage: jest.fn(async () => true),
    addTriage: jest.fn(async () => undefined),
    listTriages: jest.fn(async () => []),
    startCare: jest.fn(async () => true),
    close: jest.fn(async (_id: string, from: VisitStatus[]) => from.includes((opts.visit ?? visit()).status)),
    identify: jest.fn(async () => true),
    listUntriagedOverdue: jest.fn(async () => opts.untriaged ?? []),
    listAwaitingCare: jest.fn(async () => opts.awaiting ?? []),
    markTriageAlerted: jest.fn(async () => true),
    markCareAlerted: jest.fn(async () => true),
    reassignPatient: jest.fn(async () => 1),
  };
  const events = { publish: jest.fn(async () => undefined) };
  const uow = { run: async <T>(fn: (tx: unknown) => Promise<T>) => fn(undefined) };
  const patients = { isAccessible: jest.fn(async () => opts.accessible ?? true) };
  const values: Record<string, unknown> = { 'triage.target_delay_min': { '1': 0, '2': 10, '3': 30, '4': 60, '5': 120 }, 'urgences.triage_wait_max_min': 15 };
  const settings = { get: jest.fn(async (c: string) => values[c]) };
  const svc = new UrgencesService(repo as unknown as UrgencesRepository, uow as never, events as never, patients as never, settings as never, () => NOW);
  return { svc, repo, events, patients };
}

describe('UrgencesService — enregistrement', () => {
  it('passage normal : en attente de triage, référence séquentielle, pas d\'événement', async () => {
    const { svc, repo, events } = setup();
    await svc.register({ patientId: 'p1', complaint: 'Mal de ventre', vital: false }, actor);
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ reference: 'URG-2026-000042', status: 'WAITING_TRIAGE' }), undefined);
    expect(events.publish).not.toHaveBeenCalled();
  });
  it('arrivée vitale : triée d\'office niveau 1 au déchocage, identité provisoire acceptée, événement publié', async () => {
    const { svc, repo, events } = setup();
    await svc.register({ provisionalIdentity: 'Homme inconnu, 40 ans', complaint: 'Arrêt cardiaque', vital: true }, actor);
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ status: 'TRIAGED', triageLevel: 1, location: 'DECHOCAGE', provisionalIdentity: 'Homme inconnu, 40 ans' }), undefined);
    expect(repo.addTriage).toHaveBeenCalledWith(expect.objectContaining({ level: 1 }), undefined);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'emergency.triaged', data: expect.objectContaining({ level: 1, vital: true }) }), undefined);
  });
  it('refuse un dossier patient inaccessible', async () => {
    await expect(setup({ accessible: false }).svc.register({ patientId: 'p9', complaint: 'x y', vital: false }, actor)).rejects.toMatchObject({ code: 'patient_not_found' });
  });
});

describe('UrgencesService — triage, prise en charge, orientation', () => {
  it('triage puis re-triage tant que le médecin n\'a pas commencé ; refusé ensuite', async () => {
    const a = setup({ visit: visit() });
    const r = await a.svc.triage('v1', { level: 3, complaint: 'Fièvre', vitals: { temperature: 39 } }, actor);
    expect(r).toMatchObject({ status: 'TRIAGED', triageLevel: 3 });
    expect(a.events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'emergency.triaged' }), undefined);
    const b = setup({ visit: visit({ status: 'TRIAGED', triageLevel: 3, triagedAt: t(4) }) });
    expect((await b.svc.triage('v1', { level: 2, complaint: 'Aggravation', vitals: {} }, actor)).triagedAt).toEqual(t(4));
    await expect(setup({ visit: visit({ status: 'IN_CARE', triageLevel: 3 }) }).svc.triage('v1', { level: 2, complaint: 'x y', vitals: {} }, actor)).rejects.toMatchObject({ code: 'visit_not_triageable' });
  });
  it('prise en charge : seulement après triage', async () => {
    await expect(setup({ visit: visit() }).svc.takeCharge('v1', 'Box 2', actor)).rejects.toMatchObject({ code: 'visit_not_triaged' });
    const r = await setup({ visit: visit({ status: 'TRIAGED', triageLevel: 3 }) }).svc.takeCharge('v1', 'Box 2', actor);
    expect(r).toMatchObject({ status: 'IN_CARE', location: 'Box 2' });
  });
  it('hospitalisation : exige un patient identifié, publie patient.oriented avec la priorité du niveau', async () => {
    await expect(setup({ visit: visit({ status: 'IN_CARE', triageLevel: 2, patientId: null, provisionalIdentity: 'Inconnu' }) }).svc.orient('v1', { outcome: 'HOSPITALISATION' }, actor)).rejects.toMatchObject({ code: 'patient_unidentified' });
    const { svc, events } = setup({ visit: visit({ status: 'IN_CARE', triageLevel: 2 }) });
    await svc.orient('v1', { outcome: 'HOSPITALISATION' }, actor);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'patient.oriented', data: expect.objectContaining({ admissionId: 'v1', destination: 'HOSPITALISATION', priority: 'URGENT', source: 'URGENCES' }) }), undefined);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'emergency.closed' }), undefined);
  });
  it('retour à domicile : pas de demande de lit ; départ sans soin possible depuis l\'attente ; autre issue exige la prise en charge', async () => {
    const a = setup({ visit: visit({ status: 'IN_CARE', triageLevel: 4 }) });
    await a.svc.orient('v1', { outcome: 'HOME' }, actor);
    expect(a.events.publish).toHaveBeenCalledTimes(1);
    await expect(setup({ visit: visit() }).svc.orient('v1', { outcome: 'HOME' }, actor)).rejects.toMatchObject({ code: 'visit_not_orientable' });
    await expect(setup({ visit: visit() }).svc.orient('v1', { outcome: 'LEFT_WITHOUT_CARE' }, actor)).resolves.toMatchObject({ status: 'CLOSED', outcome: 'LEFT_WITHOUT_CARE' });
  });
  it('régularise l\'identité provisoire une seule fois ; passage d\'un autre établissement introuvable', async () => {
    const r = await setup({ visit: visit({ patientId: null, provisionalIdentity: 'Inconnu' }) }).svc.identify('v1', 'p5', actor);
    expect(r.patientId).toBe('p5');
    await expect(setup({ visit: visit() }).svc.identify('v1', 'p5', actor)).rejects.toMatchObject({ code: 'visit_already_identified' });
    await expect(setup({ visit: visit({ etablissementId: 'autre' }) }).svc.get('v1', actor)).rejects.toMatchObject({ status: 404 });
  });
});

describe('UrgencesService — tableau de bord et délais', () => {
  it('tableau : attente de triage en tête, puis niveau ; délais cible et dépassement ; sans identité', async () => {
    const active = [
      visit({ id: 'a', status: 'TRIAGED', triageLevel: 3, triagedAt: t(50) }), // cible 30 → +20
      visit({ id: 'b', status: 'WAITING_TRIAGE', arrivedAt: t(20), patientId: null, provisionalIdentity: 'Inconnu' }), // cible triage 15 → +5
      visit({ id: 'c', status: 'TRIAGED', triageLevel: 1, triagedAt: t(1), vital: true }), // cible 0 → +1
      visit({ id: 'd', status: 'IN_CARE', triageLevel: 2, triagedAt: t(100) }), // plus de délai suivi
    ];
    const rows = await setup({ active }).svc.board(actor);
    expect(rows.map((r) => r.id)).toEqual(['b', 'c', 'd', 'a']);
    expect(rows.find((r) => r.id === 'a')).toMatchObject({ targetMin: 30, overdue: true, overdueByMin: 20 });
    expect(rows.find((r) => r.id === 'b')).toMatchObject({ targetMin: 15, overdueByMin: 5, identified: false });
    expect(rows.find((r) => r.id === 'd')).toMatchObject({ targetMin: null, overdue: false });
    expect(JSON.stringify(rows)).not.toMatch(/Inconnu|douleur/);
  });
  it('checkDelays : une alerte par étape dépassée, rien pour les délais tenus, idempotent entre instances', async () => {
    const untriaged = [visit({ id: 'u1', arrivedAt: t(30) }), visit({ id: 'u2', arrivedAt: t(10) })];
    const awaiting = [visit({ id: 'w1', status: 'TRIAGED', triageLevel: 2, triagedAt: t(15) }), visit({ id: 'w2', status: 'TRIAGED', triageLevel: 4, triagedAt: t(15) })];
    const { svc, repo, events } = setup({ untriaged, awaiting });
    expect(await svc.checkDelays()).toBe(2); // u1 (30>15) et w1 (15>10)
    expect(repo.markTriageAlerted).toHaveBeenCalledTimes(1);
    expect(repo.markCareAlerted).toHaveBeenCalledTimes(1);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'emergency.delay_exceeded', data: expect.objectContaining({ kind: 'CARE', level: 2, targetMin: 10 }) }), undefined);
    repo.markTriageAlerted.mockResolvedValue(false);
    repo.markCareAlerted.mockResolvedValue(false);
    events.publish.mockClear();
    expect(await svc.checkDelays()).toBe(0);
    expect(events.publish).not.toHaveBeenCalled();
  });
  it('la fusion de dossiers rattache les passages', async () => {
    const { svc, repo } = setup();
    await svc.onPatientMerged({ eventId: 'x', type: 'patient.merged', occurredAt: '', data: { sourceId: 'p1', targetId: 'p2' } });
    expect(repo.reassignPatient).toHaveBeenCalledWith('p1', 'p2');
  });
});
