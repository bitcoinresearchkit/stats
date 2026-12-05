#!/usr/bin/python3
"""Pull Bitview's traffic from Cloudflare's GraphQL Analytics API into data/, then commit and push.

Run every hour by a LaunchAgent, from the repo, as `git show HEAD:pull.py | python3 -I -`: only committed code runs, and this
file imports nothing local so that stays true.

Only counts reach the disk, per day or per hour, by dimensions that can't point to a
person: each request path is mapped in memory to its route (see Routes), and no IP, raw user agent, referrer, ASN,
query string or account id is ever stored.

Only the public hosts count: the ones Bitview's home page names and every host their tunnels serve (bitview.space,
mcp.bitview.space, stats.bitview.space), not the development hosts that share the zone. Only the sampled per-request data (SAMPLED, ~31 days) and the firewall events
can be filtered by host, so they give every number they can, and a day records the hosts it counts as "hosts". The
daily rollups count the whole zone: they give a day's unique IPs and IP classes (ZONE_ONLY), which nothing else has, and
every field of the days older than the sampled window.

Each run writes data/now.json: when it ran, the last complete hour, the public hosts, and the status of the tunnels
serving the zone.

Per UTC day D, "final" meaning D ended over an hour ago:
  D final, inside the sampled window, its "hosts" not the public ones -> pulled whole for the public hosts: totals,
                                                    hours, DIMENSIONS, origin times and routes (lookups
                                                    counted, the rest paged); newest first
  D final, inside the sampled window, "hosts" the public ones         -> skipped: a final day doesn't change
  D not final                                 -> its complete hours pulled for the public hosts, rewritten each run
  D inside the daily window (~1 year)         -> ZONE_ONLY rewritten each run; a day without "hosts" also gets its totals
                                                 and their breakdowns (MAPS) from there, for the whole zone
  D inside the firewall window (~30 days)     -> firewall events per hour, and by action, feature and rule, rewritten
                                                 each run for the public hosts, 0 when none
  D older than Cloudflare keeps               -> kept as stored, never touched
  run stops midway (error, Mac asleep)        -> each day is saved as soon as it's pulled; the next run commits it
  origin moved (code landed elsewhere)        -> the data commits are rebased onto it, then pushed
  push fails (offline)                        -> the commit stays local and goes out with the next run's push
  Cloudflare or network error                 -> exit non-zero with the message (launchd's log)
"""
import json, re, subprocess, sys, urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from xml.etree import ElementTree

REPO = Path.cwd()  # the checkout: the LaunchAgent pipes HEAD's pull.py in, so uncommitted edits never run
INVENTORY_START, INVENTORY_END = "<!-- inventory: written by pull.py -->", "<!-- end of inventory -->"
DATA = REPO / "data"
ZONE = "bitview.space"
SITE = f"https://{ZONE}"
CF = "https://api.cloudflare.com/client/v4"
CF_LOGIN = Path.home() / "Library/Preferences/cloudflare/config/default.json"
PAGE = 10000  # the most rows Cloudflare returns per query
ALIASES = 25  # aliased queries per request: 30 pass, 60 are refused as too many nodes
DAILY, SAMPLED, FIREWALL = "httpRequests1dGroups", "httpRequestsAdaptiveGroups", "firewallEventsAdaptive"
# The only datasets this script queries; besides them it reads the zone's DNS names and its tunnels' status and hosts.
READ = {("zone", DAILY), ("zone", SAMPLED), ("zone", FIREWALL)}

# What this repository does with each field Cloudflare offers: (what, mark, how or why, field names). Every field of the
# datasets that record visitors lands in one row by name (see field_name); the last row takes the rest. Rows no such
# dataset has are left out.
POLICY = (
    ("Requests, bandwidth, cached share, page views, unique IPs", "published", "Totals per day, and per hour but for unique IPs.",
     {"requests", "bytes", "cachedRequests", "cachedBytes", "pageViews", "uniques", "count", "edgeResponseBytes"}),
    ("Country", "published", "Daily counts per country.", {"clientCountryName", "countryName"}),
    ("Status code", "published", "Counts per code, per day and per hour.", {"edgeResponseStatus"}),
    ("Firewall event", "published", "Counts per hour, and per day by action, by security feature and by rule name.",
     {"action", "source", "description"}),
    ("Origin response time", "published", "The median and the 95th percentile, per day and per hour.",
     {"originResponseDurationMs", "originResponseDurationMsP50", "originResponseDurationMsP95"}),
    ("Browser", "published", "Daily counts per browser family, without version.", {"uaBrowserFamily", "userAgentBrowser"}),
    ("Operating system", "published", "Daily counts per system, without version.", {"userAgentOS"}),
    ("Device type", "published", "Daily counts: desktop, mobile, tablet.", {"clientDeviceType", "deviceType"}),
    ("Verified bot", "published", "Daily counts per Cloudflare bot category.", {"verifiedBotCategory"}),
    ("IP reputation class", "published", "Daily counts per Cloudflare class (search engine, Tor…), never the IP.", {"ipType", "clientIPClass"}),
    ("Content type", "published", "Daily counts per type.", {"edgeResponseContentTypeName"}),
    ("Cache status", "published", "Daily counts per status.", {"cacheStatus"}),
    ("HTTP version", "published", "Daily counts per version.", {"clientHTTPProtocol", "clientRequestHTTPProtocol"}),
    ("TLS version", "published", "Daily counts per version.", {"clientSSLProtocol"}),
    ("Cloudflare location", "published", "Daily counts per Cloudflare data center.", {"coloCode", "coloName", "edgeColoName"}),
    ("Day, sample rate", "published", "Every count is per UTC day or hour, with Cloudflare's sample rate.", {"date", "sampleInterval"}),
    ("Time", "grouped", "Reduced to the hour for totals, status codes, firewall events and origin times; everything else "
     "is per day.",
     {"datetime", "datetimeHour"}),
    ("Host", "grouped", "Only Bitview's public hosts are counted, where Cloudflare can tell hosts apart: the ones its "
     "home page names and the others their servers answer for. Development hosts are left out.", {"clientRequestHTTPHost", "requestHost"}),
    ("Path", "grouped", "Reduced to its route: the API template from openapi.json, or a first folder the sitemap or home "
     "page names, else (other). A path holds the address, transaction or search someone looked up.",
     {"clientRequestPath", "requestPath"}),
    ("IP address", "not published", "Identifies a person or a household.",
     {"clientIP", "sourceIP", "ip", "destinationIP", "originIP", "upstreamIP"}),
    ("Device model, email sender, user id", "not published", "Point to one person or one device.",
     {"deviceModel", "deviceVendor", "headerFrom", "fraudUserId"}),
    ("Full user agent", "not published", "Detailed enough to single out one browser.", {"userAgent"}),
    ("Network (ASN)", "not published", "On a small network it points to a person or a company.", {"clientAsn", "clientASNDescription"}),
    ("Query string", "not published", "Holds what people looked up.", {"clientRequestQuery"}),
    ("Referring site and page", "not published", "Where someone came from. Counts by host were published until 2026-11-17, "
     "from Web Analytics, which was then turned off; those counts are now deleted.", {"clientRefererHost", "refererHost", "clientRefererPath", "clientRefererQuery", "refererPath"}),
    ("Page address in Web Analytics", "not published", "The full address of a page someone viewed, which holds what they "
     "looked up. Web Analytics was deleted on 2026-11-17; its records could still be read right after, and Cloudflare "
     "doesn't document whether deleting drops them.", {"url", "pageUrl", "urlPath", "urlParams", "largestContentfulPaintPath", "largestContentfulPaintObjectPath",
     "cumulativeLayoutShiftPath", "firstInputDelayPath", "interactionToNextPaintPath"}),
    ("Request and session ids", "not published", "Tie a record to one request or one visitor.",
     {"rayName", "originatorRayName", "sessionId", "sessionIdHash", "apiGatewayMatchedSessionIdentifier", "messageId"}),
    ("Minutes", "not published", "Hours at most: on a quiet minute, a breakdown can single out one visit.",
     {"datetimeMinute", "datetimeFiveMinutes", "datetimeFifteenMinutes", "datetimeHalfOfHour"}),
    ("Everything else", "not published", "Not read: browser and system versions, security rules and "
     "their matches, performance timings, and fields of other Cloudflare features.", set()),
)

# Breakdowns of the daily rollups (a year back, the whole zone): stored key -> (map, its dimension, its count).
MAPS = {
    "countries": ("countryMap", "clientCountryName", "requests"),
    "status": ("responseStatusMap", "edgeResponseStatus", "requests"),
    "browsers": ("browserMap", "uaBrowserFamily", "pageViews"),
    "contentTypes": ("contentTypeMap", "edgeResponseContentTypeName", "requests"),
    "http": ("clientHTTPVersionMap", "clientHTTPProtocol", "requests"),
    "tls": ("clientSSLMap", "clientSSLProtocol", "requests"),
    "ipClasses": ("ipClassMap", "ipType", "requests"),
}
# The fields of a day only the whole zone's daily rollups have.
ZONE_ONLY = ("uniques", "ipClasses")
# A page view as the daily rollups count it: an HTML answer with status 200 (11-28: 550,307 against their 549,981).
VIEW = 'edgeResponseContentTypeName:"html", edgeResponseStatus:200'
# Served from cache, as the rollups count it: a cache hit (11-28: 1.48M against their 1.46M; revalidated isn't).
CACHED = "hit"
# A public day's breakdowns, from the sampled per-request data (a month back): stored key -> (dimension, filter),
# counted in requests, browsers in page views as the rollups count them.
DIMENSIONS = {
    "status": ("edgeResponseStatus", ""),
    "countries": ("clientCountryName", ""),
    "browsers": ("userAgentBrowser", VIEW),
    "contentTypes": ("edgeResponseContentTypeName", ""),
    "http": ("clientRequestHTTPProtocol", ""),
    "tls": ("clientSSLProtocol", ""),
    "os": ("userAgentOS", ""),
    "devices": ("clientDeviceType", ""),
    "bots": ("verifiedBotCategory", ""),
    "cache": ("cacheStatus", ""),
    "colos": ("coloCode", ""),
}
TOTALS = ("requests", "cachedRequests", "bytes", "cachedBytes", "pageViews")


def fetch(url, body=None, token=None):
    headers = {"User-Agent": "bitview-stats", "Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body else None
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (401, 403) and token:  # Cloudflare answers a revoked token 401, an unknown one 403
            raise Unauthorized(url) from None
        sys.exit(f"{url}: HTTP {e.code} {e.read()[:300].decode(errors='replace')}")


class Unauthorized(Exception):
    pass


def cloudflare_token():
    # The cf CLI's own login: running it refreshes the short-lived OAuth token when it has expired.
    subprocess.run(["cf", "auth", "whoami", "-q"], check=True, stdout=subprocess.DEVNULL)
    return json.loads(CF_LOGIN.read_text())["oauth_token"]


class Zone:
    def __init__(self):
        self.token = cloudflare_token()
        zones = self.api(f"{CF}/zones?name={ZONE}")["result"]
        if len(zones) != 1:
            sys.exit(f"Cloudflare: expected one zone named {ZONE}, found {len(zones)}")
        self.tag, self.account = zones[0]["id"], zones[0]["account"]["id"]
        records = self.api(f"{CF}/zones/{self.tag}/dns_records?per_page=5000")["result"]
        self.hosts = {r["name"] for r in records}
        self.tunnels = {}  # tunnel id -> the zone's hosts it serves, from their CNAMEs to <id>.cfargotunnel.com
        for r in records:
            if r["type"] == "CNAME" and r["content"].endswith(".cfargotunnel.com"):
                self.tunnels.setdefault(r["content"].split(".")[0], []).append(r["name"])

    def api(self, url, body=None):
        # A 401 or 403 means the cf login's token expired or was rotated by another cf run (one 11-17 pull failed that way
        # between two calls): read the login again, once.
        try:
            return json.loads(fetch(url, body, self.token))
        except Unauthorized:
            self.token = cloudflare_token()
        try:
            return json.loads(fetch(url, body, self.token))
        except Unauthorized:
            sys.exit(f"{url}: refused (401 or 403) with a freshly read cf login")

    def graphql(self, query):
        r = self.api(f"{CF}/graphql", {"query": query})
        if r.get("errors"):
            sys.exit("Cloudflare GraphQL: " + "; ".join(e["message"] for e in r["errors"]))
        return r["data"]

    def query(self, fields, account=False):
        """One GraphQL query on the zone (or its account); its result's fields by alias."""
        scope, key, tag = ("accounts", "accountTag", self.account) if account else ("zones", "zoneTag", self.tag)
        return self.graphql('{viewer{%s(filter:{%s:"%s"}){%s}}}' % (scope, key, tag, fields))["viewer"][scope][0]

    def datasets(self, account=False):
        """{dataset: {"notOlderThan": seconds, "fields": [...]}} for every dataset the plan enables on the zone (or its
        account), as Cloudflare's own settings list them."""
        kind = "AccountSettings" if account else "ZoneSettings"
        names = [f["name"] for f in self.graphql('{__type(name:"%s"){fields{name}}}' % kind)["__type"]["fields"]]
        settings = self.query("settings{%s}" % " ".join(f"{n}{{enabled notOlderThan availableFields}}" for n in names), account)
        return {n: {"notOlderThan": s["notOlderThan"], "fields": s["availableFields"]} for n, s in settings["settings"].items() if s and s["enabled"]}


def sample_interval(estimate, kept):
    """Cloudflare's sampled data scales each row's count up by its sample interval: the estimate over the requests it
    actually kept is the day's 1-in-N, 1 meaning every request was counted."""
    return round(estimate / kept, 2) if kept else 1


def breakdown(rows):
    """{"counts": {key: count}, "sampleInterval": N} from (key, count, sample interval) rows, zero counts left out."""
    counts, kept = {}, 0
    for k, n, interval in rows:
        if n:
            counts[str(k)] = counts.get(str(k), 0) + n
            kept += n / interval
    return {"counts": counts, "sampleInterval": sample_interval(sum(counts.values()), kept)}


class Routes:
    """Maps a request path to a public route template, so no looked-up value (address, txid, hash) is ever kept.

    Only what Bitview publishes is kept, as a request's path and even its status can carry whatever was typed (the
    site once answered 200 to any path). API paths take their template from openapi.json, the most literal one winning
    (/api/blocks/tip/height over /api/blocks/{height}). Any other path keeps only its first segment, when that is a
    section in sitemap.xml, an API root or a folder or file the home page refers to. Everything else is one bucket. The
    host is always a public one, the only ones queried.
    """

    OTHER = "(other)"

    def __init__(self, zone):
        spec = json.loads(fetch(f"{SITE}/openapi.json"))
        self.api = {}
        for p in spec["paths"]:
            segs = p.strip("/").split("/")
            self.api.setdefault(len(segs), []).append(segs)
        self.templates = [segs for group in self.api.values() for segs in group]
        self.api_roots = {segs[0] for group in self.api.values() for segs in group}
        locs = ElementTree.fromstring(fetch(f"{SITE}/sitemap.xml")).iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")
        sections = {loc.text.split("/")[3] for loc in locs}
        home = fetch(f"{SITE}/").decode()
        linked = set(re.findall(r"""["'`(]/([\w.-]+)[/"'`)]""", home))
        self.public = (sections | linked | self.api_roots) - {""}
        # The zone's hosts Bitview publishes: the ones its home page names (bitview.space, mcp.bitview.space).
        self.named = sorted(h for h in zone.hosts if re.search(rf"//{re.escape(h)}\b", home))
        if not self.named:
            sys.exit(f"{SITE}/ names none of the zone's hosts")

    def __call__(self, host, path):
        """(category, route) for one request to a public host."""
        segs = path.strip("/").split("/")
        template = self.api_template(segs)
        if host.split(".")[0] == "mcp":
            category = "MCP"
        elif template:
            return "API", host + template
        else:
            category = "API" if segs[0] in self.api_roots and len(segs) > 1 else "Pages"
        if path == "/":
            return category, host + "/"
        if segs[0] in self.public:
            return category, host + "/" + segs[0] + ("/…" if len(segs) > 1 else "/" if path.endswith("/") else "")
        return category, host + "/" + self.OTHER

    def api_template(self, segs):
        matches = [t for t in self.api.get(len(segs), ()) if all(a[0] == "{" or a == b for a, b in zip(t, segs))]
        if not matches:
            return None
        best = max(matches, key=lambda t: [a[0] != "{" for a in t])
        return "/" + "/".join(":" + a[1:-1] if a[0] == "{" else a for a in best)


def first_day(now, seconds):
    """The first whole UTC day inside a window reaching `seconds` back from now."""
    start = now - timedelta(seconds=seconds)
    return start.date() + timedelta(days=1 if start.time() != datetime.min.time() else 0)


def totals(zone, start, end):
    """{day: totals and MAPS} for each day in [start, end], from the daily rollups."""
    maps = " ".join(f"{m}{{{dim} {n}}}" for m, dim, n in MAPS.values())
    rows = zone.query(
        'd: %s(limit:%d, filter:{date_geq:"%s", date_leq:"%s"}, orderBy:[date_ASC]){'
        "dimensions{date} uniq{uniques} sum{requests cachedRequests bytes cachedBytes pageViews %s}}" % (DAILY, PAGE, start, end, maps)
    )["d"]
    out = {}
    for r in rows:
        s = r["sum"]
        out[r["dimensions"]["date"]] = {
            "requests": s["requests"],
            "cachedRequests": s["cachedRequests"],
            "bytes": s["bytes"],
            "cachedBytes": s["cachedBytes"],
            "pageViews": s["pageViews"],
            "uniques": r["uniq"]["uniques"],
            **{key: breakdown((c[dim], c[n], 1) for c in s[m]) for key, (m, dim, n) in MAPS.items()},
        }
    return out


def dimensions(zone, where):
    """{key: breakdown} of the requests matching `where`, one aliased query per DIMENSIONS key, all in one request."""
    r = zone.query(" ".join(
        '%s: %s(limit:%d, filter:{%s}){count avg{sampleInterval} dimensions{%s}}' % (k, SAMPLED, PAGE, ", ".join(filter(None, (where, f))), dim)
        for k, (dim, f) in DIMENSIONS.items()
    ))
    for k, (dim, _) in DIMENSIONS.items():
        if len(r[k]) == PAGE:
            sys.exit(f"Cloudflare: {dim} fills a whole page ({where})")
    return {k: breakdown((x["dimensions"][dim], x["count"], x["avg"]["sampleInterval"]) for x in r[k]) for k, (dim, _) in DIMENSIONS.items()}


def paged(zone, dataset, where, fields, key, value, after=None):
    """Every row of a query too big for one page, in `key` order from `after` on. A page ends partway through the rows
    of its last key, so those are dropped and the next page starts at that key; `value` reads the key from a row."""
    while True:
        bound = "" if after is None else f", {key}_geq:{json.dumps(after)}"
        rows = zone.query("g: %s(limit:%d, filter:{%s%s}, orderBy:[%s_ASC]){%s}" % (dataset, PAGE, where, bound, key, fields))["g"]
        if len(rows) < PAGE:
            yield from rows
            return
        after = value(rows[-1])
        rows = [r for r in rows if value(r) != after]
        if not rows:
            sys.exit(f"Cloudflare: one {key} fills a whole page of {dataset} ({where})")
        yield from rows


def path_filter(conditions, glue):
    """One filter joining (operator, pattern) conditions on the request path with `glue` (AND or OR)."""
    return glue + ":[" + ",".join("{clientRequestPath_%s:%s}" % (op, json.dumps(pattern)) for op, pattern in conditions) + "]"


def lookups(templates):
    """{template: conditions}: how to select, with LIKE patterns, exactly the paths Routes maps to each template of
    `templates` that has a parameter: a path of the template's shape (no empty or trailing segment, no more segments
    than it) that no more literal template of that shape takes. Those templates hold the lookups, so a day has millions
    of distinct paths under them. LIKE's % crosses slashes, hence the slash count."""
    out = {}
    for t in templates:
        if not any(s[0] == "{" for s in t):
            continue
        pattern = lambda t: "/" + "/".join("%" if s[0] == "{" else s for s in t)
        if any(c in s for s in t for c in "%_" if s[0] != "{"):
            sys.exit(f"{pattern(t)}: a LIKE wildcard in a literal segment")
        key = lambda t: [s[0] != "{" for s in t]
        shadows = [u for u in templates if u != t and len(u) == len(t) and key(u) > key(t)
                   and all(a[0] == "{" or b[0] == "{" or a == b for a, b in zip(t, u))]
        out[tuple(t)] = [("like", pattern(t)), ("notlike", "/%" * (len(t) + 1)), ("notlike", "%//%"), ("notlike", "%/")] \
            + [("notlike", pattern(u)) for u in shadows]
    return out


def routes(zone, route, where):
    """{"counts": {category: {route: [requests, bytes]}}, "sampleInterval": N} for the requests matching `where`.

    A day has ~2M distinct paths under the lookup templates (addresses, transactions), which would take ~10 min to page.
    Cloudflare counts those templates in one query each, by host; only the other paths are paged."""
    out, kept = {}, 0

    def add(host, path, count, size, interval):
        nonlocal kept
        category, key = route(host, path)
        cell = out.setdefault(category, {}).setdefault(key, [0, 0])
        cell[0] += count
        cell[1] += size
        kept += count / interval

    templates = lookups(route.templates)
    items = list(templates.items())
    for chunk in (items[i:i + ALIASES] for i in range(0, len(items), ALIASES)):  # a request may hold only so many aliased queries
        counts = zone.query(" ".join(
            "t%d: %s(limit:%d, filter:{%s, %s}){count avg{sampleInterval} sum{edgeResponseBytes} dimensions{clientRequestHTTPHost}}"
            % (i, SAMPLED, PAGE, where, path_filter(conditions, "AND")) for i, (_, conditions) in enumerate(chunk)))
        for i, (template, _) in enumerate(chunk):
            for r in counts[f"t{i}"]:
                add(r["dimensions"]["clientRequestHTTPHost"], "/" + "/".join("x" if s[0] == "{" else s for s in template),
                    r["count"], r["sum"]["edgeResponseBytes"], r["avg"]["sampleInterval"])
    others = "AND:[%s]" % ",".join("{%s}" % path_filter([(("like", "notlike")[op == "like"], p) for op, p in conditions], "OR")
                                   for conditions in templates.values())
    for r in paged(zone, SAMPLED, f"{where}, {others}", "count avg{sampleInterval} sum{edgeResponseBytes} "
                   "dimensions{clientRequestPath clientRequestHTTPHost}", "clientRequestPath", lambda r: r["dimensions"]["clientRequestPath"]):
        d = r["dimensions"]
        add(d["clientRequestHTTPHost"], d["clientRequestPath"], r["count"], r["sum"]["edgeResponseBytes"], r["avg"]["sampleInterval"])
    requests = sum(c[0] for routes in out.values() for c in routes.values())
    return {"counts": out, "sampleInterval": sample_interval(requests, kept)}


def hour_key(iso):
    """"2026-11-17T09:00:00Z" -> ("2026-11-17", "09")."""
    return iso[:10], iso[11:13]


def stamp(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def public_hours(zone, where):
    """{(day, hour): totals, status codes and origin times} for the requests matching `where`, from the sampled data."""
    r = zone.query(
        "h: %s(limit:%d, filter:{%s}){count avg{sampleInterval} sum{edgeResponseBytes} dimensions{datetimeHour edgeResponseStatus cacheStatus}} "
        "v: %s(limit:%d, filter:{%s, %s}){count dimensions{datetimeHour}}" % (SAMPLED, PAGE, where, SAMPLED, PAGE, where, VIEW)
    )
    if len(r["h"]) == PAGE:
        sys.exit(f"Cloudflare: hours by status and cache fill a whole page ({where})")
    out, kept = {}, {}
    for x in r["h"]:
        key, d, n, b = hour_key(x["dimensions"]["datetimeHour"]), x["dimensions"], x["count"], x["sum"]["edgeResponseBytes"]
        h = out.setdefault(key, {k: 0 for k in TOTALS} | {"status": {}})
        h["requests"] += n
        h["bytes"] += b
        if d["cacheStatus"] == CACHED:
            h["cachedRequests"] += n
            h["cachedBytes"] += b
        status = str(d["edgeResponseStatus"])
        h["status"][status] = h["status"].get(status, 0) + n
        kept[key] = kept.get(key, 0) + n / x["avg"]["sampleInterval"]
    for x in r["v"]:
        out[hour_key(x["dimensions"]["datetimeHour"])]["pageViews"] = x["count"]
    times = {hour_key(k): v for k, v in origin_times(zone, where, "datetimeHour").items()}
    for key, h in out.items():
        h["sampleInterval"] = sample_interval(h["requests"], kept[key])
        h["origin"] = times.get(key, {"sampleInterval": 1})
    return out


def public_day(zone, route, where, hours):
    """One final day's fields for the requests matching `where`: its totals summed from its `hours`, then its
    breakdowns, origin times and routes."""
    fields = {k: sum(h[k] for h in hours.values()) for k in TOTALS}
    fields["sampleInterval"] = sample_interval(fields["requests"], sum(h["requests"] / h["sampleInterval"] for h in hours.values()))
    fields |= dimensions(zone, where)
    fields["origin"] = next(iter(origin_times(zone, where, "date").values()), {"sampleInterval": 1})
    fields["routes"] = routes(zone, route, where)
    return fields


def origin_times(zone, where, by):
    """{key: {"p50", "p95", "sampleInterval"}}: how long Bitview's servers took to answer, in ms, per `by` (date or
    datetimeHour), from the sampled requests that went to them."""
    rows = zone.query(
        "o: %s(limit:%d, filter:{%s, originResponseDurationMs_gt:0}){count avg{sampleInterval} "
        "quantiles{originResponseDurationMsP50 originResponseDurationMsP95} dimensions{%s}}" % (SAMPLED, PAGE, where, by)
    )["o"]
    if len(rows) == PAGE:
        sys.exit(f"Cloudflare: origin times fill a whole page ({where})")
    return {r["dimensions"][by]: {"p50": r["quantiles"]["originResponseDurationMsP50"], "p95": r["quantiles"]["originResponseDurationMsP95"],
                                  "sampleInterval": round(r["avg"]["sampleInterval"], 2)} for r in rows}


def firewall(zone, start, end, public):
    """(hours, days) for [start, end): firewall events on the `public` hosts per hour, and per day breakdowns by action,
    by security feature (source) and by rule name, the feature's own name when the rule has none. Only these fields of
    each event are read."""
    hours, days = {}, {}
    rows = paged(zone, FIREWALL, f'datetime_lt:"{stamp(end)}", {public}', "action source description sampleInterval datetime",
                 "datetime", lambda r: r["datetime"], stamp(start))
    for r in rows:
        day, hour = hour_key(r["datetime"])
        n = r["sampleInterval"]
        hours[day, hour] = hours.get((day, hour), 0) + n
        for key, value in (("firewallActions", r["action"]), ("firewallSources", r["source"]), ("firewallRules", r["description"] or r["source"])):
            days.setdefault(day, {}).setdefault(key, []).append((value, n, n))
    return hours, {day: {k: breakdown(rows) for k, rows in fields.items()} for day, fields in days.items()}


def tunnels(zone, named):
    """The status of each tunnel the zone's DNS points to, by the zone's hosts its ingress serves (its DNS names when it
    has no config at Cloudflare), whether one is a host Bitview publishes (`named`), and how many servers hold it (its
    connectors: cloudflared opens four connections each); never its id, name, services or addresses. A dev tunnel is
    listed, not public."""
    account = f"{CF}/accounts/{zone.account}/cfd_tunnel"
    by_id = {t["id"]: t for t in zone.api(f"{account}?is_deleted=false&per_page=1000")["result"]}
    out = []
    for i, dns in zone.tunnels.items():
        config = zone.api(f"{account}/{i}/configurations")["result"] or {}
        ingress = {r.get("hostname") for r in (config.get("config") or {}).get("ingress") or []}
        hosts = sorted(ingress & zone.hosts or dns)
        t = by_id.get(i, {"status": "deleted", "connections": []})
        out.append({"hosts": hosts, "public": bool(set(named) & set(hosts)), "status": t["status"],
                    "servers": len({c["client_id"] for c in t["connections"]})})
    return sorted(out, key=lambda t: (not t["public"], t["hosts"]))


def field_name(field):
    """A settings field's plain name: "dimensions_clientIP" -> "clientIP", "sum_countryMap_clientCountryName" ->
    "clientCountryName"."""
    name = re.sub(r"^(dimensions|sum|avg|uniq|ratio|quantiles|max|min)_", "", field)
    return name.split("Map_", 1)[1] if "Map_" in name else name


def inventory(datasets):
    """Every dataset on the plan, and POLICY's rows with their fields and the longest any dataset keeps them."""
    rows = [{"what": w, "mark": m, "how": h, "fields": set(), "days": 0} for w, m, h, _ in POLICY]
    owner = {f: rows[i] for i, (_, _, _, fields) in enumerate(POLICY) for f in fields}
    out = []
    for scope, group in datasets.items():
        for name, d in sorted(group.items()):
            days = round(d["notOlderThan"] / 86400, 1)
            # The zone's datasets record bitview.space's requests, and on the account Web Analytics (rum*) records its
            # page loads; the account's other datasets are Cloudflare's other products, listed but not about visitors.
            visitors = scope == "zone" or name.startswith("rum")
            out.append({"scope": scope, "name": name, "kept": kept(days), "read": (scope, name) in READ, "visitors": visitors,
                        "fields": sorted(d["fields"])})
            if not visitors:
                continue
            for f in d["fields"]:
                row = owner.get(field_name(f), rows[-1])
                row["fields"].add(field_name(f))
                row["days"] = max(row["days"], days)
    for row in rows:
        row["fields"], row["kept"] = sorted(row["fields"]), kept(row.pop("days"))
    return {"policy": [r for r in rows if r["fields"]], "datasets": out}


def kept(days):
    """Retention in words: 3 days, 6 months, 1 year."""
    n, months = round(days), round(days / 30.5)
    return f"{round(n / 365)} year{'s' * (n >= 730)}" if n >= 360 else f"{months} month{'s' * (months > 1)}" if n >= 28 else f"{n} day{'s' * (n != 1)}"


def readme_inventory(inv):
    """The README's inventory table, from the same data the page reads."""
    lines = ["| What Cloudflare records | Here | How or why | Cloudflare keeps it | Fields |", "|---|---|---|---|---|"]
    for r in inv["policy"]:
        fields = ", ".join(f"`{f}`" for f in r["fields"]) if r["what"] != POLICY[-1][0] else f"{len(r['fields'])} more, in `data/inventory.json`"
        lines.append(f"| {r['what']} | {r['mark']} | {r['how']} | up to {r['kept']} | {fields} |")
    read = ", ".join(f"`{d['name']}` ({d['kept']})" for d in inv["datasets"] if d["read"])
    visitors = sum(d["visitors"] for d in inv["datasets"])
    lines += ["", f"Cloudflare offers this account {len(inv['datasets'])} datasets. The table covers the {visitors} that record "
              f"Bitview's visitors: bitview.space's own, and Web Analytics. The other {len(inv['datasets']) - visitors} belong "
              f"to Cloudflare's other products on the account. `pull.py` reads {read}."]
    return "\n".join(lines)


def write_inventory(inv):
    """data/inventory.json for the page, and the same table between the README's markers."""
    (DATA / "inventory.json").write_text(json.dumps(inv, separators=(",", ":")) + "\n")
    readme = (REPO / "README.md").read_text()
    start, end = readme.index(INVENTORY_START) + len(INVENTORY_START), readme.index(INVENTORY_END)
    (REPO / "README.md").write_text(readme[:start] + "\n" + readme_inventory(inv) + "\n" + readme[end:])


def month_path(month):
    return DATA / f"{month}.json"


def load(month):
    p = month_path(month)
    return json.loads(p.read_text()) if p.exists() else {}


def save(month, days):
    """One day per line, keys sorted, so a day's change is a one-line diff; written whole, then renamed into place."""
    lines = (json.dumps(d) + ":" + json.dumps(days[d], sort_keys=True, separators=(",", ":"), ensure_ascii=False) for d in sorted(days))
    tmp = month_path(month).with_suffix(".tmp")
    tmp.write_text("{\n" + ",\n".join(lines) + "\n}\n")
    tmp.replace(month_path(month))


def merge(fresh):
    """Merge {day: fields} into the stored days, one write per month. A day's "hours" merge hour by hour and field by
    field, as their fields come from different queries; every other field is replaced whole."""
    by_month = {}
    for day, fields in fresh.items():
        by_month.setdefault(day[:7], {})[day] = fields
    for month, fresh in by_month.items():
        days = load(month)
        for day, fields in fresh.items():
            stored = days.setdefault(day, {})
            for hour, values in fields.pop("hours", {}).items():
                stored.setdefault("hours", {}).setdefault(hour, {}).update(values)
            stored.update(fields)
        save(month, days)


def by_day(hours, field=None):
    """{(day, hour): values} -> {day: {"hours": {hour: values}}}, each value under `field` when given."""
    out = {}
    for (day, hour), v in hours.items():
        out.setdefault(day, {"hours": {}})["hours"][hour] = {field: v} if field else v
    return out


def hour_keys(start, end):
    """The (day, hour) keys of the hours in [start, end)."""
    return [hour_key(stamp(start + timedelta(hours=i))) for i in range(int((end - start) / timedelta(hours=1)))]


def ceil_hour(t):
    floor = t.replace(minute=0, second=0, microsecond=0)
    return floor if floor == t else floor + timedelta(hours=1)


def main():
    now = datetime.now(timezone.utc)
    last = (now - timedelta(hours=1)).date() - timedelta(days=1)
    end = now.replace(minute=0, second=0, microsecond=0)  # hours before this one are complete
    zone = Zone()
    datasets = {"zone": zone.datasets(), "account": zone.datasets(account=True)}
    window = lambda scope, name: first_day(now, datasets[scope][name]["notOlderThan"])
    # The first hour a query may still ask a dataset for, an hour inside its limit as the run takes time.
    since = lambda name: ceil_hour(now - timedelta(seconds=datasets["zone"][name]["notOlderThan"])) + timedelta(hours=1)
    DATA.mkdir(exist_ok=True)

    write_inventory(inventory(datasets))
    route = Routes(zone)
    tunnels_now = tunnels(zone, route.named)
    hosts = sorted(set(route.named).union(*(t["hosts"] for t in tunnels_now if t["public"])))
    public = f"clientRequestHTTPHost_in:{json.dumps(hosts)}"

    # Days inside the sampled window, newest first: the days not final yet only their complete hours, each run; then
    # final days not pulled for these hosts, whole. A day is saved as soon as it's pulled.
    # The oldest whole day Cloudflare will still hold an hour from now: a run with a backlog reaches it last.
    day, oldest = now.date(), first_day(now + timedelta(hours=1), datasets["zone"][SAMPLED]["notOlderThan"])
    while day >= oldest:
        where = f'date:"{day}", {public}'
        if day > last:
            merge(by_day({k: h for k, h in public_hours(zone, where).items() if k < hour_key(stamp(end))}))
        elif load(str(day)[:7]).get(str(day), {}).get("hosts") != hosts:
            hours = public_hours(zone, where)
            merge({str(day): public_day(zone, route, where, hours) | {"hours": {h: v for (_, h), v in hours.items()}, "hosts": hosts}})
            print(f"{day}: public hosts", flush=True)
        day -= timedelta(days=1)

    # The daily rollups: ZONE_ONLY for every day, and everything for the days that don't count the public hosts alone.
    rollups = totals(zone, window("zone", DAILY), last)
    public_days = {d for m in {d[:7] for d in rollups} for d, v in load(m).items() if "hosts" in v}
    merge({d: {k: f[k] for k in ZONE_ONLY} if d in public_days else f for d, f in rollups.items()})

    # Firewall events: every hour and every final day of the window rewritten, zero when there were none.
    walls = max(since(FIREWALL), end - timedelta(days=30))  # 30 days: the longest span one query may cover
    events, rules = firewall(zone, walls, end, public)
    merge(by_day({k: events.get(k, 0) for k in hour_keys(walls, end)}, "firewall"))
    empty = {k: {"counts": {}, "sampleInterval": 1} for k in ("firewallActions", "firewallSources", "firewallRules")}
    day = walls.date() + timedelta(days=1 if walls.hour else 0)
    while day <= last:
        merge({str(day): rules.get(str(day), empty)})
        day += timedelta(days=1)

    months = sorted(p.stem for p in DATA.glob("????-??.json"))
    (DATA / "index.json").write_text(json.dumps({"months": months}) + "\n")
    (DATA / "now.json").write_text(json.dumps({"pulled": stamp(now.replace(second=0)), "through": stamp(end), "hosts": hosts, "tunnels": tunnels_now}) + "\n")

    git = lambda *a: subprocess.run(["git", "-C", str(REPO), *a], check=True)
    git("add", "data", "README.md")
    if subprocess.run(["git", "-C", str(REPO), "diff", "--cached", "--quiet"]).returncode:
        git("commit", "-q", "-m", f"Data through {stamp(end)}")
    # Code lands on origin from other checkouts too: the data commits go on top of it, or the push is refused for good.
    if subprocess.run(["git", "-C", str(REPO), "pull", "-q", "--rebase", "origin", "main"]).returncode:
        subprocess.run(["git", "-C", str(REPO), "rebase", "--abort"])
        sys.exit("git pull --rebase failed (above): the data commits stay local, unrebased")
    git("push", "-q", "origin", "HEAD")
    print(f"done through {stamp(end)}")


if __name__ == "__main__":
    main()
