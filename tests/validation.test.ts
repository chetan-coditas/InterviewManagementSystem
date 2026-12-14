import { describe, expect, it } from "vitest";
import { AppError } from "../src/lib/errors.ts";
import {
  MAX_PHOTO_BYTES,
  parsePagination,
  validateCandidateCreate,
  validateCandidatePatch,
  validateInterviewCreate,
  validateInterviewPatch,
  validatePhoto,
} from "../src/lib/validation.ts";

function expectAppError(fn: () => unknown, code: string): AppError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.code).toBe(code);
    expect(appError.status).toBe(422);
    return appError;
  }
  throw new Error("Expected an AppError but nothing was thrown");
}

describe("candidate validation", () => {
  it("trims whitespace around valid fields", () => {
    const result = validateCandidateCreate({
      fullName: "  Asha Rao  ",
      phone: " +91 98765 43210 ",
      email: " asha@example.com ",
      roleAppliedFor: " Engineer ",
      notes: "  strong profile ",
    });
    expect(result).toEqual({
      fullName: "Asha Rao",
      phone: "+91 98765 43210",
      email: "asha@example.com",
      roleAppliedFor: "Engineer",
      notes: "strong profile",
    });
  });

  it("rejects an empty or whitespace-only name", () => {
    expect(expectAppError(() => validateCandidateCreate({ fullName: "   " }), "VALIDATION_ERROR").fields)
      .toHaveProperty("fullName");
    expect(expectAppError(() => validateCandidateCreate({}), "VALIDATION_ERROR").fields).toHaveProperty(
      "fullName",
    );
  });

  it("accepts a 120 character name and rejects 121", () => {
    expect(validateCandidateCreate({ fullName: "a".repeat(120) }).fullName).toHaveLength(120);
    expect(
      expectAppError(
        () => validateCandidateCreate({ fullName: "a".repeat(121) }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("fullName");
  });

  it("rejects malformed phone and email values", () => {
    expect(
      expectAppError(
        () => validateCandidateCreate({ fullName: "Asha", phone: "12" }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("phone");
    expect(
      expectAppError(
        () => validateCandidateCreate({ fullName: "Asha", email: "not-an-email" }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("email");
  });

  it("rejects a body that is not an object", () => {
    expect(expectAppError(() => validateCandidateCreate("nope"), "VALIDATION_ERROR")).toBeDefined();
  });

  it("rejects an empty patch and unknown-only patch", () => {
    expect(expectAppError(() => validateCandidatePatch({}), "VALIDATION_ERROR")).toBeDefined();
    expect(expectAppError(() => validateCandidatePatch({ status: "ARCHIVED" }), "VALIDATION_ERROR"));
  });

  it("allows clearing optional fields through a patch", () => {
    expect(validateCandidatePatch({ phone: "", email: null, notes: "  " })).toEqual({
      phone: null,
      email: null,
      notes: null,
    });
  });
});

describe("interview validation", () => {
  const base = {
    candidateId: "C-0001",
    scheduledDate: "2026-06-15",
    startTime: "10:00",
  };

  it("defaults the slot to 15 minutes", () => {
    expect(validateInterviewCreate(base).durationMinutes).toBe(15);
  });

  it("accepts numeric strings and the 5-480 boundaries", () => {
    expect(validateInterviewCreate({ ...base, durationMinutes: "20" }).durationMinutes).toBe(20);
    expect(validateInterviewCreate({ ...base, durationMinutes: 5 }).durationMinutes).toBe(5);
    expect(validateInterviewCreate({ ...base, durationMinutes: 480 }).durationMinutes).toBe(480);
  });

  it("rejects zero, negative, too large and non-integer durations", () => {
    for (const durationMinutes of [0, -15, 4, 481, 15.5, "abc"]) {
      expect(
        expectAppError(
          () => validateInterviewCreate({ ...base, durationMinutes }),
          "VALIDATION_ERROR",
        ).fields,
      ).toHaveProperty("durationMinutes");
    }
  });

  it("rejects malformed dates and times", () => {
    expect(
      expectAppError(
        () => validateInterviewCreate({ ...base, scheduledDate: "2026-02-30" }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("scheduledDate");
    expect(
      expectAppError(
        () => validateInterviewCreate({ ...base, startTime: "25:99" }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("startTime");
  });

  it("requires a candidate id", () => {
    expect(
      expectAppError(
        () => validateInterviewCreate({ ...base, candidateId: "  " }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("candidateId");
  });

  it("validates patch fields without requiring all of them", () => {
    expect(validateInterviewPatch({ durationMinutes: 30 })).toEqual({ durationMinutes: 30 });
    expect(expectAppError(() => validateInterviewPatch({}), "VALIDATION_ERROR")).toBeDefined();
    expect(
      expectAppError(
        () => validateInterviewPatch({ startTime: "24:00" }),
        "VALIDATION_ERROR",
      ).fields,
    ).toHaveProperty("startTime");
  });
});

describe("photo validation", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const webp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0x1a, 0x00, 0x00, 0x00]),
    Buffer.from("WEBPVP8 "),
  ]);
  const valid = { data: jpeg, mimeType: "image/jpeg" };

  it("accepts a JPEG, PNG or WebP buffer", () => {
    expect(validatePhoto(valid).mimeType).toBe("image/jpeg");
    expect(validatePhoto({ data: png, mimeType: "image/png" }).mimeType).toBe("image/png");
    expect(validatePhoto({ data: webp, mimeType: "image/webp" }).mimeType).toBe("image/webp");
  });

  it("accepts a base64 string", () => {
    const photo = validatePhoto({ data: png.toString("base64"), mimeType: "image/png" });
    expect(photo.data.toString("base64")).toBe(png.toString("base64"));
  });

  it("rejects bytes that do not match the declared image type", () => {
    expect(
      expectAppError(() => validatePhoto({ ...valid, data: png }), "PHOTO_INVALID").fields,
    ).toHaveProperty("photo");
    expect(
      expectAppError(
        () => validatePhoto({ data: Buffer.from("not-an-image"), mimeType: "image/jpeg" }),
        "PHOTO_INVALID",
      ).fields,
    ).toHaveProperty("photo");
    expect(
      expectAppError(
        () => validatePhoto({ data: "not base64!!", mimeType: "image/jpeg" }),
        "PHOTO_INVALID",
      ).fields,
    ).toHaveProperty("photo");
  });

  it("rejects a missing or empty photo", () => {
    for (const data of [undefined, Buffer.alloc(0), ""]) {
      expect(
        expectAppError(() => validatePhoto({ data, mimeType: "image/jpeg" }), "PHOTO_INVALID").fields,
      ).toHaveProperty("photo");
    }
  });

  it("rejects a photo larger than 5 MB", () => {
    expect(
      expectAppError(
        () => validatePhoto({ data: Buffer.alloc(MAX_PHOTO_BYTES + 1), mimeType: "image/jpeg" }),
        "PHOTO_INVALID",
      ).fields,
    ).toHaveProperty("photo");
  });

  it("rejects an unsupported mime type", () => {
    expect(
      expectAppError(
        () => validatePhoto({ ...valid, mimeType: "application/pdf" }),
        "PHOTO_INVALID",
      ).fields,
    ).toHaveProperty("photo");
  });
});

describe("pagination", () => {
  it("defaults and caps the page size", () => {
    expect(parsePagination({})).toEqual({ page: 1, pageSize: 20 });
    expect(parsePagination({ page: "2", pageSize: "1000" })).toEqual({ page: 2, pageSize: 100 });
  });

  it("rejects non-positive values", () => {
    expect(expectAppError(() => parsePagination({ page: 0 }), "VALIDATION_ERROR")).toBeDefined();
    expect(expectAppError(() => parsePagination({ pageSize: -1 }), "VALIDATION_ERROR")).toBeDefined();
  });
});
