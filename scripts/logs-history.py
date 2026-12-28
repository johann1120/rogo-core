import argparse
import datetime
import json
import os
import re
import subprocess
import time
import urllib.parse


def utc(ns):
    stamp = datetime.datetime.fromtimestamp(ns / 1e9, datetime.timezone.utc)
    return stamp.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def fetch(url, params, authorized=False):
    token = os.environ.get("ROGO_API_TOKEN", "") if authorized else ""
    if token and not re.fullmatch(r"[a-zA-Z0-9._~+/=-]+", token):
        raise SystemExit("Invalid API token")
    headers = "Authorization: Bearer " + token if token else ""
    command = ["curl", "-fsSG", "--max-time", "60", url]
    for key, value in params.items():
        command.extend(["--data-urlencode", f"{key}={value}"])
    if headers:
        command.extend(["-H", "@-"])
    result = subprocess.run(command, input=headers, capture_output=True, text=True)
    if result.returncode:
        return None
    try:
        body = json.loads(result.stdout)
        return body.get("data") if isinstance(body, dict) else None
    except ValueError:
        return None


def collect(args, end):
    start, limit, seen = args.start, 2000, set()
    query = ('{stack="rogo",project=' + json.dumps(args.project) +
             '} |= "repository.history" |= ' + json.dumps(args.id))
    while start <= end:
        page = fetch(args.loki + "/loki/api/v1/query_range", {
            "query": query, "start": start, "end": end, "limit": limit, "direction": "FORWARD",
        })
        if not isinstance(page, dict) or not isinstance(page.get("result"), list):
            raise SystemExit("Loki unavailable or returned an invalid page. Coverage incomplete.")
        count, last = 0, start
        for stream in page["result"]:
            for ts, line, *_ in stream["values"]:
                count += 1
                last = max(last, int(ts))
                if (ts, line) in seen:
                    continue
                seen.add((ts, line))
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(row, dict) or row.get("msg") != "repository.history":
                    continue
                event = row.get("history")
                keys = ["boardId", "developmentBoardId"] if args.kind == "board" else [args.kind + "Id"]
                if not isinstance(event, dict) or not any(event.get(k) == args.id for k in keys):
                    continue
                if event.get("customerId"):
                    if "action" in event:
                        event["nextAction"] = event.pop("action")
                    yield int(ts), {"at": utc(int(ts)), **event}
        if count < limit:
            return
        if last == start:
            if limit == 5000:
                raise SystemExit("Loki page saturated at one timestamp. Coverage incomplete.")
            limit = 5000
        else:
            start = last
            limit = 2000


def access(args, customer, owner=None, repository=None):
    url = args.api + "/api/agent-trace/questions/" + urllib.parse.quote(customer, safe="")
    data = fetch(url, {"owner": owner, "repositoryId": repository} if owner else {}, authorized=True)
    if not isinstance(data, dict) or data.get("customerId") != customer:
        return None
    return data


def summarize(events, kind, end):
    if not events:
        return {"result": "unobserved", "nextAction": "check access, retention, connector health and coverage with logs connection <id> or logs board <id>"}
    idle = {row["attemptId"] for row in events
            if row.get("attemptId") and row["stage"] == "attempt"
            and row["result"] == "skipped" and row.get("cause") == "no_change"}
    meaningful = [row for row in events if row.get("attemptId") not in idle
                  and not (row["stage"] == "eligibility" and row.get("cause") == "status")]
    last = meaningful[-1] if meaningful else events[-1]
    attempts = {row["attemptId"] for row in meaningful if row.get("attemptId")}
    if kind == "question" and not attempts:
        attempts = {row.get("streamId", row["at"]) for row in events
                    if row["stage"] == "question" and row["result"] == "started"}
    summary = {"result": last["result"], "nextAction": last.get("nextAction", "none"),
               "attempts": len(attempts), "stage": last["stage"], "operation": last["operation"]}
    for key in ("cause", "completed", "pending", "outcome", "retryCount", "nextCheck", "eligibleAt"):
        if key in last:
            summary[key] = last[key]
    active = {}
    last_done = None
    terminal = "attempt" if kind == "ticket" else "question"
    identity = "attemptId" if kind == "ticket" else "questionId"
    completed = set()
    for row in events:
        key = tuple(row.get(k) for k in ("attemptId", "questionId", "sessionId", "callId", "stage", "operation"))
        if row["result"] == "started":
            if row["stage"] == terminal:
                completed.discard(row.get(identity))
            active[key] = row
            continue
        active.pop(key, None)
        last_done = row["operation"]
        if row["stage"] == terminal and row.get(identity) and row["operation"] not in ("register", "cancel"):
            completed.add(row[identity])
        if row.get(identity) == last.get(identity) and row["result"] in ("failed", "refused"):
            summary.setdefault("firstFailure", {k: row[k] for k in (
                "stage", "operation", "cause", "repositoryId", "sessionId", "callId", "boardId",
                "itemId", "columnId", "columnIds", "errorCode", "providerRequestId",
            ) if k in row})
    if active:
        summary["missingTerminal"] = [{
            "operation": row["operation"], "sessionId": row.get("sessionId"), "callId": row.get("callId"),
            "openMs": max(0, int(end / 1e6 - datetime.datetime.fromisoformat(row["at"].replace("Z", "+00:00")).timestamp() * 1000)),
        } for row in active.values()]
        if any(row.get(identity) == last.get(identity) and row.get(identity) not in completed for row in active.values()):
            summary.update(result="pending_or_interrupted", nextAction="check session or sweep", lastCompleted=last_done)
    return summary


def render(obj):
    return " ".join(k + "=" + json.dumps(v, separators=(",", ":")) for k, v in obj.items())


def main():
    parser = argparse.ArgumentParser()
    for key in ("loki", "api", "project", "kind", "id"):
        parser.add_argument(key)
    parser.add_argument("start", type=int)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--expand", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.:-]+", args.id):
        parser.error("invalid identifier")
    end = time.time_ns()
    rows = sorted(collect(args, end), key=lambda pair: pair[0])
    allowed, events, details = {}, [], {}
    for _, event in rows:
        customer = event["customerId"]
        if customer not in allowed:
            allowed[customer] = access(args, customer) is not None
        if not allowed[customer]:
            continue
        events.append(event)
        owner = event.get("sessionId")
        if args.expand and owner and owner not in details:
            details[owner] = access(args, customer, owner, event.get("repositoryId")) or {"reason": "access unavailable or trace expired"}
    report = {"summary": summarize(events, args.kind, end),
              "window": {"from": utc(args.start), "through": utc(end), "project": args.project},
              "timeline": events}
    if args.expand:
        report["details"] = details
    if args.json:
        print(json.dumps(report))
    else:
        print(render(report["summary"]))
        print(render(report["window"]))
        for event in events:
            print(render(event))
        if details:
            print(render(details))


if __name__ == "__main__":
    main()
