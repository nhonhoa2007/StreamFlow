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
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { UpdateSubmissionMetadataSchema, VersionedMediaInputSchema } from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { SubmissionsService } from "./submissions.service.js";

@Controller("v1/me/media")
@ApiTags("My submissions")
@ApiAuthenticated()
export class SubmissionsController {
  constructor(@Inject(SubmissionsService) private readonly submissions: SubmissionsService) {}

  private actor(req: FastifyRequest) {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub || !user.role) throw new BadRequestException("User context not available");
    return { id: user.sub, role: user.role } as const;
  }

  @Get()
  @ApiEndpoint({
    summary: "List your submissions",
    response: api.SubmissionPageSchema,
    query: api.SubmissionQuery,
  })
  list(
    @Req() req: FastifyRequest,
    @Query("cursor") cursor?: string,
    @Query("limit") rawLimit?: string,
  ) {
    const limit = rawLimit === undefined ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new BadRequestException("limit must be between 1 and 50");
    return this.submissions.list(this.actor(req), { cursor, limit });
  }

  @Get(":id")
  @ApiEndpoint({ summary: "Get a submission", response: api.SubmissionDetailSchema })
  get(@Param("id") mediaId: string, @Req() req: FastifyRequest) {
    return this.submissions.get(this.actor(req), mediaId);
  }

  @Patch(":id")
  @ApiEndpoint({
    summary: "Edit submission metadata",
    response: api.SubmissionDetailSchema,
    body: api.UpdateSubmissionMetadataSchema,
    description: "Requires expectedVersion and at least one of title or description.",
  })
  update(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = UpdateSubmissionMetadataSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.submissions.update(this.actor(req), mediaId, parsed.data);
  }

  @Post(":id/resubmit")
  @ApiEndpoint({
    summary: "Resubmit a rejected submission",
    response: api.SubmissionDetailSchema,
    body: api.VersionBody,
    status: 201,
  })
  resubmit(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.submissions.resubmit(this.actor(req), parsed.data);
  }

  @Post(":id/retry-processing")
  @ApiEndpoint({
    summary: "Retry failed processing",
    response: api.SubmissionDetailSchema,
    body: api.VersionBody,
    status: 201,
  })
  retryProcessing(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.submissions.retryProcessing(this.actor(req), parsed.data);
  }

  @Post(":id/preview")
  @Header("Cache-Control", "private, no-store")
  @ApiEndpoint({
    summary: "Issue a private playback preview",
    response: api.PreviewResponseSchema,
    status: 201,
    description:
      "Returns expiring capability URLs for private HLS assets. Use GET/HEAD on these URLs as returned; they carry authorization in the URL and do not require a Bearer header. Keep them private.",
  })
  preview(@Param("id") mediaId: string, @Req() req: FastifyRequest) {
    const baseUrl = `${req.protocol}://${req.headers.host ?? req.hostname}`;
    return this.submissions.preview(this.actor(req), mediaId, baseUrl);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiEndpoint({ summary: "Delete a submission", body: api.VersionBody, status: 204 })
  async delete(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    await this.submissions.delete(this.actor(req), parsed.data);
  }
}
