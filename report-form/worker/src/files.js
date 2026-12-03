// Image-upload rules shared by the form (instant feedback) and the Worker
// (authoritative). Only raster images, identified by their first bytes, never
// by the name or the Content-Type the client claims.
export const FILE_LIMITS = {
  maxFiles: 5,
  maxBytes: Math.round(1.5 * 1024 * 1024), // 1.5 MB per image
  // multipart framing around the files and the JSON `report` part
  overheadBytes: 64 * 1024,
};
FILE_LIMITS.maxBodyBytes = FILE_LIMITS.maxFiles * FILE_LIMITS.maxBytes + FILE_LIMITS.overheadBytes;

export const IMAGE_TYPES = {
  png: { ext: 'png', mime: 'image/png' },
  jpg: { ext: 'jpg', mime: 'image/jpeg' },
  webp: { ext: 'webp', mime: 'image/webp' },
};

const startsWith = (b, sig, at = 0) => sig.every((v, i) => b[at + i] === v);

// Returns 'png' | 'jpg' | 'webp' from the leading bytes, or '' if it is none of them.
export const detectImageType = (bytes) => {
  if (bytes.length < 12) return '';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpg';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return 'webp';
  return '';
};

// Reference number shown to the reporter, e.g. MVR-GDBOP-20261025-42KMX
// (the same string is the report id in the R2 keys below).
export const REPORT_ID_PREFIX = 'MVR-GDBOP';
export const REPORT_ID_RE = new RegExp(`^${REPORT_ID_PREFIX}-\\d{8}-[A-Z2-9]{5}$`);

// Storage layout in the R2 bucket: "<stage>/<report id>/<name>", name = "<uuid>.<ext>".
export const FILE_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp)$/;
export const keyFor = (stage, id, name) => `${stage}/${id}/${name}`;
