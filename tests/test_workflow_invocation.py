from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from nagare.engine.state import TaskState
from nagare.handlers.workflow_invocation import (
    JsonReply,
    ProtocolViolation,
    ScopeChanged,
    SessionAPI,
    WorkflowInvocation,
)


TARGET = {
    "connection_id": "hashi-a",
    "remote_url": "https://hashi-a.example",
    "authorization_namespace": "auth-a",
    "authenticated_instance_id": "hashi-a",
}
SCOPE = {
    "agent_id": "writer",
    "session_id": "session-a",
    "owner_id": "owner-a",
    "context_generation": 3,
}


class FakeGateway:
    def __init__(self) -> None:
        self.session = dict(SCOPE)
        self.runs: dict[str, dict] = {}
        self.events: list[dict] = []
        self.posts = 0
        self.cancels = 0
        self.fail_run_reads = 0
        self.lose_accept_reply = False
        self.omit_accept_event = False
        self.require_confirmation = False
        self.confirmations: dict[str, dict] = {}
        self.confirmation_reads = 0
        self.fail_confirmation_reads = 0
        self.admission_payloads: list[dict] = []
        self.targets = []
        self.lock = threading.Lock()

    def request(self, target, method, api_path, payload=None):
        with self.lock:
            self.targets.append(target)
            parsed = urlsplit(api_path)
            if method == "GET" and parsed.path == "/api/v1/sessions/session-a":
                return JsonReply(200, {"ok": True, "session": dict(self.session)})
            if method == "GET" and parsed.path == "/api/v1/sessions/session-a/events":
                cursor = int(parse_qs(parsed.query).get("after_sequence", ["0"])[0])
                selected = [dict(row) for row in self.events if row["sequence"] > cursor]
                return JsonReply(
                    200,
                    {
                        "ok": True,
                        "events": selected,
                        "earliest_available_sequence": self.events[0]["sequence"]
                        if self.events
                        else 0,
                        "latest_sequence": self.events[-1]["sequence"]
                        if self.events
                        else 0,
                    },
                )
            if method == "POST" and parsed.path == "/api/v1/sessions/session-a/runs":
                self.posts += 1
                self.admission_payloads.append(dict(payload))
                if self.require_confirmation:
                    confirmation_id = "conf-1"
                    confirmation = {
                        "confirmation_id": confirmation_id,
                        "session_id": "session-a",
                        "agent_id": "writer",
                        "connector_id": "session_api",
                        "transport": "workbench_remote",
                        "message_kind": "frontend_message",
                        "context_generation": payload["session_context_generation"],
                        "originated_at": payload["originated_at"],
                        "state": "awaiting_confirmation",
                        "decision": None,
                        "run_id": None,
                    }
                    self.confirmations[confirmation_id] = confirmation
                    return JsonReply(
                        202,
                        {
                            "ok": True,
                            "accepted": False,
                            "session_id": "session-a",
                            "state": "awaiting_confirmation",
                            "confirmation_required": True,
                            "confirmation": {**confirmation, "id": confirmation_id},
                        },
                    )
                number = len(self.runs) + 1
                run = {
                    "agent_id": "writer",
                    "session_id": "session-a",
                    "context_generation": payload["session_context_generation"],
                    "run_id": f"run-{number}",
                    "request_id": f"request-{number}",
                    "user_message_id": f"message-{number}",
                    "idempotency_key": payload["idempotency_key"],
                    "state": "running",
                }
                self.runs[run["run_id"]] = run
                if not self.omit_accept_event:
                    self.events.append(
                        {
                            "sequence": (self.events[-1]["sequence"] if self.events else 0)
                            + 10,
                            "kind": "run.accepted",
                            "session_id": "session-a",
                            "run_id": run["run_id"],
                        }
                    )
                if self.lose_accept_reply:
                    return JsonReply(503, {"ok": False, "error": "reply lost"})
                return JsonReply(
                    202,
                    {
                        "ok": True,
                        "session_id": "session-a",
                        "run_id": run["run_id"],
                        "request_id": run["request_id"],
                        "message_id": run["user_message_id"],
                        "state": run["state"],
                    },
                )
            if method == "GET" and parsed.path.startswith(
                "/api/v1/sessions/session-a/ingress-confirmations/"
            ):
                self.confirmation_reads += 1
                if self.fail_confirmation_reads:
                    self.fail_confirmation_reads -= 1
                    return JsonReply(503, {"ok": False, "error": "read outage"})
                confirmation_id = parsed.path.rsplit("/", 1)[-1]
                confirmation = self.confirmations.get(confirmation_id)
                if not confirmation:
                    return JsonReply(404, {"ok": False, "error": "not found"})
                return JsonReply(
                    200,
                    {
                        "ok": True,
                        "session_id": "session-a",
                        "confirmation": dict(confirmation),
                    },
                )
            if method == "GET" and parsed.path.startswith(
                "/api/v1/sessions/session-a/runs/"
            ):
                if self.fail_run_reads:
                    self.fail_run_reads -= 1
                    return JsonReply(503, {"ok": False, "error": "read outage"})
                run = self.runs.get(parsed.path.rsplit("/", 1)[-1])
                if not run:
                    return JsonReply(404, {"ok": False, "error": "not found"})
                return JsonReply(
                    200,
                    {
                        "ok": True,
                        "run": dict(run),
                        "final_message": {
                            "message_id": "assistant-final",
                            "text": "done",
                        }
                        if run["state"] == "completed"
                        else None,
                    },
                )
            if method == "POST" and parsed.path.endswith("/cancel"):
                self.cancels += 1
                run = self.runs.get(payload.get("run_id"))
                if (
                    not run
                    or payload.get("session_id") != run["session_id"]
                    or parsed.path.split("/")[-2] != run["request_id"]
                ):
                    return JsonReply(400, {"ok": False})
                run["state"] = "stopped"
                return JsonReply(202, {"ok": True, "accepted": True})
        return JsonReply(404, {"ok": False, "error": "unsupported"})

    def confirm(self, confirmation_id="conf-1"):
        confirmation = self.confirmations[confirmation_id]
        number = len(self.runs) + 1
        run = {
            "agent_id": confirmation["agent_id"],
            "session_id": confirmation["session_id"],
            "context_generation": confirmation["context_generation"],
            "run_id": f"run-{number}",
            "request_id": f"request-{number}",
            "user_message_id": f"message-{number}",
            "idempotency_key": self.admission_payloads[0]["idempotency_key"],
            "state": "running",
        }
        self.runs[run["run_id"]] = run
        confirmation.update(state="confirmed", decision="confirm", run_id=run["run_id"])
        return run


class WorkflowInvocationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.state = TaskState("workflow-run", runs_root=self.temporary.name)
        self.gateway = FakeGateway()
        self.binding = {
            "target": dict(TARGET),
            "sessions": {"writer": dict(SCOPE)},
        }
        self.invocation = WorkflowInvocation(
            self.state,
            SessionAPI(self.gateway),
            binding_if_new=self.binding,
        )

    def tearDown(self) -> None:
        self.temporary.cleanup()

    def advance(self, text="完整中文任务"):
        return self.invocation.advance("draft", "writer", text)

    def test_read_failure_after_acceptance_never_reposts(self):
        self.gateway.fail_run_reads = 1
        first = self.advance()
        self.assertEqual(first["receipt"]["run_id"], "run-1")
        self.assertEqual(first["last_error"], "ReadUnavailable")
        self.gateway.runs["run-1"]["state"] = "completed"
        second = self.advance()
        self.assertEqual((second["phase"], second["remote_state"]), ("terminal", "completed"))
        self.assertEqual(self.gateway.posts, 1)

    def test_lost_receipt_is_discovered_without_second_post(self):
        self.gateway.lose_accept_reply = True
        self.assertEqual(self.advance()["phase"], "outcome_unknown")
        resumed = WorkflowInvocation(self.state, SessionAPI(self.gateway))
        result = resumed.advance("draft", "writer", "完整中文任务")
        self.assertEqual(result["receipt"]["run_id"], "run-1")
        self.assertEqual(self.gateway.posts, 1)

    def test_no_event_match_remains_unknown_without_second_post(self):
        self.gateway.lose_accept_reply = True
        self.gateway.omit_accept_event = True
        self.advance()
        for _ in range(3):
            self.assertEqual(self.advance()["phase"], "outcome_unknown")
        self.assertEqual(self.gateway.posts, 1)

    def test_changed_input_is_rejected_before_post(self):
        self.advance()
        with self.assertRaises(ProtocolViolation):
            self.advance("different")
        self.assertEqual(self.gateway.posts, 1)

    def test_resume_rejects_a_host_binding_that_differs_from_persisted_state(self):
        self.advance()
        wrong = {
            "target": {**TARGET, "connection_id": "hashi-b"},
            "sessions": {"writer": dict(SCOPE)},
        }
        with self.assertRaises(ScopeChanged):
            WorkflowInvocation(
                self.state, SessionAPI(self.gateway), binding_if_new=wrong
            )
        self.assertTrue(all(item.connection_id == "hashi-a" for item in self.gateway.targets))

    def test_full_scope_cancel_is_claimed_once(self):
        self.advance()
        first = self.invocation.cancel("draft")
        second = self.invocation.cancel("draft")
        self.assertEqual(first["remote_state"], "stopped")
        self.assertEqual(second["remote_state"], "stopped")
        self.assertEqual(self.gateway.cancels, 1)

    def test_concurrent_callers_share_one_admission(self):
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda _: self.advance(), range(2)))
        self.assertEqual(self.gateway.posts, 1)
        self.assertEqual(
            {result["receipt"]["run_id"] for result in results}, {"run-1"}
        )

    def test_durable_claim_failure_means_zero_remote_posts(self):
        state = TaskState("claim-failure", runs_root=self.temporary.name)
        invocation = WorkflowInvocation(
            state, SessionAPI(self.gateway), binding_if_new=self.binding
        )
        original_write = state._write

        def fail_write(_document):
            raise OSError("injected write failure")

        state._write = fail_write
        with self.assertRaises(OSError):
            invocation.advance("write", "writer", "task")
        state._write = original_write
        self.assertEqual(self.gateway.posts, 0)

    def test_confirmation_wait_is_durable_and_never_reposts(self):
        self.gateway.require_confirmation = True
        first = self.advance()
        self.assertEqual(first["phase"], "waiting_confirmation")
        self.assertEqual(first["confirmation"]["confirmation_id"], "conf-1")
        record = self.state.read_transaction()["steps"]["draft"]["fc_admission"]
        self.assertEqual(
            self.gateway.admission_payloads[0]["originated_at"],
            record["originated_at"],
        )

        resumed = WorkflowInvocation(self.state, SessionAPI(self.gateway))
        second = resumed.advance("draft", "writer", "完整中文任务")
        self.assertEqual(second["phase"], "waiting_confirmation")
        self.assertEqual(self.gateway.posts, 1)
        self.assertGreaterEqual(self.gateway.confirmation_reads, 1)

    def test_external_confirmation_adopts_same_operation_without_repost(self):
        self.gateway.require_confirmation = True
        self.assertEqual(self.advance()["phase"], "waiting_confirmation")
        canonical = self.gateway.confirm()

        resumed = WorkflowInvocation(self.state, SessionAPI(self.gateway))
        result = resumed.advance("draft", "writer", "完整中文任务")
        self.assertEqual((result["phase"], result["remote_state"]), ("accepted", "running"))
        self.assertEqual(result["receipt"]["run_id"], canonical["run_id"])
        self.assertEqual(self.gateway.posts, 1)

    def test_confirmation_read_outage_survives_restart_without_repost(self):
        self.gateway.require_confirmation = True
        self.assertEqual(self.advance()["phase"], "waiting_confirmation")
        self.gateway.fail_confirmation_reads = 1

        resumed = WorkflowInvocation(self.state, SessionAPI(self.gateway))
        unavailable = resumed.advance("draft", "writer", "完整中文任务")
        self.assertEqual(unavailable["phase"], "waiting_confirmation")
        self.assertEqual(unavailable["last_error"], "ReadUnavailable")
        self.assertEqual(self.gateway.posts, 1)

        canonical = self.gateway.confirm()
        recovered = WorkflowInvocation(self.state, SessionAPI(self.gateway)).advance(
            "draft", "writer", "完整中文任务"
        )
        self.assertEqual((recovered["phase"], recovered["remote_state"]), ("accepted", "running"))
        self.assertEqual(recovered["receipt"]["run_id"], canonical["run_id"])
        self.assertEqual(self.gateway.posts, 1)

    def test_discarded_or_expired_confirmation_finishes_without_repost(self):
        for terminal_state in ("discarded", "expired"):
            with self.subTest(terminal_state=terminal_state):
                temporary = tempfile.TemporaryDirectory()
                try:
                    state = TaskState(f"workflow-{terminal_state}", runs_root=temporary.name)
                    gateway = FakeGateway()
                    gateway.require_confirmation = True
                    invocation = WorkflowInvocation(
                        state,
                        SessionAPI(gateway),
                        binding_if_new=self.binding,
                    )
                    invocation.advance("draft", "writer", "task")
                    gateway.confirmations["conf-1"].update(
                        state=terminal_state,
                        decision="discard" if terminal_state == "discarded" else None,
                    )
                    result = invocation.advance("draft", "writer", "task")
                    self.assertEqual(result["phase"], "rejected")
                    self.assertEqual(result["confirmation"]["state"], terminal_state)
                    self.assertEqual(gateway.posts, 1)
                finally:
                    temporary.cleanup()


if __name__ == "__main__":
    unittest.main()
