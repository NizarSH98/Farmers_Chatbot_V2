"""Build the pseudonymous pilot interaction dataset (roadmap deliverable D3).

Rows are keyed by participant code, never by email, name, or identity-provider
subject. The field team holds the code-to-person mapping in the controlled
stakeholder tracker, outside this database and outside this repository.

Free text (questions, answers, feedback comments) is exported as written. A
participant may still have typed something identifying, so the free-text
columns must be reviewed before the dataset leaves the project team.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Any
from zipfile import ZIP_DEFLATED, ZipFile

from .pilot_store import PilotStore

SCHEMA_VERSION = "raise.research-dataset.v1"

ANALYSIS_FIELDS = ("intent", "decision", "domain", "risk", "currentness", "location")
ACTIVITY_PAGE_SIZE = 25


@dataclass(frozen=True)
class ResearchScope:
    start: datetime | None = None
    end: datetime | None = None
    include_staff: bool = True
    participant_code: str | None = None
    conversation_id: str | None = None


def _read(
    connection: Any,
    select: str,
    scope: ResearchScope,
    *,
    time_column: str | None = None,
    conversation_column: str | None = None,
    order_by: str,
    offset: int | None = None,
) -> list[dict[str, Any]]:
    conditions = []
    params: list[Any] = []
    if not scope.include_staff:
        conditions.append("u.role IS DISTINCT FROM 'admin'")
    if scope.participant_code:
        conditions.append("u.participant_code = %s")
        params.append(scope.participant_code)
    if scope.conversation_id and conversation_column:
        conditions.append(f"{conversation_column} = %s")
        params.append(scope.conversation_id)
    if time_column and scope.start is not None:
        conditions.append(f"{time_column}::timestamptz >= %s")
        params.append(scope.start)
    if time_column and scope.end is not None:
        conditions.append(f"{time_column}::timestamptz < %s")
        params.append(scope.end)
    where = " WHERE " + " AND ".join(conditions) if conditions else ""
    statement = f"{select}{where} ORDER BY {order_by}"
    if offset is not None:
        statement += " LIMIT %s OFFSET %s"
        params.extend((ACTIVITY_PAGE_SIZE + 1, offset))
    return [dict(row) for row in connection.execute(statement, params).fetchall()]


def _json(value: Any, default: Any) -> Any:
    if value in (None, ""):
        return default
    if isinstance(value, (dict, list)):
        return value
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return default


def _participants(connection: Any, scope: ResearchScope) -> list[dict[str, Any]]:
    rows = _read(
        connection,
        """
        SELECT participant_code, role, issuer, consent_version, consent_at,
               created_at, last_seen_at, email IS NOT NULL AS contact_on_file
        FROM users u
        """,
        scope,
        order_by="u.created_at, u.id",
    )
    return [
        {
            "participant_code": row["participant_code"],
            "role": row["role"],
            "channel": (
                "whatsapp" if row["issuer"] == "whatsapp-cloud-api" else "web"
            ),
            "consent_version": row["consent_version"],
            "consent_at": row["consent_at"],
            "created_at": row["created_at"],
            "last_seen_at": row["last_seen_at"],
            "contact_on_file": bool(row["contact_on_file"]),
        }
        for row in rows
    ]


def _interactions(
    connection: Any, scope: ResearchScope, offset: int | None = None
) -> list[dict[str, Any]]:
    order = "DESC" if offset is not None and not scope.conversation_id else "ASC"
    rows = _read(
        connection,
        """
        SELECT t.id AS turn_id, t.conversation_id, t.created_at, t.channel,
               t.status, t.clarification_count, t.analysis_json, t.error_type,
               u.participant_code,
               um.content AS question, um.language AS question_language,
               am.content AS answer, am.model, am.mode,
               am.citations_json, am.warning
        FROM assistant_turns t
        JOIN users u ON u.id = t.owner_user_id
        LEFT JOIN messages um ON um.id = t.user_message_id
        LEFT JOIN messages am ON am.id = t.assistant_message_id
        """,
        scope,
        time_column="t.created_at",
        conversation_column="t.conversation_id",
        order_by=f"t.created_at::timestamptz {order}, t.id {order}",
        offset=offset,
    )
    interactions: list[dict[str, Any]] = []
    for row in rows:
        analysis = _json(row["analysis_json"], {})
        if not isinstance(analysis, dict):
            analysis = {}
        citations = _json(row["citations_json"], [])
        record = {
            "turn_id": row["turn_id"],
            "participant_code": row["participant_code"],
            "conversation_id": row["conversation_id"],
            "created_at": row["created_at"],
            "channel": row["channel"],
            "status": row["status"],
            "language": row["question_language"],
            "mode": row["mode"],
            "model": row["model"],
            "question": row["question"],
            "answer": row["answer"],
            "citation_count": len(citations) if isinstance(citations, list) else 0,
            "clarification_count": row["clarification_count"],
            "warning": row["warning"],
            "error_type": row["error_type"],
        }
        for field in ANALYSIS_FIELDS:
            record[field] = analysis.get(field)
        interactions.append(record)
    return interactions


def _query_events(connection: Any, scope: ResearchScope) -> list[dict[str, Any]]:
    events = _read(
        connection,
        """
        SELECT u.participant_code, q.turn_id, q.occurred_at, q.day_utc, q.mode,
               q.language, q.query_status, q.success, q.error_type,
               q.duration_ms, q.ttft_ms, q.prompt_tokens, q.completion_tokens,
               q.estimated_cost_usd, q.trusted_searches
        FROM query_events q
        LEFT JOIN users u ON u.id = q.user_id
        LEFT JOIN assistant_turns t ON t.id = q.turn_id
        """,
        scope,
        time_column="q.occurred_at",
        conversation_column="t.conversation_id",
        order_by="q.occurred_at::timestamptz, q.id",
    )
    for event in events:
        if event["estimated_cost_usd"] is not None:
            event["estimated_cost_usd"] = float(event["estimated_cost_usd"])
    return events


def _feedback(
    connection: Any, scope: ResearchScope, offset: int | None = None
) -> list[dict[str, Any]]:
    order = "DESC" if offset is not None else "ASC"
    return _read(
        connection,
        """
        SELECT f.id AS feedback_id, u.participant_code, f.message_id,
               f.occurred_at, f.category, f.rating, f.comment, f.language,
               f.status, f.priority, f.release_version, f.verification_note,
               t.id AS turn_id, t.conversation_id
        FROM feedback f
        LEFT JOIN users u ON u.id = f.user_id
        LEFT JOIN assistant_turns t ON t.assistant_message_id = f.message_id
        """,
        scope,
        time_column="f.occurred_at",
        conversation_column="t.conversation_id",
        order_by=f"f.occurred_at::timestamptz {order}, f.id {order}",
        offset=offset,
    )


def build_research_dataset(
    store: PilotStore, scope: ResearchScope | None = None
) -> dict[str, list[dict[str, Any]]]:
    """Return the dataset as named tables of plain JSON-serialisable rows."""

    scope = scope or ResearchScope()
    with store._connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        participants = _participants(connection, scope)
        activity = {
            "interactions": _interactions(connection, scope),
            "query_events": _query_events(connection, scope),
            "feedback": _feedback(connection, scope),
        }
    if scope.conversation_id or scope.start is not None or scope.end is not None:
        active_codes = {row["participant_code"] for rows in activity.values() for row in rows}
        participants = [row for row in participants if row["participant_code"] in active_codes]
    return {"participants": participants, **activity}


def build_research_activity(
    store: PilotStore, scope: ResearchScope, interaction_offset: int, feedback_offset: int
) -> dict[str, Any]:
    with store._connect() as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        interactions = _interactions(connection, scope, interaction_offset)
        feedback = _feedback(connection, scope, feedback_offset)
    return {
        "interactions": interactions[:ACTIVITY_PAGE_SIZE],
        "feedback": feedback[:ACTIVITY_PAGE_SIZE],
        "next_interaction_offset": (
            interaction_offset + ACTIVITY_PAGE_SIZE if len(interactions) > ACTIVITY_PAGE_SIZE else None
        ),
        "next_feedback_offset": (
            feedback_offset + ACTIVITY_PAGE_SIZE if len(feedback) > ACTIVITY_PAGE_SIZE else None
        ),
    }


def _spreadsheet_value(value: Any) -> Any:
    if isinstance(value, str) and (
        value.startswith(("\t", "\r", "\n"))
        or value.lstrip().startswith(("=", "+", "-", "@"))
    ):
        # Treat participant-authored text as data when opened in a spreadsheet.
        return "'" + value
    return value


def research_download(store: PilotStore, scope: ResearchScope) -> bytes:
    tables = build_research_dataset(store, scope)
    files = []
    output = io.BytesIO()
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        for name, rows in tables.items():
            buffer = io.StringIO(newline="")
            if rows:
                writer = csv.DictWriter(buffer, fieldnames=list(rows[0]))
                writer.writeheader()
                writer.writerows(
                    {key: _spreadsheet_value(value) for key, value in row.items()}
                    for row in rows
                )
            content = buffer.getvalue().encode("utf-8-sig") if rows else b""
            filename = f"{name}.csv"
            archive.writestr(filename, content)
            files.append({
                "file": filename,
                "rows": len(rows),
                "sha256": hashlib.sha256(content).hexdigest(),
            })
        manifest = {
            "schema_version": SCHEMA_VERSION,
            "created_at": datetime.now(UTC).isoformat(),
            "identifier": "participant_code",
            "scope": asdict(scope),
            "notice": "Pseudonymous research data. Free text may contain identifying details.",
            "files": files,
        }
        archive.writestr(
            "manifest.json",
            json.dumps(manifest, indent=2, default=lambda value: value.isoformat()),
        )
    return output.getvalue()
