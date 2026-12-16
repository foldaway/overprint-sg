import type { Env } from "./env.js";

async function fetch(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  void env;
  void ctx;

  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/health") {
    return Response.json({ ok: true }, { status: 200 });
  }

  return Response.json({ error: "Not Found" }, { status: 404 });
}

async function scheduled(
  controller: ScheduledController,
  env: Env,
  ctx: ExecutionContext,
): Promise<void> {
  // Stub ready for Step 9 hourly feed collection.
  void controller;
  void env;
  void ctx;
}

export default { fetch, scheduled } satisfies ExportedHandler<Env>;
