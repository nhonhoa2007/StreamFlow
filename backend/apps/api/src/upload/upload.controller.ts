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

@Controller("v1/admin/uploads")
@ApiTags("Uploads (legacy)")
@ApiAuthenticated()
export class UploadController {
  constructor(
    @Inject(UploadService)
    private readonly uploadService: UploadService,
  ) {}

  private getActor(req: FastifyRequest): { id: string; role: "USER" | "ADMIN" } {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub || !user.role) {
      throw new BadRequestException("User context not available");
    }
    return { id: user.sub, role: user.role };
  }

  @Post("init")
  @Roles("USER", "ADMIN")
  @ApiEndpoint({
    summary: "Initialize a direct upload (legacy route)",
    response: api.InitUploadResponseSchema,
    body: api.InitUploadRequestSchema,
    status: 201,
    description: "Available to USER and ADMIN. Prefer /v1/uploads/init.",
  })
  async init(@Body() body: Record<string, unknown>, @Req() req: FastifyRequest) {
    const parsed = InitUploadRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    return this.uploadService.init(this.getActor(req), parsed.data);
  }

  @Post(":id/complete")
  @HttpCode(HttpStatus.OK)
  @Roles("USER", "ADMIN")
  @ApiEndpoint({
    summary: "Complete an upload (legacy route)",
    response: api.CompleteUploadResponseSchema,
  })
  async complete(@Param("id") uploadId: string, @Req() req: FastifyRequest) {
    return this.uploadService.complete(this.getActor(req), uploadId);
  }

  @Get(":id")
  @Roles("USER", "ADMIN")
  @ApiEndpoint({
    summary: "Get an upload session (legacy route)",
    response: api.UploadSessionDetailSchema,
  })
  async getSession(@Param("id") uploadId: string, @Req() req: FastifyRequest) {
    return this.uploadService.getSession(this.getActor(req), uploadId);
  }

  @Post("cleanup")
  @HttpCode(HttpStatus.OK)
  @Roles("ADMIN")
  @ApiEndpoint({
    summary: "Clean up expired upload sessions",
    response: api.UploadCleanup,
    description: "Requires the ADMIN role.",
  })
  async cleanup() {
    return this.uploadService.cleanupExpired();
  }
}
