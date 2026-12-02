import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { UpdateProgressSchema } from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestUser } from "../auth/auth.guard.js";
import { Public } from "../auth/public.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { PlaybackService } from "./playback.service.js";

@Controller()
@ApiTags("Playback")
export class PlaybackController {
  constructor(
    @Inject(PlaybackService)
    private readonly playbackService: PlaybackService,
  ) {}

  private getUserId(req: FastifyRequest): string {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) {
      throw new BadRequestException("User context not available");
    }
    return user.sub;
  }

  @Post("v1/playback/:id/start")
  @ApiEndpoint({
    summary: "Start playback",
    response: api.StartPlaybackResponseSchema,
    status: 201,
  })
  @ApiAuthenticated()
  async start(@Param("id") mediaId: string, @Req() req: FastifyRequest) {
    const userId = this.getUserId(req);
    return this.playbackService.start(userId, mediaId);
  }

  @Put("v1/playback/sessions/:id/progress")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Update playback progress",
    response: api.ProgressResponseSchema,
    body: api.UpdateProgressSchema,
  })
  @ApiAuthenticated()
  async updateProgress(
    @Param("id") sessionId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = UpdateProgressSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    const userId = this.getUserId(req);
    return this.playbackService.updateProgress(sessionId, userId, parsed.data);
  }

  @Post("v1/playback/sessions/:id/playing")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Confirm actual playback",
    description: "Accepts an empty body and verifies session ownership and playable media.",
    body: api.PlaybackPlayingRequestSchema,
    response: api.PlaybackPlayingResponseSchema,
  })
  @ApiAuthenticated()
  async confirmPlaying(
    @Param("id") sessionId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsedId = z.string().uuid().safeParse(sessionId);
    const parsedBody = api.PlaybackPlayingRequestSchema.safeParse(body === undefined ? {} : body);
    if (!parsedId.success || !parsedBody.success) {
      throw new BadRequestException("Invalid playback confirmation");
    }
    return this.playbackService.confirmPlaying(parsedId.data, this.getUserId(req));
  }

  @Public()
  @Get("v1/playback/:id/manifest")
  @ApiEndpoint({
    summary: "Get public playback sources",
    response: api.PlaybackManifestResponseSchema,
  })
  async getManifest(@Param("id") mediaId: string) {
    return this.playbackService.getManifest(mediaId);
  }

  @Public()
  @Get("v1/playback/:id/thumbnail")
  @ApiEndpoint({ summary: "Get the public thumbnail URL", response: api.Thumbnail })
  async getThumbnail(@Param("id") mediaId: string) {
    return this.playbackService.getThumbnail(mediaId);
  }
}
