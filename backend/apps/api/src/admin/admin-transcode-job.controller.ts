import { Controller, Get, Inject, Param } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Roles } from "../auth/roles.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { AdminService } from "./admin.service.js";

@Roles("ADMIN")
@Controller("v1/admin/transcode-jobs")
@ApiTags("Admin media")
@ApiAuthenticated(true)
export class AdminTranscodeJobController {
  constructor(
    @Inject(AdminService)
    private readonly adminService: AdminService,
  ) {}

  @Get(":id")
  @ApiEndpoint({
    summary: "Get transcode job status",
    response: api.TranscodeJobStatusResponseSchema,
  })
  async getJob(@Param("id") id: string) {
    return this.adminService.getTranscodeJobById(id);
  }
}
