import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { CreatorAnalyticsController } from "./creator-analytics.controller.js";
import { CreatorAnalyticsService } from "./creator-analytics.service.js";

@Module({})
export class CreatorAnalyticsModule {
  static register(databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: CreatorAnalyticsModule,
      controllers: [CreatorAnalyticsController],
      providers: [
        CreatorAnalyticsService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
      ],
    };
  }
}
