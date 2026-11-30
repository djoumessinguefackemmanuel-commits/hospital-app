import type { Request, Response } from 'express';
import type { ProfileDto } from '../dtos/personnel.dto';
import type { PersonnelActor } from '../models/personnel.model';
import type { PersonnelService } from '../services/personnel.service';

export class PersonnelController {
  constructor(private readonly service: PersonnelService) {}

  private actor(req: Request): PersonnelActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }

  me = async (req: Request, res: Response) => {
    const a = this.actor(req);
    res.json({ data: await this.service.get(a.userId, a) });
  };
  updateMe = async (req: Request, res: Response) => {
    res.json({ data: await this.service.updateSelf(req.validated.body as ProfileDto, this.actor(req)) });
  };
  list = async (req: Request, res: Response) => {
    const q = req.validated.query as { limit: number; offset: number };
    res.json({ data: await this.service.list(q.limit, q.offset, this.actor(req)) });
  };
  get = async (req: Request, res: Response) => {
    res.json({ data: await this.service.get((req.validated.params as { userId: string }).userId, this.actor(req)) });
  };
  update = async (req: Request, res: Response) => {
    res.json({ data: await this.service.update((req.validated.params as { userId: string }).userId, req.validated.body as ProfileDto, this.actor(req)) });
  };
}
