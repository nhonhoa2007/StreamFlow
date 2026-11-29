import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  KkphimPlaybackProgressInputSchema,
  KkphimPlaybackStartInputSchema,
  KkphimSaveMovieInputSchema,
} from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import type { RequestUser } from "../auth/auth.guard.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { KkphimLibraryService } from "./kkphim-library.service.js";

const MovieIdSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9._:-]+$/);
const SessionIdSchema = z.string().uuid();

@Controller("v1/library/kkphim")
@ApiTags("KKPhim library")
@ApiAuthenticated()
export class KkphimLibraryController {
  constructor(
    @Inject(KkphimLibraryService)
    private readonly library: KkphimLibraryService,
  ) {}

  private getUserId(req: FastifyRequest): string {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) throw new BadRequestException("User context not available");
    return user.sub;
  }

  private movieId(value: string): string {
    const parsed = MovieIdSchema.safeParse(value);
    if (!parsed.success) throw new BadRequestException("Invalid KKPhim movie ID");
    return parsed.data;
  }

  @Get("movies")
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "List the current account's saved KKPhim movies and progress",
    response: api.KkphimLibraryResponseSchema,
  })
  list(@Req() req: FastifyRequest) {
    return this.library.list(this.getUserId(req));
  }

  @Put("movies/:movieId")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Save a provider movie in the current account's library",
    body: api.KkphimSaveMovieInputSchema,
    response: api.KkphimLibraryItemSchema,
  })
  save(@Param("movieId") movieId: string, @Body() body: unknown, @Req() req: FastifyRequest) {
    const parsed = KkphimSaveMovieInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.library.save(this.getUserId(req), this.movieId(movieId), parsed.data);
  }

  @Delete("movies/:movieId")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Remove a provider movie from the current account's library",
    response: api.KkphimSavedResultSchema,
  })
  remove(@Param("movieId") movieId: string, @Req() req: FastifyRequest) {
    return this.library.remove(this.getUserId(req), this.movieId(movieId));
  }

  @Post("movies/:movieId/playback")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Start a saved KKPhim episode and return its resume position",
    body: api.KkphimPlaybackStartInputSchema,
    response: api.KkphimPlaybackStartResponseSchema,
  })
  startPlayback(
    @Param("movieId") movieId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsed = KkphimPlaybackStartInputSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.library.startPlayback(this.getUserId(req), this.movieId(movieId), parsed.data);
  }

  @Put("playback-sessions/:sessionId/progress")
  @HttpCode(HttpStatus.OK)
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Store monotonic native KKPhim playback progress",
    body: api.KkphimPlaybackProgressInputSchema,
    response: api.KkphimPlaybackProgressResponseSchema,
  })
  updateProgress(
    @Param("sessionId") sessionId: string,
    @Body() body: unknown,
    @Req() req: FastifyRequest,
  ) {
    const parsedId = SessionIdSchema.safeParse(sessionId);
    const parsed = KkphimPlaybackProgressInputSchema.safeParse(body);
    if (!parsedId.success || !parsed.success) {
      throw new BadRequestException("Invalid KKPhim playback progress");
    }
    return this.library.updateProgress(this.getUserId(req), parsedId.data, parsed.data);
  }
}
