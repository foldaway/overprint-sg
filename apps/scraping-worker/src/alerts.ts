/**
 * Tier-1 missing-data alert (A7): a source with zero new rows inside its alert window triggers a
 * structured warning and, when `ALERT_WEBHOOK_URL` is set, a JSON webhook POST.
 *
 * Cloudflare Workers compatible: no Node imports.
 */
import type { Env } from "./env.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  defaultFetch,
  toWholeSecondIso,
  type IngestOptions,
} from "./ingest.js";
import { SOURCES } from "./sources.js";

const HOUR_MS = 3_600_000;

export interface AlertResult {
  checkedAt: string;
  missingSources: string[];
  /** `true` only when the webhook answered with a 2xx status. */
  webhookSent: boolean;
}

interface SourceWindow {
  source: string;
  alertWindowHours: number;
}

function uniqueSourceWindows(): SourceWindow[] {
  const windows = new Map<string, number>();
  for (const config of SOURCES) {
    windows.set(config.id, Math.max(windows.get(config.id) ?? 0, config.alertWindowHours));
  }
  return [...windows].map(([source, alertWindowHours]) => ({ source, alertWindowHours }));
}

async function postWebhook(
  url: string,
  payload: { text: string; missingSources: string[]; checkedAt: string },
  options: IngestOptions,
): Promise<boolean> {
  const fetchFn = options.fetchFn ?? defaultFetch;
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    if (!response.ok) {
      console.error(
        JSON.stringify({ level: "error", event: "alert.webhook-failed", status: response.status }),
      );
      return false;
    }
    return true;
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        event: "alert.webhook-failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
}

/**
 * Count rows fetched inside each source's window. Never throws for webhook problems, so the cron
 * run is not marked as failed because of a broken alert channel.
 */
export async function checkMissingDataAndAlert(
  env: Env,
  options: IngestOptions = {},
): Promise<AlertResult> {
  const now = (options.now ?? (() => new Date()))();
  const checkedAt = toWholeSecondIso(now);
  const windows = uniqueSourceWindows();

  const results = await env.DB.batch<{ count: number }>(
    windows.map(({ source, alertWindowHours }) =>
      env.DB.prepare("SELECT COUNT(*) AS count FROM records WHERE source = ? AND fetched_at >= ?").bind(
        source,
        toWholeSecondIso(new Date(now.getTime() - alertWindowHours * HOUR_MS)),
      ),
    ),
  );

  const missing: SourceWindow[] = windows.filter(
    (_window, index) => (results[index]?.results[0]?.count ?? 0) === 0,
  );
  const missingSources = missing.map(({ source }) => source);
  if (missing.length === 0) {
    return { checkedAt, missingSources, webhookSent: false };
  }

  const text = `Overprint scraper: no new records from ${missing
    .map(({ source, alertWindowHours }) => `${source} (last ${alertWindowHours}h)`)
    .join(", ")}.`;
  console.warn(
    JSON.stringify({ level: "warn", event: "alert.missing-data", missingSources, checkedAt }),
  );

  const webhookUrl = env.ALERT_WEBHOOK_URL?.trim();
  if (webhookUrl === undefined || webhookUrl === "") {
    return { checkedAt, missingSources, webhookSent: false };
  }
  const webhookSent = await postWebhook(webhookUrl, { text, missingSources, checkedAt }, options);
  return { checkedAt, missingSources, webhookSent };
}
