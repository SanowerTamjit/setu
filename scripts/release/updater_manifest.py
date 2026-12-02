#!/usr/bin/env python3
"""Writes latest.json, the stable channel's update manifest, for a release.

    updater_manifest.py <version> <download-base-url> <release-dir> <notes-file> [pubkey]

version            e.g. 0.2.0 (no leading v)
download-base-url  where the release's files are served, e.g.
                   https://github.com/SanowerTamjit/setu/releases/download/v0.2.0
release-dir        the collected files (Setu-<version>-<platform>.<ext> and
                   their .sig files, see collect.sh); latest.json is written here
notes-file         release notes shown in the app (plain text)
pubkey             the updater public key as in tauri.conf.json (base64 of
                   minisign's .pub file); read from tauri.conf.json if omitted

Every signature is checked against the public key, and must name this
version in its signed trusted comment, before the manifest is written: a
release whose signing key does not match the key built into the app would
publish updates nobody can install. Exits 2 (and writes nothing) when the
release has no .sig files at all, so a release built without the signing
secret simply has no manifest. Uses only the standard library and openssl.
"""

import base64
import datetime
import hashlib
import json
import os
import subprocess
import sys
import tempfile

# The app picks `{os}-{arch}-{installer}` for the way it was installed (see
# tauri-plugin-updater). There is deliberately no bare `{os}-{arch}` entry:
# a copy that does not know how it was installed must not guess.
PLATFORMS = {
    "linux-x86_64.AppImage": ["linux-x86_64-appimage"],
    "linux-x86_64.deb": ["linux-x86_64-deb"],
    "linux-x86_64.rpm": ["linux-x86_64-rpm"],
    "macos-universal.app.tar.gz": ["darwin-x86_64-app", "darwin-aarch64-app"],
    "windows-x86_64.msi": ["windows-x86_64-msi"],
    "windows-x86_64.setup.exe": ["windows-x86_64-nsis"],
}

# DER prefix of an Ed25519 SubjectPublicKeyInfo; the raw 32-byte key follows.
ED25519_SPKI = bytes.fromhex("302a300506032b6570032100")


class Bad(Exception):
    pass


def b64(text):
    try:
        return base64.b64decode(text.strip(), validate=True)
    except Exception as e:
        raise Bad(f"not base64: {e}") from None


def parse_pubkey(pubkey):
    lines = b64(pubkey).decode("utf-8", "replace").splitlines()
    if len(lines) < 2:
        raise Bad("the public key is not a minisign public key")
    raw = b64(lines[1])
    if len(raw) != 42 or raw[:2] != b"Ed":
        raise Bad("the public key is not an Ed25519 minisign key")
    return raw[2:10], raw[10:]


def ed25519_verify(public, message, signature):
    with tempfile.TemporaryDirectory() as tmp:
        paths = {name: os.path.join(tmp, name) for name in ("key.der", "msg", "sig")}
        for name, data in (("key.der", ED25519_SPKI + public), ("msg", message), ("sig", signature)):
            with open(paths[name], "wb") as f:
                f.write(data)
        result = subprocess.run(
            ["openssl", "pkeyutl", "-verify", "-pubin", "-keyform", "DER", "-inkey", paths["key.der"],
             "-rawin", "-in", paths["msg"], "-sigfile", paths["sig"]],
            capture_output=True,
        )
        return result.returncode == 0


def verify(data, sig_field, pubkey, version):
    """Checks a .sig file's content (as Tauri writes it) against the data."""
    key_id, public = parse_pubkey(pubkey)
    lines = b64(sig_field).decode("utf-8", "replace").splitlines()
    if len(lines) < 4 or not lines[2].startswith("trusted comment: "):
        raise Bad("not a minisign signature")
    sig = b64(lines[1])
    if len(sig) != 74:
        raise Bad("the signature has the wrong length")
    algorithm, sig_key_id, value = sig[:2], sig[2:10], sig[10:]
    if sig_key_id != key_id:
        raise Bad("signed with a different key than the one built into the app")
    if algorithm == b"ED":
        message = hashlib.blake2b(data, digest_size=64).digest()
    elif algorithm == b"Ed":
        message = data
    else:
        raise Bad("unknown signature algorithm")
    if not ed25519_verify(public, message, value):
        raise Bad("the signature does not match the file")
    trusted = lines[2][len("trusted comment: "):]
    if not ed25519_verify(public, value + trusted.encode(), b64(lines[3])):
        raise Bad("the trusted comment was changed")
    fields = dict(f.split(":", 1) for f in trusted.split("\t") if ":" in f)
    if fields.get("version", "").lstrip("v") != version:
        raise Bad(f"signed for version {fields.get('version') or '(none)'}, not {version}")


def pubkey_from_config(root):
    path = os.path.join(root, "apps", "desktop", "src-tauri", "tauri.conf.json")
    with open(path, encoding="utf-8") as f:
        return json.load(f)["plugins"]["updater"]["pubkey"]


def build(version, base_url, folder, notes, pubkey):
    files = sorted(os.listdir(folder))
    sigs = [f for f in files if f.endswith(".sig")]
    if not sigs:
        return None
    if not pubkey.strip():
        raise Bad("the release is signed but tauri.conf.json has no updater public key")
    platforms = {}
    for suffix, keys in PLATFORMS.items():
        name = f"Setu-{version}-{suffix}"
        if name not in files:
            continue
        if name + ".sig" not in files:
            raise Bad(f"{name} has no .sig file")
        with open(os.path.join(folder, name), "rb") as f:
            data = f.read()
        with open(os.path.join(folder, name + ".sig"), encoding="utf-8") as f:
            sig = f.read().strip()
        try:
            verify(data, sig, pubkey, version)
        except Bad as e:
            raise Bad(f"{name}: {e}") from None
        for key in keys:
            platforms[key] = {"url": f"{base_url.rstrip('/')}/{name}", "signature": sig}
    if not platforms:
        raise Bad("there are .sig files but no updatable packages")
    return {
        "version": version,
        "notes": notes,
        "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "platforms": platforms,
    }


def main(argv):
    if len(argv) not in (5, 6):
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 64
    version, base_url, folder, notes_file = argv[1:5]
    version = version.lstrip("v")
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    pubkey = argv[5] if len(argv) == 6 else pubkey_from_config(root)
    with open(notes_file, encoding="utf-8") as f:
        notes = f.read().strip()
    try:
        manifest = build(version, base_url, folder, notes, pubkey)
    except Bad as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    if manifest is None:
        print("No .sig files: this release was built without the updater signing key, so it has no update manifest.")
        return 2
    out = os.path.join(folder, "latest.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print(f"latest.json: {version}, {len(manifest['platforms'])} platform entries, every signature checked")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
