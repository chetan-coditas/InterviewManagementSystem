import { createApp } from "./app.ts";
import { startOverdueWorker } from "./worker.ts";

const app = createApp();
const interval = Number(process.env.WORKER_INTERVAL_MS ?? 30_000);
startOverdueWorker(app, Number.isFinite(interval) && interval >= 1_000 ? interval : 30_000);
console.log("[worker] overdue scanner running");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[worker] received ${signal}, exiting`);
    process.exit(0);
  });
}
