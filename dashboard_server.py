from __future__ import annotations

import argparse
import base64
import hmac
import json
import math
import os
import sqlite3
import threading
import webbrowser
from contextlib import contextmanager
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / "data" / "comexstat.sqlite"
REPORT = ROOT / "data" / "build_report.json"

FILTER_COLUMNS = {
    "flow": "flow",
    "category": "category",
    "group": "product_group",
    "product": "product",
    "country": "country",
    "state": "state_code",
    "transport": "transport_mode",
    "port": "port",
    "ncm": "ncm_code",
}

METRICS = {
    "revenue": "SUM(revenue_usd)",
    "volume": "SUM(volume_kg) / 1000.0",
    "price": "SUM(revenue_usd) * 1000.0 / NULLIF(SUM(volume_kg), 0)",
}


@contextmanager
def db_connect():
    connection = sqlite3.connect(f"file:{DATABASE.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        yield connection
    finally:
        connection.close()


def one_value(connection: sqlite3.Connection, sql: str, values: list[object] | tuple[object, ...] = ()):
    row = connection.execute(sql, values).fetchone()
    return row[0] if row else None


def safe_number(value):
    if value is None:
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def base_filters(params: dict[str, list[str]], include_month: bool = True) -> tuple[list[str], list[object]]:
    clauses: list[str] = []
    values: list[object] = []
    for parameter, column in FILTER_COLUMNS.items():
        selected = [value.strip() for value in params.get(parameter, []) if value.strip()]
        if selected:
            placeholders = ", ".join("?" for _ in selected)
            clauses.append(f'"{column}" IN ({placeholders})')
            values.extend(selected)
    if include_month:
        months = sorted({int(value) for value in params.get("month", []) if value.strip() and 1 <= int(value) <= 12})
        if months:
            clauses.append(f'"month" IN ({", ".join("?" for _ in months)})')
            values.extend(months)
    return clauses, values


def where_sql(clauses: list[str]) -> str:
    return " WHERE " + " AND ".join(clauses) if clauses else ""


def totals(connection: sqlite3.Connection, clauses: list[str], values: list[object]) -> dict[str, object]:
    row = connection.execute(
        "SELECT SUM(revenue_usd) AS revenue, SUM(volume_kg) / 1000.0 AS volume, "
        "SUM(revenue_usd) * 1000.0 / NULLIF(SUM(volume_kg), 0) AS price, "
        "SUM(records) AS records FROM trade_monthly" + where_sql(clauses),
        values,
    ).fetchone()
    return {
        "revenue": safe_number(row["revenue"]),
        "volume": safe_number(row["volume"]),
        "price": safe_number(row["price"]),
        "records": int(row["records"] or 0),
    }


def ranking(
    connection: sqlite3.Connection,
    dimension: str,
    metric_sql: str,
    current_clauses: list[str],
    current_values: list[object],
    previous_clauses: list[str],
    previous_values: list[object],
    total_metric: float | None,
    show_share: bool,
    limit: int = 10,
) -> list[dict[str, object]]:
    current_sql = (
        f'SELECT "{dimension}" AS label, {metric_sql} AS value, SUM(revenue_usd) AS revenue '
        "FROM trade_monthly"
        + where_sql(current_clauses)
        + f' GROUP BY "{dimension}" HAVING value IS NOT NULL ORDER BY value DESC LIMIT ?'
    )
    previous_sql = (
        f'SELECT "{dimension}" AS label, {metric_sql} AS value '
        "FROM trade_monthly"
        + where_sql(previous_clauses)
        + f' GROUP BY "{dimension}" HAVING value IS NOT NULL'
    )
    rows = connection.execute(current_sql, [*current_values, limit]).fetchall()
    previous = {
        row["label"] or "Not informed": safe_number(row["value"])
        for row in connection.execute(previous_sql, previous_values).fetchall()
    }
    result: list[dict[str, object]] = []
    for row in rows:
        label = row["label"] or "Not informed"
        value = safe_number(row["value"])
        previous_value = previous.get(label)
        yoy = None if value is None or previous_value in (None, 0) else (value / previous_value - 1) * 100
        share = None if not show_share or not total_metric or value is None else value / total_metric * 100
        result.append({"label": label, "value": value, "share": share, "yoy": yoy})
    return result


def commercial_signals(
    connection: sqlite3.Connection,
    dimension: str,
    current_clauses: list[str],
    current_values: list[object],
    previous_clauses: list[str],
    previous_values: list[object],
) -> dict[str, object]:
    sql = (
        f'SELECT "{dimension}" AS label, SUM(revenue_usd) AS value FROM trade_monthly'
        + where_sql(current_clauses)
        + f' GROUP BY "{dimension}" HAVING value IS NOT NULL'
    )
    previous_sql = (
        f'SELECT "{dimension}" AS label, SUM(revenue_usd) AS value FROM trade_monthly'
        + where_sql(previous_clauses)
        + f' GROUP BY "{dimension}" HAVING value IS NOT NULL'
    )
    current = {row["label"] or "Not informed": float(row["value"] or 0) for row in connection.execute(sql, current_values)}
    previous = {row["label"] or "Not informed": float(row["value"] or 0) for row in connection.execute(previous_sql, previous_values)}
    total = sum(current.values())

    def signal(label: str, value: float, previous_value: float) -> dict[str, object]:
        return {
            "label": label,
            "value": value,
            "delta": value - previous_value,
            "yoy": None if previous_value == 0 else (value / previous_value - 1) * 100,
        }

    comparable = [signal(label, value, previous.get(label, 0)) for label, value in current.items()]
    growth = max(comparable, key=lambda item: item["delta"], default=None)
    decline = min(comparable, key=lambda item: item["delta"], default=None)
    new_markets = [signal(label, value, 0) for label, value in current.items() if previous.get(label, 0) == 0 and value > 0]
    new_market = max(new_markets, key=lambda item: item["value"], default=None)
    concentration = (sum(sorted(current.values(), reverse=True)[:3]) / total * 100) if total else None
    concentration_level = None
    if concentration is not None:
        concentration_level = "High" if concentration >= 60 else "Moderate" if concentration >= 40 else "Diversified"
    leader = None
    if current and total:
        leader_label, leader_value = max(current.items(), key=lambda item: item[1])
        leader = {"label": leader_label, "value": leader_value, "share": leader_value / total * 100}
    return {
        "leader": leader,
        "growth": growth if growth and growth["delta"] > 0 else None,
        "decline": decline if decline and decline["delta"] < 0 else None,
        "newMarket": new_market,
        "concentration": concentration,
        "concentrationLevel": concentration_level,
    }


def api_meta() -> dict[str, object]:
    with db_connect() as connection:
        years = [row[0] for row in connection.execute("SELECT DISTINCT year FROM trade_monthly ORDER BY year DESC")]
        option_columns = {
            "flows": "flow",
            "categories": "category",
            "groups": "product_group",
            "products": "product",
            "countries": "country",
            "states": "state_code",
            "transports": "transport_mode",
            "ports": "port",
        }
        options: dict[str, list[str]] = {}
        for key, column in option_columns.items():
            options[key] = [
                row[0]
                for row in connection.execute(
                    f'SELECT DISTINCT "{column}" FROM trade_monthly WHERE "{column}" IS NOT NULL ORDER BY "{column}"'
                )
            ]
        options["ncms"] = [
            {"value": row[0], "label": f"{row[0]} — {row[1]}"}
            for row in connection.execute(
                "SELECT ncm_code, MIN(ncm_description) FROM trade_monthly GROUP BY ncm_code ORDER BY ncm_code"
            )
        ]
        row_count = one_value(connection, "SELECT COUNT(*) FROM trade_monthly")
        max_period = connection.execute(
            "SELECT year, MAX(month) AS month FROM trade_monthly GROUP BY year ORDER BY year DESC LIMIT 1"
        ).fetchone()

    report = json.loads(REPORT.read_text(encoding="utf-8")) if REPORT.exists() else {}
    return {
        "years": years,
        "options": options,
        "rowCount": row_count,
        "maxPeriod": {"year": max_period["year"], "month": max_period["month"]},
        "generatedAt": report.get("generated_at"),
        "sourceFiles": report.get("file_count"),
        "rawRows": sum(item.get("raw_rows", 0) for item in report.get("files", [])),
    }


def api_dashboard(params: dict[str, list[str]]) -> dict[str, object]:
    metric = params.get("metric", ["revenue"])[0]
    if metric not in METRICS:
        metric = "revenue"
    metric_sql = METRICS[metric]

    with db_connect() as connection:
        max_year = int(one_value(connection, "SELECT MAX(year) FROM trade_monthly"))
        year = int(params.get("year", [str(max_year)])[0] or max_year)

        other_clauses, other_values = base_filters(params, include_month=False)
        requested_months = sorted({int(value) for value in params.get("month", []) if value.strip() and 1 <= int(value) <= 12})
        if requested_months:
            selected_months = requested_months
            cutoff_month = max(selected_months)
        else:
            cutoff_month = int(
                one_value(
                    connection,
                    "SELECT MAX(month) FROM trade_monthly"
                    + where_sql([*other_clauses, "year = ?"]),
                    [*other_values, year],
                )
                or 12
            )
            selected_months = list(range(1, cutoff_month + 1))

        current_clauses = [*other_clauses, "year = ?"]
        current_values = [*other_values, year]
        previous_clauses = [*other_clauses, "year = ?"]
        previous_values = [*other_values, year - 1]
        month_placeholders = ", ".join("?" for _ in selected_months)
        current_clauses.append(f"month IN ({month_placeholders})")
        current_values.extend(selected_months)
        previous_clauses.append(f"month IN ({month_placeholders})")
        previous_values.extend(selected_months)

        current_totals = totals(connection, current_clauses, current_values)
        previous_totals = totals(connection, previous_clauses, previous_values)

        min_year = int(one_value(connection, "SELECT MIN(year) FROM trade_monthly"))
        # Five completed historical years, excluding the immediately previous
        # year because it is already displayed as a separate comparison line.
        range_start_year = max(min_year, year - 6)
        range_end_year = year - 2
        trend_clauses = [*other_clauses, "year BETWEEN ? AND ?", f"month IN ({month_placeholders})"]
        trend_values = [*other_values, range_start_year, year, *selected_months]
        trend_rows = connection.execute(
            f"SELECT year, month, {metric_sql} AS value FROM trade_monthly"
            + where_sql(trend_clauses)
            + " GROUP BY year, month ORDER BY year, month",
            trend_values,
        ).fetchall()
        trend = [
            {"year": int(row["year"]), "month": int(row["month"]), "value": safe_number(row["value"])}
            for row in trend_rows
        ]

        annual_clauses = [*other_clauses, f"month IN ({month_placeholders})"]
        annual_values = [*other_values, *selected_months]
        annual_rows = connection.execute(
            f"SELECT year, {metric_sql} AS value FROM trade_monthly"
            + where_sql(annual_clauses)
            + " GROUP BY year ORDER BY year",
            annual_values,
        ).fetchall()
        annual = [
            {"year": int(row["year"]), "value": safe_number(row["value"])}
            for row in annual_rows
        ]

        historical_clauses = [*other_clauses, "year BETWEEN ? AND ?", f"month IN ({month_placeholders})"]
        historical_values = [*other_values, range_start_year, range_end_year, *selected_months]
        historical_totals = totals(connection, historical_clauses, historical_values)

        rankings = {
            "countries": ranking(connection, "country", metric_sql, current_clauses, current_values, previous_clauses, previous_values, current_totals[metric], metric != "price"),
            "products": ranking(connection, "product", metric_sql, current_clauses, current_values, previous_clauses, previous_values, current_totals[metric], metric != "price"),
            "states": ranking(connection, "state_code", metric_sql, current_clauses, current_values, previous_clauses, previous_values, current_totals[metric], metric != "price"),
            "ports": ranking(connection, "port", metric_sql, current_clauses, current_values, previous_clauses, previous_values, current_totals[metric], metric != "price"),
        }
        signals = commercial_signals(connection, "country", current_clauses, current_values, previous_clauses, previous_values)

        category_rows = connection.execute(
            f"SELECT category, {metric_sql} AS value FROM trade_monthly"
            + where_sql(current_clauses)
            + " GROUP BY category ORDER BY value DESC",
            current_values,
        ).fetchall()
        category_split = [{"label": row["category"], "value": safe_number(row["value"])} for row in category_rows]

        ncm_rows = connection.execute(
            f"SELECT ncm_code, MIN(ncm_description) AS description, MIN(product) AS product, "
            f"{metric_sql} AS value FROM trade_monthly"
            + where_sql(current_clauses)
            + " GROUP BY ncm_code ORDER BY value DESC",
            current_values,
        ).fetchall()
        ncms = [
            {
                "code": row["ncm_code"],
                "description": row["description"],
                "product": row["product"],
                "value": safe_number(row["value"]),
            }
            for row in ncm_rows
        ]

    return {
        "year": year,
        "previousYear": year - 1,
        "rangeStartYear": range_start_year,
        "rangeEndYear": range_end_year,
        "cutoffMonth": cutoff_month,
        "months": selected_months,
        "metric": metric,
        "current": current_totals,
        "previous": previous_totals,
        "historical": historical_totals,
        "trend": trend,
        "annual": annual,
        "rankings": rankings,
        "signals": signals,
        "categorySplit": category_split,
        "ncms": ncms,
    }


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "ComexStatDashboard/1.0"

    def log_message(self, format: str, *args) -> None:
        print(f"{self.address_string()} - {format % args}")

    def send_json(self, payload: object, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def is_authorized(self) -> bool:
        expected_user = os.environ.get("DASHBOARD_USER", "").strip()
        expected_password = os.environ.get("DASHBOARD_PASSWORD", "")
        if not expected_user or not expected_password:
            return True
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            decoded = base64.b64decode(header[6:], validate=True).decode("utf-8")
            user, password = decoded.split(":", 1)
        except (ValueError, UnicodeDecodeError):
            return False
        return hmac.compare_digest(user, expected_user) and hmac.compare_digest(password, expected_password)

    def request_login(self) -> None:
        body = b"Authentication required"
        self.send_response(HTTPStatus.UNAUTHORIZED)
        self.send_header("WWW-Authenticate", 'Basic realm="Brazil Meat & Grains Trade"')
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/api/health":
                self.send_json({"status": "ok"})
                return
            if not self.is_authorized():
                self.request_login()
                return
            if parsed.path == "/api/shutdown":
                if os.environ.get("ALLOW_SHUTDOWN", "1") != "1":
                    self.send_json({"error": "Shutdown is disabled"}, HTTPStatus.FORBIDDEN)
                    return
                self.send_json({"status": "stopping"})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if parsed.path == "/api/meta":
                self.send_json(api_meta())
                return
            if parsed.path == "/api/dashboard":
                self.send_json(api_dashboard(parse_qs(parsed.query)))
                return
            self.serve_static(parsed.path)
        except Exception as exc:
            self.send_json({"error": str(exc)}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def serve_static(self, request_path: str) -> None:
        relative = unquote(request_path).lstrip("/") or "index.html"
        target = (ROOT / relative).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".svg": "image/svg+xml",
            ".png": "image/png",
            ".ico": "image/x-icon",
        }
        body = target.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_types.get(target.suffix.lower(), "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the local ComexStat dashboard.")
    parser.add_argument("--host", default=os.environ.get("HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8766")))
    parser.add_argument("--no-browser", action="store_true")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    if not DATABASE.exists():
        raise SystemExit(f"Database not found: {DATABASE}")
    server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    url = f"http://{args.host}:{args.port}"
    print(f"ComexStat dashboard available at {url}")
    print("Press Ctrl+C to stop.")
    if not args.no_browser:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
