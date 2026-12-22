import type { Request, Response } from 'express';
import type { CorrectDto, CreateAnalyteDto, CreateOrderDto, InstrumentDto, RangeDto, ResultsDto } from '../dtos/laboratoire.dto';
import type { LabActor, OrderFilter } from '../models/laboratoire.model';
import type { LaboratoireService } from '../services/laboratoire.service';

export class LaboratoireController {
  constructor(private readonly service: LaboratoireService) {}

  private actor(req: Request): LabActor {
    const u = req.user!;
    return { userId: u.userId, etablissementId: u.etablissementId, permissions: u.permissions, correlationId: req.ctx.correlationId };
  }
  private id = (req: Request) => (req.validated.params as { id: string }).id;

  createAnalyte = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createAnalyte(req.validated.body as CreateAnalyteDto, this.actor(req)) });
  addRange = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.addRange(this.id(req), req.validated.body as RangeDto, this.actor(req)) });
  setActive = (active: boolean) => async (req: Request, res: Response) => void res.json({ data: await this.service.setAnalyteActive(this.id(req), active, this.actor(req)) });
  listAnalytes = async (req: Request, res: Response) => {
    const { includeInactive } = req.validated.query as { includeInactive: boolean };
    res.json({ data: await this.service.listAnalytes(includeInactive, this.actor(req)) });
  };

  createOrder = async (req: Request, res: Response) => void res.status(201).json({ data: await this.service.createOrder(req.validated.body as CreateOrderDto, this.actor(req)) });
  collect = async (req: Request, res: Response) => void res.json({ data: await this.service.collect(this.id(req), this.actor(req)) });
  receive = async (req: Request, res: Response) => void res.json({ data: await this.service.receive(this.id(req), this.actor(req)) });
  reject = async (req: Request, res: Response) => void res.json({ data: await this.service.reject(this.id(req), (req.validated.body as { reason: string }).reason, this.actor(req)) });
  enterResults = async (req: Request, res: Response) => void res.json({ data: await this.service.enterResults(this.id(req), req.validated.body as ResultsDto, this.actor(req)) });
  validate = async (req: Request, res: Response) => void res.json({ data: await this.service.validate(this.id(req), this.actor(req)) });
  cancel = async (req: Request, res: Response) => void res.json({ data: await this.service.cancel(this.id(req), (req.validated.body as { reason: string }).reason, this.actor(req)) });
  correct = async (req: Request, res: Response) => void res.json({ data: await this.service.correct(this.id(req), req.validated.body as CorrectDto, this.actor(req)) });
  importInstrument = async (req: Request, res: Response) => void res.json({ data: await this.service.importInstrument(req.validated.body as InstrumentDto, this.actor(req)) });
  criticalPending = async (req: Request, res: Response) => void res.json({ data: await this.service.criticalPending(this.actor(req)) });
  acknowledgeCritical = async (req: Request, res: Response) => void res.json({ data: await this.service.acknowledgeCritical(this.id(req), this.actor(req)) });
  report = async (req: Request, res: Response) => {
    const { filename, pdf } = await this.service.report(this.id(req), this.actor(req));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  };
  get = async (req: Request, res: Response) => void res.json({ data: await this.service.get(this.id(req), this.actor(req)) });
  list = async (req: Request, res: Response) => {
    const { limit, offset, ...filter } = req.validated.query as OrderFilter & { limit: number; offset: number };
    res.json({ data: await this.service.list(filter, limit, offset, this.actor(req)) });
  };
}
