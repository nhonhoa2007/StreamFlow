import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  MediaTypeSchema,
  RejectReviewSchema,
  VersionedMediaInputSchema,
} from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { ReviewsService } from "./reviews.service.js";

@Roles("ADMIN")
@Controller("v1/admin/reviews")
@ApiTags("Admin reviews")
@ApiAuthenticated(true)
export class ReviewsController {
  constructor(@Inject(ReviewsService) private readonly reviews: ReviewsService) {}

  private actor(req: FastifyRequest) {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub || !user.role) throw new BadRequestException("User context not available");
    return { id: user.sub, role: user.role } as const;
  }

  @Get()
  @ApiEndpoint({
    summary: "List submissions awaiting review",
    response: api.SubmissionPageSchema,
    query: api.ReviewQuery,
  })
  list(
    @Req() req: FastifyRequest,
    @Query("cursor") cursor?: string,
    @Query("limit") rawLimit?: string,
    @Query("type") rawType?: string,
  ) {
    const type = MediaTypeSchema.optional().safeParse(rawType);
    if (!type.success) throw new BadRequestException("type must be AUDIO or VIDEO");
    const limit = rawLimit === undefined ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new BadRequestException("limit must be between 1 and 50");
    return this.reviews.list(this.actor(req), { cursor, limit, type: type.data });
  }

  @Get("failed-publications")
  @ApiEndpoint({
    summary: "List failed publications",
    response: api.SubmissionPageSchema,
    query: api.ReviewQuery,
  })
  listFailedPublications(
    @Req() req: FastifyRequest,
    @Query("cursor") cursor?: string,
    @Query("limit") rawLimit?: string,
    @Query("type") rawType?: string,
  ) {
    const type = MediaTypeSchema.optional().safeParse(rawType);
    if (!type.success) throw new BadRequestException("type must be AUDIO or VIDEO");
    const limit = rawLimit === undefined ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      throw new BadRequestException("limit must be between 1 and 50");
    return this.reviews.listFailedPublications(this.actor(req), { cursor, limit, type: type.data });
  }

  @Get(":id")
  @ApiEndpoint({ summary: "Get a review item", response: api.SubmissionDetailSchema })
  get(@Param("id") mediaId: string, @Req() req: FastifyRequest) {
    return this.reviews.get(this.actor(req), mediaId);
  }

  @Post(":id/approve")
  @ApiEndpoint({
    summary: "Approve a submission",
    response: api.SubmissionDetailSchema,
    body: api.VersionBody,
    status: 201,
  })
  approve(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.reviews.decide(this.actor(req), { ...parsed.data, decision: "APPROVE" });
  }

  @Post(":id/reject")
  @ApiEndpoint({
    summary: "Reject a submission",
    response: api.SubmissionDetailSchema,
    body: api.RejectReviewSchema.omit({ mediaId: true }),
    status: 201,
  })
  reject(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = RejectReviewSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.reviews.decide(this.actor(req), { ...parsed.data, decision: "REJECT" });
  }

  @Post(":id/retry-publication")
  @ApiEndpoint({
    summary: "Retry failed publication",
    response: api.SubmissionDetailSchema,
    body: api.VersionBody,
    status: 201,
  })
  retryPublication(
    @Param("id") mediaId: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.reviews.retryPublication(this.actor(req), parsed.data);
  }
}
