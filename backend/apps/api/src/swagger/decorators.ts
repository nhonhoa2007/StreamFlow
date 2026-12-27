import { applyDecorators } from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiForbiddenResponse,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiUnauthorizedResponse,
  type SchemaObject,
} from "@nestjs/swagger";
import { z } from "zod";

function toSchema(schema: z.ZodType): SchemaObject {
  const generated = z.toJSONSchema(schema, {
    target: "openapi-3.0",
    reused: "inline",
    io: "input",
    unrepresentable: "any",
    override(ctx) {
      const def = ctx.zodSchema._zod.def;
      if (def.type === "date") {
        ctx.jsonSchema.type = "string";
      }
      if (def.type === "default" && ctx.jsonSchema.default === undefined) {
        ctx.jsonSchema.default = def.defaultValue;
      }
      if (def.type === "object" && def.catchall === undefined) {
        // Zod strip-mode objects accept extra input keys; shared response contracts
        // also need not enumerate every field returned by the service.
        ctx.jsonSchema.additionalProperties = true;
      }
    },
  });
  const { $schema: _schema, ...rest } = generated as Record<string, unknown>;
  return rest as SchemaObject;
}

/** Documentation only: runtime authentication remains in AuthGuard/RolesGuard. */
export function ApiAuthenticated(adminOnly = false) {
  return applyDecorators(
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: "Missing, invalid or expired access token" }),
    ApiForbiddenResponse({
      description: adminOnly ? "Requires the ADMIN role" : "Insufficient permissions",
    }),
  );
}

export function ApiEndpoint(options: {
  summary: string;
  description?: string;
  body?: z.ZodType;
  query?: z.ZodType;
  response?: z.ZodType;
  status?: number;
}) {
  const decorators = [
    ApiOperation({ summary: options.summary, description: options.description }),
    ApiResponse({
      status: options.status ?? 200,
      description: options.status === 204 ? "Deleted; no response body" : "Success",
      ...(options.response ? { schema: toSchema(options.response) } : {}),
    }),
  ];
  if (options.body) {
    decorators.push(ApiBody({ required: true, schema: toSchema(options.body) }));
  }
  if (options.query) {
    const schema = toSchema(options.query);
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      decorators.push(
        ApiQuery({
          name,
          required: schema.required?.includes(name) ?? false,
          schema: property,
        }),
      );
    }
  }
  if (options.body || options.query) {
    decorators.push(ApiBadRequestResponse({ description: "Request validation failed" }));
  }
  return applyDecorators(...decorators);
}
