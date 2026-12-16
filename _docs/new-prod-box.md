# Add a prod box

A new Mac that runs **one more Rogo prod**, beside the ones that exist: a **named instance** of
product `shyfox/rogo` (e.g. `prod-mac04`), with its own database, its own CR numbers, its own
GitHub App and its own repositories to govern. It does not govern `rogo-mvp` or `rogo-admin` —
mac03's prod does. Nothing moves from another box.

The default shape is a **publicly exposed** box (its GitHub webhook is on Funnel) that may open
**no connection into the rest of the tailnet**: mac01 (the admin), mac02 (its registry, the storage drive)
reaches it over ssh; it reaches nothing back. Every step below keeps that true. Proven on mac04,
2026-11-02.

Every step says where it runs: **[new]** the new box, **[admin]** mac01 (the admin, and the edit
clone), **[web]** a browser. The why behind a step is in `_docs/deploy.md` → "First bring-up" and
"A second box"; this page is the order and the commands.

Placeholders: `<box>` the box's short tailnet name (`mac04`), `<host>` its full name
(`<box>.tail1bf17.ts.net`), `<name>` the instance (`prod-<box>`).

## 0. Decide first

| Decision | Why it matters |
|---|---|
| **The instance name** (`prod-<box>`). | It is the folder `_<name>/`, the compose project `rogo-<name>` and the admin's instance. |
| **Which repos it governs.** Each repo is governed by exactly one prod. | Two prods on one repo are two Rogos with independent CR numbers pushing `feature/cr-<n>-<slug>` branches to the same origin. That is why this box sets `ROGO_SEED_ROGO_REPOSITORIES=false` (step 7). |
| **Exposed and closed** (the default here) or a trusted server. | Closed: no storage mount (step 6 skips `_docs/deploy.md` 7a), images **pushed** by the admin (step 12), no model routes unless one is opened in the ACL (step 7), and the tailnet lockdown (step 14). A trusted server is the general list in `_docs/deploy.md`. |
| **Model routes.** dsh, the default headless harness, needs one (`ROGO_PROVIDER_*_URL`). | A closed box reaches no other node, so a route on the tailnet does not answer. Leave the routes out until the ACL opens one; headless dsh steps fail until then. |

## 1. Tools [new]

Same user and same `SOURCE_ROOT` (`~/_source`) as every other box. One command at a time; each
says what to look for.

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
/opt/homebrew/bin/brew install git jq bash node@24 tailscale
```

PATH — in **both** files: `~/.zprofile` is a login shell, `~/.zshenv` is `ssh <box> <cmd>`
(what the admin and `--box` run):

```sh
printf '%s\n' 'eval "$(/opt/homebrew/bin/brew shellenv)"' \
  'export PATH="/opt/homebrew/opt/node@24/bin:$HOME/bin:$HOME/.local/bin:$PATH:/usr/local/bin"' \
  | tee -a ~/.zprofile >> ~/.zshenv && mkdir -p ~/bin
```

Open a new Terminal, then:

```sh
corepack enable                       # pnpm; inside the repo it runs the version packageManager pins
brew install --cask orbstack && open -a OrbStack
```

- OrbStack: open it once and let it finish; Settings → **Start at login** on. Start no stack yet.
- OrbStack puts `docker` in `~/.orbstack/bin` only. A non-login ssh shell and launchd need it in
  `/usr/local/bin` (sudo, at the box):
  ```sh
  sudo mkdir -p /usr/local/bin && sudo ln -sf ~/.orbstack/bin/docker /usr/local/bin/docker
  ```
- macOS → Users & Groups → **Automatically log in** (not with FileVault on; a reboot then waits
  for someone at the screen).
- System Settings → General → Sharing → **Remote Login** on.

Check (**[admin]**):
`ssh <box> 'node -v; pnpm -v; bash --version | head -1; docker version --format {{.Server.Version}}; tailscale version | head -1'`
— v24, pnpm 12, bash 5, a Docker version, a Tailscale version.

## 2. Tailscale [new]

The brew formula is the daemon and its CLI (no Mac app, no GUI login):

```sh
sudo brew services start tailscale
sudo /opt/homebrew/bin/tailscale up            # prints a login URL — open it [web]
sudo /opt/homebrew/bin/tailscale set --operator=$USER
```

`sudo` needs the full path: sudo's own PATH has no `/opt/homebrew/bin` ("sudo: tailscale: command
not found"). After `--operator`, `tailscale serve` / `funnel` run without sudo.

**[web]** In the admin console, give the box **only** `tag:prod-public` (step 14 writes the
policy; never `tag:servers` or `tag:trusted-clients` — with those it reaches every server on every
port and can Tailscale-SSH into them).

## 3. GitHub over ssh [new]

Git reaches GitHub through the `github-johann1120` alias, the same key as every box.

1. **[admin]** `scp ~/.ssh/id_ed25519_github ~/.ssh/id_ed25519_github.pub <box>:.ssh/`
2. **[new]**
   ```sh
   printf '\nHost github-johann1120\n    HostName github.com\n    User git\n    IdentityFile ~/.ssh/id_ed25519_github\n    IdentitiesOnly yes\n' >> ~/.ssh/config
   chmod 600 ~/.ssh/config ~/.ssh/id_ed25519_github
   ssh-keyscan github.com >> ~/.ssh/known_hosts
   ssh -T github-johann1120                       # "Hi johann1120!"
   ```

## 4. Folders and the two checkouts [new]

A named instance has **two** checkouts of rogo-mvp: the deploy checkout `_repos/rogo-mvp-<name>`
(the admin moves it to each deployed SHA) and the box's own `_repos/rogo-mvp-prod`, which the host
check's plist, `rogo-box` and the `rogo-deploy` wrapper run from — a box needs it even when its
prod is named (`_docs/deploy.md` → "A second box").

```sh
ROGO=~/_source/shyfox/rogo
mkdir -p $ROGO/_repos $ROGO/_<name>/{data,backups,builds} $ROGO/_prod/data
for c in rogo-mvp-<name> rogo-mvp-prod; do
  git clone git@github-johann1120:johann1120/rogo-mvp.git $ROGO/_repos/$c &&
  git -C $ROGO/_repos/$c checkout --detach origin/main &&
  (cd $ROGO/_repos/$c && pnpm install --frozen-lockfile && pnpm harnesses:install &&
   pnpm --filter @rogo/api exec prisma generate)
done
(cd $ROGO/_repos/rogo-mvp-prod && pnpm exec playwright install chromium)
```

## 5. Cache cap, `rogo-deploy`, ports, janitor [new]

Build-cache cap — **before anything is built** (it restarts Docker):

```sh
cd ~/_source/shyfox/rogo/_repos/rogo-mvp-prod
[ -s ~/.orbstack/config/docker.json ] || echo '{}' > ~/.orbstack/config/docker.json
cp ~/.orbstack/config/docker.json ~/.orbstack/config/docker.json.bak
jq -s '.[0] * .[1]' ~/.orbstack/config/docker.json.bak docker/orbstack/builder-gc.json > ~/.orbstack/config/docker.json
orb restart docker && docker buildx inspect | grep 'Max Used Space'
```

`rogo-deploy` on PATH — it is what the admin runs on the box:

```sh
printf '#!/bin/sh\nexec %s/_source/shyfox/rogo/_repos/rogo-mvp-prod/scripts/deploy "$@"\n' "$HOME" > ~/bin/rogo-deploy
chmod +x ~/bin/rogo-deploy && rogo-deploy --help | head -3
```

`~/_source/ports.md` — this box's register: the instance's ports (the eleven `PROD_*_PORT` of step
7), the tailnet ports 4443 / 8443 / 3505 / 8233, and each governed repo's live port. `setup-repo`
adds the preview blocks.

The box's janitor (one per Docker daemon):

```sh
cd ~/_source/shyfox/rogo/_repos/rogo-mvp-prod && docker compose -f docker-compose.box.yml up -d
docker logs rogo-box-janitor-1 | tail -3
```

## 6. Host check [new]

```sh
cd ~/_source/shyfox/rogo/_repos/rogo-mvp-prod
scripts/box-janitor/rogo-host-check --dry-run          # read every line: disk, vm-log, cache-cap ok
```

Then the launchd agent — the operator's command (it is persistence; an agent session is refused
it):

```sh
SOURCE_ROOT=$HOME/_source; cd $SOURCE_ROOT/shyfox/rogo/_repos/rogo-mvp-prod
mkdir -p ~/Library/LaunchAgents $SOURCE_ROOT/shyfox/rogo/_prod/data/host-check
sed "s|@SOURCE_ROOT@|$SOURCE_ROOT|g" scripts/box-janitor/ai.shyfox.rogo.host-check.plist \
  > ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
plutil -lint ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.shyfox.rogo.host-check.plist
launchctl kickstart -p gui/$(id -u)/ai.shyfox.rogo.host-check
sleep 8; tail -n 5 $SOURCE_ROOT/shyfox/rogo/_prod/data/host-check/host-check.log   # "all clear"
```

**No storage mount** on a closed box (`_docs/deploy.md` step 7a is skipped): nothing on it needs
the drive, its dumps reach the drive through the admin's `backups` over ssh, and a mount would
mean SMB to mac02 and the drive's password in its Keychain. Its env file carries no
`ROGO_STORAGE_*` keys, so the host check has no `storage` line.

## 7. `_<name>/.env` and `_<name>/mounts.yml` [new]

Start from the running prod's file — it has every key (preflight compares keys against
`.env.prod.example`; an empty value passes). The copy is the operator's (it reads prod's secrets),
run on **[admin]**:

```sh
ssh mac03 'cat ~/_source/shyfox/rogo/_prod/.env' | ssh <box> 'umask 077; f=~/_source/shyfox/rogo/_<name>/.env; cat > $f; chmod 600 $f; wc -l $f'
```

Then change, on **[new]** (edit with a tool that never prints the file):

| Key | Value |
|---|---|
| `ROGO_PROJECT` | `rogo-<name>` |
| `ROGO_ENV` | `prod` — the role; the folder name is the instance |
| `ROGO_SEED_ROGO_REPOSITORIES` | `false` — no `rogo-mvp` / `rogo-admin` rows; the subscription assignments go on every repository present (`apps/api/prisma/seed-repositories.ts`) |
| `PUBLIC_HOST`, `PUBLIC_URL` | `https://<host>:4443` |
| `ROGO_PREVIEW_URL_HOST`, `ROGO_SSH_HOST` | `<box>` |
| `AUTH0_SECRET` | fresh, never the copied one: `openssl rand -hex 32` |
| the eleven `PROD_*_PORT` | `_rogo/deploy.sh` `PROD_PORT_DEFAULTS` written out — a prod-role folder not named `prod` is refused without them |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET` | **this box's** App (step 9) |

And **remove**:

| Key | Why |
|---|---|
| `ROGO_ADMIN_URL`, `ROGO_ADMIN_TOKEN` | an instance never calls the admin (`_docs/repo-management.md`); on an exposed box they are a credential to the admin on mac01 |
| `ROGO_STORAGE_ROOT`, `ROGO_STORAGE_SERVER_TB` | no storage mount (step 6) |
| `ROGO_PROVIDER_*_URL` / `_KEY` naming another node | a closed box cannot reach them (step 0). A key `.env.prod.example` names (`ROGO_PROVIDER_OLLAMA_URL`) stays, **empty** — preflight refuses a missing key, never an empty one |

Check that no key still names another box, and no key is doubled (the last one wins silently):

```sh
f=~/_source/shyfox/rogo/_<name>/.env
grep -E '^[A-Z0-9_]+=.*(mac0[0-9]|\.ts\.net|10\.77\.)' $f | cut -d= -f1    # only the keys set to <box> above
grep -v '^#' $f | grep = | cut -d= -f1 | sort | uniq -d                    # nothing
comm -23 <(grep -oE '^[A-Z0-9_]+=' ~/_source/shyfox/rogo/_repos/rogo-mvp-<name>/.env.prod.example | tr -d = | sort -u) \
         <(grep -oE '^[A-Z0-9_]+=' $f | tr -d = | sort -u)                 # nothing: every example key present
```

`_<name>/mounts.yml` — prod's shape; `setup-repo` adds each governed repo's lines (and `~/.ssh`
for an ssh origin) in step 13:

```yaml
services:
  api:
    volumes:
      - ${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos
  worker:
    volumes:
      - ${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos:${ROGO_SOURCE_ROOT}/shyfox/rogo/_repos
```

`chmod 600` it.

## 8. Ingress [new]

```sh
tailscale serve  --bg --https=4443 http://127.0.0.1:8080
tailscale funnel --bg --https=8443 --set-path /api/github/webhook http://127.0.0.1:8080/api/github/webhook
tailscale serve  --bg --https=3505 http://127.0.0.1:3505
tailscale serve  --bg --https=8233 http://127.0.0.1:8233
tailscale serve status
```

The funnel is the operator's command (it opens a public port). It refuses with "the list of
allowed nodes in the tailnet policy file does not include the one you are using" until the box may
Funnel: open the URL it prints **[web]**, or step 14's policy (Funnel on `tag:prod-public`). Only
the webhook path is public; every other path on :8443 is 404. Never `tailscale serve reset`.

## 9. GitHub App [web]

One App per box: an App has one webhook URL. github.com → Settings → Developer settings → GitHub
Apps → **New GitHub App**, field by field:

| Field | Value |
|---|---|
| GitHub App name | `rogo-<box>` (unique on GitHub; add a suffix if taken) |
| Homepage URL | `https://<host>:4443` (shown only) |
| Callback URL, Setup URL, Device Flow, "Request user authorization" | leave empty / off |
| Webhook → Active | on |
| Webhook URL | `https://<host>:8443/api/github/webhook` |
| Webhook secret | a fresh random value (below) |
| Repository permissions | **Contents** Read and write, **Pull requests** Read and write, **Metadata** Read-only (automatic); nothing else |
| Subscribe to events | **Push** |
| Where can this App be installed | Only on this account |

What Rogo uses it for: clone, fetch and push a CR's branch and read files (Contents); open, update
and merge the PR (Pull requests); hear a push (the webhook — without it the 5-minute reconcile
timer converges). The box reaches github.com only.

The webhook secret, generated straight into the env file (**[admin]**), then shown to paste:

```sh
s=$(openssl rand -hex 32); ssh <box> "f=~/_source/shyfox/rogo/_<name>/.env; t=\$(mktemp); grep -v '^GITHUB_WEBHOOK_SECRET=' \$f > \$t; echo GITHUB_WEBHOOK_SECRET=$s >> \$t; cat \$t > \$f; rm \$t; chmod 600 \$f"
ssh <box> "grep '^GITHUB_WEBHOOK_SECRET=' ~/_source/shyfox/rogo/_<name>/.env | cut -d= -f2-"
```

(`pbcopy` in an ssh session copies to the remote Mac's clipboard, not yours.)

After **Create GitHub App**:

1. **App ID** — General, under "About" → `GITHUB_APP_ID`.
2. **Private key** — left sidebar **Credentials → Key pairs → New key** (not on General). A
   `.pem` downloads. It goes in base64, on one line (`env.ts` decodes it):
   ```sh
   base64 < <file>.pem | tr -d '\n' | ssh <box> 'f=~/_source/shyfox/rogo/_<name>/.env; v=$(cat); t=$(mktemp); chmod 600 $t; grep -v "^GITHUB_APP_PRIVATE_KEY=" $f > $t; printf "GITHUB_APP_PRIVATE_KEY=%s\n" "$v" >> $t; cat $t > $f; rm $t; chmod 600 $f'
   ```
   Then delete the downloaded `.pem`.
3. **Install** — left sidebar **Install App → Install**, **Only select repositories**, the repos
   this prod governs. The page you land on is `…/installations/<n>`: `<n>` →
   `GITHUB_APP_INSTALLATION_ID`.

All four or none: `env.ts` refuses a partial App config.

## 10. Auth0 [web]

Applications → the Rogo application (the one every prod and dev share) → Settings. Add to each
list, keeping the existing entries, then **Save Changes**:

- Allowed Callback URLs: `https://<host>:4443/auth/callback`
- Allowed Logout URLs: `https://<host>:4443`
- Allowed Web Origins: `https://<host>:4443`

## 11. The admin reaches the box [admin]

```sh
ssh <box> 'cat >> ~/.ssh/authorized_keys' < ~/.ssh/rogo-admin.pub
ssh-keyscan -t ed25519 <host> >> ~/.ssh/rogo-admin.known_hosts
ssh -i ~/.ssh/rogo-admin -o IdentitiesOnly=yes -o UserKnownHostsFile=~/.ssh/rogo-admin.known_hosts \
    -o StrictHostKeyChecking=yes <host> 'echo ok'
printf '%s\n' <box> > ~/_source/shyfox/rogo/_<name>/box      # where the instance runs, on mac01
```

The `box` file is how `rogo-deploy` and `rogo-admin status` on mac01 know the instance runs
elsewhere; without it `status` reports `box check: … they disagree`.

## 12. The admin's inventory [admin]

```sh
rogo-admin machine add <box> <host> --images push
rogo-admin instance add <name> --role prod
rogo-admin placement add <name> <box> api --endpoint http://127.0.0.1:8080/livez
rogo-admin placement add <name> <box> worker
rogo-admin placement add <name> <box> web
rogo-admin instance list
```

`--images push`: at each deploy the admin reads the passed build's two images from its own
registry by digest and streams them over ssh into the box's `docker load` (`rogo-admin`
`rogo/load-image.sh`); the box opens no connection to the registry. The default, `pull`, has the
box run `docker pull` from mac02's registry — a connection a closed box may not make. A machine
added without the flag switches with `rogo-admin machine set <box> --images push`;
`machine list` shows it. A failed push is a failed pull: one warning, the box checks and builds
(`_docs/deploy.md` → "Images from the admin"). Auto-deploy stays off (`instance add`'s default).

Check: `rogo-admin deploy <name> --dry-run` names `<host>` and `images: push to <box>`, and moves
nothing; `rogo-admin deploy prod --dry-run` still names mac03; `rogo-admin status` has no
`box check:` line.

## 13. First deploy and governed repos [admin], [new]

```sh
rogo-admin deploy <name>                                    # [admin]
```

It ends `PASS`. Then **[new]**, one run per repo this prod governs, from the deploy checkout:

```sh
cd ~/_source/shyfox/rogo/_repos/rogo-mvp-<name>
scripts/setup-repo/setup-repo ~/_source/<customer>/<product> <git-url> <repo> --envs prod --govern <name> --preview-base <PREVIEW_PORT_BASE> --dry-run
# read it, then the same without --dry-run
```

- `--govern <name>` resolves the stack from `_<name>/.env` (`ROGO_PROJECT`, the role from
  `ROGO_ENV`).
- `<git-url>`: the ssh alias for a private repo (below); https only where the box has a GitHub
  login, and then it ends in a PR (the App must be installed on the repo).
- A deployed repo (`--envs prod`) gets `_prod/.env` with blank values: fill it, then
  `rogo-deploy <customer>/<product> prod`.
- Options and every verify row: `scripts/setup-repo/README.md`.

Open `https://<host>:4443` → the banner names what is red; **Activities → global scope → Apply
the default policy** fixes the blocking one.

A governed repo's **live app** listens on loopback only (rogo-demo: `127.0.0.1:5175`); put it on the
tailnet, register the port in `ports.md`, and keep it in step 14's grant beside the repo's preview
block (rogo-demo: 5340–5359), or nobody can open either:

```sh
tailscale serve --bg --https=5443 http://127.0.0.1:5175
```

A private repo is registered by its **ssh alias** (`git@github-johann1120:johann1120/<repo>.git`) —
the box has no https login, the same as mac03; its CRs end at a pushed branch. The product folder
must exist first (`mkdir -p ~/_source/<customer>/<product>`), and `develop` must be on origin.

**Codex login** (the GPT half of the Claude ⇄ GPT pairs; `_docs/environments.md` → "Logging in,
once per environment") — its home does not exist on a fresh box, so make it first:

```sh
ssh <box> 'zsh -lc "docker exec rogo-<name>-api-1 sh -c \"mkdir -p \\\$DATA_DIR/harness/codex\""'
ssh -t <box> 'zsh -lc "docker exec -it rogo-<name>-api-1 sh -c \"CODEX_HOME=\\\$DATA_DIR/harness/codex /app/harness-runtimes/codex/node_modules/.bin/codex login --device-auth\""'
```

## 14. Lock the box down on the tailnet [web]

Tailscale grants are default-deny: a node reaches only what a grant allows. Add to the policy file
(admin console → Access controls), keeping what is there:

```jsonc
"tagOwners": { …, "tag:prod-public": ["autogroup:admin"] },
"hosts":     { "mac01": "<mac01's 100.x address>" },
"grants": [
  …,
  // <box> (tag:prod-public) is publicly exposed: nothing out of it,
  // only the admin's ssh from mac01 and the UIs from trusted clients in.
  { "src": ["mac01"],               "dst": ["tag:prod-public"], "ip": ["22"] },
  { "src": ["tag:trusted-clients"], "dst": ["tag:prod-public"], "ip": ["4443", "3505", "8233", "5443", "5340-5359"] },
],
"nodeAttrs": [ …, { "target": ["tag:prod-public"], "attr": ["funnel"] } ],
```

No grant has `tag:prod-public` as its source, and no `ssh` rule has it as a destination. Then
retag the box: Machines → `<box>` → **⋯ → Edit ACL tags** → only `tag:prod-public`. A tagged
node is no longer `autogroup:member`, so the member grants (e.g. to `tag:grok-bot`) stop applying
to it.

Tailscale SSH stays off on the box (`tailscale debug prefs | jq .RunSSH` → `false`; the admin uses
plain ssh on :22), and Taildrop to it is refused ("peer is owned by a different user").

Check:

```sh
# [admin] — from the box, every tailnet target is blocked, github.com is not
ssh <box> 'for t in "<mac01-ip> 22" "<mac01-ip> 14710" "<mac02-ip> 14711" "<mac03-ip> 22"; do set -- $t; nc -z -G 5 $1 $2 && echo "OPEN $1:$2" || echo "blocked $1:$2"; done; nc -z -G 5 github.com 443'
# [admin] — the public webhook path reaches the box; nothing else is public
ip=$(dig +short <host> @1.1.1.1 | grep -E '^[0-9.]+$' | head -1)
curl -s -o /dev/null -w '%{http_code}\n' --resolve <host>:8443:$ip -X POST https://<host>:8443/api/github/webhook   # not 404
curl -s -o /dev/null -w '%{http_code}\n' --resolve <host>:8443:$ip https://<host>:8443/                              # 404
```

## 15. Releasing to this box

A release (`rogo-release shyfox/rogo`, develop → main) is deployed to each prod instance by name,
from **[admin]**:

```sh
rogo-admin deploy prod          # mac03
rogo-admin deploy <name>        # this box: checkout moved, images pushed, rogo-deploy run over ssh
```

## 16. Done when

| Check | Passes when |
|---|---|
| **[admin]** `rogo-admin status` | `<name>` serving the deployed SHA, no `box check:` line |
| **[admin]** `rogo-deploy smoke shyfox/rogo <name>` / `browser-check` | green |
| The banner at `https://<host>:4443` | no blocking check |
| Reboot the box | OrbStack, the stack, the janitor and `tailscale serve status` come back on their own |
| A push to a governed repo | a 2xx delivery to `<host>` in the App's Recent Deliveries |
| One CR per governed repo | reaches its preview and its PR |
| `~/_source/shyfox/rogo/_prod/data/host-check/host-check.log` | `ok` for `disk`, `vm-log`, `cache-cap` |
| Step 14's checks | every tailnet target blocked from the box; only the webhook path public |
