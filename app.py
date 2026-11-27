
from flask import Flask, render_template, jsonify, request
from ultralytics import YOLO
from datetime import datetime
from pathlib import Path
import sqlite3
import base64
import cv2
import numpy as np
import threading

# ==========================================
# SMART SAFE - AI TRAFFIC MONITORING
# ==========================================

app = Flask(__name__)

BASE_DIR = Path(__file__).resolve().parent
DATABASE_DIR = BASE_DIR / "database"
DATABASE_DIR.mkdir(exist_ok=True)

DATABASE = DATABASE_DIR / "smart_safe.db"
MODEL_PATH = BASE_DIR / "yolo11n.pt"

# ==========================================
# AI CONFIGURATION
# ==========================================

model = None

model_lock = threading.Lock()
db_lock = threading.Lock()

# COCO classes:
# 2 = car, 3 = motorcycle, 5 = bus, 7 = truck
VEHICLE_CLASSES = [2, 3, 5, 7]

CONFIDENCE_THRESHOLD = 0.35

# Asumsi kamera:
# -1 = kendaraan melawan arah bergerak ke atas layar
#  1 = kendaraan melawan arah bergerak ke bawah layar
WRONG_WAY_DIRECTION = -1

# Perubahan posisi minimum antar-frame (piksel)
WRONG_WAY_DELTA = 8

# Jumlah frame gerakan melawan arah sebelum dinyatakan pelanggaran
MIN_WRONG_WAY_FRAMES = 3

vehicle_positions = {}
logged_ids = set()

# ==========================================
# DATABASE
# ==========================================

def get_db():
    connection = sqlite3.connect(DATABASE, timeout=15)
    connection.row_factory = sqlite3.Row
    return connection


def init_database():
    with get_db() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS violations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vehicle TEXT NOT NULL,
                direction TEXT NOT NULL,
                confidence REAL NOT NULL,
                track_id INTEGER,
                timestamp TEXT NOT NULL
            )
        """)

        db.execute("""
            CREATE TABLE IF NOT EXISTS system_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event TEXT NOT NULL,
                description TEXT,
                timestamp TEXT NOT NULL
            )
        """)

        db.commit()

    print("[DATABASE] Database siap digunakan.")


def save_violation(vehicle, confidence, track_id):
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    with db_lock:
        with get_db() as db:
            cursor = db.execute("""
                INSERT INTO violations
                (vehicle, direction, confidence, track_id, timestamp)
                VALUES (?, ?, ?, ?, ?)
            """, (
                vehicle,
                "Wrong Way",
                float(confidence),
                track_id,
                timestamp
            ))

            db.commit()
            violation_id = cursor.lastrowid

    print(
        f"[VIOLATION SAVED] ID={violation_id} | "
        f"Vehicle={vehicle} | Track ID={track_id} | "
        f"Confidence={confidence:.2f}"
    )

    return violation_id


def save_event(event, description=""):
    timestamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    with db_lock:
        with get_db() as db:
            db.execute("""
                INSERT INTO system_events
                (event, description, timestamp)
                VALUES (?, ?, ?)
            """, (event, description, timestamp))

            db.commit()


# ==========================================
# LOAD YOLO MODEL
# ==========================================

def load_model():
    global model

    if not MODEL_PATH.exists():
        print("[AI ERROR] File yolo11n.pt tidak ditemukan.")
        print("[AI] Pastikan model berada di folder proyek.")
        return

    try:
        model = YOLO(str(MODEL_PATH))
        print("[AI] YOLO11n berhasil dimuat.")

    except Exception as error:
        model = None
        print("[AI ERROR]", error)


# ==========================================
# DECODE CAMERA IMAGE
# ==========================================

def decode_image(image_data):
    if not image_data:
        return None

    try:
        if "," in image_data:
            image_data = image_data.split(",", 1)[1]

        image_bytes = base64.b64decode(image_data)
        image_array = np.frombuffer(
            image_bytes,
            dtype=np.uint8
        )

        return cv2.imdecode(
            image_array,
            cv2.IMREAD_COLOR
        )

    except Exception as error:
        print("[IMAGE ERROR]", error)
        return None


# ==========================================
# VEHICLE DETECTION AND DIRECTION ANALYSIS
# ==========================================

def analyze_frame(frame):
    global vehicle_positions, logged_ids

    if model is None:
        return {
            "success": False,
            "error": "Model AI belum tersedia."
        }

    # YOLO tracking harus berjalan secara berurutan.
    with model_lock:
        results = model.track(
            frame,
            persist=True,
            tracker="bytetrack.yaml",
            classes=VEHICLE_CLASSES,
            conf=CONFIDENCE_THRESHOLD,
            verbose=False
        )

        result = results[0]

        detections = []
        wrong_way_detected = False

        if result.boxes is None or len(result.boxes) == 0:
            return {
                "success": True,
                "detections": [],
                "vehicle_count": 0,
                "wrong_way": False
            }

        boxes = result.boxes
        track_ids = boxes.id

        for index, box in enumerate(boxes):
            class_id = int(box.cls[0].item())
            confidence = float(box.conf[0].item())

            vehicle_name = model.names.get(
                class_id,
                "Vehicle"
            )

            coordinates = (
                box.xyxy[0]
                .cpu()
                .numpy()
                .astype(int)
            )

            x1, y1, x2, y2 = coordinates

            center_y = int((y1 + y2) / 2)

            track_id = None
            direction = "Analyzing"
            is_wrong_way = False

            if track_ids is not None:
                track_id = int(track_ids[index].item())

            if track_id is not None:
                previous_data = vehicle_positions.get(track_id)

                if previous_data is None:
                    vehicle_positions[track_id] = {
                        "y": center_y,
                        "wrong_frames": 0
                    }

                else:
                    delta_y = center_y - previous_data["y"]

                    if abs(delta_y) >= WRONG_WAY_DELTA:
                        movement = 1 if delta_y > 0 else -1

                        if movement == WRONG_WAY_DIRECTION:
                            previous_data["wrong_frames"] += 1
                            direction = "Wrong Way"

                        else:
                            previous_data["wrong_frames"] = 0
                            direction = "Normal"

                    previous_data["y"] = center_y

                    if (
                        direction == "Wrong Way"
                        and previous_data["wrong_frames"] >= MIN_WRONG_WAY_FRAMES
                    ):
                        is_wrong_way = True

                if is_wrong_way:
                    wrong_way_detected = True

                    if track_id not in logged_ids:
                        try:
                            save_violation(
                                vehicle_name,
                                confidence,
                                track_id
                            )

                            logged_ids.add(track_id)

                        except Exception as error:
                            print("[DATABASE ERROR]", error)

            detections.append({
                "vehicle": vehicle_name,
                "confidence": round(confidence * 100, 1),
                "track_id": track_id,
                "direction": direction,
                "wrong_way": is_wrong_way,
                "box": {
                    "x1": int(x1),
                    "y1": int(y1),
                    "x2": int(x2),
                    "y2": int(y2)
                }
            })

            print(
                f"[DETECTION] {vehicle_name} | "
                f"Track={track_id} | "
                f"Direction={direction} | "
                f"Wrong Way={is_wrong_way}"
            )

    return {
        "success": True,
        "detections": detections,
        "vehicle_count": len(detections),
        "wrong_way": wrong_way_detected
    }


# ==========================================
# DASHBOARD
# ==========================================

@app.route("/")
def index():
    return render_template("index.html")


# ==========================================
# SYSTEM HEALTH
# ==========================================

@app.route("/api/health")
def health():
    return jsonify({
        "status": "online",
        "ai_status": "active" if model else "offline",
        "database_status": "connected",
        "model": "YOLO11n",
        "prototype": True
    })


# ==========================================
# CAMERA 01 - AI ANALYSIS
# ==========================================

@app.route("/api/analyze", methods=["POST"])
def api_analyze():
    data = request.get_json(silent=True) or {}
    image_data = data.get("image")

    if not image_data:
        return jsonify({
            "success": False,
            "error": "Gambar tidak ditemukan."
        }), 400

    frame = decode_image(image_data)

    if frame is None:
        return jsonify({
            "success": False,
            "error": "Gambar tidak dapat dibaca."
        }), 400

    try:
        result = analyze_frame(frame)
        return jsonify(result)

    except Exception as error:
        print("[ANALYSIS ERROR]", error)

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# ==========================================
# STATISTICS
# ==========================================

@app.route("/api/stats")
def api_stats():
    today = datetime.now().strftime("%Y-%m-%d")

    with get_db() as db:
        total = db.execute(
            "SELECT COUNT(*) FROM violations"
        ).fetchone()[0]

        today_total = db.execute(
            """
            SELECT COUNT(*)
            FROM violations
            WHERE timestamp LIKE ?
            """,
            (today + "%",)
        ).fetchone()[0]

    return jsonify({
        "total_violations": total,
        "today_violations": today_total,
        "ai_status": "active" if model else "offline"
    })


# ==========================================
# VIOLATION HISTORY
# ==========================================

@app.route("/api/violations")
def api_violations():
    limit = request.args.get("limit", 100, type=int)
    limit = max(1, min(limit, 500))

    with get_db() as db:
        rows = db.execute("""
            SELECT *
            FROM violations
            ORDER BY id DESC
            LIMIT ?
        """, (limit,)).fetchall()

    return jsonify({
        "success": True,
        "violations": [dict(row) for row in rows]
    })


# ==========================================
# SYSTEM EVENTS
# ==========================================

@app.route("/api/events")
def api_events():
    with get_db() as db:
        rows = db.execute("""
            SELECT *
            FROM system_events
            ORDER BY id DESC
            LIMIT 50
        """).fetchall()

    return jsonify({
        "success": True,
        "events": [dict(row) for row in rows]
    })


# ==========================================
# DEVICE MONITORING
# ==========================================

@app.route("/api/devices")
def api_devices():
    return jsonify({
        "camera_01": {
            "name": "AI Detection Camera",
            "status": "ready"
        },
        "camera_02": {
            "name": "Barrier Monitoring Camera",
            "status": "simulation"
        },
        "ai": {
            "name": "YOLO11n",
            "status": "active" if model else "offline"
        },
        "barrier": {
            "name": "Rising Bollard",
            "status": "simulation_only"
        }
    })


# ==========================================
# RESET TRACKING
# ==========================================

@app.route("/api/reset-tracking", methods=["POST"])
def reset_tracking():
    global vehicle_positions, logged_ids

    with model_lock:
        vehicle_positions = {}
        logged_ids = set()

    save_event(
        "Tracking Reset",
        "Vehicle tracking session reset."
    )

    return jsonify({
        "success": True,
        "message": "Tracking berhasil direset."
    })


# ==========================================
# START APPLICATION
# ==========================================

init_database()
load_model()

if __name__ == "__main__":
    print("===================================")
    print(" SMART SAFE TRAFFIC MONITORING")
    print("===================================")

    app.run(
        host="127.0.0.1",
        port=5000,
        debug=False,
        threaded=True
    )
