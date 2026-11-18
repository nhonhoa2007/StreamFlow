import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { ApiParam, ApiTags } from "@nestjs/swagger";
import { Public } from "../auth/public.decorator.js";
import { ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { KkphimService } from "./kkphim.service.js";

@Public()
@Controller("v1/kkphim")
@ApiTags("KKPhim")
export class KkphimController {
  constructor(@Inject(KkphimService) private readonly service: KkphimService) {}

  @Get("movies")
  @ApiEndpoint({
    summary: "List the latest provider movies",
    response: api.KkphimMoviePageSchema,
    query: api.KkphimPageQuery,
  })
  list(@Query() query: Record<string, unknown>) {
    return this.service.list(query);
  }

  @Get("search")
  @ApiEndpoint({
    summary: "Search provider movies",
    response: api.KkphimMoviePageSchema,
    query: api.KkphimSearchQuery,
  })
  search(@Query() query: Record<string, unknown>) {
    return this.service.search(query);
  }

  @Get("movies/:slug")
  @ApiEndpoint({ summary: "Get movie details and episodes", response: api.KkphimMovieDetailSchema })
  @ApiParam({
    name: "slug",
    schema: { type: "string", maxLength: 255, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$" },
  })
  detail(@Param("slug") slug: string) {
    return this.service.getDetail(slug);
  }
}
