import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Req,
  Res,
} from "@nestjs/common";
import { ApiCookieAuth, ApiTags } from "@nestjs/swagger";
import { LoginRequestSchema, RegisterRequestSchema } from "@streamflow/contracts";
import type { FastifyReply, FastifyRequest } from "fastify";
import { API_CONFIG_TOKEN } from "../constants.js";
import { ApiAuthenticated, ApiEndpoint } from "../swagger/decorators.js";
import * as api from "../swagger/schemas.js";
import { AuthService } from "./auth.service.js";
import { Public } from "./public.decorator.js";

const COOKIE_NAME = "refresh_token";

@Controller("v1/auth")
@ApiTags("Authentication")
export class AuthController {
  constructor(
    @Inject(AuthService)
    private readonly authService: AuthService,
    @Inject(API_CONFIG_TOKEN)
    private readonly config: { NODE_ENV: string },
  ) {}

  private setRefreshTokenCookie(reply: FastifyReply, token: string) {
    const isProduction = this.config.NODE_ENV === "production";
    reply.setCookie(COOKIE_NAME, token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: "lax",
      path: "/v1/auth",
      maxAge: 7 * 24 * 60 * 60,
    });
  }

  private clearRefreshTokenCookie(reply: FastifyReply) {
    reply.clearCookie(COOKIE_NAME, {
      path: "/v1/auth",
    });
  }

  @Public()
  @Post("register")
  @ApiEndpoint({
    summary: "Register an account",
    response: api.AuthResponseSchema,
    body: api.RegisterRequestSchema,
    status: 201,
    description: "Sets the HttpOnly refresh_token cookie (path /v1/auth).",
  })
  async register(
    @Body() body: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const parsed = RegisterRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }

    const { response, rawRefreshToken } = await this.authService.register(parsed.data);
    this.setRefreshTokenCookie(reply, rawRefreshToken);
    return response;
  }

  @Public()
  @Post("login")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Log in",
    response: api.AuthResponseSchema,
    body: api.LoginRequestSchema,
    description:
      "Sets the HttpOnly refresh_token cookie. Copy accessToken into Authorize to call protected APIs.",
  })
  async login(
    @Body() body: Record<string, unknown>,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const parsed = LoginRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.message);
    }

    const { response, rawRefreshToken } = await this.authService.login(parsed.data);
    this.setRefreshTokenCookie(reply, rawRefreshToken);
    return response;
  }

  @Public()
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Rotate the refresh token",
    response: api.AuthResponseSchema,
    description:
      "Requires the refresh_token cookie set by login/register. The browser sends it automatically on this origin; JavaScript cannot set this HttpOnly cookie.",
  })
  @ApiCookieAuth("refreshCookie")
  async refresh(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const rawToken = req.cookies?.[COOKIE_NAME];
    const { response, rawRefreshToken } = await this.authService.refresh(rawToken);
    this.setRefreshTokenCookie(reply, rawRefreshToken);
    return response;
  }

  @Public()
  @Post("logout")
  @HttpCode(HttpStatus.OK)
  @ApiEndpoint({
    summary: "Log out",
    response: api.StatusOk,
    description: "Revokes the refresh session when its cookie is present and clears the cookie.",
  })
  async logout(@Req() req: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const rawToken = req.cookies?.[COOKIE_NAME];
    await this.authService.logout(rawToken);
    this.clearRefreshTokenCookie(reply);
    return { status: "ok" };
  }

  @Get("me")
  @ApiEndpoint({ summary: "Get the current user", response: api.UserSummarySchema })
  @ApiAuthenticated()
  async getMe(@Req() req: FastifyRequest) {
    const user = (req as unknown as { user?: { sub: string } }).user;
    if (!user?.sub) {
      throw new BadRequestException("User context not available");
    }
    return this.authService.getMe(user.sub);
  }
}
