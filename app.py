
from flask import Flask, render_template, jsonify, request
from datetime import datetime
import sqlite3
import os

app = Flask(__name__)

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATABASE = os.path.join(BASE_DIR, "smart_safe.db")


def init_database():
    with sqlite3.connect(DATABASE) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS violations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vehicle TEXT,
                camera TEXT,
                status TEXT,
                time TEXT
            )
        """)


def get_database():
    conn = sqlite3.connect(DATABASE)
    conn.row_factory = sqlite3.Row
    return conn


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/stats")
def stats():
    conn = get_database()

    total = conn.execute(
        "SELECT COUNT(*) FROM violations"
    ).fetchone()[0]

    today = datetime.now().strftime("%Y-%m-%d")

    today_total = conn.execute(
        "SELECT COUNT(*) FROM violations WHERE time LIKE ?",
        (today + "%",)
    ).fetchone()[0]

    conn.close()

    return jsonify({
        "total": total,
        "today": today_total,
        "total_violations": total,
        "today_violations": today_total,
        "cameras": 2,
        "devices": "Online"
    })


@app.route("/api/violations", methods=["GET"])
def get_violations():
    conn = get_database()

    data = conn.execute("""
        SELECT * FROM violations
        ORDER BY id DESC
        LIMIT 100
    """).fetchall()

    conn.close()

    return jsonify([dict(row) for row in data])


@app.route("/api/violations", methods=["POST"])
def add_violation():
    data = request.get_json(silent=True) or {}

    vehicle = data.get("vehicle", "Motor")
    camera = data.get("camera", "Camera 02")
    status = data.get("status", "Wrong Way")
    time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    conn = get_database()

    conn.execute("""
        INSERT INTO violations (vehicle, camera, status, time)
        VALUES (?, ?, ?, ?)
    """, (vehicle, camera, status, time))

    conn.commit()
    conn.close()

    return jsonify({
        "success": True,
        "message": "Violation recorded"
    })


@app.route("/api/violations/clear", methods=["DELETE"])
def clear_violations():
    conn = get_database()
    conn.execute("DELETE FROM violations")
    conn.commit()
    conn.close()

    return jsonify({"success": True})


if __name__ == "__main__":
    init_database()
    app.run(debug=True)
