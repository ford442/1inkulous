#!/usr/bin/env python3
"""
What deploy.py uploads, with no network: `npm run test:deploy`.

Two builds of the game differ in the hashes inside index.html, not in its
length. A deploy that trusted size alone uploaded the new script and left the
page loading the old one, so every case here is a file whose size is the same.
"""

import contextlib
import importlib.util
import io
import sys
import tempfile
import types
import unittest
import zipfile
from pathlib import Path

# deploy.py imports requests, which nothing here calls and CI does not install.
sys.modules.setdefault("requests", types.ModuleType("requests"))
spec = importlib.util.spec_from_file_location("deploy", Path(__file__).resolve().parent.parent / "deploy.py")
deploy = importlib.util.module_from_spec(spec)
sys.dont_write_bytecode = True
spec.loader.exec_module(deploy)

PAGE = '<script type="module" src="./assets/index-{}.js"></script>'

BUILD = {
    "index.html": PAGE.format("BYEaVykz"),
    "assets/index-BYEaVykz.js": "old code",
    # A hash may hold dashes and underscores of its own.
    "assets/meshopt_decoder-4Ef-c7zw.js": "decoder",
    "assets/core-iiEeLz0n.wasm": "core",
    "worlds/ember-shoal.json": '{"seed": 1}',
    "models/follower.vat.bin": "pose 1",
}


def uploaded(build: dict[str, str], on_server: dict[str, str]) -> list[str]:
    """The files a deploy of `build` sends to a server holding `on_server`."""
    sizes = {path: len(text.encode()) for path, text in on_server.items()}
    with tempfile.TemporaryDirectory() as folder:
        for path, text in build.items():
            file = Path(folder, path)
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text(text, encoding="utf-8")
        with contextlib.redirect_stdout(io.StringIO()):
            archive = deploy.build_zip(Path(folder), sizes)
    return sorted(zipfile.ZipFile(io.BytesIO(archive)).namelist())


class WhatIsUploaded(unittest.TestCase):
    def test_a_first_deploy_sends_everything(self):
        self.assertEqual(uploaded(BUILD, {}), sorted(BUILD))

    def test_a_new_build_sends_the_page_that_loads_it(self):
        build = {path: text for path, text in BUILD.items() if path != "assets/index-BYEaVykz.js"}
        build["assets/index-t9MZwVky.js"] = "new code"
        build["index.html"] = PAGE.format("t9MZwVky")
        self.assertEqual(len(build["index.html"]), len(BUILD["index.html"]))
        sent = uploaded(build, BUILD)
        self.assertIn("index.html", sent)
        self.assertIn("assets/index-t9MZwVky.js", sent)

    def test_an_edit_that_keeps_the_length_is_sent(self):
        build = {**BUILD, "worlds/ember-shoal.json": '{"seed": 2}', "models/follower.vat.bin": "pose 2"}
        sent = uploaded(build, BUILD)
        self.assertIn("worlds/ember-shoal.json", sent)
        self.assertIn("models/follower.vat.bin", sent)

    def test_hashed_assets_already_there_are_not_sent_again(self):
        self.assertEqual([path for path in uploaded(BUILD, BUILD) if path.startswith("assets/")], [])

    def test_a_hashed_asset_cut_short_on_the_server_is_sent_again(self):
        self.assertIn("assets/core-iiEeLz0n.wasm", uploaded(BUILD, {**BUILD, "assets/core-iiEeLz0n.wasm": "co"}))


if __name__ == "__main__":
    unittest.main()
