import { type DynamicModule, Module } from "@nestjs/common";
import { API_CONFIG_TOKEN } from "../constants.js";
import { KkphimController } from "./kkphim.controller.js";
import { type KkphimConfig, KkphimService } from "./kkphim.service.js";

@Module({})
export class KkphimModule {
  static register(config: KkphimConfig): DynamicModule {
    return {
      module: KkphimModule,
      controllers: [KkphimController],
      providers: [KkphimService, { provide: API_CONFIG_TOKEN, useValue: config }],
      exports: [KkphimService],
    };
  }
}
