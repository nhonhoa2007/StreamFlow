import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { KkphimLibraryController } from "./kkphim-library.controller.js";
import { KkphimLibraryService } from "./kkphim-library.service.js";

@Module({})
export class KkphimLibraryModule {
  static register(databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: KkphimLibraryModule,
      controllers: [KkphimLibraryController],
      providers: [
        KkphimLibraryService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
      ],
    };
  }
}
