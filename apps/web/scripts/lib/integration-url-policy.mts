const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

export function loopbackOrigin(value: string, setting: string): string {
  const url = URL.parse(value);
  if (url?.protocol !== "http:" || !LOOPBACK_HOST.test(url.hostname) || url.href !== `${url.origin}/`) {
    throw new Error(`${setting} must be an HTTP loopback origin`);
  }
  return url.origin;
}

export function resolveOnOrigin(origin: string, reference: string | URL, base: string | URL = origin): URL {
  const url = URL.parse(reference, base);
  if (url?.protocol !== "http:" || url.origin !== origin || url.username || url.password) {
    throw new Error("Integration request must stay on its configured HTTP origin");
  }
  return url;
}

export function createOriginFetch(origin: string, transport: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = resolveOnOrigin(origin, request ? request.url : String(input));
    return transport(request ?? url, { ...init, redirect: "manual" });
  };
}
