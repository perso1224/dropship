/**
 * Short-lived signed tickets (HMAC-SHA256). A report start (1 usage unit) issues a ticket that
 * allows the follow-up calls for the same store for a few minutes, without extra KV writes.
 */
const enc = new TextEncoder();

const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const fromB64url = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

async function key(secret: string) {
  return crypto.subtle.importKey("raw", enc.encode(`ticket|${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export interface TicketPayload {
  /** Store base URL the ticket is for (or "csv"). */
  s: string;
  /** Expiry, epoch seconds. */
  exp: number;
}

export async function signTicket(p: TicketPayload, secret: string): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify(p)));
  const sig = await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

export async function verifyTicket(ticket: string, secret: string, now = Date.now()): Promise<TicketPayload | null> {
  const [body, sig] = ticket.split(".");
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body))) as TicketPayload;
    return typeof p.s === "string" && typeof p.exp === "number" && p.exp * 1000 > now ? p : null;
  } catch {
    return null;
  }
}

export const TICKET_TTL_S = 15 * 60;
