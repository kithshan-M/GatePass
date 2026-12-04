import { z } from 'zod';

export const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');

/** Any C0/C1 control character (line breaks, tabs, NUL, escape sequences…). */
// Matching control characters is the point of this pattern.
// eslint-disable-next-line no-control-regex
export const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * Names, titles and labels: trimmed, one line, no control characters. These
 * end up in email subjects and headers (where a line break could inject a
 * header), CSV exports and page titles.
 */
export const singleLine = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((s) => !CONTROL_CHARS.test(s), 'must be a single line of text');
