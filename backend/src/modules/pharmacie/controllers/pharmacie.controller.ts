import type { Request, Response } from 'express';
import type { CreateInteractionDto, CreateMedicamentDto, CreatePrescriptionDto, DispenseDto, ReceiptDto } from '../dtos/pharmacie.dto';
import type { PharmaActor, PrescriptionStatus } from '../models/pharmacie.model';
import type { PharmacieService } from '../services/pharmacie.service';

export class PharmacieController {
  constructor(private readonly service: PharmacieService) {}
  private actor(req: Request): PharmaActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }
  private id = (req: Request) => (req.validated.params as { id: string }).id;
  private reason = (req: Request) => (req.validated.body as { reason: string }).reason;

  createMedicament = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createMedicament(req.validated.body as CreateMedicamentDto, this.actor(req)) });
  listMedicaments = async (req: Request, res: Response) => void res.json({ data: await this.service.listMedicaments((req.validated.query as { includeInactive: boolean }).includeInactive, this.actor(req)) });
  setActive = (active: boolean) => async (req: Request, res: Response) => void res.json({ data: await this.service.setMedicamentActive(this.id(req), active, this.actor(req)) });
  createInteraction = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createInteraction(req.validated.body as CreateInteractionDto, this.actor(req)) });
  listInteractions = async (req: Request, res: Response) => void res.json({ data: await this.service.listInteractions(this.actor(req)) });

  receiveStock = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.receiveStock(req.validated.body as ReceiptDto, this.actor(req)) });
  stock = async (req: Request, res: Response) => void res.json({ data: await this.service.stock(this.actor(req)) });
  expiring = async (req: Request, res: Response) => void res.json({ data: await this.service.expiring(this.actor(req)) });

  prescribe = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.prescribe(req.validated.body as CreatePrescriptionDto, this.actor(req)) });
  validate = async (req: Request, res: Response) => void res.json({ data: await this.service.validate(this.id(req), this.actor(req)) });
  reject = async (req: Request, res: Response) => void res.json({ data: await this.service.reject(this.id(req), this.reason(req), this.actor(req)) });
  cancel = async (req: Request, res: Response) => void res.json({ data: await this.service.cancel(this.id(req), this.reason(req), this.actor(req)) });
  get = async (req: Request, res: Response) => void res.json({ data: await this.service.get(this.id(req), this.actor(req)) });
  list = async (req: Request, res: Response) => {
    const { limit, offset, ...f } = req.validated.query as { status?: PrescriptionStatus; patientId?: string; limit: number; offset: number };
    res.json({ data: await this.service.list(f, limit, offset, this.actor(req)) });
  };
  dispense = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.dispense(this.id(req), req.validated.body as DispenseDto, this.actor(req)) });
  countersign = async (req: Request, res: Response) => void res.json({ data: await this.service.countersign(this.id(req), this.actor(req)) });
}
