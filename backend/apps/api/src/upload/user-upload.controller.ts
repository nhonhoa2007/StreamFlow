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
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { InitUploadRequestSchema } from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { UploadService } from "./upload.service.js";

@Roles("USER", "ADMIN")
@Controller("v1/uploads")
@ApiTags("Uploads")
@ApiAuthenticated()
export class UserUploadController {
  constructor(@Inject(UploadService) private readonly uploadService: UploadService) {}

  private actor(req: FastifyRequest) {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub || !user.role) throw new BadRequestException("User context not available");
    return { id: user.sub, role: user.role } as const;
  }

  @Get("limits")
  @ApiEndpoint({ summary: "Get upload size limits", response: api.UploadLimitsSchema })
  getLimits() {
    return this.uploadService.getLimits();
  }

  @Post("init")
  @ApiEndpoint({
    summary: "Initialize a direct upload",
    response: api.InitUploadResponseSchema,
    body: api.InitUploadRequestSchema,
    status: 201,
    description:
      "Upload bytes with PUT to presignedUrl, then call complete. MIME type must match AUDIO/VIDEO; runtime quotas and size limits also apply.",
  })
  async init(@Body() body: Record<string, unknown>, @Req() req: FastifyRequest) {
    const parsed = InitUploadRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.uploadService.init(this.actor(req), parsed.data);
  }

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Complete and verify an upload",
    response: api.CompleteUploadResponseSchema,
  })
  async complete(@Param("id") uploadId: string, @Req() req: FastifyRequest) {
    return this.uploadService.complete(this.actor(req), uploadId);
  }

  @Get(":id")
  @ApiEndpoint({ summary: "Get an upload session", response: api.UploadSessionDetailSchema })
  async getSession(@Param("id") uploadId: string, @Req() req: FastifyRequest) {
    return this.uploadService.getSession(this.actor(req), uploadId);
  }
}
