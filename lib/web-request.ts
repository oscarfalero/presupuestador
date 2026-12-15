/** Next dev can canonicalize a loopback request URL to localhost, even when
 * the browser used 127.0.0.1. Use the actual HTTP Host for the origin check. */
export function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  if (!origin || !/^[a-z0-9.:[\]-]+$/i.test(host)) return false;
  try { return origin === new URL(`${url.protocol}//${host}`).origin; }
  catch { return false; }
}
