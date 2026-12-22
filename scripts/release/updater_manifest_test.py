#!/usr/bin/env python3
"""Tests for updater_manifest.py. Run: python3 scripts/release/updater_manifest_test.py

Keys are made at run time with openssl (throwaway, never saved), and
signatures are written in the same minisign format the Tauri CLI uses.
"""

import base64
import hashlib
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("updater_manifest", os.path.join(HERE, "updater_manifest.py"))
um = importlib.util.module_from_spec(spec)
spec.loader.exec_module(um)


class Key:
    """A throwaway minisign-style Ed25519 key."""

    def __init__(self, tmp, key_id=b"\x01\x02\x03\x04\x05\x06\x07\x08"):
        self.tmp = tmp
        self.key_id = key_id
        self.pem = os.path.join(tmp, f"key-{os.urandom(4).hex()}.pem")
        subprocess.run(["openssl", "genpkey", "-algorithm", "ed25519", "-out", self.pem], check=True, capture_output=True)
        der = subprocess.run(["openssl", "pkey", "-in", self.pem, "-pubout", "-outform", "DER"], check=True, capture_output=True).stdout
        self.public = der[-32:]

    def pubkey(self):
        line = base64.b64encode(b"Ed" + self.key_id + self.public).decode()
        text = f"untrusted comment: minisign public key: TEST\n{line}\n"
        return base64.b64encode(text.encode()).decode()

    def _sign(self, message):
        path = os.path.join(self.tmp, "m")
        with open(path, "wb") as f:
            f.write(message)
        return subprocess.run(["openssl", "pkeyutl", "-sign", "-inkey", self.pem, "-rawin", "-in", path], check=True, capture_output=True).stdout

    def sign(self, data, version, trusted=None):
        value = self._sign(hashlib.blake2b(data, digest_size=64).digest())
        trusted = trusted if trusted is not None else f"timestamp:1\tfile:x\tversion:{version}"
        global_sig = self._sign(value + trusted.encode())
        text = (
            "untrusted comment: signature from tauri secret key\n"
            + base64.b64encode(b"ED" + self.key_id + value).decode() + "\n"
            + f"trusted comment: {trusted}\n"
            + base64.b64encode(global_sig).decode() + "\n"
        )
        return base64.b64encode(text.encode()).decode()


class ManifestTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = self._tmp.name
        self.out = os.path.join(self.tmp, "release")
        os.mkdir(self.out)
        self.key = Key(self.tmp)
        self.base = "https://github.com/SanowerTamjit/setu/releases/download/v0.2.0"

    def tearDown(self):
        self._tmp.cleanup()

    def put(self, name, data=b"package", sign_with=None, version="0.2.0", **kw):
        with open(os.path.join(self.out, name), "wb") as f:
            f.write(data)
        if sign_with is not False:
            sig = (sign_with or self.key).sign(data, version, **kw)
            with open(os.path.join(self.out, name + ".sig"), "w") as f:
                f.write(sig)

    def build(self):
        return um.build("0.2.0", self.base, self.out, "Notes", self.key.pubkey())

    def test_every_platform_gets_its_installer_entry(self):
        for suffix in um.PLATFORMS:
            self.put(f"Setu-0.2.0-{suffix}", data=suffix.encode())
        self.put("SHA256SUMS", sign_with=False)
        m = self.build()
        self.assertEqual(m["version"], "0.2.0")
        self.assertEqual(
            sorted(m["platforms"]),
            ["darwin-aarch64-app", "darwin-x86_64-app", "linux-x86_64-appimage", "linux-x86_64-deb",
             "linux-x86_64-rpm", "windows-x86_64-msi", "windows-x86_64-nsis"],
        )
        self.assertEqual(m["platforms"]["linux-x86_64-deb"]["url"], f"{self.base}/Setu-0.2.0-linux-x86_64.deb")
        self.assertNotIn("linux-x86_64", m["platforms"], "no guessing entry")

    def test_unsigned_release_has_no_manifest(self):
        self.put("Setu-0.2.0-linux-x86_64.deb", sign_with=False)
        self.assertIsNone(self.build())

    def test_a_package_without_its_signature_fails(self):
        self.put("Setu-0.2.0-linux-x86_64.deb")
        self.put("Setu-0.2.0-linux-x86_64.rpm", sign_with=False)
        with self.assertRaisesRegex(um.Bad, "no .sig"):
            self.build()

    def test_another_key_fails(self):
        other = Key(self.tmp, key_id=b"\x09" * 8)
        self.put("Setu-0.2.0-linux-x86_64.deb", sign_with=other)
        with self.assertRaisesRegex(um.Bad, "different key"):
            self.build()

    def test_same_key_id_but_wrong_key_fails(self):
        impostor = Key(self.tmp)  # same id, different secret
        self.put("Setu-0.2.0-linux-x86_64.deb", sign_with=impostor)
        with self.assertRaisesRegex(um.Bad, "does not match"):
            self.build()

    def test_changed_package_fails(self):
        self.put("Setu-0.2.0-linux-x86_64.deb")
        with open(os.path.join(self.out, "Setu-0.2.0-linux-x86_64.deb"), "ab") as f:
            f.write(b"!")
        with self.assertRaisesRegex(um.Bad, "does not match"):
            self.build()

    def test_signature_for_another_version_fails(self):
        self.put("Setu-0.2.0-linux-x86_64.deb", version="0.1.0")
        with self.assertRaisesRegex(um.Bad, "signed for version 0.1.0"):
            self.build()

    def test_signature_without_a_version_fails(self):
        self.put("Setu-0.2.0-linux-x86_64.deb", trusted="timestamp:1\tfile:x")
        with self.assertRaisesRegex(um.Bad, r"\(none\)"):
            self.build()

    def test_signed_release_needs_a_built_in_key(self):
        self.put("Setu-0.2.0-linux-x86_64.deb")
        with self.assertRaisesRegex(um.Bad, "no updater public key"):
            um.build("0.2.0", self.base, self.out, "", "")

    def test_main_writes_latest_json(self):
        self.put("Setu-0.2.0-linux-x86_64.AppImage")
        notes = os.path.join(self.tmp, "notes.md")
        with open(notes, "w") as f:
            f.write("## Fixed\n- A thing\n")
        code = um.main(["x", "v0.2.0", self.base, self.out, notes, self.key.pubkey()])
        self.assertEqual(code, 0)
        with open(os.path.join(self.out, "latest.json")) as f:
            m = json.load(f)
        self.assertEqual(m["notes"], "## Fixed\n- A thing")
        self.assertRegex(m["pub_date"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")

    def test_the_shipped_config_has_a_key_slot(self):
        root = os.path.dirname(os.path.dirname(HERE))
        self.assertIsInstance(um.pubkey_from_config(root), str)

    def test_configured_key_is_usable(self):
        # A mistyped key would ship an app that refuses every update.
        root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        key_id, public = um.parse_pubkey(um.pubkey_from_config(root))
        self.assertEqual((len(key_id), len(public)), (8, 32))


if __name__ == "__main__":
    unittest.main(verbosity=1)
