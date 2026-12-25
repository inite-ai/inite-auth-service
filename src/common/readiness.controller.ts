import { Controller, Get, Header, HttpStatus, Res, VERSION_NEUTRAL } from '@nestjs/common';
import type { Response } from 'express';
import { Access } from '../access/access.decorator';
import { ReadinessReport, ReadinessService } from './readiness.service';

/**
 * `GET /ready`: 200 while the process can serve, 503 while a dependency is
 * out of reach or the process is stopping (readiness.service.ts). Liveness is
 * `GET /health` (health.controller.ts) and does not look at dependencies.
 */
@Controller({ version: VERSION_NEUTRAL })
export class ReadinessController {
  constructor(private readonly readiness: ReadinessService) {}

  @Access.public('readiness')
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessReport> {
    const report = await this.readiness.report();
    // Set on the response, not thrown: an unready answer is an expected
    // state for a probe, not an error for the exception log.
    if (report.status !== 'ok') res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return report;
  }
}
