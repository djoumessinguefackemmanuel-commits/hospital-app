import { ageInDays, computeFlag, isCritical, pickRange } from '../../src/modules/laboratoire/services/flags';
import { addRangeDto, createAnalyteDto, createOrderDto, resultsDto } from '../../src/modules/laboratoire/dtos/laboratoire.dto';
import type { AnalyteRange } from '../../src/modules/laboratoire/models/laboratoire.model';

const r = (o: Partial<AnalyteRange>): AnalyteRange => ({ id: 'r', analyteId: 'a', sex: null, ageMinDays: 0, ageMaxDays: null, low: null, high: null, ...o });

describe('valeurs de référence', () => {
  const ranges = [r({ id: 'mixte', low: 10, high: 20 }), r({ id: 'homme', sex: 'M', ageMinDays: 6570, low: 13, high: 17 }), r({ id: 'enfant', ageMinDays: 0, ageMaxDays: 6569, low: 11, high: 15 })];
  it('la tranche propre au sexe l\'emporte sur la tranche mixte', () => {
    expect(pickRange(ranges, 'M', 20000)?.id).toBe('homme');
    expect(pickRange(ranges, 'F', 20000)?.id).toBe('mixte');
  });
  it('tient compte de l\'âge en jours', () => {
    expect(pickRange([ranges[2]!], 'F', 100)?.id).toBe('enfant');
    expect(pickRange([ranges[2]!], 'F', 7000)).toBeUndefined();
  });
  it('calcule l\'âge sans valeur négative', () => {
    expect(ageInDays(new Date('2026-01-01'), new Date('2026-01-11'))).toBe(10);
    expect(ageInDays(new Date('2027-01-01'), new Date('2026-01-11'))).toBe(0);
  });
});

describe('interprétation d\'une valeur', () => {
  const range = r({ low: 3.5, high: 5 });
  it('NORMAL / LOW / HIGH aux bornes', () => {
    expect(computeFlag(3.5, range)).toBe('NORMAL');
    expect(computeFlag(5, range)).toBe('NORMAL');
    expect(computeFlag(3.4, range)).toBe('LOW');
    expect(computeFlag(5.1, range)).toBe('HIGH');
  });
  it('les seuils critiques priment (bornes incluses)', () => {
    expect(computeFlag(2.5, range, { low: 2.5, high: 6.5 })).toBe('CRITICAL_LOW');
    expect(computeFlag(6.5, range, { low: 2.5, high: 6.5 })).toBe('CRITICAL_HIGH');
    expect(computeFlag(6, range, { low: 2.5, high: 6.5 })).toBe('HIGH');
    expect(isCritical('CRITICAL_HIGH')).toBe(true);
    expect(isCritical('HIGH')).toBe(false);
  });
  it('sans tranche applicable, la valeur est normale (jamais critique par défaut)', () => {
    expect(computeFlag(999, undefined)).toBe('NORMAL');
  });
});

describe('validation des entrées', () => {
  it('code d\'analyse normalisé en majuscules, tranche incohérente refusée', () => {
    expect(createAnalyteDto.parse({ name: 'Potassium', unit: 'mmol/L', code: 'k' }).code).toBe('K');
    expect(addRangeDto.safeParse({ low: 5, high: 1 }).success).toBe(false);
    expect(addRangeDto.safeParse({}).success).toBe(false);
    expect(addRangeDto.safeParse({ low: 1, ageMinDays: 10, ageMaxDays: 5 }).success).toBe(false);
  });
  it('demande : analyses en double ou liste vide refusées', () => {
    const patientId = '5b0ad2c5-0b1a-4b5e-9a37-3c0f1c4a1d11';
    expect(createOrderDto.safeParse({ patientId, analytes: [] }).success).toBe(false);
    expect(createOrderDto.safeParse({ patientId, analytes: ['K', 'k'] }).success).toBe(false);
    expect(resultsDto.safeParse({ results: [{ analyte: 'K', value: 4 }, { analyte: 'K', value: 5 }] }).success).toBe(false);
  });
});

import { LaboratoireService } from '../../src/modules/laboratoire/services/laboratoire.service';
import type { LaboratoireRepository } from '../../src/modules/laboratoire/repositories/laboratoire.repository';
import type { OrderItemRecord, OrderRecord } from '../../src/modules/laboratoire/models/laboratoire.model';

describe('LaboratoireService — validation automatique et séparation des tâches', () => {
  const actor = { userId: 'tech', etablissementId: 'e1', permissions: ['LABO_RESULT_ENTER'] };
  const item = (code: string, over: Partial<OrderItemRecord> = {}): OrderItemRecord => ({ id: `i-${code}`, orderId: 'o1', analyteId: `a-${code}`, analyteCode: code, analyteName: code, unit: 'u', value: null, flag: null, comment: null, enteredBy: null, enteredAt: null, ...over });
  const base = (over: Partial<OrderRecord>): OrderRecord => ({
    id: 'o1', etablissementId: 'e1', reference: 'LAB-2026-000001', patientId: 'p1', orderedBy: 'doc', priority: 'ROUTINE', status: 'RECEIVED', clinicalNote: null, collectionCount: 1, sampleBarcode: 'b',
    collectedAt: null, collectedBy: null, receivedAt: null, receivedBy: null, rejectedAt: null, rejectedBy: null, rejectionReason: null, validatedAt: null, validatedBy: null, autoValidated: false, criticalAlertedAt: null, criticalAckAt: null, criticalAckBy: null, criticalEscalatedAt: null, correctedAt: null, cancelledAt: null, cancelledBy: null, cancelReason: null, sourceType: null, sourceId: null, createdAt: new Date(), items: [], ...over,
  });
  function setup(order: OrderRecord, settings: Record<string, unknown>) {
    const published: string[] = [];
    const repo = {
      findOrder: jest.fn(async () => order),
      findAnalytes: jest.fn(async () => [{ id: 'a-K', etablissementId: 'e1', code: 'K', name: 'K', unit: 'u', active: true, ranges: [{ id: 'r', analyteId: 'a-K', sex: null, ageMinDays: 0, ageMaxDays: null, low: 3.5, high: 5 }] }]),
      saveResults: jest.fn(async () => undefined), setAnalysisStatus: jest.fn(async () => true), validate: jest.fn(async () => true), markCriticalAlerted: jest.fn(async () => true),
    };
    const svc = new LaboratoireService(
      repo as unknown as LaboratoireRepository,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn(undefined) } as never,
      { publish: async (e: { type: string }) => void published.push(e.type) } as never,
      { isAccessible: async () => true },
      { get: async () => ({ birthDate: new Date('1985-03-03'), sex: 'M' as const, lastName: 'Doe', firstName: 'J', mrn: 'M1' }) },
      { belongsTo: async () => true },
      { get: async (k: string) => settings[k] } as never,
    );
    return { svc, repo, published };
  }

  it('active : une demande entièrement normale est validée sans biologiste', async () => {
    const { svc, repo, published } = setup(base({ items: [item('K')] }), { 'lab.critical_values': {}, 'lab.autovalidation.enabled': true });
    await svc.enterResults('o1', { results: [{ analyte: 'K', value: 4.2 }] }, actor);
    expect(repo.validate).toHaveBeenCalledWith('o1', expect.objectContaining({ by: null, auto: true }), undefined);
    expect(published).toEqual(['lab.result.ready']);
  });
  it('active mais valeur anormale ou critique : pas de validation automatique', async () => {
    const abnormal = setup(base({ items: [item('K')] }), { 'lab.critical_values': {}, 'lab.autovalidation.enabled': true });
    await abnormal.svc.enterResults('o1', { results: [{ analyte: 'K', value: 5.5 }] }, actor);
    expect(abnormal.repo.validate).not.toHaveBeenCalled();
    const critical = setup(base({ items: [item('K')] }), { 'lab.critical_values': { K: { high: 6.5 } }, 'lab.autovalidation.enabled': true });
    await critical.svc.enterResults('o1', { results: [{ analyte: 'K', value: 7 }] }, actor);
    expect(critical.repo.validate).not.toHaveBeenCalled();
    expect(critical.published).toEqual(['alert.critical']);
  });
  it('désactivée (défaut) : jamais de validation automatique', async () => {
    const { svc, repo } = setup(base({ items: [item('K')] }), { 'lab.critical_values': {}, 'lab.autovalidation.enabled': false });
    await svc.enterResults('o1', { results: [{ analyte: 'K', value: 4 }] }, actor);
    expect(repo.validate).not.toHaveBeenCalled();
  });
  it('séparation des tâches : appliquée seulement si la règle contient les deux actions', async () => {
    const resulted = base({ status: 'RESULTED', items: [item('K', { value: 4, flag: 'NORMAL', enteredBy: 'bio', enteredAt: new Date() })] });
    const bio = { userId: 'bio', etablissementId: 'e1', permissions: ['LABO_RESULT_VALIDATE'] };
    const on = setup(resulted, { 'security.sod.rules': { laboratoire: ['ENTER_RESULT', 'VALIDATE_RESULT'] } });
    await expect(on.svc.validate('o1', bio)).rejects.toMatchObject({ code: 'sod_violation' });
    const off = setup(resulted, { 'security.sod.rules': { laboratoire: [] } });
    await expect(off.svc.validate('o1', bio)).resolves.toBeDefined();
    expect(off.published).toEqual(['lab.result.ready']);
  });
});

describe('LaboratoireService — remontée des valeurs critiques sans accusé', () => {
  const t0 = new Date('2026-06-01T12:00:00Z');
  const row = (id: string, minutesAgo: number) => ({ id, etablissementId: 'e1', reference: `R-${id}`, orderedBy: 'doc', criticalAlertedAt: new Date(t0.getTime() - minutesAgo * 60_000) });
  function setup(rows: ReturnType<typeof row>[], max = 30) {
    const published: { type: string; data: { orderId: string } }[] = [];
    const repo = { listCriticalOverdue: jest.fn(async () => rows), markCriticalEscalated: jest.fn(async (id: string) => id !== 'deja') };
    const svc = new LaboratoireService(
      repo as unknown as LaboratoireRepository,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn(undefined) } as never,
      { publish: async (e: { type: string; data: { orderId: string } }) => void published.push(e) } as never,
      { isAccessible: async () => true }, { get: async () => null }, { belongsTo: async () => true },
      { get: async () => max } as never, () => t0,
    );
    return { svc, repo, published };
  }
  it('remonte seulement les alertes qui dépassent le délai paramétré', async () => {
    const { svc, published } = setup([row('vieux', 45), row('recent', 10)]);
    expect(await svc.checkCriticalAcks()).toBe(1);
    expect(published.map((p) => [p.type, p.data.orderId])).toEqual([['alert.critical_unacknowledged', 'vieux']]);
  });
  it('une alerte déjà remontée par une autre instance n\'est pas republiée', async () => {
    const { svc, published } = setup([row('deja', 90)]);
    expect(await svc.checkCriticalAcks()).toBe(0);
    expect(published).toHaveLength(0);
  });
});
