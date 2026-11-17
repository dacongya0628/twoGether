import { HttpException } from "@nestjs/common";
import { parentPort, workerData } from "node:worker_threads";
import { ContentState } from "./content-state";
import type { AdminState } from "./content.types";

// Reuse the exact synchronous validators; only metadata crosses the worker boundary.
const { state, method, args } = workerData as { state: AdminState; method: "uploadAction" | "uploadRelease"; args: unknown[] };
const content = new ContentState(state);
try {
  const result = method === "uploadAction"
    ? content.uploadAction(...args as Parameters<ContentState["uploadAction"]>)
    : content.uploadRelease(...args as Parameters<ContentState["uploadRelease"]>);
  parentPort!.postMessage({ state, result, obsoleteFiles: content.obsoleteFiles });
} catch (error) {
  parentPort!.postMessage({ error: error instanceof HttpException
    ? { status: error.getStatus(), response: error.getResponse() }
    : { status: 500, response: "Upload processing failed" } });
}
