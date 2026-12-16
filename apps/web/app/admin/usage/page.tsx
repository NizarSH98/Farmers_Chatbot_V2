"use client";

import { RefreshCwIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { apiFetch } from "@/lib/api";
import { loadAuthSession } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { AdminNav } from "../admin-nav";
import { ResearchActivity } from "./research-activity";

const LOCAL_AUTH = process.env.NEXT_PUBLIC_LOCAL_AUTH === "true";
const RESPONSE_TARGET_S = 10;

type Summary = {
  participants: number;
  active_7d: number;
  active_30d: number;
  questions_total: number;
  questions_7d: number;
  arabic_pct: number | null;
  median_response_s: number | null;
  p95_response_s: number | null;
  success_pct: number | null;
  cost_total_usd: number;
  cost_7d_usd: number;
  feedback_total: number;
  average_rating: number | null;
};

type Week = { week_start: string; questions: number; active_users: number };
type Topic = { key: string; label_en: string; label_ar: string; count: number };
type Account = {
  participant_code: string;
  name: string;
  email: string | null;
  staff: boolean;
  channel: string;
  consent_current: boolean;
  joined_at: string;
  last_seen_at: string;
  questions: number;
  questions_7d: number;
  last_question_at: string | null;
  feedback: number;
};
type Report = {
  generated_at: string;
  include_staff: boolean;
  summary: Summary;
  weekly: Week[];
  topics: Topic[];
  risk: Record<"low" | "medium" | "high" | "unknown", number>;
  accounts: Account[];
};

async function authToken(): Promise<string> {
  if (LOCAL_AUTH) return "local-development";
  const session = await loadAuthSession();
  if (!session?.csrf_token) throw new Error("Administrator sign-in is required.");
  return session.csrf_token;
}

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const dateTimeFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit"
});
const relativeFormat = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateFormat.format(date);
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateTimeFormat.format(date);
}

function formatRelative(value: string | null, now: number): string {
  if (!value) return "Never";
  const then = new Date(value).getTime();
  if (Number.isNaN(then)) return "—";
  const minutes = Math.round((then - now) / 60000);
  if (Math.abs(minutes) < 60) return relativeFormat.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relativeFormat.format(hours, "hour");
  return relativeFormat.format(Math.round(hours / 24), "day");
}

function formatUsd(value: number): string {
  return `$${value.toFixed(value < 10 ? 2 : 0)}`;
}

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate * magnitude >= value / 4) ?? 10;
  return Math.ceil(value / (step * magnitude)) * step * magnitude;
}

function Stat({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: "warn" }) {
  return (
    <div className="bg-card flex flex-col gap-1 rounded-xl border p-4">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      <span className="text-2xl font-semibold tracking-tight tabular-nums">{value}</span>
      {detail && (
        <span className={cn("text-xs", tone === "warn" ? "text-destructive font-medium" : "text-muted-foreground")}>
          {detail}
        </span>
      )}
    </div>
  );
}

function Panel({
  title,
  description,
  action,
  children,
  className
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("bg-card flex min-w-0 flex-col gap-4 rounded-xl border p-4 sm:p-5", className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-semibold text-balance">{title}</h2>
          {description && <p className="text-muted-foreground text-sm text-pretty">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-muted-foreground rounded-lg border border-dashed px-4 py-6 text-center text-sm">{children}</p>;
}

function WeeklyChart({ weeks }: { weeks: Week[] }) {
  const max = niceMax(Math.max(...weeks.map((week) => week.questions), 0));
  const ticks = [max, max / 2, 0];
  const total = weeks.reduce((sum, week) => sum + week.questions, 0);

  if (total === 0) return <Empty>No questions in the last {weeks.length} weeks.</Empty>;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-2">
        <div className="text-muted-foreground flex h-44 flex-col justify-between py-0 text-end text-[11px] tabular-nums" aria-hidden>
          {ticks.map((tick) => (
            <span key={tick} className="-translate-y-1/2 leading-none first:translate-y-0 last:translate-y-0">
              {Number.isInteger(tick) ? tick : tick.toFixed(1)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-44" aria-hidden>
            {ticks.map((tick, index) => (
              <div
                key={tick}
                className={cn("border-border absolute inset-x-0 border-t", index === ticks.length - 1 && "border-foreground/30")}
                style={{ top: `${(index / (ticks.length - 1)) * 100}%` }}
              />
            ))}
          </div>
          <ol className="relative flex h-44 items-end gap-0.5" aria-label="Questions per week">
            {weeks.map((week) => {
              const height = max ? (week.questions / max) * 100 : 0;
              const label = `Week of ${formatDate(week.week_start)}: ${week.questions} questions from ${week.active_users} active ${week.active_users === 1 ? "user" : "users"}`;
              return (
                <li
                  key={week.week_start}
                  tabIndex={0}
                  aria-label={label}
                  className="group focus-visible:ring-ring/50 relative flex h-full min-w-0 flex-1 items-end justify-center rounded-sm outline-none focus-visible:ring-2"
                >
                  <span
                    className="bg-chart-bar w-full max-w-9 rounded-t-[4px] transition-opacity group-hover:opacity-85"
                    style={{ height: `${height}%`, minHeight: week.questions ? 2 : 0 }}
                  />
                  <span
                    role="tooltip"
                    className="bg-popover text-popover-foreground pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden w-max -translate-x-1/2 rounded-lg border px-2.5 py-1.5 text-xs shadow-md group-hover:block group-focus-visible:block"
                  >
                    <span className="block font-medium">Week of {formatDate(week.week_start)}</span>
                    <span className="block tabular-nums">{week.questions} questions</span>
                    <span className="text-muted-foreground block tabular-nums">
                      {week.active_users} active {week.active_users === 1 ? "user" : "users"}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
          <div className="text-muted-foreground mt-2 flex gap-0.5 text-[11px] tabular-nums" aria-hidden>
            {weeks.map((week, index) => (
              <span
                key={week.week_start}
                className={cn(
                  "min-w-0 flex-1 overflow-visible text-center whitespace-nowrap",
                  (weeks.length - 1 - index) % 3 !== 0 && "max-sm:invisible"
                )}
              >
                {formatDate(week.week_start)}
              </span>
            ))}
          </div>
        </div>
      </div>
      <details className="text-sm">
        <summary className="text-muted-foreground hover:text-foreground w-fit cursor-pointer text-xs">Show as table</summary>
        <table className="mt-2 w-full text-sm tabular-nums">
          <thead className="text-muted-foreground text-xs">
            <tr>
              <th className="py-1 text-start font-medium">Week of</th>
              <th className="py-1 text-end font-medium">Questions</th>
              <th className="py-1 text-end font-medium">Active users</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.week_start} className="border-t">
                <td className="py-1">{formatDate(week.week_start)}</td>
                <td className="py-1 text-end">{week.questions}</td>
                <td className="py-1 text-end">{week.active_users}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function TopicBars({ topics, risk }: { topics: Topic[]; risk: Report["risk"] }) {
  const max = Math.max(...topics.map((topic) => topic.count), 1);
  const total = topics.reduce((sum, topic) => sum + topic.count, 0);
  if (total === 0) return <Empty>No questions yet.</Empty>;
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2.5">
        {topics.map((topic) => (
          <li key={topic.key} className="grid grid-cols-[minmax(0,9rem)_1fr_2.5rem] items-center gap-3 text-sm">
            <span className="truncate" title={`${topic.label_en} · ${topic.label_ar}`}>
              {topic.label_en}
            </span>
            <span className="bg-muted h-2.5 overflow-hidden rounded-full" aria-hidden>
              <span className="bg-chart-bar block h-full rounded-full" style={{ width: `${(topic.count / max) * 100}%` }} />
            </span>
            <span className="text-end tabular-nums">
              {topic.count}
              <span className="sr-only"> questions, {Math.round((topic.count / total) * 100)}%</span>
            </span>
          </li>
        ))}
      </ul>
      <dl className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 border-t pt-3 text-xs">
        <div className="flex gap-1">
          <dt>Risk:</dt>
        </div>
        {(["low", "medium", "high"] as const).map((level) => (
          <div key={level} className="flex gap-1">
            <dt className="capitalize">{level}</dt>
            <dd className={cn("text-foreground font-medium tabular-nums", level === "high" && risk.high > 0 && "text-destructive")}>
              {risk[level]}
            </dd>
          </div>
        ))}
        {risk.unknown > 0 && (
          <div className="flex gap-1">
            <dt>Unclassified</dt>
            <dd className="text-foreground font-medium tabular-nums">{risk.unknown}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

function AccountsTable({ accounts, now }: { accounts: Account[]; now: number }) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return accounts;
    return accounts.filter((account) =>
      [account.participant_code, account.name, account.email ?? ""].some((field) => field.toLowerCase().includes(needle))
    );
  }, [accounts, query]);

  return (
    <div className="flex flex-col gap-3">
      <div className="relative sm:max-w-xs">
        <SearchIcon className="text-muted-foreground pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2" />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search code, name, or email"
          aria-label="Search accounts"
          className="ps-8"
        />
      </div>
      {filtered.length === 0 ? (
        <Empty>{accounts.length === 0 ? "No accounts yet." : "No account matches that search."}</Empty>
      ) : (
        <div className="-mx-4 overflow-x-auto sm:-mx-5">
          <table className="w-full min-w-[760px] text-sm">
            <thead className="text-muted-foreground text-xs">
              <tr className="border-b">
                <th className="px-4 py-2 text-start font-medium sm:ps-5">Participant</th>
                <th className="px-3 py-2 text-start font-medium">Contact</th>
                <th className="px-3 py-2 text-start font-medium">Joined</th>
                <th className="px-3 py-2 text-start font-medium">Last question</th>
                <th className="px-3 py-2 text-end font-medium">Questions</th>
                <th className="px-3 py-2 text-end font-medium">Last 7 days</th>
                <th className="px-3 py-2 text-end font-medium">Feedback</th>
                <th className="px-4 py-2 text-start font-medium sm:pe-5">Agreement</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((account) => (
                <tr key={account.participant_code} className="hover:bg-muted/50 border-b last:border-0">
                  <td className="px-4 py-2.5 sm:ps-5">
                    <div className="flex items-center gap-2">
                      <code className="font-mono text-[13px] font-semibold tracking-wide whitespace-nowrap">{account.participant_code}</code>
                      {account.staff && <Badge variant="outline">Staff</Badge>}
                      {account.channel === "whatsapp" && <Badge variant="secondary">WhatsApp</Badge>}
                    </div>
                  </td>
                  <td className="max-w-56 px-3 py-2.5">
                    {account.email ? (
                      <>
                        <span className="block truncate">{account.name}</span>
                        <span className="text-muted-foreground block truncate text-xs">{account.email}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground text-xs">Removed after inactivity</span>
                    )}
                  </td>
                  <td className="text-muted-foreground px-3 py-2.5 whitespace-nowrap tabular-nums">{formatDate(account.joined_at)}</td>
                  <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                    <span title={account.last_question_at ? formatDateTime(account.last_question_at) : undefined}>
                      {formatRelative(account.last_question_at, now)}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-end font-medium tabular-nums">{account.questions}</td>
                  <td className="px-3 py-2.5 text-end tabular-nums">{account.questions_7d}</td>
                  <td className="px-3 py-2.5 text-end tabular-nums">{account.feedback}</td>
                  <td className="px-4 py-2.5 text-xs sm:pe-5">
                    {account.consent_current ? (
                      <span className="text-muted-foreground">Current</span>
                    ) : (
                      <span className="font-medium">Not yet accepted</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-muted-foreground text-xs">
        {filtered.length} of {accounts.length} accounts · sorted by most recent question
      </p>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading usage">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-[92px] rounded-xl" />
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Skeleton className="h-72 rounded-xl" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

/** Pilot usage for administrators: who is using RAISE, how much, and about what. */
export default function UsageAdminPage() {
  const [report, setReport] = useState<Report | null>(null);
  const [includeStaff, setIncludeStaff] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async (withStaff: boolean) => {
    setBusy(true);
    try {
      const token = await authToken();
      const data = await apiFetch<Report>(`/v1/admin/usage?include_staff=${withStaff}`, token);
      setReport(data);
      setNow(Date.now());
      setError("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Usage could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(includeStaff), 0);
    return () => window.clearTimeout(timer);
  }, [refresh, includeStaff]);

  const summary = report?.summary;
  const slow = summary?.median_response_s != null && summary.median_response_s > RESPONSE_TARGET_S;

  return (
    <main dir="ltr" className="bg-background text-foreground min-h-svh">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
        <header className="flex flex-col gap-4">
          <AdminNav active="usage" />
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight text-balance">Pilot usage</h1>
              <p className="text-muted-foreground text-sm">Review accounts, conversations, and reported feedback from the live app.</p>
              <p className="text-muted-foreground text-sm">
                {report ? `Updated ${formatDateTime(report.generated_at)}` : "Loading the latest figures"}
                {" · "}
                {includeStaff ? "Staff accounts included" : "Staff accounts excluded from activity"}
              </p>
            </div>
            <div className="flex items-center gap-4">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <Switch checked={includeStaff} onCheckedChange={(checked) => setIncludeStaff(Boolean(checked))} />
                Include staff
              </label>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void refresh(includeStaff)}>
                <RefreshCwIcon className={cn(busy && "animate-spin motion-reduce:animate-none")} />
                Refresh
              </Button>
            </div>
          </div>
          {report && (
            <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-2 text-sm">
              <a className="hover:text-foreground underline underline-offset-4" href="#accounts">Accounts</a>
              <a className="hover:text-foreground underline underline-offset-4" href="#activity">Conversations and downloads</a>
            </div>
          )}
        </header>

        {error && (
          <p role="alert" className="border-destructive/40 text-destructive rounded-lg border px-4 py-3 text-sm">
            {error}
          </p>
        )}

        {!report && !error && <LoadingState />}

        {report && summary && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Participants" value={String(summary.participants)} detail={`${summary.active_30d} active in 30 days`} />
              <Stat label="Active, last 7 days" value={String(summary.active_7d)} detail={`of ${summary.participants} participants`} />
              <Stat
                label="Questions, last 7 days"
                value={String(summary.questions_7d)}
                detail={`${summary.questions_total} since the start`}
              />
              <Stat
                label="Arabic questions"
                value={summary.arabic_pct == null ? "—" : `${summary.arabic_pct}%`}
                detail="of all questions"
              />
              <Stat
                label="Median response"
                value={summary.median_response_s == null ? "—" : `${summary.median_response_s} s`}
                detail={
                  summary.p95_response_s == null
                    ? `Target ≤ ${RESPONSE_TARGET_S} s`
                    : `Slowest 5%: ${summary.p95_response_s} s · target ≤ ${RESPONSE_TARGET_S} s`
                }
                tone={slow ? "warn" : undefined}
              />
              <Stat
                label="Answered successfully"
                value={summary.success_pct == null ? "—" : `${summary.success_pct}%`}
                detail="of questions asked"
              />
              <Stat label="AI cost, last 7 days" value={formatUsd(summary.cost_7d_usd)} detail={`${formatUsd(summary.cost_total_usd)} in total`} />
              <Stat
                label="Feedback"
                value={String(summary.feedback_total)}
                detail={summary.average_rating == null ? "No ratings yet" : `Average rating ${summary.average_rating} / 5`}
              />
            </div>

            <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
              <Panel title="Questions per week" description="Last 12 weeks. Hover or focus a bar for active users.">
                <WeeklyChart weeks={report.weekly} />
              </Panel>
              <Panel title="What people ask about" description="Approximate: grouped by keywords in each question and its analysis.">
                <TopicBars topics={report.topics} risk={report.risk} />
              </Panel>
            </div>

            <div id="accounts" className="scroll-mt-4">
              <Panel title="Accounts" description="Contact details are removed after 30 days without use; the participant code stays.">
                <AccountsTable accounts={report.accounts} now={now} />
              </Panel>
            </div>

            <ResearchActivity includeStaff={includeStaff} authToken={authToken} />
          </>
        )}
      </div>
    </main>
  );
}
