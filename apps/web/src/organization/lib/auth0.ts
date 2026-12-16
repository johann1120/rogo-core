import { Auth0Client } from '@auth0/nextjs-auth0/server';

// Reads AUTH0_DOMAIN, AUTH0_CLIENT_ID/SECRET, AUTH0_SECRET, APP_BASE_URL from
// process.env itself (SDK convention) — but NOT audience, despite an
// AUTH0_AUDIENCE var existing in .env for the API's own JWT validation. The
// SDK never reads that var; without passing it here, every getAccessToken()
// call gets Auth0's no-audience default (an opaque token scoped only to
// /userinfo, not a JWT any resource server can verify) — the API then
// rejects it as an unsupported "dir" (JWE) algorithm. Setting it once here
// means every getAccessToken() call in the app is correct by default.
const audience = process.env['AUTH0_AUDIENCE'];

export const auth0 = new Auth0Client({
  authorizationParameters: audience === undefined ? {} : { audience },
});
