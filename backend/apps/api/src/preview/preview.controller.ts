import { All, BadRequestException, Controller, Inject, Param, Req, Res } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { FastifyReply, FastifyRequest } from "fastify";
import { Public } from "../auth/public.decorator.js";
import { PreviewService } from "./preview.service.js";

@ApiExcludeController()
@Controller("v1/preview")
export class PreviewController {
  constructor(@Inject(PreviewService) private readonly previews: PreviewService) {}

  private relativePath(req: FastifyRequest): string {
    const params = (req.params ?? {}) as Record<string, string>;
    const value = params["*"] ?? params["0"] ?? params.path;
    if (!value) throw new BadRequestException("Preview path is required");
    return value;
  }

  @All(":capability/*")
  @Public()
  async get(
    @Param("capability") capability: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ) {
    reply.header("referrer-policy", "no-referrer");
    if (req.method === "HEAD") {
      const metadata = await this.previews.head(capability, this.relativePath(req));
      reply.status(200);
      reply.header("content-type", metadata.contentType);
      reply.header("content-length", metadata.sizeBytes);
      reply.header("accept-ranges", "bytes");
      reply.header("etag", metadata.etag);
      reply.header("cache-control", "private, no-store");
      return reply.send();
    }
    if (req.method !== "GET") return reply.status(405).send();
    const result = await this.previews.read(capability, this.relativePath(req), req.headers.range);
    reply.status(result.statusCode);
    reply.header("content-type", result.contentType);
    reply.header("content-length", result.sizeBytes);
    reply.header("accept-ranges", "bytes");
    reply.header("etag", result.etag);
    if (result.contentRange) reply.header("content-range", result.contentRange);
    reply.header("cache-control", "private, no-store");
    return reply.send(result.body);
  }
}
