import {
  BadRequestException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Req,
} from "@nestjs/common";
import { CreatorNotificationSchema } from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { CreatorNotificationsService } from "./creator-notifications.service.js";

@Controller("v1/me/notifications")
@ApiAuthenticated()
export class CreatorNotificationsController {
  constructor(
    @Inject(CreatorNotificationsService)
    private readonly notifications: CreatorNotificationsService,
  ) {}

  private userId(req: FastifyRequest) {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) throw new BadRequestException("User context not available");
    return user.sub;
  }

  @Get()
  @ApiEndpoint({
    summary: "List your creator notifications",
    response: api.CreatorNotificationListSchema,
  })
  list(@Req() req: FastifyRequest) {
    return this.notifications.list(this.userId(req));
  }

  @Patch(":id/read")
  @ApiEndpoint({
    summary: "Mark one of your creator notifications as read",
    response: CreatorNotificationSchema,
  })
  async markRead(@Param("id") id: string, @Req() req: FastifyRequest) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new BadRequestException("Notification ID must be a UUID");
    }
    const result = await this.notifications.markRead(this.userId(req), id);
    if (!result) throw new NotFoundException("Notification not found");
    return result;
  }
}
