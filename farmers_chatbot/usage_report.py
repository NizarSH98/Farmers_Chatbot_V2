"""Pilot usage report for the administrator dashboard.

Builds one JSON-serialisable snapshot from the live database: headline numbers,
weekly activity, an approximate topic breakdown, the account list, and recent
questions and feedback. Staff (administrator) accounts are excluded from the
activity figures by default so internal testing does not inflate pilot usage;
they still appear in the account list, marked as staff.

Topics are approximate. The request analyzer stores ``domain`` as free text in
either language, so questions are grouped by bilingual keyword matching over
that text and the question. A fixed analyzer category would be more reliable.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from statistics import median
from typing import Any

from .config import CONSENT_VERSION
from .pilot_store import PilotStore

WEEKS_SHOWN = 12
RECENT_QUESTIONS = 25
RECENT_FEEDBACK = 15
QUESTION_PREVIEW_CHARS = 280

# First match wins, so crops come before practices: "olive orchard" is olives.
TOPICS: tuple[tuple[str, str, str, tuple[str, ...]], ...] = (
    ("olives", "Olives", "الزيتون", ("olive", "زيتون")),
    ("tomatoes", "Tomatoes", "البندورة", ("tomato", "بندورة", "طماطم")),
    ("potatoes", "Potatoes", "البطاطا", ("potato", "بطاطا", "بطاطس")),
    (
        "fruit_trees",
        "Fruit trees",
        "الأشجار المثمرة",
        ("apple", "تفاح", "citrus", "حمضيات", "orchard", "بستان", "بساتين", "fruit"),
    ),
    (
        "vegetables",
        "Vegetables and greenhouses",
        "الخضار والبيوت المحمية",
        ("greenhouse", "بيوت محمية", "بيت بلاستيكي", "vegetable", "خضار", "خيار", "cucumber"),
    ),
    (
        "livestock",
        "Livestock and dairy",
        "المواشي والألبان",
        (
            "livestock", "cattle", "cow", "sheep", "goat", "dairy", "milk", "poultry",
            "مواشي", "أبقار", "بقر", "أغنام", "ماعز", "حليب", "ألبان", "دواجن",
        ),
    ),
    ("irrigation", "Irrigation and water", "الري والمياه", ("irrigat", "water", " ري ", "الري", "مياه")),
    ("soil", "Soil and fertiliser", "التربة والتسميد", ("soil", "fertili", "تربة", "سماد", "أسمدة", "تسميد")),
    (
        "markets",
        "Markets and costs",
        "الأسواق والكلفة",
        ("market", "price", "cost", "profit", "سوق", "أسعار", "كلفة", "ربح", "تسويق"),
    ),
    ("images", "Photo analysis", "تحليل الصور", ("image", "photo", "صورة", "الصور")),
)
OTHER_TOPIC = ("other", "Other or general", "أخرى أو عامة")


def classify_topic(*texts: str | None) -> str:
    """Return the first topic key whose keywords appear in the given text."""

    haystack = " ".join(text for text in texts if text).lower()
    for key, _, _, keywords in TOPICS:
        if any(keyword in haystack for keyword in keywords):
            return key
    return OTHER_TOPIC[0]


def _parse(value: Any) -> datetime | None:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    try:
        parsed = datetime.fromisoformat(str(value))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _week_start(moment: datetime) -> datetime:
    day = moment.astimezone(UTC).date() - timedelta(days=moment.astimezone(UTC).weekday())
    return datetime(day.year, day.month, day.day, tzinfo=UTC)


def _analysis(value: Any) -> dict[str, Any]:
    try:
        parsed = json.loads(value or "{}") if not isinstance(value, dict) else value
    except (TypeError, ValueError):
        return {}
    return parsed if isinstance(parsed, dict) else {}


def _percentile(values: list[int], fraction: float) -> int | None:
    if not values:
        return None
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, round(fraction * len(ordered)) - 1))
    return ordered[index]


def build_usage_report(
    store: PilotStore,
    *,
    include_staff: bool = False,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(UTC)
    week_ago = now - timedelta(days=7)
    month_ago = now - timedelta(days=30)

    with store._connect() as connection:
        users = [
            dict(row)
            for row in connection.execute(
                """
                SELECT id, participant_code, name, email, role, issuer,
                       consent_version, created_at, last_seen_at
                FROM users ORDER BY created_at
                """
            ).fetchall()
        ]
        events = [
            dict(row)
            for row in connection.execute(
                """
                SELECT user_id, occurred_at, language, query_status, duration_ms,
                       estimated_cost_usd
                FROM query_events WHERE query_status <> 'reserved'
                """
            ).fetchall()
        ]
        turns = [
            dict(row)
            for row in connection.execute(
                """
                SELECT t.owner_user_id, t.created_at, t.status, t.analysis_json,
                       m.content AS question, m.language
                FROM assistant_turns t
                LEFT JOIN messages m ON m.id = t.user_message_id
                ORDER BY t.created_at DESC
                """
            ).fetchall()
        ]
        feedback = [
            dict(row)
            for row in connection.execute(
                """
                SELECT user_id, occurred_at, category, rating, comment, status
                FROM feedback ORDER BY occurred_at DESC
                """
            ).fetchall()
        ]

    by_id = {user["id"]: user for user in users}
    staff_ids = {user["id"] for user in users if user["role"] == "admin"}

    def counted(user_id: str | None) -> bool:
        # Unlinked rows (account deleted or past the research window) are
        # participants' history and stay in the totals.
        return include_staff or user_id not in staff_ids

    def code(user_id: str | None) -> str | None:
        user = by_id.get(user_id or "")
        return user["participant_code"] if user else None

    for event in events:
        event["at"] = _parse(event["occurred_at"])
    # Account rows always show each person's own activity; only the
    # aggregate figures below honour the staff filter.
    all_events = [event for event in events if event["at"]]
    all_feedback = feedback
    events = [event for event in all_events if counted(event["user_id"])]
    turns = [turn for turn in turns if counted(turn["owner_user_id"])]
    feedback = [item for item in feedback if counted(item["user_id"])]

    recent_events = [event for event in events if event["at"] >= week_ago]
    durations = [int(e["duration_ms"]) for e in events if e["duration_ms"] is not None]
    completed = [e for e in events if e["query_status"] == "completed"]
    arabic = [e for e in events if (e["language"] or "").startswith("ar")]
    ratings = [int(item["rating"]) for item in feedback if item["rating"] is not None]
    participants = [user for user in users if include_staff or user["role"] != "admin"]

    def cost(rows: list[dict[str, Any]]) -> float:
        return round(sum(float(r["estimated_cost_usd"] or 0) for r in rows), 4)

    summary = {
        "participants": len(participants),
        "active_7d": len({e["user_id"] for e in recent_events if e["user_id"]}),
        "active_30d": len(
            {e["user_id"] for e in events if e["user_id"] and e["at"] >= month_ago}
        ),
        "questions_total": len(events),
        "questions_7d": len(recent_events),
        "arabic_pct": round(100 * len(arabic) / len(events), 1) if events else None,
        "median_response_s": round(median(durations) / 1000, 1) if durations else None,
        "p95_response_s": (
            round(_percentile(durations, 0.95) / 1000, 1) if durations else None
        ),
        "success_pct": (
            round(100 * len(completed) / len(events), 1) if events else None
        ),
        "cost_total_usd": cost(events),
        "cost_7d_usd": cost(recent_events),
        "feedback_total": len(feedback),
        "average_rating": round(sum(ratings) / len(ratings), 2) if ratings else None,
    }

    first_week = _week_start(now) - timedelta(weeks=WEEKS_SHOWN - 1)
    weekly = []
    for offset in range(WEEKS_SHOWN):
        start = first_week + timedelta(weeks=offset)
        end = start + timedelta(weeks=1)
        in_week = [e for e in events if start <= e["at"] < end]
        weekly.append(
            {
                "week_start": start.date().isoformat(),
                "questions": len(in_week),
                "active_users": len({e["user_id"] for e in in_week if e["user_id"]}),
            }
        )

    topic_counts: dict[str, int] = {}
    risk_counts = {"low": 0, "medium": 0, "high": 0, "unknown": 0}
    recent_questions = []
    for turn in turns:
        analysis = _analysis(turn["analysis_json"])
        topic = classify_topic(analysis.get("domain"), turn["question"])
        topic_counts[topic] = topic_counts.get(topic, 0) + 1
        risk = str(analysis.get("risk") or "").lower()
        risk_counts[risk if risk in risk_counts else "unknown"] += 1
        if len(recent_questions) < RECENT_QUESTIONS:
            question = (turn["question"] or "").strip()
            recent_questions.append(
                {
                    "created_at": turn["created_at"],
                    "participant_code": code(turn["owner_user_id"]),
                    "language": turn["language"],
                    "question": question[:QUESTION_PREVIEW_CHARS]
                    + ("…" if len(question) > QUESTION_PREVIEW_CHARS else ""),
                    "topic": topic,
                    "risk": risk or None,
                    "status": turn["status"],
                }
            )

    labels = {key: (en, ar) for key, en, ar, _ in TOPICS}
    labels[OTHER_TOPIC[0]] = (OTHER_TOPIC[1], OTHER_TOPIC[2])
    topics = [
        {"key": key, "label_en": labels[key][0], "label_ar": labels[key][1], "count": n}
        for key, n in sorted(topic_counts.items(), key=lambda item: (-item[1], item[0]))
    ]

    question_counts: dict[str, int] = {}
    recent_counts: dict[str, int] = {}
    last_question: dict[str, datetime] = {}
    for event in all_events:
        user_id = event["user_id"]
        if not user_id:
            continue
        question_counts[user_id] = question_counts.get(user_id, 0) + 1
        if event["at"] >= week_ago:
            recent_counts[user_id] = recent_counts.get(user_id, 0) + 1
        if user_id not in last_question or event["at"] > last_question[user_id]:
            last_question[user_id] = event["at"]
    feedback_counts: dict[str, int] = {}
    for item in all_feedback:
        if item["user_id"]:
            feedback_counts[item["user_id"]] = feedback_counts.get(item["user_id"], 0) + 1

    accounts = [
        {
            "participant_code": user["participant_code"],
            "name": user["name"],
            "email": user["email"],
            "staff": user["role"] == "admin",
            "channel": "whatsapp" if user["issuer"] == "whatsapp-cloud-api" else "web",
            "consent_current": user["consent_version"] == CONSENT_VERSION,
            "joined_at": user["created_at"],
            "last_seen_at": user["last_seen_at"],
            "questions": question_counts.get(user["id"], 0),
            "questions_7d": recent_counts.get(user["id"], 0),
            "last_question_at": (
                last_question[user["id"]].isoformat() if user["id"] in last_question else None
            ),
            "feedback": feedback_counts.get(user["id"], 0),
        }
        for user in users
    ]
    accounts.sort(key=lambda row: row["last_question_at"] or "", reverse=True)

    recent_feedback = [
        {
            "occurred_at": item["occurred_at"],
            "participant_code": code(item["user_id"]),
            "category": item["category"],
            "rating": item["rating"],
            "comment": item["comment"],
            "status": item["status"],
        }
        for item in feedback[:RECENT_FEEDBACK]
    ]

    return {
        "generated_at": now.isoformat(),
        "include_staff": include_staff,
        "summary": summary,
        "weekly": weekly,
        "topics": topics,
        "risk": risk_counts,
        "accounts": accounts,
        "recent_questions": recent_questions,
        "recent_feedback": recent_feedback,
    }
