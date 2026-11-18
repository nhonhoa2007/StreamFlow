import { Controller, Get } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Public } from "../auth/public.decorator.js";
import { Roles } from "../auth/roles.decorator.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";

@Controller("test")
@ApiTags("Experiments")
export class ExperimentsController {
  @Public()
  @Get("cpu-block")
  @ApiEndpoint({
    summary: "Block the event loop for 500 ms",
    response: api.CpuBlock,
    description: "Only registered in test mode or when ENABLE_EXPERIMENTS=true.",
  })
  cpuBlock() {
    const start = Date.now();
    // Synchronous loop blocking event loop for 500ms for testing purposes
    while (Date.now() - start < 500) {}
    return {
      status: "blocked",
      durationMs: Date.now() - start,
    };
  }

  @Roles("ADMIN")
  @Get("admin-only")
  @ApiEndpoint({ summary: "Verify administrator access", response: api.AdminExperiment })
  @ApiAuthenticated()
  adminOnly() {
    return { status: "admin-ok" };
  }
}
