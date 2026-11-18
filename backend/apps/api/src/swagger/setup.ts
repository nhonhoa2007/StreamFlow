import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { ApiEnv } from "@streamflow/config";

export function setupSwagger(
  app: NestFastifyApplication,
  config: Pick<ApiEnv, "NODE_ENV" | "ENABLE_SWAGGER">,
): void {
  const enabled =
    config.ENABLE_SWAGGER === undefined
      ? config.NODE_ENV !== "production"
      : config.ENABLE_SWAGGER === "true";
  if (!enabled) return;

  const options = new DocumentBuilder()
    .setTitle("StreamFlow API")
    .setDescription(
      "StreamFlow catalog, authentication, playback, uploads and moderation API. " +
        "Log in through POST /v1/auth/login, then paste accessToken into Authorize. " +
        "Login/register also set an HttpOnly refresh_token cookie; the browser sends it " +
        "automatically for refresh/logout on the same API origin. " +
        "Custom Zod refinements and cross-field validation remain enforced by the API.",
    )
    .setVersion("1.0")
    .addBearerAuth({ type: "http", scheme: "bearer", bearerFormat: "JWT" })
    .addCookieAuth("refresh_token", { type: "apiKey", in: "cookie" }, "refreshCookie")
    .build();

  SwaggerModule.setup("docs", app, () => SwaggerModule.createDocument(app, options), {
    jsonDocumentUrl: "/docs-json",
    raw: ["json"],
    customSiteTitle: "StreamFlow API documentation",
    swaggerOptions: {
      persistAuthorization: false,
      withCredentials: true,
      tagsSorter: "alpha",
      operationsSorter: "alpha",
    },
  });
}
