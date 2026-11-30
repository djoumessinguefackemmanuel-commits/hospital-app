import type { StaffProfileRecord } from '../../src/modules/personnel/models/personnel.model';
import type { PersonnelRepository } from '../../src/modules/personnel/repositories/personnel.repository';
import { PersonnelService } from '../../src/modules/personnel/services/personnel.service';

const actor = { userId: 'u1', etablissementId: 'e1', permissions: [] as string[] };
const rec = (over: Partial<StaffProfileRecord> = {}): StaffProfileRecord => ({
  id: 'p', etablissementId: 'e1', userId: 'u1', jobTitle: null, alertEmail: null, phone: null, channels: ['EMAIL'], alertsEnabled: true, updatedBy: null, updatedAt: new Date(), ...over,
});

function setup(current: StaffProfileRecord | null = null) {
  const repo = {
    findByUser: jest.fn(async () => current), findByUsers: jest.fn(async () => (current ? [current] : [])), list: jest.fn(async () => []),
    upsert: jest.fn(async (_e: string, userId: string, input: object) => rec({ userId, ...input })),
  };
  return { svc: new PersonnelService(repo as unknown as PersonnelRepository), repo };
}

describe('PersonnelService', () => {
  it('le canal SMS exige un téléphone (fourni ou déjà enregistré)', async () => {
    await expect(setup().svc.updateSelf({ channels: ['SMS'] }, actor)).rejects.toMatchObject({ code: 'phone_required' });
    await expect(setup(rec({ phone: '+33611111111' })).svc.updateSelf({ channels: ['EMAIL', 'SMS'] }, actor)).resolves.toBeDefined();
    await expect(setup().svc.updateSelf({ channels: ['SMS'], phone: '+33611111111' }, actor)).resolves.toBeDefined();
    await expect(setup(rec({ phone: '+33611111111' })).svc.updateSelf({ phone: null, channels: ['SMS'] }, actor)).rejects.toMatchObject({ code: 'phone_required' });
  });
  it('un agent ne modifie pas sa fonction, les RH le peuvent', async () => {
    const { svc, repo } = setup();
    await svc.updateSelf({ jobTitle: 'Chef', alertEmail: 'a@b.fr' }, actor);
    expect(repo.upsert).toHaveBeenCalledWith('e1', 'u1', { alertEmail: 'a@b.fr' }, 'u1');
    await svc.update('u2', { jobTitle: 'Infirmier' }, actor);
    expect(repo.upsert).toHaveBeenLastCalledWith('e1', 'u2', { jobTitle: 'Infirmier' }, 'u1');
  });
  it('profil absent ou d\'un autre établissement : introuvable', async () => {
    await expect(setup().svc.get('u1', actor)).rejects.toMatchObject({ status: 404 });
    await expect(setup(rec({ etablissementId: 'autre' })).svc.get('u1', actor)).rejects.toMatchObject({ status: 404 });
    expect((await setup(rec()).svc.get('u1', actor)).userId).toBe('u1');
  });
  it('expose les profils au contrat de routage des alertes', async () => {
    const v = await setup(rec({ alertEmail: 'x@y.fr', phone: '+33600000000', channels: ['SMS'], alertsEnabled: false })).svc.profilesFor(['u1'], 'e1');
    expect(v).toEqual([{ userId: 'u1', alertEmail: 'x@y.fr', phone: '+33600000000', channels: ['SMS'], alertsEnabled: false }]);
  });
});
