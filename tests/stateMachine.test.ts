import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import {
  assertCanApplyEvent,
  canApplyEvent,
  deadlineFor,
  eventStatusAfter,
  isInterviewCompleted,
  isVisitOverdue,
} from "../src/domain/stateMachine.ts";
import type { Visit, VisitEventType, VisitStatus } from "../src/domain/types.ts";

function visit(overrides: Partial<Visit> = {}): Visit {
  return {
    id: "V-0001",
    interviewId: "I-0001",
    candidateId: "C-0001",
    status: "EXPECTED",
    durationSnapshotMinutes: null,
    checkInAt: null,
    interviewStartAt: null,
    returnAt: null,
    exitAt: null,
    checkInPhotoId: null,
    rowVersion: 0,
    createdAt: new Date("2026-06-15T03:00:00.000Z"),
    updatedAt: new Date("2026-06-15T03:00:00.000Z"),
    ...overrides,
  };
}

describe("visit state machine", () => {
  const statuses: VisitStatus[] = ["EXPECTED", "INSIDE", "IN_INTERVIEW", "RETURNED", "EXITED"];

  it("only allows ENTRY from EXPECTED", () => {
    expect(canApplyEvent("EXPECTED", "ENTRY")).toBe(true);
    for (const status of statuses.filter((candidate) => candidate !== "EXPECTED")) {
      expect(canApplyEvent(status, "ENTRY")).toBe(false);
    }
    expect(eventStatusAfter("ENTRY")).toBe("INSIDE");
  });

  it("only allows INTERVIEW_START from INSIDE", () => {
    for (const status of statuses) {
      expect(canApplyEvent(status, "INTERVIEW_START")).toBe(status === "INSIDE");
    }
    expect(eventStatusAfter("INTERVIEW_START")).toBe("IN_INTERVIEW");
  });

  it("only allows RETURN from IN_INTERVIEW", () => {
    for (const status of statuses) {
      expect(canApplyEvent(status, "RETURN")).toBe(status === "IN_INTERVIEW");
    }
    expect(eventStatusAfter("RETURN")).toBe("RETURNED");
  });

  it("allows EXIT from inside states but not from EXPECTED or EXITED", () => {
    expect(canApplyEvent("EXPECTED", "EXIT")).toBe(false);
    expect(canApplyEvent("INSIDE", "EXIT")).toBe(true);
    expect(canApplyEvent("IN_INTERVIEW", "EXIT")).toBe(true);
    expect(canApplyEvent("RETURNED", "EXIT")).toBe(true);
    expect(canApplyEvent("EXITED", "EXIT")).toBe(false);
    expect(eventStatusAfter("EXIT")).toBe("EXITED");
  });

  it("throws a deliberate 409 for invalid transitions", () => {
    const error = (() => {
      try {
        assertCanApplyEvent("EXPECTED", "RETURN");
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("INVALID_TRANSITION");
    expect((error as AppError).status).toBe(409);
    expect(() => assertCanApplyEvent("INSIDE", "RETURN")).toThrow(AppError);
  });

  it("has no deadline until the interview actually starts", () => {
    expect(deadlineFor(visit())).toBeNull();
    expect(deadlineFor(visit({ interviewStartAt: new Date("2026-06-15T04:30:00.000Z") }))).toBeNull();
    const deadline = deadlineFor(
      visit({
        status: "IN_INTERVIEW",
        interviewStartAt: new Date("2026-06-15T04:30:00.000Z"),
        durationSnapshotMinutes: 15,
      }),
    );
    expect(deadline?.toISOString()).toBe("2026-06-15T04:45:00.000Z");
  });

  it("computes overdue only while in interview and strictly past the deadline", () => {
    const base = visit({
      status: "IN_INTERVIEW",
      interviewStartAt: new Date("2026-06-15T04:30:00.000Z"),
      durationSnapshotMinutes: 15,
    });
    expect(isVisitOverdue(base, new Date("2026-06-15T04:45:00.000Z"))).toBe(false);
    expect(isVisitOverdue(base, new Date("2026-06-15T04:45:00.001Z"))).toBe(true);
    expect(isVisitOverdue({ ...base, status: "RETURNED" }, new Date("2026-06-15T06:00:00.000Z"))).toBe(
      false,
    );
    expect(isVisitOverdue({ ...base, status: "EXITED" }, new Date("2026-06-15T06:00:00.000Z"))).toBe(
      false,
    );
  });

  it("counts an interview complete only when the candidate returned", () => {
    expect(isInterviewCompleted(visit({ status: "RETURNED", returnAt: new Date() }))).toBe(true);
    expect(isInterviewCompleted(visit({ status: "EXITED", exitAt: new Date() }))).toBe(false);
    expect(isInterviewCompleted(visit({ status: "IN_INTERVIEW" }))).toBe(false);
  });
});
