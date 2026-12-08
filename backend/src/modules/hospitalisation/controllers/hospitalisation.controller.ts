import type { Request, Response } from 'express';
import type { CreateBedDto, CreateRoomDto, CreateWardDto, DischargeDto, TransferDto } from '../dtos/hospitalisation.dto';
import type { BedFilter, HospiActor, StayFilter } from '../models/hospitalisation.model';
import type { HospitalisationService } from '../services/hospitalisation.service';

export class HospitalisationController {
  constructor(private readonly service: HospitalisationService) {}

  private actor(req: Request): HospiActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }
  private id = (req: Request) => (req.validated.params as { id: string }).id;

  createWard = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createWard(req.validated.body as CreateWardDto, this.actor(req)) });
  listWards = async (req: Request, res: Response) => void res.json({ data: await this.service.listWards(this.actor(req)) });
  createRoom = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createRoom(req.validated.body as CreateRoomDto, this.actor(req)) });
  createBed = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createBed(req.validated.body as CreateBedDto, this.actor(req)) });
  listBeds = async (req: Request, res: Response) => {
    const { limit, offset, ...filter } = req.validated.query as BedFilter & { limit: number; offset: number };
    res.json({ data: await this.service.listBeds(filter, limit, offset, this.actor(req)) });
  };
  setBedStatus = async (req: Request, res: Response) =>
    void res.json({ data: await this.service.setBedStatus(this.id(req), (req.validated.body as { status: 'AVAILABLE' | 'CLEANING' | 'OUT_OF_SERVICE' }).status, this.actor(req)) });
  occupancy = async (req: Request, res: Response) => void res.json({ data: await this.service.occupancy(this.actor(req)) });

  pending = async (req: Request, res: Response) => void res.json({ data: await this.service.pending((req.validated.query as { limit: number }).limit, this.actor(req)) });
  listStays = async (req: Request, res: Response) => {
    const { limit, offset, ...filter } = req.validated.query as StayFilter & { limit: number; offset: number };
    res.json({ data: await this.service.list(filter, limit, offset, this.actor(req)) });
  };
  getStay = async (req: Request, res: Response) => void res.json({ data: await this.service.getStay(this.id(req), this.actor(req)) });
  assign = async (req: Request, res: Response) => void res.json({ data: await this.service.assign(this.id(req), (req.validated.body as { bedId: string }).bedId, this.actor(req)) });
  transfer = async (req: Request, res: Response) => void res.json({ data: await this.service.transfer(this.id(req), req.validated.body as TransferDto, this.actor(req)) });
  discharge = async (req: Request, res: Response) => void res.json({ data: await this.service.discharge(this.id(req), req.validated.body as DischargeDto, this.actor(req)) });
}
