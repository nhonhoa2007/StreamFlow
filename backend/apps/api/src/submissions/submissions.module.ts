import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { PreviewModule } from "../preview/preview.module.js";
import { SubmissionsController } from "./submissions.controller.js";
import { SubmissionsService } from "./submissions.service.js";

@Module({})
export class SubmissionsModule {
  static register(config: unknown, databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: SubmissionsModule,
      imports: [PreviewModule.register(config, databaseHandle)],
      controllers: [SubmissionsController],
      providers: [
        SubmissionsService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
        { provide: API_CONFIG_TOKEN, useValue: config },
      ],
    };
  }
}
