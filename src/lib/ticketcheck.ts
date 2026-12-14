import { verifyTicket, type TicketPayload } from "./ticket";
import { apiError } from "./http";
import type { Env } from "./env";

export async function requireTicket(raw: unknown, env: Env): Promise<TicketPayload | Response> {
  const p = typeof raw === "string" ? await verifyTicket(raw, env.ACCESS_CODE!) : null;
  return p ?? apiError("ticket_invalid", "Report session expired. Start again.", 403);
}
