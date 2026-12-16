"""Administrator usage report: topics, staff exclusion, weekly series, access."""

import csv
import io
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from zipfile import ZipFile

import httpx
import pytest
from conftest import new_pilot_store
from fastapi import HTTPException, Response

from farmers_chatbot.auth import UserIdentity
from farmers_chatbot.usage_report import WEEKS_SHOWN, build_usage_report, classify_topic
from farmers_chatbot.web_api import CurrentUser, admin_usage, app, current_user


@pytest.mark.parametrize(
    ("texts", "topic"),
    [
        (("زراعة الزيتون وإدارة البساتين", None), "olives"),
        (("olive production and orchard management", None), "olives"),
        (("إنتاج البندورة وتشخيص آفات", None), "tomatoes"),
        ((None, "كيف أجهّز أرض البطاطا في عكار؟"), "potatoes"),
        (("Apple orchard irrigation", None), "fruit_trees"),
        (("خطة الري للبستان", None), "fruit_trees"),
        (("drip irrigation schedule", None), "irrigation"),
        (("تحضيري للموسم", None), "other"),
        (("Agriculture and rural enterprise in Akkar", None), "other"),
    ],
)
def test_topics_group_bilingual_free_text(texts, topic):
    assert classify_topic(*texts) == topic


def _user(store, subject, *, admin=False):
    return store.upsert_user(
        UserIdentity(
            user_id="",
            issuer="test",
            subject=subject,
            email=f"{subject}@example.org",
            name=subject.title(),
            is_admin=admin,
        )
    )


def _question(store, user_id, text, *, request_id, language="arabic"):
    conversation_id = store.create_conversation(user_id)
    reservation = store.reserve_assistant_turn(
        user_id,
        conversation_id,
        request_id=request_id,
        payload_sha256=request_id,
        channel="web",
        mode="standard",
        language=language,
        user_content=text,
        attachments=None,
        clarification_count=0,
        reserved_cost_usd=0.0,
    )
    store.finalize_assistant_turn(
        user_id,
        reservation.turn_id,
        turn_status="completed",
        message_content="Answer",
        message_language=language,
        message_mode="standard",
        message_model="moonshotai/kimi-k3",
        message_status="complete",
        citations=[],
        tools=[],
        artifact_ids=[],
        warning=None,
        analysis={"domain": text, "risk": "low"},
        duration_ms=4000,
        success=True,
        error_type=None,
        trusted_searches=0,
        ttft_ms=800,
        stage_durations={},
        prompt_tokens=10,
        completion_tokens=10,
        estimated_cost_usd=0.01,
        provider_calls=[],
        terminal_sequence=1,
    )


def _build_store():
    store = new_pilot_store()
    farmer = _user(store, "farmer")
    staff = _user(store, "staff", admin=True)
    _question(store, farmer["id"], "متى أقلّم الزيتون؟", request_id="r1")
    _question(store, staff["id"], "When to prune olives?", request_id="r2", language="english")
    with store._connect() as connection:
        # Bypass the cooldown so both questions exist without waiting.
        connection.execute("UPDATE query_events SET occurred_at = %s", (datetime.now(UTC).isoformat(),))
    return store, farmer, staff


def test_report_excludes_staff_activity_but_lists_staff_accounts():
    store, farmer, _ = _build_store()

    report = build_usage_report(store)

    summary = report["summary"]
    assert summary["participants"] == 1
    assert summary["questions_total"] == 1
    assert summary["active_7d"] == 1
    assert summary["arabic_pct"] == 100.0
    assert summary["median_response_s"] == 4.0
    assert report["topics"] == [
        {"key": "olives", "label_en": "Olives", "label_ar": "الزيتون", "count": 1}
    ]
    assert report["risk"]["low"] == 1
    assert len(report["weekly"]) == WEEKS_SHOWN
    assert report["weekly"][-1]["questions"] == 1
    assert {row["participant_code"]: row["staff"] for row in report["accounts"]} == {
        farmer["participant_code"]: False,
        report["accounts"][1]["participant_code"]: True,
    }
    assert report["recent_questions"][0]["participant_code"] == farmer["participant_code"]
    # The staff row still shows the staff member's own activity.
    staff_row = next(row for row in report["accounts"] if row["staff"])
    assert staff_row["questions"] == 1
    assert staff_row["last_question_at"] is not None


def test_report_can_include_staff():
    store, _, _ = _build_store()

    report = build_usage_report(store, include_staff=True)

    assert report["summary"]["participants"] == 2
    assert report["summary"]["questions_total"] == 2
    assert report["summary"]["arabic_pct"] == 50.0


def test_weekly_series_ends_in_the_current_week():
    store = new_pilot_store()
    now = datetime(2026, 12, 9, 12, tzinfo=UTC)  # a Wednesday

    report = build_usage_report(store, now=now)

    assert report["weekly"][-1]["week_start"] == "2026-12-07"
    assert report["weekly"][0]["week_start"] == (
        datetime(2026, 12, 7, tzinfo=UTC) - timedelta(weeks=WEEKS_SHOWN - 1)
    ).date().isoformat()


def _request(store):
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(services=SimpleNamespace(store=store))))


@pytest.mark.asyncio
async def test_usage_endpoint_refuses_non_administrators():
    store, farmer, _ = _build_store()
    user = CurrentUser(record=farmer, identity=None)

    with pytest.raises(HTTPException) as refused:
        await admin_usage(_request(store), Response(), user, include_staff=False)

    assert refused.value.status_code == 403


@pytest.mark.asyncio
async def test_usage_endpoint_serves_administrators():
    store, _, staff = _build_store()
    user = CurrentUser(record=staff, identity=None)

    report = await admin_usage(_request(store), Response(), user, include_staff=False)

    assert report["summary"]["questions_total"] == 1


@pytest.mark.asyncio
async def test_live_activity_and_download_share_scope_and_require_admin(monkeypatch):
    store, farmer, staff = _build_store()
    start = datetime(2026, 11, 10, 12, tzinfo=UTC)
    end = start + timedelta(hours=1)
    current = CurrentUser(record=farmer, identity=None)
    monkeypatch.setattr(app.state, "services", _request(store).app.state.services, raising=False)
    monkeypatch.setitem(app.dependency_overrides, current_user, lambda: current)

    with store._connect() as connection:
        turn = connection.execute(
            "SELECT id, assistant_message_id, conversation_id FROM assistant_turns WHERE owner_user_id = %s",
            (farmer["id"],),
        ).fetchone()
        connection.execute(
            "UPDATE assistant_turns SET created_at = %s WHERE id = %s",
            (start.isoformat(), turn["id"]),
        )
        connection.execute(
            "UPDATE assistant_turns SET created_at = %s WHERE owner_user_id = %s",
            (end.isoformat(), staff["id"]),
        )
        connection.execute(
            "UPDATE query_events SET occurred_at = %s",
            (start.isoformat(),),
        )
        connection.execute(
            """
            INSERT INTO feedback (occurred_at, user_id, message_id, category, rating, comment, consent)
            VALUES (%s, %s, %s, 'helpful', 4, '=example', 1)
            """,
            (start.isoformat(), farmer["id"], turn["assistant_message_id"]),
        )

    params = {"start": start.isoformat(), "end": end.isoformat()}
    activity_url = "/v1/admin/usage/activity"
    export_url = "/v1/admin/usage/export"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(activity_url, params=params)).status_code == 403
        assert (await client.get(export_url, params=params)).status_code == 403
        current = CurrentUser(record=staff, identity=None)
        assert (await client.get(activity_url, params={"start": "2026-11-10T12:00:00"})).status_code == 422
        assert (await client.get(export_url, params={"start": end.isoformat(), "end": start.isoformat()})).status_code == 422
        response = await client.get(activity_url, params={**params, "include_staff": True})
        assert response.status_code == 200
        assert response.headers["cache-control"] == "private, no-store"
        activity = response.json()
        assert [item["turn_id"] for item in activity["interactions"]] == [turn["id"]]
        assert activity["interactions"][0]["answer"] == "Answer"
        assert activity["feedback"][0]["turn_id"] == turn["id"]
        assert activity["feedback"][0]["comment"] == "=example"
        download = await client.get(export_url, params={**params, "conversation_id": turn["conversation_id"]})
        assert download.status_code == 200
        assert download.headers["cache-control"] == "private, no-store"
        assert download.headers["content-disposition"].startswith("attachment;")

    with ZipFile(io.BytesIO(download.content)) as archive:
        def rows(name):
            return list(csv.DictReader(archive.read(name).decode("utf-8-sig").splitlines()))

        assert [row["participant_code"] for row in rows("participants.csv")] == [farmer["participant_code"]]
        assert [row["turn_id"] for row in rows("query_events.csv")] == [turn["id"]]
        assert rows("feedback.csv")[0]["comment"] == "'=example"
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["scope"]["start"] == start.isoformat()
        assert manifest["scope"]["end"] == end.isoformat()
