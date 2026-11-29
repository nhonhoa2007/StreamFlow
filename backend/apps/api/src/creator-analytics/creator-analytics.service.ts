import { Inject, Injectable } from "@nestjs/common";
import { type DatabaseHandle, getCreatorAnalytics } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

@Injectable()
export class CreatorAnalyticsService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
  ) {}

  get(userId: string) {
    return getCreatorAnalytics(this.databaseHandle, userId);
  }
}
