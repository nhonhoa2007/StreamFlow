# Swagger API documentation

Approved in chat on 2026-11-14.

## Intent and scope

Make existing StreamFlow APIs discoverable and callable through Swagger UI at
`/docs`, with an OpenAPI document at `/docs-json`. Document current controllers,
request bodies, query parameters, responses, and authentication. Reuse shared Zod
contracts wherever available. Include Bearer JWT authorization and explain the
existing HttpOnly refresh cookie flow.

## Approach

Use `@nestjs/swagger` with the existing NestJS 11/Fastify application and a small
Zod 3 to OpenAPI schema adapter. Controller decorators keep documentation beside
the routes. A handwritten standalone specification would duplicate routes and
validation; converting runtime validation to DTO classes would expand this task
unnecessarily.

## Configuration and constraints

`ENABLE_SWAGGER=true|false` overrides the default: enabled in development/test,
disabled in production. Disabling removes both UI assets and specification routes.
Keep existing API routes, validation, response codes, and authorization behavior.
Private preview streams are capability URLs, not ordinary JWT JSON endpoints;
describe this flow and omit the wildcard transport endpoint from Swagger.
Preserve the current working changes and do not commit unrelated work.

## Verification

Test real HTTP responses for documentation, assets and enabled/disabled modes;
inspect generated request/query schemas, public versus protected routes, cookie
authentication, and response status codes. Run API/config tests, typecheck, build,
and scoped formatting checks. Update README and `.env.example` with usage.
