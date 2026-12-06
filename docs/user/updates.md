# Updates

Setu can update itself to the newest **stable** release: version releases only (`0.2.0`, `1.0.0`, …), never nightly builds or pre-releases.

Open **Settings → Updates** (or press the **↑ Setu x.y.z** button in the status bar when a version is out).

![Settings → Updates with a new version found](images/updates-found.png)

## Checking and installing

1. Press **Check for updates**. Setu reads the list of the newest release from GitHub and shows what is new.
2. Press **Download and install**, then confirm. Setu downloads the update and **checks its signature** before installing anything (see below).
3. When it says the update is installed, press **Restart now**. Open terminals, file transfers and tunnels close; saved hosts, settings and the vault are kept.

What happens at step 2 depends on how you installed Setu:

| You installed | Setu |
|---|---|
| `.deb` or `.rpm` (Linux) | Your system asks for your password to install the package (pkexec). Setu never sees the password. If your system has no pkexec, or you cancel, the checked package is saved to your Downloads folder for you to install with your package manager. |
| AppImage (Linux) | Replaces the AppImage file with the new version. |
| `.dmg` (macOS) | Replaces Setu in your Applications folder. |
| `.msi` or `-setup.exe` (Windows) | Closes, runs the installer, and opens again. |

**Skip this version** stops the status bar from pointing at that version. A newer version is shown again.

## Checking once a day

Setu does not contact anything until you press **Check for updates**. If you turn on **Check once a day**, Setu checks about a minute after it starts and then once a day, and shows **↑ Setu x.y.z** in the status bar when a version is out. It still never installs anything until you press **Download and install**.

A check reads one file from GitHub (`releases/latest/download/latest.json` in Setu's repository). Nothing about you, your hosts or your settings is sent; GitHub sees an ordinary download request from your IP address.

## How updates are checked

Setu's macOS and Windows builds are not code-signed yet, so your computer cannot vouch for an update on its own. Setu does it instead:

- Every update package is **signed** when it is built by Setu's release workflow on GitHub. The matching public key is built into your copy of Setu.
- Before installing, Setu checks that signature, and that it was made **for the version being offered**. A changed file, a file signed with another key, or an older version dressed up as a new one is refused, and nothing is installed.
- Setu only offers versions newer than yours, and only downloads from the same server as the list of releases.

If a check fails, Settings → Updates says why (no network, the signature did not match, and so on). You can always download a release yourself from the [Releases page](https://github.com/SanowerTamjit/setu/releases) and check it as described in [Checking a download](../developer/releasing.md#checking-a-download).

## When updates are not available

Settings → Updates says so when this copy cannot update itself:

- **Development and local builds**, and **Setu 0.2.0 and earlier** (made before the update key was set up), have no update key and cannot check. Install the next release by hand once; from then on it can update itself.
- **A copy not installed from a release package** (for example started with `cargo run`, or a binary copied out of a package) does not know how to replace itself, so it does not try.
- **Nightly builds** check the stable channel: they are offered the next release once it is newer than the version they were built from.
- The **`setu` command-line tool** does not update itself; download it again from the Releases page.

To turn updates off entirely, turn off **Updates (stable channel)** in Settings → **Features**.
