const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileVerifyResult = {
  success: boolean;
  errorCodes?: string[];
};

type SiteVerifyResponse = {
  success?: boolean;
  "error-codes"?: string[];
};

/**
 * Verify a Turnstile widget response token against Cloudflare's siteverify API.
 *
 * Network failures are treated as verification failures so a broken upstream
 * can never turn into an open spam gate.
 */
export async function verifyTurnstileToken(
  token: string,
  secret: string,
  remoteIp?: string,
): Promise<TurnstileVerifyResult> {
  const payload: Record<string, string> = { secret, response: token };
  if (remoteIp) {
    payload.remoteip = remoteIp;
  }

  try {
    const res = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      return { success: false, errorCodes: ["turnstile-bad-response"] };
    }

    const data = (await res.json()) as SiteVerifyResponse;
    return {
      success: Boolean(data.success),
      errorCodes: data["error-codes"],
    };
  } catch {
    return { success: false, errorCodes: ["turnstile-network-error"] };
  }
}

/** Best-effort client IP for Turnstile verification (Cloudflare sets these headers). */
export function requestRemoteIp(request: Request): string | undefined {
  const headers = request.headers;
  const ip = headers.get("cf-connecting-ip") ?? headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return ip || undefined;
}