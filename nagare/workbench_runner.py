#!/usr/bin/env python3
"""Execute one immutable Workbench workflow package through Nagare."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from nagare.engine.runner import FlowRunner
from nagare.handlers.deterministic_handler import DeterministicStepHandler
from nagare.handlers.workbench_bridge_handler import WorkbenchBridgeStepHandler


PACKAGE_SCHEMA = "hashi_workflow_package_v1"
SAFE_PART = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-")
TERMINAL_STATUSES = {"completed", "failed", "aborted"}


def configure_utf8_stdio() -> None:
    """Keep Unicode diagnostics writable on Windows legacy console locales."""

    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8", errors="backslashreplace")


class PackageError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def canonical_json(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        indent=2,
        sort_keys=True,
        separators=(",", ": "),
    ) + "\n"


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def safe_relative_file(name: str) -> bool:
    if not name or name.startswith(("/", "\\")) or "\\" in name:
        return False
    parts = name.split("/")
    return all(part not in ("", ".", "..") and set(part) <= SAFE_PART for part in parts)


def read_regular_file(root: Path, relative: str, *, maximum: int) -> bytes:
    if not safe_relative_file(relative):
        raise PackageError("workflow_package_invalid", f"Unsafe package file: {relative}")
    candidate = root.joinpath(*relative.split("/"))
    try:
        stat = candidate.lstat()
    except FileNotFoundError as error:
        raise PackageError("workflow_package_tampered", f"Missing package file: {relative}") from error
    if candidate.is_symlink() or not candidate.is_file() or stat.st_size > maximum:
        raise PackageError("workflow_package_invalid", f"Unsafe package file: {relative}")
    try:
        candidate.resolve().relative_to(root.resolve())
    except ValueError as error:
        raise PackageError("workflow_package_invalid", f"Package file escaped root: {relative}") from error
    return candidate.read_bytes()


def verify_package(package_dir: Path) -> dict[str, Any]:
    try:
        package_stat = package_dir.lstat()
    except FileNotFoundError as error:
        raise PackageError("workflow_package_not_found", "Workflow package was not found.") from error
    if package_dir.is_symlink() or not package_stat or not package_dir.is_dir():
        raise PackageError("workflow_package_invalid", "Workflow package must be a regular directory.")
    manifest_bytes = read_regular_file(package_dir, "manifest.json", maximum=1024 * 1024)
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PackageError("workflow_package_invalid", "Workflow package manifest is invalid.") from error
    if manifest.get("schema") != PACKAGE_SCHEMA or not isinstance(manifest.get("files"), dict):
        raise PackageError("workflow_package_invalid", "Workflow package manifest schema is invalid.")
    actual_hashes: dict[str, str] = {}
    for name, expected in sorted(manifest["files"].items()):
        content = read_regular_file(package_dir, name, maximum=8 * 1024 * 1024)
        actual = sha256_bytes(content)
        if actual != expected:
            raise PackageError("workflow_package_tampered", f"Package hash mismatch: {name}")
        actual_hashes[name] = actual
    expected_files = set(manifest["files"]) | {"manifest.json", "SHA256SUMS"}
    actual_files: set[str] = set()
    for candidate in package_dir.rglob("*"):
        if candidate.is_symlink():
            raise PackageError("workflow_package_invalid", "Workflow package contains a symbolic link.")
        if candidate.is_file():
            actual_files.add(candidate.relative_to(package_dir).as_posix())
        elif not candidate.is_dir():
            raise PackageError("workflow_package_invalid", "Workflow package contains an unsupported entry.")
    if actual_files != expected_files:
        raise PackageError("workflow_package_unmanifested_file", "Workflow package file inventory does not match.")
    expected_sums = "".join(
        f"{digest}  {name}\n" for name, digest in sorted(manifest["files"].items())
    )
    sums = read_regular_file(package_dir, "SHA256SUMS", maximum=1024 * 1024).decode("utf-8")
    if sums != expected_sums:
        raise PackageError("workflow_package_tampered", "Workflow package checksum inventory does not match.")
    manifest_core = {key: value for key, value in manifest.items() if key not in ("files", "package_sha256")}
    actual_package_hash = sha256_bytes(canonical_json({
        "manifest": manifest_core,
        "files": actual_hashes,
    }).encode("utf-8"))
    if actual_package_hash != manifest.get("package_sha256"):
        raise PackageError("workflow_package_tampered", "Workflow package identity does not match.")
    if package_dir.name.lower() != actual_package_hash:
        raise PackageError("workflow_package_tampered", "Workflow package directory identity does not match.")
    return manifest


def run_package(args: argparse.Namespace) -> dict[str, Any]:
    package_dir = Path(args.package).resolve()
    runs_root = Path(args.runs_root).resolve()
    manifest = verify_package(package_dir)
    state_path = runs_root / args.run_id / "state.json"
    if args.resume:
        if not state_path.exists():
            raise PackageError("workflow_run_not_found", "Persisted run state was not found.")
        prior = json.loads(state_path.read_text(encoding="utf-8"))
        if prior.get("workflow_status") in TERMINAL_STATUSES:
            raise PackageError("workflow_run_terminal", "A terminal run cannot be resumed.")

    handler = None
    if args.mode == "deterministic":
        handler = DeterministicStepHandler(runs_root=runs_root)
    runner = FlowRunner(
        str(package_dir / "workflow.yaml"),
        run_id=args.run_id,
        runs_root=runs_root,
        repo_root=package_dir,
        step_handler=handler,
        resume_existing=args.resume,
    )
    if args.mode == "live":
        try:
            invocation_binding = json.loads(
                os.environ["HASHI_WORKFLOW_BINDING_JSON"]
            )
            gateway_fd = int(os.environ["HASHI_WORKFLOW_GATEWAY_FD"])
            gateway_response_fd = int(os.environ["HASHI_WORKFLOW_GATEWAY_RESPONSE_FD"])
        except (KeyError, TypeError, ValueError, json.JSONDecodeError) as error:
            raise PackageError(
                "workflow_gateway_binding_missing",
                "Live workflow requires its host-owned target and Session binding.",
            ) from error
        if not isinstance(invocation_binding, dict):
            raise PackageError(
                "workflow_gateway_binding_invalid",
                "Live workflow target and Session binding is invalid.",
            )
        handler = WorkbenchBridgeStepHandler(
            run_id=args.run_id,
            runs_root=runs_root,
            repo_root=package_dir,
            task_state=runner.state,
            invocation_binding=invocation_binding,
            gateway_fd=gateway_fd,
            gateway_response_fd=gateway_response_fd,
            event_logger=runner.event_logger,
        )
        runner.step_handler = handler
        runner.dispatcher = handler
    runner.workflow["inter_step_wait_seconds"] = 0
    runner.workflow["evaluation"] = {"enabled": False}
    runner.state.set_runtime_binding(
        package_sha256=manifest["package_sha256"],
        submission_id=args.submission_id,
        canvas_id=manifest.get("canvas_id"),
        canvas_revision=manifest.get("canvas_revision"),
        execution_mode=args.mode,
        runner_pid=os.getpid(),
    )
    result = runner.start()
    result.update({
        "package_sha256": manifest["package_sha256"],
        "submission_id": args.submission_id,
        "mode": args.mode,
    })
    return result


def main() -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", required=True)
    parser.add_argument("--runs-root", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--submission-id", required=True)
    parser.add_argument("--mode", choices=("deterministic", "live"), required=True)
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--result", required=True)
    args = parser.parse_args()
    result_path = Path(args.result)
    result_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        result = run_package(args)
        exit_code = 0 if result.get("success") else 1
    except PackageError as error:
        result = {"success": False, "error_code": error.code, "error": str(error)}
        exit_code = 2
    except Exception as error:  # fail closed while preserving a stable result contract
        result = {
            "success": False,
            "error_code": "workflow_runner_failed",
            "error": str(error),
            "exception_type": type(error).__name__,
        }
        exit_code = 3
    temporary = result_path.with_suffix(result_path.suffix + ".tmp")
    temporary.write_text(canonical_json(result), encoding="utf-8")
    temporary.replace(result_path)
    print(json.dumps(result, ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
