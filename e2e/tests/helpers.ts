import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const PASSWORD = 'correct-horse-battery';

/** Collects browser errors, including CSP violations, for the final assertion. */
export function watchErrors(page: Page, errors: string[], expected: RegExp[] = []) {
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // Browsers log every 4xx response; a test may expect a specific one.
    if (expected.some((re) => re.test(msg.location().url))) return;
    errors.push(`[console] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
}

export async function api(
  request: APIRequestContext,
  method: 'get' | 'post' | 'put',
  path: string,
  data?: object,
) {
  const res = await request[method](`/api/v1${path}`, data ? { data } : undefined);
  expect(res.ok(), `${method.toUpperCase()} ${path}: ${res.status()} ${await res.text()}`).toBe(
    true,
  );
  return res.json();
}

/** The test stack's Mailpit, which catches every email the app sends. */
export const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8126';

/**
 * Waits for the newest email to `to` whose subject matches, and returns the
 * account link in it (".../verify-email#token=..."), read from the real email.
 */
export async function emailedLink(
  request: APIRequestContext,
  to: string,
  subject: RegExp,
): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await request.get(`${MAILPIT}/api/v1/search`, {
          params: { query: `to:"${to}"` },
        });
        const { messages } = (await search.json()) as {
          messages: { ID: string; Subject: string }[];
        };
        const message = messages.find((m) => subject.test(m.Subject)); // newest first
        if (!message) return undefined;
        const detail = await request.get(`${MAILPIT}/api/v1/message/${message.ID}`);
        const { Text } = (await detail.json()) as { Text: string };
        link = /https?:\/\/\S+#token=[A-Za-z0-9_-]+/.exec(Text)?.[0];
        return link;
      },
      { message: `an email to ${to} matching ${subject}`, timeout: 20_000 },
    )
    .toBeTruthy();
  return link!;
}

/** Confirms an account's email through the API, using the link from the real email. */
export async function verifyByEmail(request: APIRequestContext, to: string) {
  const link = await emailedLink(request, to, /Confirm your email/);
  await api(request, 'post', '/auth/email/verify', { token: link.split('#token=')[1] });
}
