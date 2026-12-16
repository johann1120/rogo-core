// Operations targeting the BARE repo must tell git the dir is a safe bare
// repository, else a host with `safe.bareRepository=explicit` (a hardened
// default) refuses them. Injected as `-c ...` per call. NOTE: simple-git only
// forwards this `config` option to `.raw(...)` calls — NOT to typed helpers
// like .commit()/.push()/.fetch()/.revparse() — so bare/worktree ops below all
// go through .raw().
export const SAFE_BARE: { config: string[] } = {
  config: ['safe.bareRepository=all', 'safe.directory=*'],
};
