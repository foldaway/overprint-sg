import { checkMissingDataAndAlert } from "./alerts.js";
import type { Env } from "./env.js";
import { handleExport } from "./export.js";
import { ingestAllFeeds } from "./ingest.js";

async function fetch(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  void ctx;

  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return Response.json({ ok: true }, { status: 200 });
  }
  if (url.pathname === "/export") {
    return handleExport(request, env);
  }

  return Response.json({ error: "Not Found" }, { status: 404 });
}

async function runScheduled(env: Env): Promise<void> {
  try {
    const summary = await ingestAllFeeds(env);
    console.log(JSON.stringify({ event: "ingest.done", totals: summary.totals }));
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "ingest.failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  try {
    await checkMissingDataAndAlert(env);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "alert.failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

async function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  void controller;
  ctx.waitUntil(runScheduled(env));
}

export default { fetch, scheduled } satisfies ExportedHandler<Env>;
