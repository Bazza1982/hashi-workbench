"""Request-scoped Nagare execution through canonical HASHI Session Runs."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

from nagare.handlers.subprocess_handler import SubprocessStepHandler, utc_now
from nagare.handlers.workflow_invocation import (
    SessionAPI,
    WorkflowInvocation,
    WorkflowPipeGateway,
)


class WorkbenchBridgeStepHandler(SubprocessStepHandler):
    """Execute immutable steps through one host-bound HASHI target."""

    def __init__(
        self,
        *args,
        task_state,
        invocation_binding: dict[str, Any] | None,
        gateway_fd: int,
        gateway_response_fd: int,
        poll_interval_seconds: float = 0.25,
        cancel_confirmation_seconds: float = 30.0,
        **kwargs,
    ) -> None:
        super().__init__(*args, **kwargs)
        self.invocation = WorkflowInvocation(
            task_state,
            SessionAPI(WorkflowPipeGateway(gateway_fd, gateway_response_fd)),
            binding_if_new=invocation_binding,
        )
        self.poll_interval_seconds = max(0.02, float(poll_interval_seconds))
        self.cancel_confirmation_seconds = max(0.1, float(cancel_confirmation_seconds))
        self.stop_signal = self.runs_root / self.run_id / "_stop"

    def _failure(
        self,
        error_type: str,
        error_message: str,
        suggested_fix: str,
        *,
        retry_safe: bool = True,
    ) -> dict[str, Any]:
        return {
            "status": "failed",
            "error_type": error_type,
            "error_message": error_message[:2_000],
            "suggested_fix": suggested_fix[:1_000],
            "retry_safe": bool(retry_safe),
            "ts": utc_now(),
        }

    @staticmethod
    def _write_attempt_aware_result(path: Path, result: dict[str, Any]) -> None:
        """Keep every result while retaining the legacy latest-result path."""

        encoded = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
        if path.exists():
            for attempt in range(1, 1_001):
                archive = path.with_name(
                    f"{path.stem}.attempt-{attempt:03d}{path.suffix}"
                )
                try:
                    with archive.open("xb") as handle:
                        handle.write(path.read_bytes())
                    break
                except FileExistsError:
                    continue
            else:
                raise RuntimeError(f"Workflow attempt archive limit exceeded: {path}")
        path.write_text(encoded, encoding="utf-8")

    def _build_bridge_prompt(self, task_message: dict[str, Any]) -> str:
        payload = (
            task_message.get("payload")
            if isinstance(task_message.get("payload"), dict)
            else {}
        )
        output_spec = [
            item
            for item in payload.get("output_spec", [])
            if isinstance(item, dict) and item.get("key")
        ]
        lines = [
            "# Immutable Workflow Task",
            "",
            f"Task ID: {task_message.get('task_id', 'unknown')}",
            f"Workflow: {task_message.get('workflow_id', 'unknown')}",
            f"Run: {task_message.get('run_id', 'unknown')}",
            "",
            "## Task",
            "",
            str(payload.get("prompt") or ""),
        ]
        input_artifacts = payload.get("input_artifacts")
        if isinstance(input_artifacts, dict) and input_artifacts:
            lines += ["", "## Input Artifacts", ""]
            lines.extend(
                f"- {key}: {value}"
                for key, value in sorted(input_artifacts.items())
            )
        context = payload.get("context")
        if context:
            lines += [
                "",
                "## Bounded Canvas Context",
                "",
                json.dumps(context, ensure_ascii=False),
            ]
        lines += [
            "",
            "## Result Contract",
            "",
            "Do not attempt to access the Nagare run directory or create files outside your HASHI workspace.",
        ]
        if output_spec:
            inline = {
                str(item["key"]): "<complete text or JSON-compatible value>"
                for item in output_spec
            }
            lines += [
                "Return exactly the declared artifact keys as inline content; the trusted runner will write them safely:",
                *[
                    f"- {item['key']} ({item.get('type') or 'file'})"
                    for item in output_spec
                ],
                "```json",
                json.dumps(
                    {
                        "status": "completed",
                        "artifact_contents": inline,
                        "summary": "<brief summary>",
                        "quality_notes": "",
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                "```",
            ]
        else:
            lines += [
                "This step declares no output artifacts. Do not create or report any files.",
                "Complete the task itself, then put the task's actual output verbatim in summary.",
                "Do not replace the requested output with progress, status, or meta-commentary.",
                "If the task requests an exact response, summary must contain that exact response.",
                "```json",
                json.dumps(
                    {
                        "status": "completed",
                        "artifacts_produced": {},
                        "summary": "<actual task output>",
                        "quality_notes": "",
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
                "```",
            ]
        lines.append("Return the JSON result block as the last thing in your response.")
        return "\n".join(lines)

    def execute(
        self,
        agent_id: str,
        task_message: dict,
        agent_md_path: str,
        timeout_seconds: int = 600,
        backend: str = "configured",
        model: str = "",
    ) -> dict[str, Any]:
        task_id = task_message.get(
            "task_id", f"task-{agent_id}-{int(time.time())}"
        )
        worker_dir = self.workers_base / agent_id
        inbox_dir = worker_dir / "inbox"
        outbox_dir = worker_dir / "outbox"
        inbox_dir.mkdir(parents=True, exist_ok=True)
        outbox_dir.mkdir(parents=True, exist_ok=True)
        (inbox_dir / f"{task_id}.json").write_text(
            json.dumps(task_message, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        agent_md_full = Path(agent_md_path)
        if not agent_md_full.is_absolute():
            agent_md_full = self.repo_root / agent_md_full
        result = self._run_bridge(
            agent_id=agent_id,
            task_id=task_id,
            system_prompt=self._load_agent_md(agent_md_full),
            user_prompt=self._build_bridge_prompt(task_message),
            output_spec=(task_message.get("payload") or {}).get("output_spec") or [],
            worker_dir=worker_dir,
            timeout_seconds=timeout_seconds,
            backend=backend,
            model=model,
        )
        self._write_attempt_aware_result(
            outbox_dir / f"{task_id}_result.json", result
        )
        return result

    dispatch = execute

    @staticmethod
    def _message_text(message: Any) -> str:
        if not isinstance(message, dict):
            return ""
        if isinstance(message.get("text"), str):
            return message["text"]
        content = message.get("content")
        if isinstance(content, list):
            return "\n".join(
                str(item.get("text") or "")
                for item in content
                if isinstance(item, dict) and item.get("type") == "text"
            )
        return ""

    def _materialize_completed_result(
        self,
        *,
        output: str,
        output_spec: list[dict[str, Any]],
        worker_dir: Path,
        request_id: str,
    ) -> dict[str, Any]:
        parsed = self._extract_json_result(output)
        if parsed:
            if parsed.get("status") not in {"completed", "failed"}:
                return self._failure(
                    "agent_result_invalid",
                    "HASHI Agent result has an invalid status.",
                    "Return a completed or failed workflow result contract.",
                    retry_safe=False,
                )
            declared = {
                str(item.get("key")): item
                for item in output_spec
                if isinstance(item, dict) and item.get("key")
            }
            if parsed.get("status") == "failed":
                parsed["ts"] = utc_now()
                parsed["request_id"] = request_id
                parsed["retry_safe"] = False
                return parsed
            inline = parsed.pop("artifact_contents", {})
            if declared:
                if not isinstance(inline, dict) or set(inline) != set(declared):
                    return self._failure(
                        "agent_artifact_contract_mismatch",
                        "HASHI Agent did not return the exact declared artifact keys.",
                        "Return every declared key once in artifact_contents.",
                        retry_safe=False,
                    )
                output_dir = worker_dir / "outputs"
                output_dir.mkdir(parents=True, exist_ok=True)
                resolved: dict[str, str] = {}
                for key, value in inline.items():
                    if isinstance(value, str):
                        content = value
                    elif (
                        isinstance(value, (dict, list, int, float, bool))
                        or value is None
                    ):
                        content = json.dumps(value, ensure_ascii=False, indent=2)
                    else:
                        return self._failure(
                            "agent_artifact_contract_mismatch",
                            f"HASHI Agent returned unsupported artifact content for {key}.",
                            "Return text or a JSON-compatible value.",
                            retry_safe=False,
                        )
                    encoded = content.encode("utf-8")
                    if len(encoded) > 8 * 1024 * 1024:
                        return self._failure(
                            "agent_artifact_too_large",
                            f"HASHI Agent artifact is too large: {key}",
                            "Return an artifact smaller than 8 MiB.",
                            retry_safe=False,
                        )
                    target = (output_dir / f"{key}.txt").resolve()
                    if target.parent != output_dir.resolve():
                        return self._failure(
                            "agent_artifact_contract_mismatch",
                            f"HASHI Agent artifact key is not path-safe: {key}",
                            "Use the exact portable artifact key declared by the workflow.",
                            retry_safe=False,
                        )
                    target.write_bytes(encoded)
                    resolved[key] = str(target)
                parsed["artifacts_produced"] = resolved
            elif inline or parsed.get("artifacts_produced"):
                return self._failure(
                    "agent_artifact_contract_mismatch",
                    "HASHI Agent returned artifacts for a step that declares none.",
                    "Return an empty artifacts_produced object.",
                    retry_safe=False,
                )
            else:
                parsed["artifacts_produced"] = {}
            parsed["ts"] = utc_now()
            parsed["request_id"] = request_id
            return parsed
        if output_spec:
            return self._failure(
                "agent_result_invalid",
                "HASHI Agent returned unstructured text for a step with declared artifacts.",
                "Return the declared artifact_contents JSON result contract.",
                retry_safe=False,
            )
        # F121: unstructured output was cut to its last 4,000 characters while
        # still reporting a plain completed result. Record the truncation so the
        # loss is visible to the caller.
        truncated = len(output) > 4_000
        result = {
            "status": "completed",
            "artifacts_produced": {},
            "summary": output[-4_000:],
            "quality_notes": (
                "HASHI Agent returned an unstructured result."
                + (f" Output truncated from {len(output)} characters." if truncated else "")
            ),
            "request_id": request_id,
            "ts": utc_now(),
        }
        if truncated:
            result["summary_truncated"] = True
            result["summary_full_length"] = len(output)
        return result

    def _run_bridge(
        self,
        agent_id: str,
        task_id: str,
        system_prompt: str,
        user_prompt: str,
        output_spec: list[dict[str, Any]],
        worker_dir: Path,
        timeout_seconds: int,
        backend: str = "configured",
        model: str = "",
    ) -> dict[str, Any]:
        """Admit once, then reconcile only the same canonical Session Run."""

        log_dir = worker_dir / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / f"{task_id}.log"
        started_at = time.time()

        def finish(result: dict[str, Any]) -> dict[str, Any]:
            self._write_attempt_aware_result(log_file, result)
            self._emit_handler_result(
                agent_id, task_id, backend, model, started_at, result
            )
            return result

        try:
            if self.stop_signal.exists():
                return finish(
                    self._failure(
                        "aborted",
                        "Workflow run was stopped before remote admission.",
                        "No HASHI Run was created for this step.",
                        retry_safe=False,
                    )
                )
            prompt = f"SYSTEM INSTRUCTIONS:\n{system_prompt}\n\nTASK:\n{user_prompt}"
            progress = self.invocation.advance(task_id, agent_id, prompt)
            deadline = time.monotonic() + max(1.0, float(timeout_seconds))
            cancellation_reason = ""
            pause_started = None

            while progress.get("phase") not in {"terminal", "rejected"}:
                if progress.get("phase") == "waiting_confirmation":
                    # F118: waiting for a human approval is not execution time;
                    # the deadline is not enforced (and is restored on resume)
                    # while the step sits in that phase. Operator Stop still
                    # applies via the signal check below.
                    if pause_started is None:
                        pause_started = time.monotonic()
                elif pause_started is not None:
                    deadline += time.monotonic() - pause_started
                    pause_started = None
                if self.stop_signal.exists():
                    cancellation_reason = "workflow_operator_stop"
                    progress = self.invocation.cancel(task_id, reason=cancellation_reason)
                    break
                if progress.get("phase") != "waiting_confirmation" and time.monotonic() >= deadline:
                    cancellation_reason = "workflow_step_timeout"
                    progress = self.invocation.cancel(task_id, reason=cancellation_reason)
                    break
                # F118: confirmation waits keep the normal polling cadence; the
                # (compensated) execution deadline must not shorten the sleep.
                if progress.get("phase") == "waiting_confirmation":
                    time.sleep(self.poll_interval_seconds)
                else:
                    time.sleep(
                        min(
                            self.poll_interval_seconds,
                            max(0.02, deadline - time.monotonic()),
                        )
                    )
                progress = self.invocation.reconcile(task_id)

            if cancellation_reason and progress.get("phase") != "terminal":
                confirm_deadline = time.monotonic() + self.cancel_confirmation_seconds
                while time.monotonic() < confirm_deadline:
                    time.sleep(
                        min(
                            self.poll_interval_seconds,
                            max(0.02, confirm_deadline - time.monotonic()),
                        )
                    )
                    progress = self.invocation.reconcile(task_id)
                    if progress.get("phase") == "terminal":
                        break

            receipt = progress.get("receipt") or {}
            request_id = str(receipt.get("request_id") or "")
            if progress.get("phase") == "rejected":
                return finish(
                    self._failure(
                        "agent_request_rejected",
                        "HASHI rejected the canonical workflow Run.",
                        "Inspect the bound Session and Agent admission policy.",
                        retry_safe=False,
                    )
                )
            if progress.get("phase") != "terminal":
                error_type = (
                    "stop_cancellation_unconfirmed"
                    if cancellation_reason == "workflow_operator_stop"
                    else "timeout_cancellation_unconfirmed"
                    if cancellation_reason
                    else "agent_run_outcome_unknown"
                )
                return finish(
                    self._failure(
                        error_type,
                        (
                            "The canonical HASHI Run outcome could not be confirmed; "
                            "the durable claim prevents a second admission."
                        ),
                        "Restore the captured HASHI target and resume reconciliation.",
                        retry_safe=False,
                    )
                )
            remote_state = progress.get("remote_state")
            if remote_state != "completed":
                error_type = (
                    "aborted"
                    if remote_state in {"stopped", "superseded"}
                    else "agent_request_failed"
                )
                return finish(
                    self._failure(
                        error_type,
                        f"Canonical HASHI Run ended in state {remote_state}.",
                        "Inspect the same request-scoped HASHI Run; do not submit it again.",
                        retry_safe=False,
                    )
                )
            output = self._message_text(progress.get("final_message"))
            if not output:
                return finish(
                    self._failure(
                        "agent_result_invalid",
                        "Completed HASHI Run has no canonical final message.",
                        "Inspect the request-scoped Run and its final Message.",
                        retry_safe=False,
                    )
                )
            return finish(
                self._materialize_completed_result(
                    output=output,
                    output_spec=output_spec,
                    worker_dir=worker_dir,
                    request_id=request_id,
                )
            )
        except Exception as error:
            return finish(
                self._failure(
                    "hashi_protocol_error",
                    f"HASHI workflow protocol failed: {type(error).__name__}: {error}",
                    "Inspect the captured target, Session binding, and durable admission state.",
                    retry_safe=False,
                )
            )
