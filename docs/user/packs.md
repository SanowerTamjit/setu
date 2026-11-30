# Snippets, roles and packs

## Your role

![The role picker on first launch](images/role-picker.png)

On first launch Setu asks what kind of work you do. **System administrator** turns on the built-in system administrator pack. DevOps, security operations, network and IT operations packs follow in later releases. Skip the question if you like; Settings → Packs → **Change role** asks again.

## Snippets

Snippets from your packs are in the command palette under `Snippet:`. Picking one types the command into the focused terminal without running it, so you can read it and replace placeholders such as `SERVICE` or `HOST` before pressing Enter.

The system administrator pack has 25: disk and inode usage, largest folders and files, memory, the busiest processes, uptime and OS version, failed services, service status, restart and logs, errors since boot, kernel messages, sign-in attempts and who is signed in, listening ports, connections, DNS, firewall, time sync, certificate expiry, pending updates (apt and dnf) and whether a reboot is needed.

## Installing a pack from a file

Settings → Packs → **Install from file** reads one file: a **signed package** (`.setupack`) or a plain manifest (`.json`). Before anything is installed, Setu shows the pack's name and version, **who signed it**, the permissions it asks for and the snippets it adds. Installed packs are kept in `packs/` in Setu's config folder (`setu paths` shows where); turn any pack off with its tick box, or remove it. A pack with the same id replaces the installed version, and an older version is pointed out before it replaces a newer one.

## Signed packs

A signed pack carries an Ed25519 signature from its publisher. Setu checks it before showing anything, and refuses a pack that was changed after it was signed. Each pack in Settings → Packs shows **Signed** with the start and end of the publisher's key, or **Unsigned**.

There is no central authority: a publisher is known by their public key (`ed25519:…`), which they share where you already trust them, such as their website or repository. Setu remembers it the way SSH remembers a server's key:

- The **first** signed install of a pack remembers its publisher's key.
- Later versions must be signed **with the same key**. A file signed by anyone else, or not signed at all, is refused, so nobody can slip you a changed copy of a pack you already use.
- If a publisher really did move to a new key, **Remove** the pack and install the new file. That is your decision, made by hand.
- A signed version may replace an unsigned copy; from then on, the pack is held to that publisher.

Unsigned `.json` packs still install, with a warning: Setu cannot tell who made them or whether they were changed, so install them only from a source you trust.

## Install links

> Experimental and off by default: turn on **Pack install links** in Settings → Features.

A web page can offer a pack with a link like `setu://install?url=https://example.com/acme.docker-basics-0.3.0.setupack`. Clicking it opens Setu (or brings it to the front), which:

1. downloads the pack over **HTTPS** (no redirects, at most 2 MB);
2. accepts it **only if it is signed** and the signature checks;
3. shows where it came from, the publisher's key, what it adds and any warning, exactly as for a file;
4. installs it only when you press **Install**.

The same publisher rules apply: a link cannot replace a pack you have with one signed by someone else. With links turned off, Setu says so and downloads nothing. Links work once Setu is installed from its package (`.deb`, `.rpm`, `.msi`, `.dmg`), which tells your system that `setu://` links open Setu.

## Publishing a pack

Sign your pack with the [`setu` command line](cli.md#setu-pack):

```sh
setu pack keygen --out acme-signing.key        # once; prints your public key
setu pack sign --key acme-signing.key pack.json # writes acme.docker-basics-0.3.0.setupack
setu pack verify acme.docker-basics-0.3.0.setupack
```

To offer it with a link, put the `.setupack` on an HTTPS server and make the link with `setu pack link https://example.com/acme.docker-basics-0.3.0.setupack`.

Publish the public key that `keygen` printed alongside your packs. **Keep the key file private** (it is written 0600) and out of your repository: anyone who has it can sign packs as you, and if you lose it, people have to remove and reinstall your packs to accept a new key.

![Installing a pack: Setu shows what it adds first](images/pack-install.png)

## Pack format (version 1)

```json
{
  "format": 1,
  "id": "acme.docker-basics",
  "name": "Docker basics",
  "version": "0.3.0",
  "description": "Our team's everyday Docker commands.",
  "kind": "snippets",
  "roles": [],
  "os": ["linux", "macos"],
  "permissions": [],
  "contributes": {
    "snippets": [
      { "id": "ps", "title": "Running containers", "command": "docker ps", "tags": ["docker"] },
      { "id": "logs", "title": "Follow a container's logs", "command": "docker logs -f --tail 100 CONTAINER",
        "description": "Replace CONTAINER before pressing Enter." }
    ]
  }
}
```

| Field | Meaning |
|-------|---------|
| `format` | Always `1` for now |
| `id` | Dotted lowercase name, such as `acme.docker-basics`; unique |
| `version` | `major.minor.patch`, optionally with `-pre` |
| `kind` | `role-pack` or `snippets` |
| `roles` | For a role pack, the roles it serves (`sysadmin`, `devops`, `secops`, `netops`, `itops`) |
| `os` | `linux`, `macos`, `windows`; empty means all |
| `permissions` | What the pack asks to be allowed to do, shown before install. Packs in format 1 only hold data, so this is empty |
| `dependencies` | Reserved; a pack with dependencies is refused for now |
| `contributes.snippets` | Up to 1000 snippets, each with a unique `id`, a `title` and a `command` on one line (no line breaks or other control characters) |

Unknown fields are refused, so a typo is caught instead of ignored.

### Signed package (`.setupack`)

```json
{
  "setuPackage": 1,
  "manifest": "{\"format\":1,\"id\":\"acme.docker-basics\", …}",
  "signature": { "algorithm": "ed25519", "publicKey": "ed25519:…", "value": "…" }
}
```

`manifest` is the exact text of the manifest above, as signed. The signature covers `setu-package-v1` and a zero byte, then that text. `setu pack sign` writes this file for you.

Later releases add layouts, runbooks and checks to packs, and a marketplace.
