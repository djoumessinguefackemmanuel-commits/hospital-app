import { createInteractionDto, createMedicamentDto, createPrescriptionDto, dispenseDto, receiptDto } from '../../src/modules/pharmacie/dtos/pharmacie.dto';

const uuid = '5b0ad2c5-0b1a-4b5e-9a37-3c0f1c4a1d11';

describe('pharmacie — validation des entrées', () => {
  it('médicament : code normalisé, stock minimal positif', () => {
    expect(createMedicamentDto.parse({ code: 'para', name: 'Paracétamol', form: 'cp', unit: 'cp' })).toMatchObject({ code: 'PARA', narcotic: false, minStock: 0 });
    expect(createMedicamentDto.safeParse({ code: 'P', name: 'Paracétamol', form: 'cp', unit: 'cp', minStock: -1 }).success).toBe(false);
  });
  it('interaction : deux médicaments distincts', () => {
    expect(createInteractionDto.safeParse({ medicamentA: 'a', medicamentB: 'A', level: 'PRECAUTION' }).success).toBe(false);
    expect(createInteractionDto.safeParse({ medicamentA: 'a', medicamentB: 'b', level: 'AUTRE' }).success).toBe(false);
  });
  it('réception : date réelle au format AAAA-MM-JJ, quantité positive', () => {
    expect(receiptDto.safeParse({ medicament: 'p', lotNumber: 'L1', expiryDate: '2030-02-30x', quantity: 1 }).success).toBe(false);
    expect(receiptDto.safeParse({ medicament: 'p', lotNumber: 'L1', expiryDate: '2030-02-01', quantity: 0 }).success).toBe(false);
    expect(receiptDto.safeParse({ medicament: 'p', lotNumber: 'L1', expiryDate: '2030-02-01', quantity: 5 }).success).toBe(true);
  });
  it('ordonnance : lignes non vides, sans doublon', () => {
    const line = { medicament: 'p', dosage: '1 cp x3', quantity: 1 };
    expect(createPrescriptionDto.safeParse({ patientId: uuid, lines: [] }).success).toBe(false);
    expect(createPrescriptionDto.safeParse({ patientId: uuid, lines: [line, line] }).success).toBe(false);
    expect(createPrescriptionDto.safeParse({ patientId: uuid, lines: [line] }).success).toBe(true);
  });
  it('dispensation : clé d\'idempotence obligatoire, pas de ligne en double', () => {
    const l = { lineId: uuid, quantity: 1 };
    expect(dispenseDto.safeParse({ idempotencyKey: 'court', lines: [l] }).success).toBe(false);
    expect(dispenseDto.safeParse({ idempotencyKey: 'cle-assez-longue', lines: [l, l] }).success).toBe(false);
    expect(dispenseDto.safeParse({ idempotencyKey: 'cle-assez-longue', lines: [l] }).success).toBe(true);
  });
});
