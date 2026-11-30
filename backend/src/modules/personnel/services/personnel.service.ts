import { BusinessRuleError, NotFoundError } from '../../../core/errors/app-error';
import type { StaffProfileBook, StaffProfileView } from '../../../shared/contracts';
import type { PersonnelActor, StaffProfileInput, StaffProfileRecord } from '../models/personnel.model';
import type { PersonnelRepository } from '../repositories/personnel.repository';

export const PROFILE_UPDATE_PERMISSION = 'RH_PROFIL_UPDATE';

export class PersonnelService implements StaffProfileBook {
  constructor(private readonly repo: PersonnelRepository) {}

  /** Cohérence : un canal choisi doit avoir de quoi être servi. */
  private check(input: StaffProfileInput, current: StaffProfileRecord | null): void {
    const channels = input.channels ?? current?.channels ?? ['EMAIL'];
    const phone = input.phone !== undefined ? input.phone : current?.phone;
    if (channels.includes('SMS') && !phone) throw new BusinessRuleError('Le canal SMS exige un numéro de téléphone', 'phone_required');
  }

  async get(userId: string, actor: PersonnelActor): Promise<StaffProfileRecord> {
    const p = await this.repo.findByUser(userId);
    if (!p || p.etablissementId !== actor.etablissementId) throw new NotFoundError('Profil introuvable', 'profile_not_found');
    return p;
  }

  list(limit: number, offset: number, actor: PersonnelActor) {
    return this.repo.list(actor.etablissementId, limit, offset);
  }

  /** Un agent règle son propre contact ; le canal SMS ou une adresse d'alerte distincte restent à sa main. */
  async updateSelf(input: StaffProfileInput, actor: PersonnelActor): Promise<StaffProfileRecord> {
    const { jobTitle: _ignored, ...own } = input; // la fonction relève des RH
    this.check(own, await this.repo.findByUser(actor.userId));
    return this.repo.upsert(actor.etablissementId, actor.userId, own, actor.userId);
  }

  async update(userId: string, input: StaffProfileInput, actor: PersonnelActor): Promise<StaffProfileRecord> {
    this.check(input, await this.repo.findByUser(userId));
    return this.repo.upsert(actor.etablissementId, userId, input, actor.userId);
  }

  /** Contrat StaffProfileBook (utilisé par la racine de composition pour router les alertes). */
  async profilesFor(userIds: string[], etablissementId: string): Promise<StaffProfileView[]> {
    return (await this.repo.findByUsers(userIds, etablissementId)).map((p) => ({
      userId: p.userId, alertEmail: p.alertEmail ?? undefined, phone: p.phone ?? undefined, channels: p.channels, alertsEnabled: p.alertsEnabled,
    }));
  }
}

