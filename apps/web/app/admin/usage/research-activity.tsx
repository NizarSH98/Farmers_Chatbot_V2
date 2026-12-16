"use client";

import { type FormEvent, useEffect, useState } from "react";
import { DownloadIcon, RefreshCwIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiFetch, downloadPrivateFile } from "@/lib/api";

type Interaction = {
  turn_id: string;
  conversation_id: string;
  participant_code: string;
  created_at: string;
  channel: string;
  status: string;
  question: string | null;
  answer: string | null;
  language: string | null;
  intent: unknown;
  domain: unknown;
  risk: unknown;
  decision: unknown;
  currentness: unknown;
  location: unknown;
  citation_count: number;
  clarification_count: number;
  warning: string | null;
  error_type: string | null;
};

type Feedback = {
  feedback_id: number;
  participant_code: string | null;
  occurred_at: string;
  category: string;
  rating: number | null;
  comment: string | null;
  status: string;
  priority: string | number | null;
  verification_note: string | null;
  conversation_id: string | null;
};

type Activity = {
  interactions: Interaction[];
  feedback: Feedback[];
  next_interaction_offset: number | null;
  next_feedback_offset: number | null;
};

type Offsets = { interactions: number; feedback: number };
const firstPage: Offsets = { interactions: 0, feedback: 0 };

function label(value: string) {
  return value.replaceAll("_", " ");
}

function timestamp(value: string) {
  return new Date(value).toLocaleString();
}

function analysisValue(value: unknown): string | null {
  if (typeof value === "string") return label(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  return value == null ? null : JSON.stringify(value);
}

function Transcript({ turn, openConversation }: {
  turn: Interaction;
  openConversation?: () => void;
}) {
  const analysis = [
    ["Topic", turn.domain],
    ["Intent", turn.intent],
    ["Decision", turn.decision],
    ["Risk", turn.risk],
    ["Currentness", turn.currentness],
    ["Location", turn.location],
  ] as const;

  return (
    <li className="py-3">
      <details>
        <summary className="cursor-pointer">
          <span className="text-muted-foreground text-xs">
            {turn.participant_code} · {timestamp(turn.created_at)} · {turn.channel}
          </span>
          {" "}<Badge variant="outline">{label(turn.status)}</Badge>
          <span dir="auto" className="mt-1 line-clamp-2 text-sm font-medium">
            {turn.question || "Image or attachment"}
          </span>
        </summary>
        <div className="mt-3 grid gap-3 rounded-lg border p-3">
          <div>
            <h4 className="text-sm font-semibold">Question</h4>
            <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{turn.question || "Image or attachment"}</p>
          </div>
          <div>
            <h4 className="text-sm font-semibold">Reply</h4>
            <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{turn.answer || "No reply recorded"}</p>
          </div>
          <dl className="text-muted-foreground grid grid-cols-2 gap-2 text-xs">
            {analysis.map(([field, value]) => {
              const text = analysisValue(value);
              return text ? (
                <div key={field}>
                  <dt className="text-foreground font-medium">{field}</dt>
                  <dd dir="auto" className="break-words">{text}</dd>
                </div>
              ) : null;
            })}
            <div><dt className="text-foreground font-medium">Citations</dt><dd>{turn.citation_count}</dd></div>
            <div><dt className="text-foreground font-medium">Clarifications</dt><dd>{turn.clarification_count}</dd></div>
          </dl>
          {turn.warning && <p dir="auto" className="text-sm">{turn.warning}</p>}
          {turn.error_type && <p className="text-destructive text-sm">{label(turn.error_type)}</p>}
          {openConversation && (
            <Button type="button" variant="outline" size="sm" className="w-fit" onClick={openConversation}>
              View conversation
            </Button>
          )}
        </div>
      </details>
    </li>
  );
}

export function ResearchActivity({ includeStaff, authToken }: {
  includeStaff: boolean;
  authToken: () => Promise<string>;
}) {
  const [draft, setDraft] = useState({ start: "", end: "", participant: "" });
  const [range, setRange] = useState({ start: "", end: "" });
  const [participantCode, setParticipantCode] = useState("");
  const [conversation, setConversation] = useState("");
  const [filterError, setFilterError] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [downloading, setDownloading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [paging, setPaging] = useState({ filter: "", offsets: firstPage });
  const [result, setResult] = useState<{ key: string; data?: Activity; error?: string }>();

  const filters = new URLSearchParams({ include_staff: String(includeStaff) });
  if (range.start) filters.set("start", range.start);
  if (range.end) filters.set("end", range.end);
  if (participantCode) filters.set("participant_code", participantCode);
  if (conversation) filters.set("conversation_id", conversation);
  const filterQuery = filters.toString();
  const offsets = paging.filter === filterQuery ? paging.offsets : firstPage;
  const query = filterQuery + "&" + new URLSearchParams({
    interaction_offset: String(offsets.interactions),
    feedback_offset: String(offsets.feedback),
  });
  const requestKey = query + "#" + revision;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const token = await authToken();
        const data = await apiFetch<Activity>("/v1/admin/usage/activity?" + query, token, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setResult({ key: requestKey, data });
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ key: requestKey, error: error instanceof Error ? error.message : "Activity could not be loaded." });
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [authToken, query, requestKey]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const start = draft.start ? new Date(draft.start).toISOString() : "";
    const end = draft.end ? new Date(draft.end).toISOString() : "";
    if (start && end && end <= start) {
      setFilterError("End must be later than start.");
      return;
    }
    setRange({ start, end });
    setParticipantCode(draft.participant.trim().toUpperCase());
    setConversation("");
    setPaging({ filter: "", offsets: firstPage });
    setFilterError("");
    setRevision((value) => value + 1);
  }

  async function download() {
    setDownloading(true);
    setDownloadError("");
    try {
      const token = await authToken();
      const stamp = new Date().toISOString().replaceAll(":", "-");
      await downloadPrivateFile("/v1/admin/usage/export?" + filterQuery, token, "raise-usage-" + stamp + ".zip");
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "Download failed.");
    } finally {
      setDownloading(false);
    }
  }

  function goToPage(type: keyof Offsets, offset: number) {
    setPaging({ filter: filterQuery, offsets: { ...offsets, [type]: offset } });
  }

  const current = result?.key === requestKey ? result : undefined;
  const activity = current?.data;

  return (
    <section id="activity" className="bg-card scroll-mt-4 rounded-xl border p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Conversations and feedback</h2>
          <p className="text-muted-foreground text-sm">Expand a question to read the reply and the analysis recorded for that turn.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setRevision((value) => value + 1)}>
            <RefreshCwIcon /> Refresh activity
          </Button>
          <Button variant="outline" size="sm" disabled={downloading} onClick={() => void download()}>
            <DownloadIcon /> {downloading ? "Preparing download…" : "Download CSV files"}
          </Button>
        </div>
      </div>
      <form onSubmit={apply} className="mb-3 flex flex-wrap items-end gap-3">
        <label className="grid gap-1 text-sm">
          From
          <Input type="datetime-local" value={draft.start} onChange={(event) => setDraft({ ...draft, start: event.target.value })} />
        </label>
        <label className="grid gap-1 text-sm">
          Before
          <Input type="datetime-local" value={draft.end} onChange={(event) => setDraft({ ...draft, end: event.target.value })} />
        </label>
        <label className="grid gap-1 text-sm">
          Participant code
          <Input value={draft.participant} onChange={(event) => setDraft({ ...draft, participant: event.target.value })} placeholder="All participants" />
        </label>
        <Button type="submit" size="sm">Apply filters</Button>
      </form>
      <p className="text-muted-foreground mb-2 text-xs">
        Times use your browser&apos;s time zone. The download uses the applied filters and contains participant codes.
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="outline">
          {range.start ? timestamp(range.start) : "Any start"} to {range.end ? timestamp(range.end) : "now"}
        </Badge>
        {participantCode && <Badge variant="outline">{participantCode}</Badge>}
        {conversation && (
          <Button type="button" size="sm" variant="outline" onClick={() => setConversation("")}>Show all conversations</Button>
        )}
      </div>
      {(filterError || downloadError || current?.error) && (
        <p role="alert" className="text-destructive mb-3 text-sm">{filterError || downloadError || current?.error}</p>
      )}
      {!current && <p role="status" className="text-muted-foreground text-sm">Loading live activity…</p>}
      {activity && (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <div>
            <h3 className="font-semibold">{conversation ? "Conversation timeline" : "Questions and replies"}</h3>
            {activity.interactions.length === 0 && <p className="text-muted-foreground mt-2 text-sm">No questions match these filters.</p>}
            <ul className="divide-y">
              {activity.interactions.map((turn) => (
                <Transcript key={turn.turn_id} turn={turn} openConversation={
                  conversation ? undefined : () => setConversation(turn.conversation_id)
                } />
              ))}
            </ul>
            <Pages offset={offsets.interactions} next={activity.next_interaction_offset} onChange={(offset) => goToPage("interactions", offset)} />
          </div>
          <div>
            <h3 className="font-semibold">Reported feedback</h3>
            {activity.feedback.length === 0 && <p className="text-muted-foreground mt-2 text-sm">No feedback matches these filters.</p>}
            <ul className="divide-y">
              {activity.feedback.map((item) => (
                <li key={item.feedback_id} className="flex flex-col gap-1 py-3">
                  <p className="text-muted-foreground text-xs">
                    {item.participant_code ?? "Unlinked"} · {timestamp(item.occurred_at)}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge variant="secondary">{label(item.category)}</Badge>
                    <Badge variant="outline">{label(item.status)}</Badge>
                    {item.rating != null && <span>Rating {item.rating}/5</span>}
                    {item.priority != null && <span>Priority {label(String(item.priority))}</span>}
                  </div>
                  {item.comment && <p dir="auto" className="whitespace-pre-wrap break-words text-sm">{item.comment}</p>}
                  {item.verification_note && (
                    <p dir="auto" className="text-muted-foreground whitespace-pre-wrap break-words text-sm">{item.verification_note}</p>
                  )}
                  {!conversation && item.conversation_id && (
                    <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setConversation(item.conversation_id ?? "")}>
                      View conversation
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <Pages offset={offsets.feedback} next={activity.next_feedback_offset} onChange={(offset) => goToPage("feedback", offset)} />
          </div>
        </div>
      )}
    </section>
  );
}

function Pages({ offset, next, onChange }: { offset: number; next: number | null; onChange: (offset: number) => void }) {
  if (offset === 0 && next == null) return null;
  return (
    <div className="mt-2 flex gap-2">
      <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - 25))}>Previous</Button>
      <Button size="sm" variant="outline" disabled={next == null} onClick={() => next != null && onChange(next)}>Next</Button>
    </div>
  );
}
