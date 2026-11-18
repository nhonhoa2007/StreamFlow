import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  AddPlaylistItemSchema,
  CreatePlaylistSchema,
  ReorderPlaylistItemsSchema,
  UpdatePlaylistSchema,
} from "@streamflow/contracts";
import type { FastifyRequest } from "fastify";
import type { RequestUser } from "../auth/auth.guard.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { PlaylistService } from "./playlist.service.js";

@Controller("v1/playlists")
@ApiTags("Playlists")
@ApiAuthenticated()
export class PlaylistController {
  constructor(
    @Inject(PlaylistService)
    private readonly playlistService: PlaylistService,
  ) {}

  private getUserId(req: FastifyRequest): string {
    const user = (req as unknown as { user?: RequestUser }).user;
    if (!user?.sub) {
      throw new BadRequestException("User context not available");
    }
    return user.sub;
  }

  @Post()
  @ApiEndpoint({
    summary: "Create a playlist",
    response: api.PlaylistSummarySchema,
    body: api.CreatePlaylistSchema,
    status: 201,
  })
  async create(@Body() body: Record<string, unknown>, @Req() req: FastifyRequest) {
    const parsed = CreatePlaylistSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    const userId = this.getUserId(req);
    return this.playlistService.create(userId, parsed.data);
  }

  @Get()
  @ApiEndpoint({ summary: "List your playlists", response: api.PlaylistSummarySchema.array() })
  async list(@Req() req: FastifyRequest) {
    const userId = this.getUserId(req);
    return this.playlistService.list(userId);
  }

  @Get(":id")
  @ApiEndpoint({ summary: "Get a playlist and its items", response: api.PlaylistDetailSchema })
  async getDetail(@Param("id") id: string, @Req() req: FastifyRequest) {
    const userId = this.getUserId(req);
    return this.playlistService.getDetail(id, userId);
  }

  @Patch(":id")
  @ApiEndpoint({
    summary: "Update a playlist",
    response: api.PlaylistSummarySchema,
    body: api.UpdatePlaylistSchema,
  })
  async update(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = UpdatePlaylistSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    return this.playlistService.update(id, this.getUserId(req), parsed.data);
  }

  @Delete(":id")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({ summary: "Delete a playlist", response: api.Deleted })
  async delete(@Param("id") id: string, @Req() req: FastifyRequest) {
    return this.playlistService.delete(id, this.getUserId(req));
  }

  @Post(":id/items")
  @ApiEndpoint({
    summary: "Add an item to a playlist",
    response: api.PlaylistItem,
    body: api.AddPlaylistItemSchema,
    status: 201,
  })
  async addItem(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = AddPlaylistItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    const userId = this.getUserId(req);
    return this.playlistService.addItem(id, userId, parsed.data.mediaId);
  }

  @Delete(":id/items/:itemId")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({ summary: "Remove a playlist item", response: api.Deleted })
  async removeItem(
    @Param("id") id: string,
    @Param("itemId") itemId: string,
    @Req() req: FastifyRequest,
  ) {
    const userId = this.getUserId(req);
    return this.playlistService.removeItem(id, userId, itemId);
  }

  @Patch(":id/items/reorder")
  @ApiEndpoint({
    summary: "Reorder playlist items",
    response: api.PlaylistReordered,
    body: api.ReorderPlaylistItemsSchema,
    description: "Pass the current expectedVersion and item IDs; a stale version returns 409.",
  })
  async reorder(
    @Param("id") id: string,
    @Body() body: Record<string, unknown>,
    @Req() req: FastifyRequest,
  ) {
    const parsed = ReorderPlaylistItemsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }
    const userId = this.getUserId(req);
    return this.playlistService.reorder(
      id,
      userId,
      parsed.data.expectedVersion,
      parsed.data.itemIds,
    );
  }
}
