"""Durable, request-scoped Frontend Connector workflow admission.

One logical workflow step owns one durable admission claim.  Once that claim
exists, recovery may only observe the canonical Session API; it may never send
a second business POST.
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
import threading
import uuid
from typing import Any, Mapping, Protocol
from urllib.parse import quote, urlencode

from nagare.engine.state import TaskState


TERMINAL = frozenset(
    {"completed", "failed", "stopped", "interrupted", "superseded", "timed_out"}
)
RUN_STATES = TERMINAL | {"queued", "running", "awaiting_approval"}
CONFIRMATION_WAITING = frozenset({"awaiting_confirmation", "confirming"})
CONFIRMATION_TERMINAL = frozenset({"confirmed", "discarded", "expired", "superseded"})
CONFIRMATION_STATES = CONFIRMATION_WAITING | CONFIRMATION_TERMINAL


class ProtocolViolation(RuntimeError):
    pass


class ScopeChanged(ProtocolViolation):
    pass


class ReadUnavailable(RuntimeError):
    pass


def _stable_json(value: Any) -> str:
    return json.dumps(
        value,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    )


def _digest(value: Any) -> str:
    return hashlib.sha256(_stable_json(value).encode("utf-8")).hexdigest()


def _identifier(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 512:
        raise ProtocolViolation(f"{label} must be a non-empty bounded string")
    return value


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True)
class Target:
    connection_id: str
    remote_url: str
    authorization_namespace: str
    authenticated_instance_id: str

    def __post_init__(self) -> None:
        for name, value in asdict(self).items():
            _identifier(value, name)


@dataclass(frozen=True)
class JsonReply:
    status: int
    body: Mapping[str, Any]


class Gateway(Protocol):
    def request(
        self,
        target: Target,
        method: str,
        api_path: str,
        payload: Mapping[str, Any] | None = None,
    ) -> JsonReply: ...


class WorkflowPipeGateway:
    """Request/response JSON-line client over the host-owned private child pipe."""

    # F116: the transport must carry any result the existing business contract
    # allows. A workflow package may carry artifacts up to 64 MiB in total
    # (server/workflow_package.js), so the control line is bounded by that same
    # budget plus a 1 MiB JSON envelope allowance. The Node gateway uses the
    # same value.
    MAX_CONTROL_MESSAGE_BYTES = 64 * 1024 * 1024 + 1024 * 1024

    def __init__(self, request_fd: int, response_fd: int) -> None:
        if min(request_fd, response_fd) < 3 or request_fd == response_fd:
            raise ValueError("workflow gateway descriptors are invalid")
        # A blocking Windows pipe read can hold up a write on the same handle.
        self._requests = os.fdopen(request_fd, "wb")
        self._responses = os.fdopen(response_fd, "rb")
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._pending: dict[str, tuple[threading.Event, list[dict[str, Any]]]] = {}
        self._read_failure: Exception | None = None
        self._reader = threading.Thread(
            target=self._read_loop, name="workflow-pipe-reader", daemon=True
        )
        self._reader.start()

    # F122: a dedicated reader demultiplexes responses by request id, so an
    # in-flight request no longer blocks every other caller.
    def _fail_all(self, error: Exception) -> None:
        with self._pending_lock:
            if self._read_failure is None:
                self._read_failure = error
            pending = list(self._pending.values())
        for event, _box in pending:
            event.set()

    def _read_loop(self) -> None:
        while True:
            try:
                line = self._responses.readline(self.MAX_CONTROL_MESSAGE_BYTES + 1)
            except OSError:
                self._fail_all(ReadUnavailable("workflow gateway is unavailable"))
                return
            if not line:
                self._fail_all(ReadUnavailable("workflow gateway is unavailable"))
                return
            if len(line) > self.MAX_CONTROL_MESSAGE_BYTES:
                self._fail_all(ProtocolViolation("workflow gateway response is too large"))
                return
            try:
                payload = json.loads(line.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._fail_all(ProtocolViolation("workflow gateway response is invalid"))
                return
            request_id = payload.get("id") if isinstance(payload, dict) else None
            with self._pending_lock:
                slot = self._pending.get(request_id)
            if slot is not None:
                slot[1].append(payload)
                slot[0].set()

    def request(
        self,
        _target: Target,
        method: str,
        api_path: str,
        payload: Mapping[str, Any] | None = None,
    ) -> JsonReply:
        request_id = uuid.uuid4().hex
        envelope = {
            "id": request_id,
            "method": str(method).upper(),
            "api_path": str(api_path),
            **({"payload": dict(payload)} if payload is not None else {}),
        }
        encoded = (_stable_json(envelope) + "\n").encode("utf-8")
        if len(encoded) > self.MAX_CONTROL_MESSAGE_BYTES:
            raise ProtocolViolation("workflow gateway request is too large")
        event = threading.Event()
        box: list[dict[str, Any]] = []
        with self._pending_lock:
            # F122: the reader may already have terminated; registering now would
            # park this caller forever because nothing will resolve the id.
            if self._read_failure is not None:
                raise self._read_failure
            self._pending[request_id] = (event, box)
        try:
            with self._write_lock:
                try:
                    self._requests.write(encoded)
                    self._requests.flush()
                except OSError as error:
                    raise ReadUnavailable("workflow gateway is unavailable") from error
            event.wait()
            if self._read_failure is not None:
                raise self._read_failure
            if not box:
                raise ReadUnavailable("workflow gateway response is unavailable")
            response = box[0]
        finally:
            with self._pending_lock:
                self._pending.pop(request_id, None)
        if not isinstance(response, dict) or response.get("id") != request_id:
            raise ProtocolViolation("workflow gateway response identity changed")
        if response.get("error") is not None:
            detail = response.get("error")
            code = detail.get("code") if isinstance(detail, dict) else "gateway_error"
            raise ReadUnavailable(f"workflow gateway failed: {code}")
        status = response.get("status")
        body = response.get("body")
        if type(status) is not int or not isinstance(body, dict):
            raise ProtocolViolation("workflow gateway response shape is invalid")
        return JsonReply(status=status, body=body)


class SessionAPI:
    def __init__(self, gateway: Gateway) -> None:
        self.gateway = gateway

    @staticmethod
    def base(session_id: str) -> str:
        return "/api/v1/sessions/" + quote(
            _identifier(session_id, "session_id"), safe=""
        )

    def get(self, target: Target, path: str) -> dict[str, Any]:
        response = self.gateway.request(target, "GET", path)
        if not 200 <= response.status < 300 or response.body.get("ok") is not True:
            raise ReadUnavailable(f"Read not confirmed: HTTP {response.status}")
        return dict(response.body)

    def session(self, target: Target, session_id: str) -> dict[str, Any]:
        value = self.get(target, self.base(session_id)).get("session")
        if not isinstance(value, dict):
            raise ProtocolViolation("Session response shape is invalid")
        return value

    def events(
        self, target: Target, session_id: str, after: int, limit: int = 200
    ) -> dict[str, Any]:
        return self.get(
            target,
            self.base(session_id)
            + "/events?"
            + urlencode({"after_sequence": after, "limit": limit}),
        )

    def run(
        self, target: Target, session_id: str, run_id: str
    ) -> dict[str, Any]:
        return self.get(
            target,
            self.base(session_id)
            + "/runs/"
            + quote(_identifier(run_id, "run_id"), safe=""),
        )

    def confirmation(
        self, target: Target, session_id: str, confirmation_id: str
    ) -> dict[str, Any]:
        return self.get(
            target,
            self.base(session_id)
            + "/ingress-confirmations/"
            + quote(
                _identifier(confirmation_id, "confirmation_id"),
                safe="",
            ),
        )

    def admit(
        self, target: Target, session_id: str, body: dict[str, Any]
    ) -> JsonReply:
        return self.gateway.request(
            target, "POST", self.base(session_id) + "/runs", body
        )

    def cancel(
        self,
        target: Target,
        agent_id: str,
        receipt: Mapping[str, Any],
        reason: str,
    ) -> JsonReply:
        path = (
            "/api/agents/"
            + quote(_identifier(agent_id, "agent_id"), safe="")
            + "/requests/"
            + quote(_identifier(receipt["request_id"], "request_id"), safe="")
            + "/cancel"
        )
        return self.gateway.request(
            target,
            "POST",
            path,
            {
                "session_id": receipt["session_id"],
                "run_id": receipt["run_id"],
                "reason": str(reason)[:160],
            },
        )


class WorkflowInvocation:
    """At most one admission POST per logical workflow step."""

    def __init__(
        self,
        state: TaskState,
        api: SessionAPI,
        *,
        binding_if_new: Mapping[str, Any] | None = None,
    ) -> None:
        self.state = state
        self.api = api

        def bind(document: dict[str, Any]) -> dict[str, Any]:
            _identifier(document.get("run_id"), "workflow run_id")
            meta = document.setdefault("meta", {})
            existing = meta.get("fc_invocation")
            supplied = None
            if isinstance(binding_if_new, Mapping):
                supplied = {
                    "target": deepcopy(binding_if_new.get("target")),
                    "sessions": deepcopy(binding_if_new.get("sessions")),
                }
            if existing is None:
                if supplied is None:
                    raise ScopeChanged(
                        "A new invocation needs a verified captured target and Sessions"
                    )
                existing = {
                    "schema_version": 1,
                    **supplied,
                }
                meta["fc_invocation"] = existing
            if existing.get("schema_version") != 1:
                raise ProtocolViolation("Unknown FC invocation state version")
            if not isinstance(existing.get("sessions"), dict):
                raise ProtocolViolation("FC invocation Sessions are invalid")
            Target(**existing["target"])
            if supplied is not None and (
                existing.get("target") != supplied["target"]
                or existing.get("sessions") != supplied["sessions"]
            ):
                raise ScopeChanged(
                    "Host and runner workflow target/Session bindings differ"
                )
            return existing

        invocation = state.transaction(bind)
        self.target = Target(**invocation["target"])
        self.run_id = state.read_transaction()["run_id"]

    def bound_session(self, agent_id: str) -> dict[str, Any]:
        value = (
            self.state.read_transaction()
            .get("meta", {})
            .get("fc_invocation", {})
            .get("sessions", {})
            .get(agent_id)
        )
        if not isinstance(value, dict):
            raise ScopeChanged("Agent has no Session bound to this workflow run")
        return value

    def bind_session(self, agent_id: str, session_id: str) -> dict[str, Any]:
        _identifier(agent_id, "agent_id")
        remote = self.api.session(self.target, session_id)
        if remote.get("session_id") != session_id or remote.get("agent_id") != agent_id:
            raise ScopeChanged("Session does not belong to the declared Agent")
        generation = remote.get("context_generation")
        if type(generation) is not int or generation < 1:
            raise ProtocolViolation("Session generation is invalid")
        value = {
            "agent_id": agent_id,
            "session_id": session_id,
            "context_generation": generation,
            "owner_id": _identifier(remote.get("owner_id"), "owner_id"),
        }

        def bind(document: dict[str, Any]) -> dict[str, Any]:
            sessions = document["meta"]["fc_invocation"]["sessions"]
            old = sessions.get(agent_id)
            if old is not None and old != value:
                raise ScopeChanged("This invocation's Session/generation is immutable")
            sessions[agent_id] = value
            return value

        return self.state.transaction(bind)

    def _step(self, step_id: str) -> dict[str, Any] | None:
        return (
            self.state.read_transaction()
            .get("steps", {})
            .get(step_id, {})
            .get("fc_admission")
        )

    def _patch(self, step_id: str, **changes: Any) -> dict[str, Any]:
        proposed = dict(changes)

        def mutate(document: dict[str, Any]) -> dict[str, Any]:
            record = document["steps"][step_id]["fc_admission"]
            update = dict(proposed)
            if record.get("receipt") and update.get("phase") in {
                "admitting",
                "outcome_unknown",
            }:
                update.pop("phase", None)
            record.update(update)
            return record

        return self.state.transaction(mutate)

    def advance(self, step_id: str, agent_id: str, text: str) -> dict[str, Any]:
        _identifier(step_id, "step_id")
        if not isinstance(text, str) or not text.strip():
            raise ProtocolViolation("Step text must be non-empty")
        scope = self.bound_session(agent_id)
        body_identity = _digest({"agent_id": agent_id, "scope": scope, "text": text})
        key = "workflow:" + _digest([self.run_id, step_id, scope])
        old = self._step(step_id)
        if old is not None:
            if (
                old["payload_digest"] != body_identity
                or old["idempotency_key"] != key
            ):
                raise ProtocolViolation(
                    "Logical step reused with different immutable input"
                )
            return self.reconcile(step_id)

        head = self.api.events(self.target, scope["session_id"], 0, limit=1)
        cursor = head.get("latest_sequence")
        if type(cursor) is not int or cursor < 0:
            raise ProtocolViolation("Event head is invalid")
        originated_at = _utc_now()

        def claim(document: dict[str, Any]) -> bool:
            slot = document.setdefault("steps", {}).setdefault(
                step_id, {"status": "pending"}
            )
            if "fc_admission" in slot:
                existing = slot["fc_admission"]
                if (
                    existing["payload_digest"] != body_identity
                    or existing["idempotency_key"] != key
                ):
                    raise ProtocolViolation(
                        "Concurrent step uses different immutable input"
                    )
                return False
            slot["fc_admission"] = {
                "schema_version": 1,
                "phase": "admitting",
                "scope": scope,
                "payload_digest": body_identity,
                "idempotency_key": key,
                "originated_at": originated_at,
                "event_cursor": cursor,
                "receipt": None,
                "cancel_claimed": False,
            }
            return True

        if not self.state.transaction(claim):
            return self.reconcile(step_id)
        body = {
            "idempotency_key": key,
            "originated_at": originated_at,
            "source_message_id": key,
            "client_id": "workbench-workflow",
            "surface": "workbench",
            "session_context_generation": scope["context_generation"],
            "delivery_policy": {
                "type": "hashi.frontend-delivery-policy",
                "version": 2,
                "scope": "run",
                "connector_id": "session_api",
                "client_id": "workbench-workflow",
                "targets": [
                    {
                        "connector_id": "telegram",
                        "role": "mirror",
                        "enabled": False,
                    }
                ],
            },
            "message": {"content": [{"type": "text", "text": text}]},
        }
        try:
            response = self.api.admit(self.target, scope["session_id"], body)
            if (
                response.body.get("accepted") is False
                and response.body.get("state") == "rejected"
            ):
                self._patch(
                    step_id, phase="rejected", rejection=dict(response.body)
                )
                return self._summary(step_id)
            if (
                response.body.get("accepted") is False
                and isinstance(response.body.get("confirmation"), Mapping)
            ):
                if (
                    not 200 <= response.status < 300
                    or response.body.get("ok") is not True
                    or response.body.get("session_id") != scope["session_id"]
                ):
                    raise ProtocolViolation(
                        "Confirmation response Session/status mismatch"
                    )
                record = self._step(step_id)
                if record is None:
                    raise ProtocolViolation("Admission claim disappeared")
                confirmation = self._validate_confirmation(
                    response.body["confirmation"], record
                )
                if response.body.get("state") != confirmation["state"]:
                    raise ProtocolViolation("Confirmation response state mismatch")
                waiting = confirmation["state"] in CONFIRMATION_WAITING
                if bool(response.body.get("confirmation_required")) != waiting:
                    raise ProtocolViolation(
                        "Confirmation response waiting status mismatch"
                    )
                self._patch(
                    step_id,
                    phase="waiting_confirmation" if waiting else "rejected",
                    confirmation=confirmation,
                    rejection=None if waiting else dict(response.body),
                    last_error=None,
                )
                return self._summary(step_id)
            if (
                not 200 <= response.status < 300
                or response.body.get("ok") is not True
            ):
                raise ReadUnavailable(
                    f"Admission not confirmed: HTTP {response.status}"
                )
            receipt = dict(response.body)
            self._validate_receipt(receipt, scope)
            self._patch(step_id, phase="accepted", receipt=receipt)
        except Exception as error:
            self._patch(
                step_id,
                phase="outcome_unknown",
                last_error=type(error).__name__,
            )
            return self._summary(step_id)
        return self.reconcile(step_id)

    @staticmethod
    def _validate_receipt(
        receipt: Mapping[str, Any], scope: Mapping[str, Any]
    ) -> None:
        if (
            receipt.get("session_id") != scope["session_id"]
            or receipt.get("state") not in RUN_STATES
        ):
            raise ProtocolViolation("Admission receipt Session/state mismatch")
        for field in ("request_id", "run_id", "message_id"):
            _identifier(receipt.get(field), field)

    @staticmethod
    def _validate_confirmation(
        value: Mapping[str, Any], record: Mapping[str, Any]
    ) -> dict[str, Any]:
        confirmation = dict(value)
        confirmation_id = confirmation.get("confirmation_id") or confirmation.get("id")
        confirmation_id = _identifier(confirmation_id, "confirmation_id")
        if confirmation.get("id") not in {None, confirmation_id}:
            raise ProtocolViolation("Confirmation aliases disagree")
        if confirmation.get("confirmation_id") not in {None, confirmation_id}:
            raise ProtocolViolation("Confirmation aliases disagree")
        scope = record["scope"]
        for field in ("agent_id", "session_id", "context_generation"):
            if confirmation.get(field) != scope[field]:
                raise ScopeChanged(f"Confirmation {field} mismatch")
        if (
            confirmation.get("connector_id") != "session_api"
            or confirmation.get("message_kind") != "frontend_message"
            or confirmation.get("originated_at") != record["originated_at"]
            or confirmation.get("state") not in CONFIRMATION_STATES
        ):
            raise ProtocolViolation("Confirmation authority binding mismatch")
        expected = record.get("confirmation")
        if isinstance(expected, Mapping):
            if expected.get("confirmation_id") != confirmation_id:
                raise ScopeChanged("Confirmation identity changed")
            for field in (
                "agent_id",
                "session_id",
                "context_generation",
                "connector_id",
                "message_kind",
                "originated_at",
            ):
                if expected.get(field) != confirmation.get(field):
                    raise ScopeChanged(f"Confirmation {field} changed")
        run_id = confirmation.get("run_id")
        if run_id is not None:
            _identifier(run_id, "confirmation run_id")
        confirmation["confirmation_id"] = confirmation_id
        confirmation.pop("id", None)
        return confirmation

    @staticmethod
    def _validate_run(
        run: Mapping[str, Any], record: Mapping[str, Any]
    ) -> None:
        scope = record["scope"]
        for field in ("agent_id", "session_id", "context_generation"):
            if run.get(field) != scope[field]:
                raise ScopeChanged(f"Canonical Run {field} mismatch")
        if (
            run.get("idempotency_key") != record["idempotency_key"]
            or run.get("state") not in RUN_STATES
        ):
            raise ProtocolViolation("Canonical Run identity/state mismatch")
        if record.get("receipt"):
            for field in ("run_id", "request_id"):
                if run.get(field) != record["receipt"][field]:
                    raise ScopeChanged(f"Canonical Run {field} changed")

    def _read_run(
        self, record: Mapping[str, Any], run_id: str
    ) -> dict[str, Any]:
        session = self.api.session(self.target, record["scope"]["session_id"])
        for field in ("agent_id", "session_id", "owner_id"):
            if session.get(field) != record["scope"][field]:
                raise ScopeChanged(f"Canonical Session {field} mismatch")
        payload = self.api.run(
            self.target, record["scope"]["session_id"], run_id
        )
        run = payload.get("run")
        if not isinstance(run, dict) or run.get("run_id") != run_id:
            raise ProtocolViolation("Run response shape is invalid")
        return payload

    def _discover(
        self, step_id: str, record: dict[str, Any]
    ) -> dict[str, Any] | None:
        for _page in range(4):
            cursor = record["event_cursor"]
            page = self.api.events(
                self.target, record["scope"]["session_id"], cursor
            )
            events = page.get("events")
            earliest = page.get("earliest_available_sequence")
            latest = page.get("latest_sequence")
            if (
                not isinstance(events, list)
                or type(earliest) is not int
                or type(latest) is not int
            ):
                raise ProtocolViolation("Events response shape is invalid")
            if cursor > 0 and earliest > cursor:
                raise ReadUnavailable(
                    "Accepted-event recovery cursor was pruned; inspect canonical state"
                )
            next_cursor = cursor
            for event in events:
                sequence = event.get("sequence")
                if (
                    type(sequence) is not int
                    or sequence <= next_cursor
                    or event.get("session_id") != record["scope"]["session_id"]
                ):
                    raise ProtocolViolation("Event sequence/Session mismatch")
                if event.get("kind") == "run.accepted" and event.get("run_id"):
                    candidate = self._read_run(record, event["run_id"])
                    run = candidate["run"]
                    if run.get("idempotency_key") == record["idempotency_key"]:
                        self._validate_run(run, record)
                        return candidate
                next_cursor = sequence
            if next_cursor > cursor:
                record = self._patch(step_id, event_cursor=next_cursor)
            if not events or next_cursor >= latest:
                return None
        return None

    def _reconcile_confirmation(
        self, step_id: str, record: Mapping[str, Any]
    ) -> dict[str, Any] | None:
        current = record.get("confirmation")
        if not isinstance(current, Mapping):
            raise ProtocolViolation("Waiting confirmation record is missing")
        confirmation_id = _identifier(
            current.get("confirmation_id"), "confirmation_id"
        )
        payload = self.api.confirmation(
            self.target,
            record["scope"]["session_id"],
            confirmation_id,
        )
        if payload.get("session_id") != record["scope"]["session_id"]:
            raise ScopeChanged("Confirmation response Session changed")
        remote = payload.get("confirmation")
        if not isinstance(remote, Mapping):
            raise ProtocolViolation("Confirmation response shape is invalid")
        confirmation = self._validate_confirmation(remote, record)
        state = confirmation["state"]
        if state in CONFIRMATION_WAITING:
            self._patch(
                step_id,
                phase="waiting_confirmation",
                confirmation=confirmation,
                last_error=None,
            )
            return None
        if state in {"discarded", "expired", "superseded"}:
            self._patch(
                step_id,
                phase="rejected",
                confirmation=confirmation,
                rejection={
                    "accepted": False,
                    "state": state,
                    "confirmation_required": False,
                },
                last_error=None,
            )
            return None
        if state != "confirmed" or not confirmation.get("run_id"):
            raise ProtocolViolation("Confirmed operation has no canonical Run")
        run_payload = self._read_run(record, confirmation["run_id"])
        self._patch(step_id, confirmation=confirmation)
        return run_payload

    def reconcile(self, step_id: str) -> dict[str, Any]:
        record = self._step(step_id)
        if record is None:
            raise ProtocolViolation("Unknown logical step")
        if record["phase"] == "rejected":
            return self._summary(step_id)
        try:
            if record["phase"] == "waiting_confirmation":
                payload = self._reconcile_confirmation(step_id, record)
                current = self._step(step_id)
                if current is None:
                    raise ProtocolViolation("Confirmation state disappeared")
                if payload is None:
                    return self._summary(step_id)
                record = current
            else:
                payload = (
                    self._read_run(record, record["receipt"]["run_id"])
                    if record.get("receipt")
                    else self._discover(step_id, record)
                )
            if payload is None:
                self._patch(step_id, phase="outcome_unknown")
                return self._summary(step_id)
            run = payload["run"]
            self._validate_run(run, record)
            receipt = {
                "ok": True,
                "session_id": run["session_id"],
                "run_id": run["run_id"],
                "request_id": run["request_id"],
                "message_id": run["user_message_id"],
                "state": run["state"],
            }
            self._validate_receipt(receipt, record["scope"])
            self._patch(
                step_id,
                phase="terminal" if run["state"] in TERMINAL else "accepted",
                receipt=receipt,
                remote_state=run["state"],
                final_message=payload.get("final_message"),
                last_error=None,
            )
        except Exception as error:
            self._patch(
                step_id,
                phase=(
                    "waiting_confirmation"
                    if record["phase"] == "waiting_confirmation"
                    else "outcome_unknown"
                ),
                last_error=type(error).__name__,
            )
        return self._summary(step_id)

    def cancel(
        self, step_id: str, *, reason: str = "workflow_operator_stop"
    ) -> dict[str, Any]:
        self.reconcile(step_id)
        record = self._step(step_id)
        if (
            record is None
            or record["phase"] in {"terminal", "rejected"}
            or not record.get("receipt")
            or record.get("last_error")
        ):
            return self._summary(step_id)

        def claim(document: dict[str, Any]) -> bool:
            current = document["steps"][step_id]["fc_admission"]
            if current["cancel_claimed"]:
                return False
            current["cancel_claimed"] = True
            return True

        if self.state.transaction(claim):
            try:
                response = self.api.cancel(
                    self.target,
                    record["scope"]["agent_id"],
                    record["receipt"],
                    reason,
                )
                if (
                    response.status not in {200, 202}
                    or response.body.get("ok") is not True
                ):
                    raise ReadUnavailable(
                        f"Cancel not confirmed: HTTP {response.status}"
                    )
            except Exception as error:
                self._patch(step_id, cancel_error=type(error).__name__)
        return self.reconcile(step_id)

    def _summary(self, step_id: str) -> dict[str, Any]:
        record = self._step(step_id)
        if record is None:
            raise ProtocolViolation("Unknown logical step")
        return {
            "phase": record["phase"],
            "remote_state": record.get("remote_state"),
            "receipt": deepcopy(record.get("receipt")),
            "idempotency_key": record["idempotency_key"],
            "retry_safe": False,
            "last_error": record.get("last_error"),
            "cancel_claimed": record["cancel_claimed"],
            "final_message": deepcopy(record.get("final_message")),
            "confirmation": deepcopy(record.get("confirmation")),
        }
