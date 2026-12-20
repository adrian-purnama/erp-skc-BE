export type UploadFileLike = {
  originalname: string;
  mimetype: string;
  size: number;
};

export function parseFileKind<T extends string>(
  kinds: readonly T[],
  raw: unknown,
  label = "kind",
): T {
  if (typeof raw !== "string" || !kinds.includes(raw as T)) {
    throw new Error(`${label} must be one of: ${kinds.join(", ")}`);
  }
  return raw as T;
}

/** Reject a missing/empty file, and optionally cap its size. */
export function assertUploadFile(
  file: UploadFileLike | undefined | null,
  maxBytes?: number,
): void {
  if (!file || !file.originalname) {
    throw new Error("file is required");
  }
  if (!file.size || file.size < 1) {
    throw new Error("file is empty");
  }
  if (maxBytes !== undefined && file.size > maxBytes) {
    throw new Error(`file must be ${maxBytes / (1024 * 1024)}MB or smaller`);
  }
}

const FILENAME_MAX = 255;

/** Body of every "rename this file" request. */
export function parseRenameFileDto(body: unknown): {
  originalFilename: string;
} {
  if (!body || typeof body !== "object") {
    throw new Error("Invalid body");
  }
  const raw = (body as { originalFilename?: unknown }).originalFilename;
  if (typeof raw !== "string") {
    throw new Error("originalFilename is required");
  }
  const originalFilename = raw.trim();
  if (!originalFilename) {
    throw new Error("originalFilename is required");
  }
  if (originalFilename.length > FILENAME_MAX) {
    throw new Error(
      `originalFilename must be at most ${FILENAME_MAX} characters`,
    );
  }
  return { originalFilename };
}

const PROOF_FILES_MAX = 12;
const PROOF_FILE_MAX_BYTES = 15 * 1024 * 1024;
const PROOF_FILE_TYPES = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/;

/** Photos / PDFs attached to a document as proof; `existing` = files it already has. */
export function assertProofFiles(
  files: readonly UploadFileLike[],
  existing: number,
  documentLabel: string,
): void {
  if (files.length === 0) throw new Error("Choose at least one file");
  if (existing + files.length > PROOF_FILES_MAX) {
    throw new Error(`At most ${PROOF_FILES_MAX} files per ${documentLabel}`);
  }
  for (const f of files) {
    if (!PROOF_FILE_TYPES.test(f.mimetype)) {
      throw new Error(`${f.originalname}: use a photo (JPG, PNG, WEBP, HEIC) or a PDF`);
    }
    if (f.size > PROOF_FILE_MAX_BYTES) throw new Error(`${f.originalname} is larger than 15 MB`);
  }
}
