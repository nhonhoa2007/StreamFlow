import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { UploadController } from "./upload.controller.js";
import { UploadService } from "./upload.service.js";
import { UserUploadController } from "./user-upload.controller.js";

@Module({})
export class UploadModule {
  static register(config: unknown, databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: UploadModule,
      imports: [],
      controllers: [UploadController, UserUploadController],
      providers: [
        UploadService,
        { provide: API_CONFIG_TOKEN, useValue: config },
        {
          provide: DATABASE_HANDLE_TOKEN,
          useValue: databaseHandle,
        },
      ],
      exports: [UploadService],
    };
  }
}
