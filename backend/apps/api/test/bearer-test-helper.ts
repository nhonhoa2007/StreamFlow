import { type DatabaseHandle, usersTable } from "@streamflow/database";
import jwt from "jsonwebtoken";

export async function createTestBearer(
  db: DatabaseHandle["db"],
  secret: string,
  claims: { sub: string; email: string; role: "ADMIN" | "USER" },
): Promise<string> {
  await db.insert(usersTable).values({
    id: claims.sub,
    email: claims.email,
    role: claims.role,
    passwordHash: "unused-for-bearer-tests",
  });
  return jwt.sign(claims, secret, { expiresIn: "1h" });
}
