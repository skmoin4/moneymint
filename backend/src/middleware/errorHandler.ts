import { Request, Response, NextFunction } from "express";
import multer from "multer";
import { HttpError } from "../utils/httpError";
import { reportServerError } from "../services/monitor";

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
) {
  if (err instanceof HttpError) {
    return res.status(err.status).json(err.code ? { error: err.message, code: err.code } : { error: err.message });
  }
  if (err instanceof multer.MulterError) {
    if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "File is too large (max 5 MB)" });
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }
  const requestId = res.locals.requestId as string | undefined;
  console.error(JSON.stringify({ t: new Date().toISOString(), id: requestId, level: "error", path: _req.originalUrl.split("?")[0], error: String((err as Error)?.stack ?? err).slice(0, 4000) }));
  reportServerError(_req.originalUrl.split("?")[0], String((err as Error)?.message ?? err));
  res.status(500).json({ error: "Internal server error", requestId });
}
