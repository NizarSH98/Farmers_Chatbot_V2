"use client";

import { ArrowRightIcon, BookOpenIcon, ChevronDownIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { loadAuthSession } from "@/lib/auth";
import { AdminNav } from "./admin-nav";

const LOCAL_AUTH = process.env.NEXT_PUBLIC_LOCAL_AUTH === "true";

type Release = {
  id: string;
  version: string;
  state: string;
  projection_state?: string;
  evidence_points?: number;
  entity_points?: number;
  active_scopes?: string[];
};

type Proposal = {
  id: string;
  base_release_id: string;
  record_type: string;
  record_id: string;
  operation: string;
  state: string;
  patch_json: Record<string, unknown>;
};

type Neighborhood = {
  release_id: string;
  entities: unknown[];
  paths: unknown[];
};

const panelClass = "bg-card min-w-0 rounded-xl border p-4 sm:p-5";
const selectClass = "bg-background h-9 w-full rounded-lg border border-input px-2.5 text-sm";

async function authToken(): Promise<string> {
  if (LOCAL_AUTH) return "local-development";
  const session = await loadAuthSession();
  if (!session?.csrf_token) throw new Error("Administrator sign-in is required.");
  return session.csrf_token;
}

/** Knowledge release, graph inspection, and editor-review administration. */
export default function KnowledgeAdminPage() {
  const [releases, setReleases] = useState<Release[]>([]);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [query, setQuery] = useState("");
  const [neighborhood, setNeighborhood] = useState<Neighborhood | null>(null);
  const [recordType, setRecordType] = useState("claim");
  const [recordId, setRecordId] = useState("");
  const [operation, setOperation] = useState("update");
  const [patchText, setPatchText] = useState("{}");
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const token = await authToken();
      const [releaseResult, proposalResult] = await Promise.all([
        apiFetch<{ releases: Release[] }>("/v1/admin/knowledge/releases", token),
        apiFetch<{ proposals: Proposal[] }>("/v1/editor/knowledge/proposals", token)
      ]);
      setReleases(releaseResult.releases);
      setProposals(proposalResult.proposals);
      setLoaded(true);
      setMessage(undefined);
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Knowledge records could not be loaded.", error: true });
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const activeRelease = releases.find((release) => release.active_scopes?.includes("pilot"));
  const pendingProposals = proposals.filter((proposal) => proposal.state === "proposed").length;

  const inspectGraph = async () => {
    if (!query.trim()) return;
    setBusy(true);
    try {
      const token = await authToken();
      setNeighborhood(
        await apiFetch<Neighborhood>(
          `/v1/admin/knowledge/neighborhood?query=${encodeURIComponent(query)}&hops=2`,
          token
        )
      );
      setMessage(undefined);
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Graph lookup failed.", error: true });
    } finally {
      setBusy(false);
    }
  };

  const propose = async () => {
    if (!activeRelease || !recordId.trim()) return;
    setBusy(true);
    try {
      const patch = JSON.parse(patchText) as Record<string, unknown>;
      const token = await authToken();
      await apiFetch("/v1/editor/knowledge/proposals", token, {
        method: "POST",
        body: JSON.stringify({
          base_release_id: activeRelease.id,
          record_type: recordType,
          record_id: recordId.trim(),
          operation,
          patch
        })
      });
      setRecordId("");
      setPatchText("{}");
      await refresh();
      setMessage({ text: "Proposal submitted for review." });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Proposal could not be recorded.", error: true });
      setBusy(false);
    }
  };

  const reject = async (proposalId: string) => {
    if (!window.confirm("Reject this proposal?")) return;
    setBusy(true);
    try {
      const token = await authToken();
      await apiFetch(`/v1/admin/knowledge/proposals/${encodeURIComponent(proposalId)}/review`, token, {
        method: "POST",
        body: JSON.stringify({ state: "rejected", review_note: "Rejected in the RAISE editor UI." })
      });
      await refresh();
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : "Proposal review failed.", error: true });
      setBusy(false);
    }
  };

  return (
    <main dir="ltr" className="bg-background text-foreground min-h-svh">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
        <AdminNav active="knowledge" />
        <header className="bg-card flex flex-wrap items-center justify-between gap-5 rounded-2xl border p-5 sm:p-7">
          <div className="flex items-start gap-4">
            <div className="bg-primary/10 text-primary grid size-11 shrink-0 place-items-center rounded-xl">
              <BookOpenIcon className="size-5" />
            </div>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Knowledge admin</h1>
              <p className="text-muted-foreground mt-1 max-w-xl text-sm">
                Review the guidance RAISE can draw from when answering farmers and track proposed changes to that guidance.
              </p>
            </div>
          </div>
          <Link href="/admin/usage" className={buttonVariants({ size: "lg" })}>
            View pilot usage <ArrowRightIcon />
          </Link>
        </header>

        {message && (
          <p className={message.error ? "border-destructive/40 text-destructive rounded-lg border p-3 text-sm" : "bg-muted rounded-lg p-3 text-sm"}
            role={message.error ? "alert" : "status"}>
            {message.text}
          </p>
        )}

        <dl className="grid gap-3 sm:grid-cols-3">
          <div className={panelClass}>
            <dt className="text-muted-foreground text-xs font-medium">Active pilot release</dt>
            <dd className="mt-2 truncate text-lg font-semibold" title={activeRelease?.id}>
              {activeRelease?.version || activeRelease?.id || (loaded ? "None assigned" : "?")}
            </dd>
          </div>
          <div className={panelClass}>
            <dt className="text-muted-foreground text-xs font-medium">Knowledge versions</dt>
            <dd className="mt-2 text-xl font-semibold tabular-nums">{loaded ? releases.length : "?"}</dd>
          </div>
          <div className={panelClass}>
            <dt className="text-muted-foreground text-xs font-medium">Proposals awaiting review</dt>
            <dd className="mt-2 text-xl font-semibold tabular-nums">{loaded ? pendingProposals : "?"}</dd>
          </div>
        </dl>

        <section className={panelClass} aria-busy={busy}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Knowledge versions</h2>
              <p className="text-muted-foreground mt-1 text-sm">See which version is active and whether it is ready for search.</p>
            </div>
            <Button type="button" variant="outline" disabled={busy} onClick={() => void refresh()}>
              <RefreshCwIcon /> Refresh
            </Button>
          </div>
          {!loaded && !message?.error && <p role="status" className="text-muted-foreground mt-4 text-sm">Loading knowledge records?</p>}
          {loaded && releases.length === 0 && (
            <p className="text-muted-foreground bg-muted/45 mt-4 rounded-lg p-3 text-sm">No knowledge versions were returned.</p>
          )}
          {releases.length > 0 && (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[580px] text-sm">
                <thead className="text-muted-foreground text-start text-xs">
                  <tr className="border-b">
                    <th scope="col" className="px-3 py-2 text-start font-medium">Version</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">Status</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">Search index</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">Evidence / entities</th>
                    <th scope="col" className="px-3 py-2 text-start font-medium">Active in</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {releases.map((release) => (
                    <tr key={release.id} className="hover:bg-muted/35">
                      <td className="px-3 py-3">
                        <span className="block font-medium">{release.version || release.id}</span>
                        {release.version && <code className="text-muted-foreground text-xs">{release.id}</code>}
                      </td>
                      <td className="px-3 py-3"><Badge variant="outline">{release.state}</Badge></td>
                      <td className="px-3 py-3">{release.projection_state || "?"}</td>
                      <td className="px-3 py-3 tabular-nums">{release.evidence_points ?? "?"} / {release.entity_points ?? "?"}</td>
                      <td className="px-3 py-3">
                        {release.active_scopes?.length ? <Badge variant="secondary">{release.active_scopes.join(", ")}</Badge> : "?"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="grid items-start gap-4 lg:grid-cols-2">
          <section className={panelClass}>
            <h2 className="text-lg font-semibold">Inspect related guidance</h2>
            <p className="text-muted-foreground mt-1 text-sm">Look up a topic in the active pilot version and see the approved connections in the knowledge graph.</p>
            <form className="mt-4 flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void inspectGraph(); }}>
              <label className="grid min-w-0 flex-1 gap-1 text-sm">
                Topic
                <Input className="h-9" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Potato irrigation" maxLength={500} />
              </label>
              <Button type="submit" size="lg" disabled={busy || !activeRelease || !query.trim()}><SearchIcon /> Look up</Button>
            </form>
            {loaded && !activeRelease && <p className="text-muted-foreground mt-2 text-xs">This lookup requires an active pilot release.</p>}
            {neighborhood && (
              <div className="bg-muted/45 mt-4 rounded-lg p-3">
                <p className="text-sm">{neighborhood.entities.length} matching topics ? {neighborhood.paths.length} approved connections</p>
                <details className="mt-2">
                  <summary className="cursor-pointer text-sm font-medium">Graph details</summary>
                  <pre className="bg-background mt-2 max-h-80 overflow-auto rounded-lg p-2 text-xs whitespace-pre-wrap break-words">{JSON.stringify(neighborhood, null, 2)}</pre>
                </details>
              </div>
            )}
          </section>

          <section className={panelClass}>
            <h2 className="text-lg font-semibold">Proposals</h2>
            <p className="text-muted-foreground mt-1 text-sm">Proposals are reviewed before they can be included in a future knowledge version.</p>
            {loaded && proposals.length === 0 && <p className="text-muted-foreground bg-muted/45 mt-4 rounded-lg p-3 text-sm">No proposals yet.</p>}
            {proposals.length > 0 && (
              <ul className="mt-3 divide-y">
                {proposals.map((proposal) => (
                  <li key={proposal.id} className="py-3">
                    <details>
                      <summary className="cursor-pointer break-words text-sm font-medium">
                        {proposal.record_type} ? {proposal.record_id}{" "} <Badge variant="outline">{proposal.state}</Badge>
                      </summary>
                      <p className="text-muted-foreground mt-2 text-xs">{proposal.operation} ? Base {proposal.base_release_id}</p>
                      <pre className="bg-muted mt-2 max-h-56 overflow-auto rounded-lg p-2 text-xs whitespace-pre-wrap break-words">{JSON.stringify(proposal.patch_json, null, 2)}</pre>
                      {proposal.state === "proposed" && (
                        <Button className="mt-2" type="button" variant="destructive" disabled={busy} onClick={() => void reject(proposal.id)}>Reject proposal</Button>
                      )}
                    </details>
                  </li>
                ))}
              </ul>
            )}
            <details className="group mt-4 border-t pt-3">
              <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                Create a proposal <ChevronDownIcon className="text-muted-foreground size-4 group-open:rotate-180" />
              </summary>
              {activeRelease ? (
                <form className="mt-3 grid gap-3" onSubmit={(event) => { event.preventDefault(); void propose(); }}>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="grid gap-1 text-sm">
                      Record type
                      <select className={selectClass} value={recordType} onChange={(event) => setRecordType(event.target.value)}>
                        <option value="document">Document</option><option value="claim">Claim</option>
                        <option value="relation">Relation</option><option value="translation">Translation</option>
                      </select>
                    </label>
                    <label className="grid gap-1 text-sm">
                      Change
                      <select className={selectClass} value={operation} onChange={(event) => setOperation(event.target.value)}>
                        <option value="create">Create</option><option value="update">Update</option><option value="retire">Retire</option>
                      </select>
                    </label>
                  </div>
                  <label className="grid gap-1 text-sm">
                    Stable record ID
                    <Input value={recordId} onChange={(event) => setRecordId(event.target.value)} required />
                  </label>
                  <label className="grid gap-1 text-sm">
                    Change details (JSON)
                    <Textarea className="min-h-24 font-mono" value={patchText} onChange={(event) => setPatchText(event.target.value)} />
                  </label>
                  <Button className="w-fit" type="submit" disabled={busy || !recordId.trim()}>Submit for review</Button>
                </form>
              ) : (
                <p className="text-muted-foreground mt-3 text-sm">Proposals require an active pilot release as their starting point.</p>
              )}
            </details>
          </section>
        </div>
      </div>
    </main>
  );
}
