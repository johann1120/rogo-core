-- Operations Systems (_plans/cr-retro/hermes-bot-platform.md, 4.1).
--
-- A System registered for Rogo's own operations — the operator's models and release bots — has
-- an Auth0 client id and no customer. It is served the `ops` toolset (`/api/mcp/ops`) and nothing
-- else: every customer route refuses a System of no customer, as before. The built-in one (the
-- Dispatcher) still has neither a client id nor a customer. Written by hand: Prisma does not
-- model CHECKs.

ALTER TABLE "identity"."systems" DROP CONSTRAINT "systems_built_in_or_registered";
-- A registered system has a client id, and a customer unless it is an operations System; Rogo's
-- built-in one has neither.
ALTER TABLE "identity"."systems" ADD CONSTRAINT "systems_built_in_or_registered"
  CHECK (
    built_in = (auth0_client_id IS NULL)
    AND (NOT built_in OR customer_id IS NULL)
  );
