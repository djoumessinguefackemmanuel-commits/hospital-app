import type { Request, Response } from 'express';
import type { OrientDto, RegisterDto, TriageDto } from '../dtos/urgences.dto';
import type { UrgencesActor, VisitFilter } from '../models/urgences.model';
import type { UrgencesService } from '../services/urgences.service';

export class UrgencesController {
  constructor(private readonly service: UrgencesService) {}

  private actor(req: Request): UrgencesActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }
  private id = (req: Request) => (req.validated.params as { id: string }).id;

  register = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.register(req.validated.body as RegisterDto, this.actor(req)) });
  triage = async (req: Request, res: Response) => void res.json({ data: await this.service.triage(this.id(req), req.validated.body as TriageDto, this.actor(req)) });
  takeCharge = async (req: Request, res: Response) => void res.json({ data: await this.service.takeCharge(this.id(req), (req.validated.body as { location?: string }).location, this.actor(req)) });
  identify = async (req: Request, res: Response) => void res.json({ data: await this.service.identify(this.id(req), (req.validated.body as { patientId: string }).patientId, this.actor(req)) });
  orient = async (req: Request, res: Response) => void res.json({ data: await this.service.orient(this.id(req), req.validated.body as OrientDto, this.actor(req)) });
  get = async (req: Request, res: Response) => void res.json({ data: await this.service.get(this.id(req), this.actor(req)) });
  board = async (req: Request, res: Response) => void res.json({ data: await this.service.board(this.actor(req)) });
  list = async (req: Request, res: Response) => {
    const { limit, offset, ...filter } = req.validated.query as VisitFilter & { limit: number; offset: number };
    res.json({ data: await this.service.list(filter, limit, offset, this.actor(req)) });
  };
}
