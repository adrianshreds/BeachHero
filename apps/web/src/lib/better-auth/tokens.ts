import "server-only";
import { hostedRuntime } from "../runtime-policy";
import { betterAuthRuntime, dataAudience, READER_ROLE, READER_SCOPE, requiredEnv } from "./config";
import { gatewayCredential, verifyIssuerToken } from "./gateway-credentials";

export { photographerGatewayToken } from "./gateway-credentials";

export async function readerGatewaySession() {
  const config = betterAuthRuntime();
  if (hostedRuntime()) {
    const subject = "00000000-0000-4000-8000-000000000000";
    const { token } = await config.auth.api.signJWT({ body: {
      payload: { sub: subject, role: READER_ROLE, scope: READER_SCOPE, iat: Math.floor(Date.now() / 1000) },
    } });
    const claims = await verifyIssuerToken(token);
    if (claims.role !== READER_ROLE || claims.scope !== READER_SCOPE || claims.sub !== subject) return null;
    return { token: await gatewayCredential(token), claims };
  }
  const clientId = requiredEnv("BEACHHERO_READER_CLIENT_ID");
  const result = await config.auth.api.oauth2Token({
    headers: new Headers({ "Content-Type": "application/x-www-form-urlencoded" }),
    body: { grant_type: "client_credentials", client_id: clientId,
      client_secret: requiredEnv("BEACHHERO_READER_CLIENT_SECRET"), scope: READER_SCOPE, resource: dataAudience() },
  });
  const claims = await verifyIssuerToken(result.access_token);
  if (claims.role !== READER_ROLE || claims.client_id !== clientId || claims.scope !== READER_SCOPE) {
    return null;
  }
  return { token: await gatewayCredential(result.access_token), claims };
}
