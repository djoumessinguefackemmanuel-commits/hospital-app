import type { AnalyteRange, RangeSex, ResultFlag } from '../models/laboratoire.model';

export interface CriticalLimits { low?: number; high?: number }

/** Âge en jours entiers à la date `at` (jamais négatif). */
export function ageInDays(birthDate: Date, at: Date): number {
  return Math.max(0, Math.floor((at.getTime() - birthDate.getTime()) / 86_400_000));
}

/** Tranche applicable : la plus spécifique (sexe renseigné) l'emporte sur une tranche mixte. */
export function pickRange(ranges: AnalyteRange[], sex: RangeSex | null, ageDays: number): AnalyteRange | undefined {
  const fits = ranges.filter((r) => (r.sex === null || r.sex === sex) && ageDays >= r.ageMinDays && (r.ageMaxDays === null || ageDays <= r.ageMaxDays));
  return fits.find((r) => r.sex !== null) ?? fits[0];
}

/** Interprète une valeur. Les seuils critiques (paramètre `lab.critical_values`) priment sur les valeurs de référence. */
export function computeFlag(value: number, range: AnalyteRange | undefined, critical?: CriticalLimits): ResultFlag {
  if (critical?.low !== undefined && value <= critical.low) return 'CRITICAL_LOW';
  if (critical?.high !== undefined && value >= critical.high) return 'CRITICAL_HIGH';
  if (range?.low != null && value < range.low) return 'LOW';
  if (range?.high != null && value > range.high) return 'HIGH';
  return 'NORMAL';
}

export const isCritical = (f: ResultFlag | null): boolean => f === 'CRITICAL_LOW' || f === 'CRITICAL_HIGH';
