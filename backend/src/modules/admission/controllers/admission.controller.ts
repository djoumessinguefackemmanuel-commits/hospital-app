import type { Request, Response } from 'express';
import type { CallDto, CreateAdmissionDto, OrientDto } from '../dtos/admission.dto';
import type { AdmissionActor, AdmissionStatus } from '../models/admission.model';
import type { AdmissionService } from '../services/admission.service';

export class AdmissionController {
  constructor(private readonly service: AdmissionService) {}

  private actor(req: Request): AdmissionActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }
  private id = (req: Request) => (req.validated.params as { id: string }).id;

  admit = async (req: Request, res: Response) => {
    res.status(201).json({ data: await this.service.admit(req.validated.body as CreateAdmissionDto, this.actor(req)) });
  };
  orient = async (req: Request, res: Response) => {
    res.json({ data: await this.service.orient(this.id(req), req.validated.body as OrientDto, this.actor(req)) });
  };
  complete = async (req: Request, res: Response) => {
    res.json({ data: await this.service.complete(this.id(req), this.actor(req)) });
  };
  cancel = async (req: Request, res: Response) => {
    res.json({ data: await this.service.cancel(this.id(req), (req.validated.body as { reason: string }).reason, this.actor(req)) });
  };
  call = async (req: Request, res: Response) => {
    res.json({ data: await this.service.call(this.id(req), (req.validated.body as CallDto).location, this.actor(req)) });
  };
  display = async (req: Request, res: Response) => {
    res.json({ data: await this.service.display(this.actor(req)) });
  };
  alerts = async (req: Request, res: Response) => {
    res.json({ data: await this.service.alerts(this.actor(req)) });
  };
  queue = async (req: Request, res: Response) => {
    const q = req.validated.query as { destination?: string; limit: number };
    res.json({ data: await this.service.queue(q.destination, q.limit, this.actor(req)) });
  };
  list = async (req: Request, res: Response) => {
    const { limit, offset, ...filter } = req.validated.query as { patientId?: string; status?: AdmissionStatus; limit: number; offset: number };
    res.json({ data: await this.service.list(filter, limit, offset, this.actor(req)) });
  };
}
