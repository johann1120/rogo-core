import { auth } from 'express-oauth2-jwt-bearer';

import { env } from '../../../env.js';

export const authJwtMiddleware = auth({
  audience: env.AUTH0_AUDIENCE,
  issuerBaseURL: env.AUTH0_ISSUER,
});
