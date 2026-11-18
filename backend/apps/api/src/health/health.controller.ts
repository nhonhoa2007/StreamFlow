import { Controller, Get, HttpStatus, Inject, Res } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { DatabaseHandle } from "@streamflow/database";
import type { FastifyReply } from "fastify";
import { Public } from "../auth/public.decorator.js";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";

export { DATABASE_HANDLE_TOKEN };

@Public()
@Controller("health")
@ApiTags("Health")
export class HealthController {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
  ) {}

  @Get("live")
  @ApiEndpoint({ summary: "Check process liveness", response: api.Liveness })
  getLive() {
    return {
      status: "ok",
      uptime: process.uptime(),
    };
  }

  @Get("ready")
  @ApiEndpoint({ summary: "Check database readiness", response: api.Readiness })
  @ApiEndpoint({ summary: "Check database readiness", status: 503, response: api.Degraded })
  async getReady(@Res({ passthrough: true }) res: FastifyReply) {
    const isConnected = await this.databaseHandle.checkConnection();
    if (!isConnected) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
      return {
        status: "degraded",
        db: "disconnected",
      };
    }
    return {
      status: "ready",
      db: "connected",
    };
  }
}
