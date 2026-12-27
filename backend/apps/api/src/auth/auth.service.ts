import { ConflictException, Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type {
  AuthResponse,
  LoginRequest,
  RegisterRequest,
  UserSummary,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  createRefreshSession,
  createUser,
  findSessionByTokenHash,
  findUserByEmail,
  findUserById,
  getPostgresErrorCode,
  lockUserAuthSessions,
  revokeAllSessionsForUser,
  revokeSession,
} from "@streamflow/database";
import jwt from "jsonwebtoken";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { generateOpaqueToken, hashPassword, hashToken, verifyPassword } from "./crypto.util.js";

export interface AuthSessionResult {
  response: AuthResponse;
  rawRefreshToken: string;
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
    @Inject(API_CONFIG_TOKEN)
    private readonly config: { JWT_SECRET: string; NODE_ENV: string },
  ) {}

  private signAccessToken(user: { id: string; email: string; role: "USER" | "ADMIN" }): string {
    return jwt.sign(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
      },
      this.config.JWT_SECRET,
      {
        expiresIn: "15m",
      },
    );
  }

  private async issueSession(
    db: DatabaseHandle["db"],
    user: AuthResponse["user"],
  ): Promise<AuthSessionResult> {
    const { rawToken, tokenHash } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await createRefreshSession(db, {
      userId: user.id,
      tokenHash,
      expiresAt,
    });

    const accessToken = this.signAccessToken(user);

    return {
      response: {
        accessToken,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
        },
      },
      rawRefreshToken: rawToken,
    };
  }

  async register(data: RegisterRequest): Promise<AuthSessionResult> {
    const passwordHash = await hashPassword(data.password);

    return this.databaseHandle.db.transaction(async (tx) => {
      let user: Awaited<ReturnType<typeof createUser>>;
      try {
        user = await createUser(tx, { email: data.email, passwordHash, role: "USER" });
      } catch (err: unknown) {
        if (getPostgresErrorCode(err) === "23505") {
          throw new ConflictException("Email already registered");
        }
        throw err;
      }
      return this.issueSession(tx, user);
    });
  }

  async login(data: LoginRequest): Promise<AuthSessionResult> {
    const user = await findUserByEmail(this.databaseHandle.db, data.email);
    if (!user) {
      throw new UnauthorizedException("Invalid email or password");
    }

    const isMatch = await verifyPassword(user.passwordHash, data.password);
    if (!isMatch) {
      throw new UnauthorizedException("Invalid email or password");
    }

    return this.databaseHandle.db.transaction(async (tx) => {
      await lockUserAuthSessions(tx, user.id);
      return this.issueSession(tx, user);
    });
  }

  async refresh(rawRefreshToken?: string): Promise<AuthSessionResult> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException("Refresh token missing");
    }

    const tokenHash = hashToken(rawRefreshToken);
    const result = await this.databaseHandle.db.transaction(async (tx) => {
      const initialSession = await findSessionByTokenHash(tx, tokenHash);
      if (!initialSession || initialSession.expiresAt.getTime() < Date.now()) {
        throw new UnauthorizedException("Invalid or expired refresh token");
      }

      await lockUserAuthSessions(tx, initialSession.userId);

      // Re-read under the per-user lock so concurrent rotations/revocations are visible.
      const session = await findSessionByTokenHash(tx, tokenHash);
      if (!session || session.expiresAt.getTime() < Date.now()) {
        throw new UnauthorizedException("Invalid or expired refresh token");
      }

      if (session.revokedAt !== null || !(await revokeSession(tx, session.id))) {
        await revokeAllSessionsForUser(tx, session.userId);
        // Commit the revocations before returning an authentication error.
        return null;
      }

      const user = await findUserById(tx, session.userId);
      if (!user) throw new UnauthorizedException("User not found");
      return this.issueSession(tx, user);
    });

    if (!result) {
      throw new UnauthorizedException("Token reuse detected. All sessions revoked.");
    }
    return result;
  }

  async logout(rawRefreshToken?: string): Promise<void> {
    if (rawRefreshToken) {
      const tokenHash = hashToken(rawRefreshToken);
      await this.databaseHandle.db.transaction(async (tx) => {
        const initialSession = await findSessionByTokenHash(tx, tokenHash);
        if (!initialSession) return;
        await lockUserAuthSessions(tx, initialSession.userId);
        const session = await findSessionByTokenHash(tx, tokenHash);
        if (session && session.revokedAt === null) {
          await revokeSession(tx, session.id);
        }
      });
    }
  }

  async getMe(userId: string): Promise<UserSummary> {
    const user = await findUserById(this.databaseHandle.db, userId);
    if (!user) {
      throw new UnauthorizedException("User not found");
    }
    return {
      id: user.id,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt.toISOString(),
    };
  }
}
