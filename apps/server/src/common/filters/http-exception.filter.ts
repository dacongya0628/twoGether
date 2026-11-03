import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import type { Response } from "express";
import { ERROR_CODES } from "@twogether/shared";

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      if (typeof body === "object" && body !== null && "code" in body) {
        const payload = body as { code: string; message: string };
        response.status(status).json({
          error: { code: payload.code, message: payload.message },
        });
        return;
      }

      if (typeof body === "object" && body !== null && "message" in body) {
        const payload = body as { message: string | string[] };
        const message = Array.isArray(payload.message)
          ? payload.message.join("; ")
          : payload.message;
        response.status(status).json({
          error: { code: ERROR_CODES.VALIDATION_FAILED, message },
        });
        return;
      }

      response.status(status).json({
        error: {
          code: ERROR_CODES.VALIDATION_FAILED,
          message: typeof body === "string" ? body : "Request failed",
        },
      });
      return;
    }

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
      },
    });
  }
}
