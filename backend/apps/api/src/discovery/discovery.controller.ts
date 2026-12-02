import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ConfirmDiscoveryPlaybackSchema, DiscoveryInteractionSchema } from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestUser } from "../auth/auth.guard.js";
import { Public } from "../auth/public.decorator.js";
import { Roles } from "../auth/roles.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { DiscoveryService } from "./discovery.service.js";

const EmptyQuerySchema = z.object({}).strict();
const SessionIdSchema = z.string().uuid();

@Controller("v1/discovery")
@ApiTags("Discovery")
export class DiscoveryController {
  constructor(@Inject(DiscoveryService) private readonly discovery: DiscoveryService) {}

  @Public()
  @Get("trending")
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Get the public trending rail or recent-publication fallback",
    description: "Returns at most 10 currently public, playable items for guests and accounts.",
    response: api.TrendingFeedResponseSchema,
    query: EmptyQuerySchema,
  })
  trending(@Query() query: Record<string, unknown>) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException("Discovery does not accept query parameters");
    }
    return this.discovery.trending();
  }

  @Get("recommendations")
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Get recommendations using only the current account's history and favorites",
    description: "Returns at most 10 public playable titles, or the trending/recent control feed.",
    response: api.RecommendationFeedResponseSchema,
    query: EmptyQuerySchema,
  })
  @ApiAuthenticated()
  recommendations(@Query() query: Record<string, unknown>, @Req() req: FastifyRequest) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException("Recommendations do not accept query parameters");
    }
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) throw new BadRequestException("User context not available");
    return this.discovery.recommendations(user.sub);
  }

  @Public()
  @Post("events")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Record a signed discovery impression or media selection",
    body: api.DiscoveryInteractionSchema,
    response: api.DiscoveryEventResponseSchema,
  })
  recordInteraction(@Body() body: unknown) {
    const parsed = DiscoveryInteractionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.discovery.recordInteraction(parsed.data);
  }
}

@Controller("v1/playback/sessions")
@ApiTags("Playback")
export class DiscoveryPlaybackController {
  constructor(@Inject(DiscoveryService) private readonly discovery: DiscoveryService) {}

  @Post(":id/discovery-start")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Confirm actual playback from a discovery rail",
    description: "Send on the player playing event. Requires ownership of the playback session.",
    body: api.ConfirmDiscoveryPlaybackSchema,
    response: api.DiscoveryEventResponseSchema,
  })
  @ApiAuthenticated()
  confirmPlayback(
    @Param("id") sessionId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsedId = SessionIdSchema.safeParse(sessionId);
    const parsed = ConfirmDiscoveryPlaybackSchema.safeParse(body);
    if (!parsedId.success || !parsed.success) {
      throw new BadRequestException("Invalid discovery playback confirmation");
    }
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) throw new BadRequestException("User context not available");
    return this.discovery.confirmPlayback(parsedId.data, user.sub, parsed.data);
  }
}

@Roles("ADMIN")
@Controller("v1/admin/discovery")
@ApiTags("Admin discovery")
@ApiAuthenticated(true)
export class AdminDiscoveryController {
  constructor(@Inject(DiscoveryService) private readonly discovery: DiscoveryService) {}

  @Get("metrics")
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Get discovery conversion counters for seven UTC dates",
    response: api.DiscoveryMetricsResponseSchema,
    query: EmptyQuerySchema,
  })
  metrics(@Query() query: Record<string, unknown>) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException("Discovery metrics do not accept query parameters");
    }
    return this.discovery.metrics();
  }

  @Get("recommendations/metrics")
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Compare aggregate recommendation treatment and control outcomes",
    response: api.RecommendationMetricsResponseSchema,
    query: EmptyQuerySchema,
  })
  recommendationMetrics(@Query() query: Record<string, unknown>) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException("Recommendation metrics do not accept query parameters");
    }
    return this.discovery.recommendationMetrics();
  }

  @Get("recommendations/retention")
  @Header("Cache-Control", "no-store")
  @ApiEndpoint({
    summary: "Get aggregate D+7 recommendation retention cohorts",
    response: api.RecommendationRetentionMetricsResponseSchema,
    query: EmptyQuerySchema,
  })
  recommendationRetention(@Query() query: Record<string, unknown>) {
    if (!EmptyQuerySchema.safeParse(query).success) {
      throw new BadRequestException(
        "Recommendation retention metrics do not accept query parameters",
      );
    }
    return this.discovery.recommendationRetentionMetrics();
  }
}
