import 'server-only';

import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { DeliveryNavBadge } from '@/dispatch/components/in-flight/DeliveryNavBadge';
import { env } from '@/env';
import { getTenantState } from '@/organization/components/tenant/getTenant';
import { TenantProvider } from '@/organization/components/tenant/TenantProvider';
import { TenantSwitcher } from '@/organization/components/tenant/TenantSwitcher';
import { accessTokenOrSignIn } from '@/organization/lib/accessToken';
import { auth0 } from '@/organization/lib/auth0';
import { devBypass } from '@/organization/lib/devPerson';
import { ClientHealthReporter } from '@/platform/components/ClientHealthReporter';
import { InstanceBadge } from '@/platform/components/deployment/InstanceBadge';
import { NotificationBell } from '@/platform/components/NotificationBell';
import { SystemStatusBanner } from '@/platform/components/SystemStatusBanner';
import { ADMIN_PATHS } from '@/shared/components/admin/adminSections';
import { Logo } from '@/shared/components/Logo';
import { Shell } from '@/shared/components/layout/Shell';
import { NavLink } from '@/shared/components/NavLink';
import { BrowserApiProvider } from '@/shared/lib/browserApi';
import { HeaderAsk } from './HeaderAsk';

const BYPASS_USER = { email: 'dev-bypass@local' };

export default async function AuthedLayout({ children }: Readonly<{ children: ReactNode }>) {
  let userEmail: string;
  let accessToken: string;
  let personSub: string;
  if (env.authBypass) {
    // Same fail-loud guard as the API (apps/api/src/env.ts) — today the ONLY
    // thing forcing AUTH_BYPASS=false in prod is docker-compose.prod.yml's
    // override; this is defense in depth for the day this runs some other
    // way. `server-only` above guarantees this file never reaches a client
    // bundle, so there is no browser-context concern here.
    // The RUNNING process's NODE_ENV, not the build's: a built image always
    // compiles `process.env.NODE_ENV` to "production", which refused develop.
    if (env.nodeEnv === 'production') {
      throw new Error('AUTH_BYPASS is set in NODE_ENV=production — refusing to serve.');
    }
    // A dev person (`rogo.devPerson` cookie, 12-authorize-by-permissions A1) is who every call
    // from this browser is made as: REST, SSR and the socket carry `bypass:<sub>`.
    const dev = await devBypass();
    accessToken = dev.token;
    personSub = dev.person ?? 'dev-bypass-user';
    userEmail = dev.person ?? BYPASS_USER.email;
  } else {
    const session = await auth0.getSession();
    if (!session) redirect('/auth/login');
    userEmail = session.user.email ?? '';
    personSub = session.user.sub;
    accessToken = await accessTokenOrSignIn();
  }
  const browserApiUrl = env.apiUrl;
  // The client and customer picked in the header, remembered in a cookie
  // (_plans/initiatives-and-epics/detailed-design-stage1.md, decision 6).
  const tenantState = await getTenantState();

  return (
    <BrowserApiProvider apiUrl={browserApiUrl} accessToken={accessToken} personSub={personSub}>
      <TenantProvider state={tenantState}>
        <Shell
          // Outside-React beacons: a dead hydration reports itself instead of
          // leaving the server with no trace. See the component header.
          beacon={<ClientHealthReporter apiUrl={browserApiUrl} accessToken={accessToken} />}
          start={
            <>
              {/* Optical alignment lives here, never in <Logo> — that component has
              to stay byte-identical to the landing/demo copies. Box centres
              already agree; all-lowercase `rogo` just carries its visual mass
              low in the em box, measuring 6px below the nav links' glyphs.
              The nudge also lifts the tucked RAILS clear of the header rule. */}
              <div className="flex items-center gap-1.5">
                <a
                  href="/"
                  aria-label="RogoRails home"
                  className="flex items-center -translate-y-[6px]"
                >
                  <Logo className="text-[1.75rem]" />
                </a>
                {/* Which Rogo instance this is, and its image history
                (_plans/deploy-instances.md, 4.1). Read by the browser after
                the shell renders, so the snapshot never holds the page up. */}
                <InstanceBadge webSha={env.deploySha} initialName={env.instanceName} />
                {/* The client and customer, chosen here and nowhere else
                (detailed-design-stage1.md, "The tenant"). */}
                {tenantState.tenant === null ? null : (
                  <span
                    aria-hidden="true"
                    className="ml-2 text-[1.375rem] font-light leading-none text-muted-foreground/45"
                  >
                    /
                  </span>
                )}
                <TenantSwitcher />
              </div>
              <NavLink href="/work-items">
                <span className="inline-flex items-center gap-1.5">
                  Work
                  <DeliveryNavBadge tab="work" />
                </span>
              </NavLink>
              <NavLink href="/delivery">
                <span className="inline-flex items-center gap-1.5">
                  Delivery
                  <DeliveryNavBadge />
                </span>
              </NavLink>
              <NavLink href="/org" match={ADMIN_PATHS}>
                Admin
              </NavLink>
            </>
          }
          end={
            <>
              {/* Plain "Ask" (intake-reruns-and-ask-about-intake 6.3): the Ask framework's `ask`
              start, about nothing in particular, under the customer picked beside the logo —
              with none picked the opener asks which. Its own window. */}
              <HeaderAsk apiUrl={browserApiUrl} accessToken={accessToken} />
              <NotificationBell apiUrl={browserApiUrl} accessToken={accessToken} />
              <span className="text-muted-foreground">{userEmail}</span>
              {env.authBypass ? (
                <span className="text-warning text-xs font-medium">AUTH_BYPASS</span>
              ) : (
                <a href="/auth/logout" className="text-muted-foreground hover:underline">
                  Sign out
                </a>
              )}
            </>
          }
          // Why the app cannot work, on every page, with a link to the fix
          // (_plans/system-processing-status.md Phase 3). Renders nothing when
          // every readiness check passes.
          banner={<SystemStatusBanner />}
        >
          {children}
        </Shell>
      </TenantProvider>
    </BrowserApiProvider>
  );
}
