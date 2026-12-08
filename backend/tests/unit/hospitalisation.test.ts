import type { BedRecord, BedStatus, HospiActor, StayRecord } from '../../src/modules/hospitalisation/models/hospitalisation.model';
import type { HospitalisationRepository } from '../../src/modules/hospitalisation/repositories/hospitalisation.repository';
import { HospitalisationService } from '../../src/modules/hospitalisation/services/hospitalisation.service';

const NOW = new Date('2026-06-01T10:00:00Z');
const actor: HospiActor = { userId: 'u1', etablissementId: 'e1', permissions: [] };
const bed = (over: Partial<BedRecord> = {}): BedRecord => ({ id: 'b1', etablissementId: 'e1', wardId: 'w1', roomId: 'r1', code: 'B1', status: 'AVAILABLE', ...over });
const stay = (over: Partial<StayRecord> = {}): StayRecord => ({
  id: 's1', etablissementId: 'e1', reference: 'HOSP-2026-000001', patientId: 'p1', admissionId: 'a1', priority: 'NORMAL', status: 'PENDING_BED', bedId: null,
  requestedAt: new Date(NOW.getTime() - 30 * 60_000), admittedAt: null, dischargedAt: null, dischargeReason: null, dischargeNote: null, dischargedBy: null, cancelReason: null, cancelledAt: null, ...over,
});

function setup(opts: { active?: Record<string, StayRecord[]>; stay?: StayRecord; beds?: BedRecord[]; pending?: StayRecord[]; cleaning?: boolean; existing?: StayRecord } = {}) {
  const beds = new Map((opts.beds ?? [bed()]).map((b) => [b.id, { ...b }]));
  const repo = {
    createWard: jest.fn(async (e: string, code: string, name: string) => ({ id: 'w1', etablissementId: e, code, name })),
    findWard: jest.fn(async () => ({ id: 'w1', etablissementId: 'e1', code: 'W', name: 'W' })),
    listWards: jest.fn(async () => []),
    createRoom: jest.fn(async (e: string, wardId: string, code: string) => ({ id: 'r1', etablissementId: e, wardId, code })),
    findRoom: jest.fn(async () => ({ id: 'r1', etablissementId: 'e1', wardId: 'w1', code: 'R' })),
    createBed: jest.fn(async (e: string, wardId: string, roomId: string, code: string) => bed({ wardId, roomId, code, etablissementId: e })),
    findBed: jest.fn(async (id: string) => beds.get(id) ?? null),
    listBeds: jest.fn(async () => [...beds.values()]),
    // transition conditionnelle fidèle à la base : ne réussit que depuis un statut attendu
    transitionBed: jest.fn(async (id: string, from: BedStatus[], to: BedStatus) => {
      const b = beds.get(id);
      if (!b || !from.includes(b.status)) return false;
      b.status = to;
      return true;
    }),
    occupancy: jest.fn(async () => []),
    nextSequence: jest.fn(async () => 7),
    findStay: jest.fn(async () => opts.stay ?? null),
    findStayByAdmission: jest.fn(async () => opts.existing ?? null),
    createStay: jest.fn(async () => null),
    listStays: jest.fn(async () => []),
    listPending: jest.fn(async () => opts.pending ?? []),
    assignStay: jest.fn(async () => true),
    moveStay: jest.fn(async () => true),
    dischargeStay: jest.fn(async () => true),
    addMovement: jest.fn(async () => undefined),
    listMovements: jest.fn(async () => []),
    listActiveByPatient: jest.fn(async (patientId: string) => opts.active?.[patientId] ?? []),
    cancelPending: jest.fn(async () => true),
    reassignPatient: jest.fn(async () => 1),
  };
  const events = { publish: jest.fn(async () => undefined) };
  const uow = { run: async <T>(fn: (tx: unknown) => Promise<T>) => fn(undefined) };
  const values: Record<string, unknown> = { 'hospi.cleaning_required': opts.cleaning ?? true, 'hospi.discharge_reasons': ['HOME', 'DECEASED'] };
  const settings = { get: jest.fn(async (code: string) => values[code]) };
  const svc = new HospitalisationService(repo as unknown as HospitalisationRepository, uow as never, events as never, settings as never, () => NOW);
  return { svc, repo, events, beds };
}

const oriented = (data: Record<string, unknown>) => ({ eventId: 'x', type: 'patient.oriented', occurredAt: '', etablissementId: 'e1', data });

describe('HospitalisationService — séjours', () => {
  it('une orientation vers l\'hospitalisation ouvre un séjour en attente de lit, référence séquentielle', async () => {
    const { svc, repo } = setup();
    await svc.onPatientOriented(oriented({ admissionId: 'a1', patientId: 'p1', destination: 'HOSPITALISATION', priority: 'URGENT' }));
    expect(repo.createStay).toHaveBeenCalledWith(expect.objectContaining({ reference: 'HOSP-2026-000007', patientId: 'p1', admissionId: 'a1', priority: 'URGENT' }), undefined);
  });
  it('ignore les autres destinations et les rejeux', async () => {
    const a = setup();
    await a.svc.onPatientOriented(oriented({ admissionId: 'a1', patientId: 'p1', destination: 'CONSULTATION' }));
    expect(a.repo.createStay).not.toHaveBeenCalled();
    const b = setup({ existing: stay() });
    await b.svc.onPatientOriented(oriented({ admissionId: 'a1', patientId: 'p1', destination: 'HOSPITALISATION' }));
    expect(b.repo.createStay).not.toHaveBeenCalled();
  });
  it('file d\'attente de lit : vital, urgent, normal puis ancienneté, avec minutes d\'attente', async () => {
    const t = (m: number) => new Date(NOW.getTime() - m * 60_000);
    const pending = [stay({ id: 'n1', requestedAt: t(90) }), stay({ id: 'u1', priority: 'URGENT', requestedAt: t(10) }), stay({ id: 'v1', priority: 'VITAL', requestedAt: t(5) }), stay({ id: 'n2', requestedAt: t(120) })];
    const r = await setup({ pending }).svc.pending(100, actor);
    expect(r.map((s) => s.id)).toEqual(['v1', 'u1', 'n2', 'n1']);
    expect(r[0]!.waitingMinutes).toBe(5);
  });
});

describe('HospitalisationService — affectation, transfert, sortie', () => {
  it('affecte un lit disponible : lit occupé, séjour admis, mouvement et événement', async () => {
    const { svc, repo, events, beds } = setup({ stay: stay() });
    const r = await svc.assign('s1', 'b1', actor);
    expect(r).toMatchObject({ status: 'ADMITTED', bedId: 'b1' });
    expect(beds.get('b1')!.status).toBe('OCCUPIED');
    expect(repo.addMovement).toHaveBeenCalledWith(expect.objectContaining({ type: 'ASSIGN', toBedId: 'b1' }), undefined);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'stay.bed_assigned' }), undefined);
  });
  it('refuse un lit déjà pris (le second candidat perd) et un séjour qui a déjà un lit', async () => {
    const { svc, events } = setup({ stay: stay(), beds: [bed({ status: 'OCCUPIED' })] });
    await expect(svc.assign('s1', 'b1', actor)).rejects.toMatchObject({ code: 'bed_unavailable' });
    expect(events.publish).not.toHaveBeenCalled();
    await expect(setup({ stay: stay({ status: 'ADMITTED', bedId: 'b9' }) }).svc.assign('s1', 'b1', actor)).rejects.toMatchObject({ code: 'stay_not_pending' });
  });
  it('isole les établissements : séjour ou lit d\'un autre établissement = introuvable', async () => {
    await expect(setup({ stay: stay({ etablissementId: 'autre' }) }).svc.assign('s1', 'b1', actor)).rejects.toMatchObject({ status: 404 });
    await expect(setup({ stay: stay(), beds: [bed({ etablissementId: 'autre' })] }).svc.assign('s1', 'b1', actor)).rejects.toMatchObject({ code: 'bed_not_found' });
  });
  it('transfert : nouveau lit occupé, ancien lit en nettoyage (ou disponible si nettoyage non exigé)', async () => {
    const beds = [bed({ id: 'old', status: 'OCCUPIED' }), bed({ id: 'new', code: 'B2' })];
    const a = setup({ stay: stay({ status: 'ADMITTED', bedId: 'old' }), beds });
    await a.svc.transfer('s1', { bedId: 'new', reason: 'Isolement' }, actor);
    expect([a.beds.get('old')!.status, a.beds.get('new')!.status]).toEqual(['CLEANING', 'OCCUPIED']);
    const b = setup({ stay: stay({ status: 'ADMITTED', bedId: 'old' }), beds: beds.map((x) => ({ ...x })), cleaning: false });
    await b.svc.transfer('s1', { bedId: 'new', reason: 'Isolement' }, actor);
    expect(b.beds.get('old')!.status).toBe('AVAILABLE');
    await expect(a.svc.transfer('s1', { bedId: 'old', reason: 'Retour' }, actor)).rejects.toMatchObject({ code: 'same_bed' });
  });
  it('sortie : motif contrôlé, lit libéré, événement stay.discharged', async () => {
    const { svc, events, beds } = setup({ stay: stay({ status: 'ADMITTED', bedId: 'b1' }), beds: [bed({ status: 'OCCUPIED' })] });
    await expect(svc.discharge('s1', { reason: 'AUTRE' }, actor)).rejects.toMatchObject({ code: 'invalid_discharge_reason' });
    const r = await svc.discharge('s1', { reason: 'HOME', note: 'RAS' }, actor);
    expect(r).toMatchObject({ status: 'DISCHARGED', dischargeReason: 'HOME' });
    expect(beds.get('b1')!.status).toBe('CLEANING');
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'stay.discharged' }), undefined);
    await expect(setup({ stay: stay() }).svc.discharge('s1', { reason: 'HOME' }, actor)).rejects.toMatchObject({ code: 'stay_not_admitted' });
  });
});

describe('HospitalisationService — statut des lits', () => {
  it('nettoyage → disponible autorisé ; lit occupé jamais modifiable à la main', async () => {
    const a = setup({ beds: [bed({ status: 'CLEANING' })] });
    expect((await a.svc.setBedStatus('b1', 'AVAILABLE', actor)).status).toBe('AVAILABLE');
    await expect(setup({ beds: [bed({ status: 'OCCUPIED' })] }).svc.setBedStatus('b1', 'OUT_OF_SERVICE', actor)).rejects.toMatchObject({ code: 'bed_occupied' });
    await expect(setup({ beds: [bed({ status: 'AVAILABLE' })] }).svc.setBedStatus('b1', 'AVAILABLE', actor)).rejects.toMatchObject({ code: 'bed_status_conflict' });
  });
  it('structure : chambre et lit exigent un parent de l\'établissement ; la fusion de dossiers rattache l\'historique', async () => {
    const { svc, repo } = setup();
    await svc.createRoom({ wardId: 'w1', code: 'R1' }, actor);
    await svc.createBed({ roomId: 'r1', code: 'B9' }, actor);
    expect(repo.createBed).toHaveBeenCalledWith('e1', 'w1', 'r1', 'B9');
    repo.findWard.mockResolvedValueOnce({ id: 'w1', etablissementId: 'autre', code: 'W', name: 'W' });
    await expect(svc.createRoom({ wardId: 'w1', code: 'R2' }, actor)).rejects.toMatchObject({ code: 'ward_not_found' });
    await svc.onPatientMerged({ eventId: 'x', type: 'patient.merged', occurredAt: '', data: { sourceId: 'p1', targetId: 'p2' } });
    expect(repo.reassignPatient).toHaveBeenCalledWith('p1', 'p2', false, undefined);
  });
});

describe('HospitalisationService — fusion de dossiers avec séjours actifs', () => {
  const merged = { eventId: 'x', type: 'patient.merged', occurredAt: '', data: { sourceId: 'p1', targetId: 'p2' } };
  const t = (m: number) => new Date(NOW.getTime() - m * 60_000);
  const src = (over: Partial<StayRecord>) => stay({ id: 'src', patientId: 'p1', ...over });
  const tgt = (over: Partial<StayRecord>) => stay({ id: 'tgt', patientId: 'p2', ...over });

  it('sans séjour actif en face : tout est rattaché au dossier cible', async () => {
    const { svc, repo, events } = setup({ active: { p1: [src({ status: 'ADMITTED', bedId: 'b1' })] } });
    await svc.onPatientMerged(merged);
    expect(repo.cancelPending).not.toHaveBeenCalled();
    expect(repo.reassignPatient).toHaveBeenCalledWith('p1', 'p2', false, undefined);
    expect(events.publish).not.toHaveBeenCalled();
  });
  it('hospitalisé contre demande en attente : la demande est annulée, l\'hospitalisé est conservé', async () => {
    const a = setup({ active: { p1: [src({ status: 'PENDING_BED' })], p2: [tgt({ status: 'ADMITTED', bedId: 'b1' })] } });
    await a.svc.onPatientMerged(merged);
    expect(a.repo.cancelPending).toHaveBeenCalledWith('src', expect.any(String), NOW, undefined);
    expect(a.events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'stay.cancelled' }), undefined);
    const b = setup({ active: { p1: [src({ status: 'ADMITTED', bedId: 'b1' })], p2: [tgt({ status: 'PENDING_BED' })] } });
    await b.svc.onPatientMerged(merged);
    expect(b.repo.cancelPending).toHaveBeenCalledWith('tgt', expect.any(String), NOW, undefined);
  });
  it('deux demandes en attente : la plus ancienne est conservée', async () => {
    const { svc, repo } = setup({ active: { p1: [src({ requestedAt: t(60) })], p2: [tgt({ requestedAt: t(10) })] } });
    await svc.onPatientMerged(merged);
    expect(repo.cancelPending).toHaveBeenCalledWith('tgt', expect.any(String), NOW, undefined);
  });
  it('deux séjours hospitalisés : rien n\'est tranché, seul l\'historique clos est rattaché, conflit signalé', async () => {
    const { svc, repo, events } = setup({ active: { p1: [src({ status: 'ADMITTED', bedId: 'b1' })], p2: [tgt({ status: 'ADMITTED', bedId: 'b2' })] } });
    await svc.onPatientMerged(merged);
    expect(repo.cancelPending).not.toHaveBeenCalled();
    expect(repo.reassignPatient).toHaveBeenCalledWith('p1', 'p2', true, undefined);
    expect(events.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'stay.merge_conflict', data: expect.objectContaining({ sourceStayId: 'src', targetStayId: 'tgt' }) }), undefined);
  });
});
