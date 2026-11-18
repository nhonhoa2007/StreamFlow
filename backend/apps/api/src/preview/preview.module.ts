import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { PreviewController } from "./preview.controller.js";
import { PreviewService } from "./preview.service.js";

@Module({})
export class PreviewModule {
  static register(config: unknown, databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: PreviewModule,
      controllers: [PreviewController],
      providers: [
        PreviewService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
        { provide: API_CONFIG_TOKEN, useValue: config },
      ],
      exports: [PreviewService],
    };
  }
}
