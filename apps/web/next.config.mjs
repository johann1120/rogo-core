/** @type {import('next').NextConfig} */
const nextConfig = {
  // Next's dev server rejects the HMR websocket upgrade for any Origin it was
  // not started on — and that rejection happens inside `hydrate()`, so the
  // whole client bundle never hydrates: no live socket, no client-side nav,
  // every page frozen at its server render. The dev stack is reached over the
  // Tailscale funnel (and over the mapped host port), so both origins must be
  // named here or the app is dead in the browser.
  allowedDevOrigins: ['mac01.tail1bf17.ts.net', '127.0.0.1', 'localhost'],
  reactStrictMode: true,
  reactCompiler: true,
  experimental: {
    typedRoutes: true,
    // `next dev` keeps every compiled route in memory and, uncapped, held
    // 5+ GB on local. A target, not a hard cap: past it Turbopack evicts,
    // and its filesystem cache makes the recompile cheap. `next build` reads
    // it too; `next start` does not compile.
    turbopackMemoryLimit: 3 * 1024 ** 3,
  },
  // Workspace packages whose `main` points at TypeScript source must be
  // listed so Next's production bundler transpiles them.
  transpilePackages: ['@rogo/api-schemas'],
};

export default nextConfig;
