import { type DynamicModule, Module } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import {
  AdminDiscoveryController,
  DiscoveryController,
  DiscoveryPlaybackController,
} from "./discovery.controller.js";
import { type DiscoveryConfig, DiscoveryService } from "./discovery.service.js";

@Module({})
export class DiscoveryModule {
  static register(config: DiscoveryConfig, databaseHandle: DatabaseHandle): DynamicModule {
    return {
      module: DiscoveryModule,
      controllers: [DiscoveryController, DiscoveryPlaybackController, AdminDiscoveryController],
      providers: [
        DiscoveryService,
        { provide: DATABASE_HANDLE_TOKEN, useValue: databaseHandle },
        { provide: API_CONFIG_TOKEN, useValue: config },
      ],
      exports: [DiscoveryService],
    };
  }
}
