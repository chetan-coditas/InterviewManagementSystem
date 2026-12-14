import { createApp } from "./app.ts";
import { createServer } from "./http/server.ts";
import { startOverdueWorker } from "./worker.ts";

const port = Number(process.env.PORT ?? 3000);
const app = createApp({
  clock: process.env.FIXED_CLOCK ? () => new Date(process.env.FIXED_CLOCK as string) : undefined,
  timezone: process.env.OFFICE_TZ,
});

const server = createServer(app);
server.listen(port, () => {
  console.log(`Interview Management System listening on http://localhost:${port}`);
  if (app.ctx.store.users.length > 0) {
    console.log(`[seed] ${app.ctx.store.users.length} user account(s) seeded from the environment`);
  }
});

if (process.env.DISABLE_WORKER !== "1") {
  const interval = Number(process.env.WORKER_INTERVAL_MS ?? 30_000);
  startOverdueWorker(app, Number.isFinite(interval) && interval >= 1_000 ? interval : 30_000);
  console.log("[worker] overdue scanner running in-process");
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
