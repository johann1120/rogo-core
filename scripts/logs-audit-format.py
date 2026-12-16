# `pnpm logs audit <id>`'s renderer (scripts/logs.sh, `audit`): Loki query_range responses on
# stdin — one or more JSON documents back to back, one per page — rendered oldest first as
#
#   <HH:MM:SS> <type> <activityType> <record id> [panel tag] <detail>
#
# so a step reads as one block: started, delivered, rejected, decided, checked, finished. A line
# seen on two pages (a page starts at the last one's final timestamp) is shown once. A document
# `{"cut": {"pages": P}}` says the pager stopped before the end: the newest lines are then the
# ones not shown, and the output says so.
#
# Its own file so it can be fed a fixture without a stack:
#   python3 scripts/logs-audit-format.py < page.json

import datetime
import json
import signal
import sys

signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # `| head` closes the pipe: die quietly

# How many ids one list on a line names before it counts the rest.
SHOWN = 6


def ids_of(values, total=None):
    """`a,b,c(+N)` — the first SHOWN of `values`, and how many more there were."""
    values = [str(v) for v in (values or [])]
    count = total if isinstance(total, int) and total >= len(values) else len(values)
    shown = ",".join(values[:SHOWN])
    more = count - min(len(values), SHOWN)
    return shown + (f"(+{more})" if more > 0 else "")


def reason_of(p):
    return " — " + str(p["reason"]).replace("\n", " ")[:160] if p.get("reason") else ""


def calls_of(name, entries, label):
    """`contradicts=2[a:fixed,b:none]` — a judge round's calls with what became of each."""
    entries = entries or []
    total = len(entries)
    if total == 0:
        return ""
    shown = ",".join(str(e.get("obligationId", "?")) + ":" + str(e.get(label, "?")) for e in entries[:SHOWN])
    more = total - min(total, SHOWN)
    return f" {name}={total}[{shown}" + (f",+{more}" if more > 0 else "") + "]"


def detail_of(t, p):
    if t == "activity.started":
        return "attempt=" + str((p.get("temporal") or {}).get("attempt")) + " fn=" + str(p.get("activityFn"))
    if t == "activity.finished":
        return (
            str(p.get("status"))
            + (" " + str(p.get("errorType")) if p.get("errorType") else "")
            + " "
            + str(p.get("durationMs"))
            + "ms"
            + (" type=" + str(p.get("failureType")) if p.get("failureType") else "")
            + (" nonRetryable" if p.get("nonRetryable") is True else "")
            + (" — " + str(p.get("failureMessage")).replace("\n", " ") if p.get("failureMessage") else "")
        )
    if t == "ticket.opened":
        return str(p.get("kind")) + " " + str(p.get("ticketId"))
    if t == "ticket.resolved":
        return str(p.get("outcome")) + " open " + str(p.get("openForMs")) + "ms"
    if t == "documents.delivered":
        ids = ",".join(x.get("id", "?") + "/" + x.get("severity", "?")[0] for x in p.get("delivered", []))
        return (
            str(p.get("mode"))
            + " "
            + ids
            + (" truncated=" + ",".join(p.get("truncated", [])) if p.get("truncated") else "")
            + (" fallback=" + p["fallbackReason"] if p.get("fallbackReason") else "")
        )
    if t == "submit.rejected":
        issues = ",".join((i.get("path") or "(payload)") + ":" + i.get("code", "?") for i in (p.get("issues") or []))
        detail = "#" + str(p.get("attempt")) + " " + str(p.get("layer")) + "/" + str(p.get("kind")) + " " + str(p.get("submitTool"))
        if issues:
            detail += " " + issues
        if p.get("codes"):
            detail += " codes=" + ",".join(str(c) for c in p["codes"])
        if p.get("obligationIds"):
            detail += " obligations=" + ids_of(p["obligationIds"], p.get("obligationIdsTotal"))
        return detail + reason_of(p)
    if t == "gate.decided":
        detail = str(p.get("decision")) + (" " + str(p.get("denyKind")) if p.get("denyKind") else "")
        rows_v = p.get("documentConformance") or []
        if rows_v:
            detail += " rows=" + ",".join(
                r.get("documentId", "?") + ":" + r.get("status", "?") + "/" + r.get("verified", "?") for r in rows_v
            )
        return detail + reason_of(p)
    if t == "review.decided":
        detail = str(p.get("verdict")) + " by " + str(p.get("by"))
        if p.get("cycle") is not None:
            detail += " cycle=" + str(p["cycle"])
        if p.get("reviewedActivityType"):
            detail += " of " + str(p["reviewedActivityType"])
        detail += " comments=" + str(p.get("commentCount")) + " evidence=" + str(p.get("evidenceCount"))
        a = p.get("attestations")
        if isinstance(a, dict):
            detail += (
                " attest: confirmed="
                + str(a.get("confirmed"))
                + " (no reason "
                + str(a.get("confirmedWithoutReason"))
                + ") disputed="
                + str(a.get("disputed"))
            )
            if a.get("memberDisputesConfirmed") is not None:
                detail += " member disputes overruled=" + str(a["memberDisputesConfirmed"])
        return detail + reason_of(p)
    if t == "ready_check.completed":
        detail = (
            "asked="
            + str(p.get("asked"))
            + " must="
            + str(p.get("mustAsked"))
            + " confirmed="
            + str(p.get("confirmed"))
            + " changed="
            + str(p.get("changed"))
            + " unanswered="
            + str(p.get("unanswered"))
        )
        if p.get("turns") != 1:
            detail += " turns=" + str(p.get("turns"))
        if p.get("changedRefs"):
            detail += " changed:" + ids_of(p["changedRefs"], p.get("changed"))
        return detail
    if t == "obligation.judged":
        counts = p.get("counts") or {}
        detail = "round " + str(p.get("round")) + " calls=" + str(p.get("calls"))
        if p.get("exchange"):
            detail += " " + str(p["exchange"])
        if p.get("interrupted"):
            detail += " interrupted"
        if counts.get("supports"):
            detail += " supports=" + str(counts["supports"]) + "[" + ids_of(p.get("supports"), counts["supports"]) + "]"
        detail += calls_of("contradicts", p.get("contradicts"), "reply")
        detail += calls_of("unsupported", p.get("unsupported"), "reply")
        detail += calls_of("not_checked", p.get("notChecked"), "reason")
        detail += calls_of("dropped", p.get("dropped"), "reply")
        return detail
    return json.dumps(p, separators=(",", ":"))[:160]


def tag_of(subj):
    panel = subj.get("panel") if isinstance(subj.get("panel"), dict) else {}
    if panel.get("role") == "member":
        return "[" + str(panel.get("key") or "member") + "]"
    if panel.get("role") == "consolidator":
        return "[consolidate]"
    return ""


def documents(text):
    """Every JSON document in `text`, back to back."""
    decoder = json.JSONDecoder()
    i, n = 0, len(text)
    while i < n:
        while i < n and text[i].isspace():
            i += 1
        if i >= n:
            break
        try:
            obj, end = decoder.raw_decode(text, i)
        except ValueError:
            break
        yield obj
        i = end


def main():
    rows = {}
    cut = None
    for doc in documents(sys.stdin.read()):
        if not isinstance(doc, dict):
            continue
        if isinstance(doc.get("cut"), dict):
            cut = doc["cut"]
            continue
        for s in (doc.get("data") or {}).get("result", []):
            for ts_ns, line in s.get("values", []):
                if (ts_ns, line) in rows:
                    continue
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                ts = datetime.datetime.fromtimestamp(int(ts_ns) / 1e9, datetime.timezone.utc).strftime("%H:%M:%S")
                subj = o.get("subject") or {}
                t = o.get("type", "?")
                rec = str(subj.get("activityRecordId") or subj.get("ownerFeature") or "-")
                rows[(ts_ns, line)] = (
                    int(ts_ns),
                    ts,
                    t,
                    str(subj.get("activityType") or "-"),
                    rec[:8],
                    tag_of(subj),
                    detail_of(t, o.get("payload") or {}),
                )
    ordered = sorted(rows.values(), key=lambda row: row[0])
    if not ordered:
        print("(no audit lines for this id in the window — widen with --since=7d)")
    for _, ts, t, at, rec, tag, detail in ordered:
        print(f"{ts} {t:<22} {at:<24} {rec} " + (tag + " " if tag else "") + detail)
    if cut is not None:
        print(
            f"(stopped after {cut.get('pages')} pages, {len(ordered)} lines shown — the NEWEST lines "
            "in the window are not; narrow it with --since)"
        )


main()
