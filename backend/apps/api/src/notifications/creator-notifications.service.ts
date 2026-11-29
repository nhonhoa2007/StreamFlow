import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  type DatabaseHandle,
  listCreatorNotifications,
  markCreatorNotificationRead,
} from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

@Injectable()
export class CreatorNotificationsService {
  constructor(@Inject(DATABASE_HANDLE_TOKEN) private readonly handle: DatabaseHandle) {}

  list(userId: string) {
    return listCreatorNotifications(this.handle.db, userId);
  }

  async markRead(userId: string, notificationId: string) {
    const result = await markCreatorNotificationRead(this.handle.db, userId, notificationId);
    if (!result) throw new NotFoundException("Notification not found");
    return result;
  }
}
