export const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp'];

/** 5 MB. An avatar is resized to a square JPEG in the browser first. */
export const MAX_SIZE_BYTES = 5 * 1024 * 1024;

/**
 * How long a presigned PUT stays usable. Short on purpose: the browser uses it
 * immediately after asking for it.
 */
export const PRESIGN_TTL_SECONDS = 300;
