import { pinnedFetch } from "../loopback-policy.ts";
import { gatewayFetch, hostedRuntime } from "../runtime-policy.ts";

// The disposable HTTP tunnel and hosted HTTPS transport have separate gates.
export const supabaseFetch = (origin: string, transport: typeof fetch = fetch) =>
  hostedRuntime() ? gatewayFetch(origin, transport) : pinnedFetch(origin, transport);
