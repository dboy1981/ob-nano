"""Check Git's tracked files and stage only verified OB-Nano release assets.
Strictly isolates packaged read-only system-wiki/ from user/project/test wiki data.
"""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

ALLOWED_SYSTEM_WIKI_CATEGORIES = {"config", "skills"}
FORBIDDEN_SYSTEM_CONTENT_PATTERNS = (
    ("personal_mac_path", re.compile(r"/Users/[^\s/\"']+")),
    ("personal_linux_path", re.compile(r"/home/[^\s/\"']+")),
    ("personal_win_path", re.compile(r"[A-Za-z]:\\Users\\[^\s\\]+")),
    ("temp_or_test_marker", re.compile(r"/tmp/|ob-nano-wiki-|os\.tmpdir|test-fixture|mock-data|dummy-test", re.IGNORECASE)),
    ("secret_token", re.compile(r"(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/=-]{20,})")),
)


def check_paths(paths):
    for name in paths:
        if not name:
            continue
        path = PurePosixPath(name.replace("\\", "/"))
        parts = {part.casefold() for part in path.parts}
        if path.is_absolute() or parts & {
            "..", "doc", "docs", "交付", ".openbacklot", ".ob-nano", ".ob-wiki", ".ob-cache",
            "user-wiki", "wiki", ".dsh", "node_modules"
        }:
            raise SystemExit(f"Private, user-wiki, or unsafe path in distribution: {name!r}")
        if path.name.casefold() == "log.md":
            raise SystemExit(f"Runtime wiki LOG.md must never be distributed: {name!r}")
        if path.name == ".env" or path.suffix.lower() in {".token", ".pem", ".key", ".p12", ".pfx", ".sqlite", ".db"}:
            raise SystemExit(f"Credential or database file in distribution: {name!r}")


def validate_system_wiki_entries(entries_bytes):
    """Validate that system-wiki entries contain ONLY sanitized config/skills pages + INDEX.md."""
    if "system-wiki/INDEX.md" not in entries_bytes:
        raise SystemExit("Missing system-wiki/INDEX.md")
    for rel, raw in entries_bytes.items():
        if rel == "system-wiki/INDEX.md":
            text = raw.decode("utf-8")
        else:
            parts = PurePosixPath(rel).parts
            if (
                len(parts) != 3
                or parts[0] != "system-wiki"
                or parts[1] not in ALLOWED_SYSTEM_WIKI_CATEGORIES
                or not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,63}\.md", parts[2])
            ):
                raise SystemExit(
                    f"Unauthorized or user/test data path inside system-wiki: {rel!r} "
                    f"(only system-wiki/INDEX.md and system-wiki/{{config,skills}}/*.md are allowed)"
                )
            text = raw.decode("utf-8")
        for label, pattern in FORBIDDEN_SYSTEM_CONTENT_PATTERNS:
            if pattern.search(text):
                raise SystemExit(f"Blocked {label} leaked into packaged {rel!r}")


def collect_repo_system_wiki():
    root = Path("system-wiki")
    if not root.is_dir():
        raise SystemExit("Missing system-wiki/ directory")
    out = {}
    for file in sorted(root.rglob("*")):
        if file.is_dir():
            continue
        rel = file.as_posix()
        out[rel] = file.read_bytes()
    validate_system_wiki_entries(out)
    return out


def check_source(version):
    files = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
    check_paths(files)
    sys_tracked = {f: Path(f).read_bytes() for f in files if f.startswith("system-wiki/")}
    if sys_tracked:
        validate_system_wiki_entries(sys_tracked)
    collect_repo_system_wiki()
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
    repo_system_wiki = collect_repo_system_wiki()

    with ZipFile(cindy) as plugin, ZipFile(deepseek) as bundle:
        catalog = json.loads(Path("skills/catalog.json").read_text(encoding="utf-8"))
        public_skills = {"skills/catalog.json"} | {f"skills/{entry['dir']}/SKILL.md" for entry in catalog}
        for archive, prefix in ((plugin, "node/ob-nano/"), (bundle, root)):
            names = archive.namelist()
            check_paths(names)
            actual_skills = [
                name for name in names
                if not name.endswith("/")
                and ("skills" in PurePosixPath(name).parts and "system-wiki" not in PurePosixPath(name).parts
                     or PurePosixPath(name).name.casefold() == "skill.md")
            ]
            if sorted(actual_skills) != sorted(prefix + name for name in public_skills):
                raise SystemExit(f"Unexpected or missing skill in {archive.filename}: {actual_skills}")
            for name in public_skills:
                if archive.read(prefix + name) != Path(name).read_bytes():
                    raise SystemExit(f"Stale skill file: {name}")

            # Verify packaged system-wiki matches curated repo system-wiki byte-for-byte with zero user/test leakage.
            actual_sys = [
                name for name in names
                if not name.endswith("/") and "system-wiki" in PurePosixPath(name).parts
            ]
            expected_sys = [prefix + rel for rel in repo_system_wiki]
            if sorted(actual_sys) != sorted(expected_sys):
                raise SystemExit(f"Unexpected or missing system-wiki files in {archive.filename}: {actual_sys}")
            archived_sys_map = {}
            for rel, expected_bytes in repo_system_wiki.items():
                got = archive.read(prefix + rel)
                if got != expected_bytes:
                    raise SystemExit(f"Stale system-wiki file in {archive.filename}: {rel}")
                archived_sys_map[rel] = got
            validate_system_wiki_entries(archived_sys_map)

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
