/** Read a JSON request body with a size cap. Returns null on bad/oversized input. */
export async function readJson(request: Request, maxBytes: number): Promise<unknown | null> {
  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > maxBytes) return null;
  const text = await request.text();
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
