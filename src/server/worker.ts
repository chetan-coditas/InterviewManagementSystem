import type { App } from "./app.ts";

/**
 * Polls for overdue interviews and closes past-day no-shows. A no-op when the
 * worker is not running because the dashboard computes overdue status on read.
 */
export function startOverdueWorker(app: App, intervalMs = 30_000): () => void {
  const run = (): void => {
    try {
      const result = app.tick();
      if (result.alerts.length > 0) {
        console.log(
          `[worker] raised ${result.alerts.length} overdue alert(s): ${result.alerts
            .map((alert) => alert.id)
            .join(", ")}`,
        );
      }
      if (result.noShows.length > 0) {
        console.log(`[worker] marked ${result.noShows.length} interview(s) as NO_SHOW`);
      }
    } catch (error) {
      console.error("[worker] overdue scan failed", error);
    }
  };
  run();
  const timer = setInterval(run, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return () => clearInterval(timer);
}
