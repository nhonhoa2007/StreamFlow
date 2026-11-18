import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";

import {
  AdminCreateMediaSchema,
  AdminUpdateMediaSchema,
  VersionedMediaInputSchema,
} from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { AdminService } from "./admin.service.js";

@Roles("ADMIN")
@Controller("v1/admin/media")
@ApiTags("Admin media")
@ApiAuthenticated(true)
export class AdminController {
  constructor(
    @Inject(AdminService)
    private readonly adminService: AdminService,
  ) {}

  private actor(req: FastifyRequest) {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub || !user.role) throw new BadRequestException("User context not available");
    return { id: user.sub, role: user.role };
  }

  @Post()
  @ApiEndpoint({
    summary: "Create a media draft",
    response: api.AdminMediaResponse,
    body: api.AdminCreateMediaSchema,
    status: 201,
  })
  async create(@Body() body: Record<string, unknown>, @Req() req: FastifyRequest) {
    const parsed = AdminCreateMediaSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    return this.adminService.create(this.actor(req), parsed.data);
  }

  @Get()
  @ApiEndpoint({
    summary: "List all media including drafts",
    response: api.AdminMediaListResponse,
  })
  async list() {
    return this.adminService.list();
  }

  @Patch(":id")
  @ApiEndpoint({
    summary: "Update media metadata",
    response: api.AdminMediaResponse,
    body: api.AdminUpdateMediaSchema,
    description:
      "Publication is controlled by review approval. Directly setting READY is rejected.",
  })
  async update(@Param("id") id: string, @Body() body: Record<string, unknown>) {
    const parsed = AdminUpdateMediaSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    return this.adminService.update(id, parsed.data);
  }

  @Delete(":id")
  @ApiEndpoint({
    summary: "Queue media removal",
    response: api.RemovalQueued,
    body: api.VersionBody,
  })
  async delete(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = VersionedMediaInputSchema.safeParse({ ...body, mediaId: id });
    if (!parsed.success) throw new BadRequestException(parsed.error.message);
    return this.adminService.delete(this.actor(req), id, parsed.data.expectedVersion);
  }

  @Post(":id/transcode")
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiEndpoint({
    summary: "Retry failed private-source transcoding",
    response: api.TranscodeQueued,
    status: 202,
  })
  async transcode(@Param("id") id: string) {
    return this.adminService.triggerTranscode(id);
  }

  @Get(":id/transcode-jobs")
  @ApiEndpoint({
    summary: "List transcode jobs for media",
    response: api.AdminTranscodeJobsResponseSchema,
  })
  async listTranscodeJobs(@Param("id") id: string) {
    return this.adminService.getTranscodeJobs(id);
  }
}
