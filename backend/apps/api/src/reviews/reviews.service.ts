import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { Actor, MediaType, VersionedMediaInput } from "@streamflow/contracts";
import {
  type DatabaseHandle,
  SubmissionConflictError,
  decideReview,
  findOwnedSubmission,
  listFailedPublications,
  listPendingReviews,
  retryPublication,
  usersTable,
} from "@streamflow/database";
import { eq } from "drizzle-orm";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

@Injectable()
export class ReviewsService {
  constructor(@Inject(DATABASE_HANDLE_TOKEN) private readonly handle: DatabaseHandle) {}

  async list(actor: Actor, query: { cursor?: string; limit: number; type?: MediaType }) {
    await this.requireAdmin(actor);
    return listPendingReviews(this.handle, query);
  }

  async listFailedPublications(
    actor: Actor,
    query: { cursor?: string; limit: number; type?: MediaType },
  ) {
    await this.requireAdmin(actor);
    return listFailedPublications(this.handle, query);
  }

  async get(actor: Actor, mediaId: string) {
    const admin = await this.requireAdmin(actor);
    const detail = await findOwnedSubmission(this.handle.db, admin, mediaId);
    if (!detail) throw new NotFoundException("Review item not found");
    if (!detail.ownerId) return { ...detail, ownerEmail: null };
    const [owner] = await this.handle.db
      .select({ email: usersTable.email })
      .from(usersTable)
      .where(eq(usersTable.id, detail.ownerId))
      .limit(1);
    return { ...detail, ownerEmail: owner?.email ?? null };
  }

  async decide(
    actor: Actor,
    input: VersionedMediaInput & { decision: "APPROVE" | "REJECT"; reason?: string },
  ) {
    try {
      return await decideReview(this.handle, await this.requireAdmin(actor), input);
    } catch (error) {
      return this.mapError(error);
    }
  }

  async retryPublication(actor: Actor, input: VersionedMediaInput) {
    try {
      return await retryPublication(this.handle, await this.requireAdmin(actor), input);
    } catch (error) {
      return this.mapError(error);
    }
  }

  private async requireAdmin(actor: Actor): Promise<Actor> {
    const [user] = await this.handle.db
      .select({ id: usersTable.id, role: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.id, actor.id))
      .limit(1);
    if (!user || user.role !== "ADMIN")
      throw new ForbiddenException("Administrator role is required");
    return { id: user.id, role: "ADMIN" };
  }

  private mapError(error: unknown): never {
    if (error instanceof SubmissionConflictError) throw new ConflictException(error.message);
    if (error instanceof Error && error.message === "Submission not found")
      throw new NotFoundException("Review item not found");
    throw error;
  }
}
