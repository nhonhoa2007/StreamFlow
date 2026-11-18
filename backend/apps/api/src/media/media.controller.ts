import { Controller, Get, Inject, Param, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { Public } from "../auth/public.decorator.js";
import { ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { MediaService } from "./media.service.js";

@Public()
@Controller("v1/media")
@ApiTags("Catalog")
export class MediaController {
  constructor(
    @Inject(MediaService)
    private readonly mediaService: MediaService,
  ) {}

  @Get()
  @ApiEndpoint({
    summary: "List published media",
    response: api.PaginatedMediaResponseSchema,
    query: api.CursorPaginationQuerySchema,
  })
  async list(@Query() query: Record<string, unknown>) {
    return this.mediaService.list(query);
  }

  @Get(":id")
  @ApiEndpoint({ summary: "Get media details", response: api.MediaDetailSchema })
  async getDetail(@Param("id") id: string) {
    return this.mediaService.getDetail(id);
  }
}

@Public()
@Controller("v1/search")
@ApiTags("Catalog")
export class SearchController {
  constructor(
    @Inject(MediaService)
    private readonly mediaService: MediaService,
  ) {}

  @Get()
  @ApiEndpoint({
    summary: "Search published media",
    response: api.PaginatedMediaResponseSchema,
    query: api.SearchQuerySchema,
  })
  async search(@Query() query: Record<string, unknown>) {
    return this.mediaService.search(query);
  }
}
