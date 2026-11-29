import { BadRequestException, Controller, Get, Header, Inject, Query, Req } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestUser } from "../auth/auth.guard.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { CreatorAnalyticsService } from "./creator-analytics.service.js";

const EmptyQuerySchema = z.object({}).strict();

@Controller("v1/me/creator-analytics")
@ApiAuthenticated()
export class CreatorAnalyticsController {
  constructor(
    @Inject(CreatorAnalyticsService)
    private readonly analytics: CreatorAnalyticsService,
  ) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Get playback-start counts for your own media",
    response: api.CreatorAnalyticsResponseSchema,
    query: EmptyQuerySchema,
  })
  get(@Query() query: Record<string, unknown>, @Req() req: FastifyRequest) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException("Creator analytics does not accept query parameters");
    }
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) throw new BadRequestException("User context not available");
    return this.analytics.get(user.sub);
  }
}
