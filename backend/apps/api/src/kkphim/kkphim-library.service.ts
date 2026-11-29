import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type {
  KkphimPlaybackProgressInput,
  KkphimPlaybackProgressResponse,
  KkphimPlaybackStartInput,
  KkphimPlaybackStartResponse,
  KkphimSaveMovieInput,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  listKkphimLibrary,
  removeKkphimMovie,
  saveKkphimMovie,
  startKkphimPlayback,
  updateKkphimPlaybackProgress,
} from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

@Injectable()
export class KkphimLibraryService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
  ) {}

  async list(userId: string) {
    return { items: await listKkphimLibrary(this.databaseHandle.db, userId) };
  }

  save(userId: string, movieId: string, input: KkphimSaveMovieInput) {
    return saveKkphimMovie(this.databaseHandle.db, userId, movieId, input);
  }

  async remove(userId: string, movieId: string) {
    await removeKkphimMovie(this.databaseHandle.db, userId, movieId);
    return { saved: false as const };
  }

  async startPlayback(
    userId: string,
    movieId: string,
    input: KkphimPlaybackStartInput,
  ): Promise<KkphimPlaybackStartResponse> {
    try {
      return await startKkphimPlayback(this.databaseHandle.db, userId, movieId, input);
    } catch (error) {
      if (error instanceof Error && error.message === "KKPHIM_LIBRARY_NOT_FOUND") {
        throw new NotFoundException("Saved KKPhim movie not found");
      }
      throw error;
    }
  }

  async updateProgress(
    userId: string,
    sessionId: string,
    input: KkphimPlaybackProgressInput,
  ): Promise<KkphimPlaybackProgressResponse> {
    try {
      return await updateKkphimPlaybackProgress(
        this.databaseHandle.db,
        userId,
        sessionId,
        input.sequence,
        input.positionMs,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "KKPHIM_PLAYBACK_SESSION_NOT_FOUND") {
        throw new NotFoundException("KKPhim playback session not found");
      }
      throw error;
    }
  }
}
