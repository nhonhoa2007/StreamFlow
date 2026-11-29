import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import type { FastifyAdapter } from "@nestjs/platform-fastify";
import { MetricsService } from "./metrics.service.js";

@Injectable()
export class MetricsHttp implements OnModuleInit {
  constructor(
    @Inject(HttpAdapterHost)
    private readonly adapterHost: HttpAdapterHost<FastifyAdapter>,
    @Inject(MetricsService)
    private readonly metricsService: MetricsService,
  ) {}

  onModuleInit(): void {
    const fastify = this.adapterHost.httpAdapter.getInstance();
    fastify.addHook("onResponse", (request, reply, done) => {
      const route = request.routeOptions.url ?? "unmatched";
      if (route !== "/metrics") {
        this.metricsService.recordHttpRequest(
          request.method,
          route,
          reply.statusCode,
          reply.elapsedTime / 1000,
        );
      }
      done();
    });
  }
}
