"""Check Git's tracked files and stage only verified OB-Nano release assets."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile


def check_paths(paths):
    for name in paths:
        if not name:
            continue
        path = PurePosixPath(name.replace("\\", "/"))
        parts = {part.casefold() for part in path.parts}
        if path.is_absolute() or parts & {
            "..", "doc", "docs", "交付", ".openbacklot", ".ob-nano", ".ob-wiki", ".dsh", "node_modules"
        }:
            raise SystemExit(f"Private or unsafe path in distribution: {name!r}")
        if path.name == ".env" or path.suffix.lower() in {".token", ".pem", ".key", ".p12", ".pfx", ".sqlite", ".db"}:
            raise SystemExit(f"Credential or database file in distribution: {name!r}")


def check_source(version):
    files = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    check_paths(files)
    pkg = json.loads(Path("package.json").read_text(encoding="utf-8"))
    if pkg.get("dependencies"):
        raise SystemExit("OB-Nano must remain zero npm runtime dependencies")
    if os.environ.get("GITHUB_REF_TYPE") == "tag" and os.environ["GITHUB_REF_NAME"] != f"v{version}":
        raise SystemExit(f"The tag must match package.json (v{version})")


def check_packages(version):
    cindy = Path(f"plugins/cindy/ob-nano-{version}.cindy")
    deepseek = Path(f"dist/dsh-plugin-ob-nano-{version}.zip")
    root = "dsh-plugin-ob-nano/"
    expected_repo = os.environ.get("GITHUB_REPOSITORY") or os.environ.get("OB_NANO_GITHUB_RELEASE") or "dboy1981/ob-nano"
    with ZipFile(cindy) as plugin, ZipFile(deepseek) as bundle:
        catalog = json.loads(Path("skills/catalog.json").read_text(encoding="utf-8"))
        public = {"skills/catalog.json"} | {f"skills/{entry['dir']}/SKILL.md" for entry in catalog}
        for archive, prefix in ((plugin, "node/ob-nano/"), (bundle, root)):
            check_paths(archive.namelist())
            actual = [
                name for name in archive.namelist()
                if not name.endswith("/")
                and ("skills" in PurePosixPath(name).parts or PurePosixPath(name).name.casefold() == "skill.md")
            ]
            if sorted(actual) != sorted(prefix + name for name in public):
                raise SystemExit(f"Unexpected or missing skill in {archive.filename}: {actual}")
            for name in public:
                if archive.read(prefix + name) != Path(name).read_bytes():
                    raise SystemExit(f"Stale skill file: {name}")
            if archive.testzip() is not None:
                raise SystemExit(f"Corrupt archive: {archive.filename}")
        ghost = json.loads(plugin.read("ghost.json"))
        if "skill" in ghost:
            raise SystemExit("Cindy manifest must not declare bundled skill field")
        manifest = json.loads(bundle.read(root + "package.json"))
        if ghost["version"] != version or manifest["version"] != version:
            raise SystemExit("The packaged versions must match package.json")
        if ghost["id"] != "ob-nano" or ghost["githubRelease"] != expected_repo:
            raise SystemExit("Unexpected Cindy plugin ID or update repository")
        if manifest["name"] != root.rstrip("/"):
            raise SystemExit("Unexpected DeepSeek package name")
        plugin.getinfo(ghost["entry"])
        for entry in (manifest["main"], manifest["dsh"]["bundle"]["patch"], "bin/ob-nano.js"):
            bundle.getinfo(root + entry.removeprefix("./"))

    temp_root = os.environ.get("RUNNER_TEMP")
    if temp_root:
        output = Path(temp_root) / "plugins"
        output.mkdir(parents=True, exist_ok=True)
        for archive in (cindy, deepseek):
            shutil.copyfile(archive, output / archive.name)


version = json.loads(Path("package.json").read_text(encoding="utf-8"))["version"]
if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version):
    raise SystemExit("Expected a numeric release version with an optional prerelease suffix")
{"source": check_source, "packages": check_packages}[sys.argv[1]](version)
