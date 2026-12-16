import { redirect } from 'next/navigation';
import { env } from '@/env';
import { auth0 } from '@/organization/lib/auth0';
import { Logo } from '@/shared/components/Logo';

// The signed-in home is the Dashboard (_plans/initiatives-and-epics/detailed-design-stage3.md,
// decision 12); a person not signed in is offered Sign in. AUTH_BYPASS signs
// everyone in, as the authed layout does.
export default async function HomePage() {
  if (env.authBypass) redirect('/delivery');
  const session = await auth0.getSession();

  if (!session) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-8">
        <Logo className="text-4xl" />
        <a
          href="/auth/login"
          className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
        >
          Sign in
        </a>
      </main>
    );
  }

  redirect('/delivery');
}
