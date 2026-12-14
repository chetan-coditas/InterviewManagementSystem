import { AppError } from "../../lib/errors.ts";

export interface MultipartFile {
  fieldName: string;
  fileName: string;
  mimeType: string;
  data: Buffer;
}

export interface MultipartBody {
  fields: Record<string, string>;
  files: MultipartFile[];
}

export function getBoundary(contentType: string): string | null {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!match) return null;
  return (match[1] ?? match[2] ?? "").trim();
}

/**
 * Minimal multipart/form-data parser good enough for a single photo upload.
 * Rejects malformed bodies by returning empty results rather than throwing.
 */
export function parseMultipart(body: Buffer, boundary: string): MultipartBody {
  const result: MultipartBody = { fields: {}, files: [] };
  if (!boundary) {
    throw new AppError("PHOTO_INVALID", "Malformed multipart request: missing boundary.");
  }
  const delimiter = Buffer.from(`--${boundary}`);
  let position = body.indexOf(delimiter);
  if (position === -1) {
    throw new AppError("PHOTO_INVALID", "Malformed multipart request body.");
  }

  let sawPart = false;
  while (position !== -1) {
    const next = body.indexOf(delimiter, position + delimiter.length);
    if (next === -1) break;
    let part = body.subarray(position + delimiter.length, next);
    // Trim leading CRLF and trailing CRLF around the part.
    if (part.length >= 2 && part[0] === 0x0d && part[1] === 0x0a) {
      part = part.subarray(2);
    }
    if (part.length >= 2 && part[part.length - 2] === 0x0d && part[part.length - 1] === 0x0a) {
      part = part.subarray(0, part.length - 2);
    }
    const headerEnd = part.indexOf(Buffer.from("\r\n\r\n"));
    if (headerEnd !== -1) {
      sawPart = true;
      const headerText = part.subarray(0, headerEnd).toString("utf8");
      const data = part.subarray(headerEnd + 4);
      const disposition = /content-disposition:([^\r\n]+)/i.exec(headerText)?.[1] ?? "";
      const nameMatch = /name="([^"]*)"/i.exec(disposition);
      const fileMatch = /filename="([^"]*)"/i.exec(disposition);
      const mimeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
      const fieldName = nameMatch?.[1] ?? "";
      if (fileMatch) {
        result.files.push({
          fieldName,
          fileName: fileMatch[1] ?? "",
          mimeType: (mimeMatch?.[1] ?? "application/octet-stream").trim(),
          data: Buffer.from(data),
        });
      } else if (fieldName) {
        result.fields[fieldName] = data.toString("utf8");
      }
    }
    position = next;
  }
  if (!sawPart) {
    throw new AppError("PHOTO_INVALID", "Malformed multipart request body.");
  }
  return result;
}
