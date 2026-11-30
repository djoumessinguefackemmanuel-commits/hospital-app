import type { StaffChannel } from '../../../shared/contracts';

export interface StaffProfileRecord {
  id: string;
  etablissementId: string;
  userId: string;
  jobTitle: string | null;
  alertEmail: string | null;
  phone: string | null;
  channels: StaffChannel[];
  alertsEnabled: boolean;
  updatedBy: string | null;
  updatedAt: Date;
}

export interface StaffProfileInput {
  jobTitle?: string | null;
  alertEmail?: string | null;
  phone?: string | null;
  channels?: StaffChannel[];
  alertsEnabled?: boolean;
}

export interface PersonnelActor {
  userId: string;
  etablissementId: string;
  permissions: string[];
  correlationId?: string;
}
