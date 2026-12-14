/**
 * Access code check. The code is sent by the phone UI in the `X-Access-Code` header
 * (stored in localStorage after the first entry). Compared in constant time on SHA-256 digests.
 */
const enc = new TextEncoder();

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i]! ^ db[i]!;
  return diff === 0;
}

export type AccessResult = "ok" | "not_configured" | "missing" | "wrong";

export async function checkAccess(request: Request, accessCode: string | undefined): Promise<AccessResult> {
  if (!accessCode || accessCode.length < 8) return "not_configured"; // fail closed
  const given = request.headers.get("X-Access-Code");
  if (!given) return "missing";
  return (await safeEqual(given.trim(), accessCode)) ? "ok" : "wrong";
}
