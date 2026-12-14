import { afterEach, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import {
  JPEG_BYTES,
  PNG_BYTES,
  loginHttp,
  request,
  setup,
  startHttp,
  stopHttp,
  type Setup,
} from "./helpers.ts";

const servers: Server[] = [];

async function boot(options: { now?: string } = {}): Promise<{
  ctx: Setup;
  baseUrl: string;
}> {
  const ctx = setup(options);
  const { server, baseUrl } = await startHttp(ctx.app);
  servers.push(server);
  return { ctx, baseUrl };
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => stopHttp(server)));
});

describe("HTTP API", () => {
  it("serves a health check without authentication", async () => {
    const { baseUrl } = await boot();
    const response = await request(baseUrl, "/api/health");
    expect(response.status).toBe(200);
    expect(response.json.status).toBe("ok");
  });

  it("enforces authentication and returns the standard error envelope", async () => {
    const { baseUrl } = await boot();
    const response = await request(baseUrl, "/api/candidates");
    expect(response.status).toBe(401);
    expect(response.json.error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects bad credentials and accepts the seeded HR account", async () => {
    const { baseUrl } = await boot();
    const bad = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { username: "hr", password: "wrong" },
    });
    expect(bad.status).toBe(401);
    expect(bad.json.error.code).toBe("INVALID_CREDENTIALS");

    const good = await loginHttp(baseUrl);
    expect(good.token).toHaveLength(64);
    const me = await request(baseUrl, "/api/auth/me", { token: good.token });
    expect(me.status).toBe(200);
    expect(me.json.user).toMatchObject({ username: "hr", role: "HR_ADMIN" });
    expect(me.json.user).not.toHaveProperty("passwordHash");

    const viaCookie = await request(baseUrl, "/api/auth/me", { cookie: good.cookie });
    expect(viaCookie.status).toBe(200);
  });

  it("invalidates the bearer session on logout", async () => {
    const { baseUrl } = await boot();
    const { token } = await loginHttp(baseUrl);
    expect((await request(baseUrl, "/api/auth/logout", { method: "POST", token })).status).toBe(200);
    expect((await request(baseUrl, "/api/auth/me", { token })).status).toBe(401);
  });

  it("rate-limits repeated failed sign-ins", async () => {
    const { baseUrl } = await boot();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const failed = await request(baseUrl, "/api/auth/login", {
        method: "POST",
        body: { username: "hr", password: "wrong" },
      });
      expect(failed.status).toBe(401);
    }
    const blocked = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      body: { username: "hr", password: "hr12345" },
    });
    expect(blocked.status).toBe(429);
    expect(blocked.json.error.code).toBe("RATE_LIMITED");
  });

  it("requires Origin for cookie-authenticated writes and only logs out via POST", async () => {
    const { baseUrl } = await boot();
    const { cookie } = await loginHttp(baseUrl);

    const missingOrigin = await request(baseUrl, "/api/candidates", {
      method: "POST",
      cookie,
      body: { fullName: "Asha Rao" },
    });
    expect(missingOrigin.status).toBe(403);

    const sameOrigin = await request(baseUrl, "/api/candidates", {
      method: "POST",
      cookie,
      headers: { origin: baseUrl },
      body: { fullName: "Asha Rao" },
    });
    expect(sameOrigin.status).toBe(201);

    expect((await request(baseUrl, "/logout", { cookie })).status).toBe(404);
    const loggedOut = await request(baseUrl, "/logout", {
      method: "POST",
      cookie,
      headers: { origin: baseUrl },
    });
    expect(loggedOut.status).toBe(303);
    expect((await request(baseUrl, "/api/auth/me", { cookie })).status).toBe(401);
  });

  it("forbids the wrong role in both directions", async () => {
    const { baseUrl } = await boot();
    const hr = await loginHttp(baseUrl);
    const security = await loginHttp(baseUrl, "security", "security12345");

    const asSecurity = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: security.token,
      body: { fullName: "Nope" },
    });
    expect(asSecurity.status).toBe(403);
    expect(asSecurity.json.error.code).toBe("FORBIDDEN");

    const candidate = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: hr.token,
      body: { fullName: "Asha Rao" },
    });
    const interview = await request(baseUrl, "/api/interviews", {
      method: "POST",
      token: hr.token,
      body: { candidateId: candidate.json.candidate.id, scheduledDate: "2026-06-15", startTime: "10:00" },
    });
    expect(interview.status).toBe(201);
    const entry = await request(baseUrl, `/api/visits/${interview.json.visitId}/entry`, {
      method: "POST",
      token: hr.token,
      body: { data: Buffer.from("photo").toString("base64"), mimeType: "image/jpeg" },
    });
    expect(entry.status).toBe(403);
  });

  it("returns field errors for invalid input", async () => {
    const { baseUrl } = await boot();
    const { token } = await loginHttp(baseUrl);
    const response = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token,
      body: { fullName: "   ", email: "bad" },
    });
    expect(response.status).toBe(422);
    expect(response.json.error.code).toBe("VALIDATION_ERROR");
    expect(response.json.error.fields).toHaveProperty("fullName");
    expect(response.json.error.fields).toHaveProperty("email");
  });

  it("runs the full journey: book, enter, start, overdue, acknowledge, return", async () => {
    const { ctx, baseUrl } = await boot();
    const hr = await loginHttp(baseUrl);
    const security = await loginHttp(baseUrl, "security", "security12345");
    const date = "2026-06-15";

    const candidate = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: hr.token,
      body: { fullName: "Asha Rao", phone: "+91 98765 43210", email: "asha@example.com" },
    });
    expect(candidate.status).toBe(201);
    const interview = await request(baseUrl, "/api/interviews", {
      method: "POST",
      token: hr.token,
      body: { candidateId: candidate.json.candidate.id, scheduledDate: date, startTime: "10:00" },
    });
    expect(interview.status).toBe(201);
    expect(interview.json.interview.durationMinutes).toBe(15);
    const visitId = interview.json.visitId as string;
    expect(visitId).toBeTruthy();

    const expected = await request(baseUrl, "/api/visits/expected", { token: security.token });
    expect(expected.status).toBe(200);
    expect(expected.json.items).toHaveLength(1);
    expect(expected.json.items[0].visit.id).toBe(visitId);

    const entry = await request(baseUrl, `/api/visits/${visitId}/entry`, {
      method: "POST",
      token: security.token,
      body: { data: JPEG_BYTES.toString("base64"), mimeType: "image/jpeg" },
    });
    expect(entry.status).toBe(201);
    expect(entry.json.visit.status).toBe("INSIDE");

    const duplicate = await request(baseUrl, `/api/visits/${visitId}/entry`, {
      method: "POST",
      token: security.token,
      body: { data: PNG_BYTES.toString("base64"), mimeType: "image/png" },
    });
    expect(duplicate.status).toBe(200);
    expect(duplicate.json.duplicate).toBe(true);

    const started = await request(baseUrl, `/api/visits/${visitId}/interview-start`, {
      method: "POST",
      token: security.token,
    });
    expect(started.status).toBe(200);
    expect(started.json.visit.status).toBe("IN_INTERVIEW");
    expect(started.json.visit.durationSnapshotMinutes).toBe(15);

    ctx.clock.advanceMinutes(16);

    const dashboard = await request(baseUrl, "/api/dashboard", { token: hr.token });
    expect(dashboard.status).toBe(200);
    expect(dashboard.json.counts.overdueCandidates).toBe(1);
    expect(dashboard.json.overdueCandidates[0].id).toBe(visitId);

    const alerts = await request(baseUrl, "/api/alerts", { token: security.token });
    expect(alerts.status).toBe(200);
    expect(alerts.json.items).toHaveLength(1);
    const alertId = alerts.json.items[0].alert.id as string;

    const acknowledged = await request(baseUrl, `/api/alerts/${alertId}/acknowledge`, {
      method: "POST",
      token: security.token,
    });
    expect(acknowledged.status).toBe(200);
    expect(acknowledged.json.alert.status).toBe("ACKNOWLEDGED");

    const returned = await request(baseUrl, `/api/visits/${visitId}/return`, {
      method: "POST",
      token: security.token,
    });
    expect(returned.status).toBe(200);
    expect(returned.json.visit.status).toBe("RETURNED");

    const finalDashboard = await request(baseUrl, "/api/dashboard", { token: hr.token });
    expect(finalDashboard.json.counts.overdueCandidates).toBe(0);
    expect(finalDashboard.json.counts.completedInterviews).toBe(1);
    expect(finalDashboard.json.counts.openAlerts).toBe(0);
  });

  it("accepts a multipart photo upload for entry", async () => {
    const { baseUrl } = await boot();
    const hr = await loginHttp(baseUrl);
    const security = await loginHttp(baseUrl, "security", "security12345");
    const candidate = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: hr.token,
      body: { fullName: "Asha Rao" },
    });
    const interview = await request(baseUrl, "/api/interviews", {
      method: "POST",
      token: hr.token,
      body: {
        candidateId: candidate.json.candidate.id,
        scheduledDate: "2026-06-15",
        startTime: "10:00",
      },
    });
    const form = new FormData();
    form.append("photo", new Blob([JPEG_BYTES], { type: "image/jpeg" }), "capture.jpg");
    const entry = await request(baseUrl, `/api/visits/${interview.json.visitId}/entry`, {
      method: "POST",
      token: security.token,
      body: form,
    });
    expect(entry.status).toBe(201);
    expect(entry.json.visit.status).toBe("INSIDE");

    const photoResponse = await fetch(`${baseUrl}/api/visits/${interview.json.visitId}/photo`, {
      headers: { authorization: `Bearer ${security.token}` },
    });
    expect(photoResponse.status).toBe(200);
    expect(photoResponse.headers.get("content-type")).toBe("image/jpeg");
    expect(photoResponse.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await photoResponse.arrayBuffer())).toEqual(JPEG_BYTES);
  });

  it("rejects an invalid photo and a cross-origin write", async () => {
    const { baseUrl } = await boot();
    const hr = await loginHttp(baseUrl);
    const security = await loginHttp(baseUrl, "security", "security12345");
    const candidate = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: hr.token,
      body: { fullName: "Asha Rao" },
    });
    const interview = await request(baseUrl, "/api/interviews", {
      method: "POST",
      token: hr.token,
      body: {
        candidateId: candidate.json.candidate.id,
        scheduledDate: "2026-06-15",
        startTime: "10:00",
      },
    });

    const wrongType = await request(baseUrl, `/api/visits/${interview.json.visitId}/entry`, {
      method: "POST",
      token: security.token,
      body: { data: Buffer.from("pdf").toString("base64"), mimeType: "application/pdf" },
    });
    expect(wrongType.status).toBe(422);
    expect(wrongType.json.error.code).toBe("PHOTO_INVALID");

    const crossOrigin = await request(baseUrl, "/api/candidates", {
      method: "POST",
      token: hr.token,
      body: { fullName: "Mallory" },
      headers: { origin: "https://evil.example" },
    });
    expect(crossOrigin.status).toBe(403);
  });

  it("returns JSON 404 for unknown API routes", async () => {
    const { baseUrl } = await boot();
    const response = await request(baseUrl, "/api/does-not-exist");
    expect(response.status).toBe(404);
    expect(response.json.error.code).toBe("NOT_FOUND");
  });

  it("redirects unauthenticated pages to login and renders role pages", async () => {
    const { baseUrl } = await boot();
    const redirect = await request(baseUrl, "/hr/dashboard");
    expect(redirect.status).toBe(303);
    expect(redirect.headers.get("location")).toBe("/login");

    const login = await request(baseUrl, "/login");
    expect(login.status).toBe(200);
    expect(login.text).toContain("Sign in");

    const hr = await loginHttp(baseUrl);
    const hrPage = await request(baseUrl, "/hr/dashboard", { cookie: hr.cookie });
    expect(hrPage.status).toBe(200);
    expect(hrPage.text).toContain("HR dashboard");

    const security = await loginHttp(baseUrl, "security", "security12345");
    const wrongRole = await request(baseUrl, "/hr/dashboard", { cookie: security.cookie });
    expect(wrongRole.status).toBe(303);
    expect(wrongRole.headers.get("location")).toBe("/security/expected");

    const securityPage = await request(baseUrl, "/security/expected", { cookie: security.cookie });
    expect(securityPage.status).toBe(200);
    expect(securityPage.text).toContain("Expected visitors");
  });
});
