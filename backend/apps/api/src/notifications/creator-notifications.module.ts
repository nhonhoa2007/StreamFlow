import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { CreatorNotificationsController } from "./creator-notifications.controller.js";
import { CreatorNotificationsService } from "./creator-notifications.service.js";

@Module({})
export class CreatorNotificationsModule {
  static register(databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: CreatorNotificationsModule,
      controllers: [CreatorNotificationsController],
      providers: [
        CreatorNotificationsService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
      ],
    };
  }
}
