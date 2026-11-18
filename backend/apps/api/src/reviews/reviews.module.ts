import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { ReviewsController } from "./reviews.controller.js";
import { ReviewsService } from "./reviews.service.js";

@Module({})
export class ReviewsModule {
  static register(databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: ReviewsModule,
      controllers: [ReviewsController],
      providers: [ReviewsService, { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle }],
    };
  }
}
