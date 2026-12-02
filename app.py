
import os
import cv2
import sqlite3
import threading
import numpy as np

from datetime import datetime
from collections import Counter, deque
from flask import Flask, render_template, request, jsonify

try:
    from ultralytics import YOLO
except ImportError:
    YOLO = None


# ==================================================
# 1. CONFIGURATION
# ==================================================

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DATABASE_DIR = os.path.join(BASE_DIR, "database")
DATABASE_PATH = os.path.join(DATABASE_DIR, "smart_safe_traffic.db")
MODEL_PATH = os.path.join(BASE_DIR, "yolo11n.pt")

os.makedirs(DATABASE_DIR, exist_ok=True)

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 30 * 1024 * 1024

VEHICLE_CLASSES = {
    2: "Car",
    3: "Motorcycle",
    5: "Bus",
    7: "Truck"
}

YOLO_CONFIDENCE = 0.35

MIN_MOVEMENT = 10
MAX_POSITION_HISTORY = 15
MIN_DIRECTION_SAMPLES = 5
TRACK_TIMEOUT = 5

# Automatic traffic learning
LANE_DIVISIONS = 5
MIN_LANE_VEHICLES = 3
MIN_DOMINANT_VEHICLES = 2
MIN_DOMINANT_RATIO = 0.67


# ==================================================
# 2. GLOBAL VARIABLES
# ==================================================

model = None
model_error = None

model_lock = threading.Lock()
state_lock = threading.Lock()

previous_positions = {}

seen_tracks = set()
reported_tracks = set()
registered_tracks = {}

lane_direction_counts = Counter()

vehicle_total = 0

barrier_state = {
    "raised": False,
    "status": "closed",
    "reason": "System ready",
    "last_update": None
}


# ==================================================
# 3. DATABASE
# ==================================================

def get_db():
    connection = sqlite3.connect(DATABASE_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def init_database():
    with get_db() as connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS violations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vehicle_type TEXT NOT NULL,
                track_id TEXT,
                direction TEXT,
                timestamp TEXT NOT NULL
            )
        """)


def save_violation(vehicle_type, track_id, direction):
    with get_db() as connection:
        connection.execute("""
            INSERT INTO violations (
                vehicle_type, track_id, direction, timestamp
            )
            VALUES (?, ?, ?, ?)
        """, (
            vehicle_type,
            str(track_id),
            direction,
            datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        ))


def get_violation_count():
    with get_db() as connection:
        row = connection.execute(
            "SELECT COUNT(*) AS total FROM violations"
        ).fetchone()
    return row["total"]


# ==================================================
# 4. YOLO MODEL
# ==================================================

def load_model():
    global model, model_error

    if YOLO is None:
        model_error = "Ultralytics belum terpasang."
        print(model_error)
        return

    if not os.path.exists(MODEL_PATH):
        model_error = "File yolo11n.pt tidak ditemukan."
        print(model_error)
        return

    try:
        model = YOLO(MODEL_PATH)
        model_error = None
        print("YOLO11 berhasil dimuat.")
    except Exception as error:
        model_error = str(error)
        print("Model error:", error)


# ==================================================
# 5. BARRIER SYSTEM
# ==================================================

def set_barrier(raised, reason):
    barrier_state["raised"] = bool(raised)
    barrier_state["status"] = "open" if raised else "closed"
    barrier_state["reason"] = reason
    barrier_state["last_update"] = datetime.now().strftime(
        "%Y-%m-%d %H:%M:%S"
    )


def barrier_response():
    return {
        "raised": barrier_state["raised"],
        "status": barrier_state["status"],
        "reason": barrier_state["reason"],
        "last_update": barrier_state["last_update"]
    }


# ==================================================
# 6. VEHICLE DIRECTION TRACKING
# ==================================================

def analyze_direction(track_id, center, frame_shape):
    now = datetime.now().timestamp()

    height, width = frame_shape[:2]

    if track_id not in previous_positions:
        previous_positions[track_id] = {
            "positions": deque(maxlen=MAX_POSITION_HISTORY),
            "direction": "Analyzing",
            "last_seen": now,
            "lane_key": None
        }

    data = previous_positions[track_id]
    data["positions"].append(center)
    data["last_seen"] = now

    positions = list(data["positions"])

    if len(positions) < MIN_DIRECTION_SAMPLES:
        return "Analyzing", None

    # Gunakan posisi awal dan akhir dari beberapa frame.
    start_x, start_y = positions[0]
    end_x, end_y = positions[-1]

    dx = end_x - start_x
    dy = end_y - start_y

    if abs(dx) < MIN_MOVEMENT and abs(dy) < MIN_MOVEMENT:
        return data["direction"], data["lane_key"]

    # Tentukan sumbu pergerakan utama.
    if abs(dx) >= abs(dy):
        axis = "horizontal"

        direction = (
            "left_to_right" if dx > 0
            else "right_to_left"
        )

        lane_position = center[1] / max(height, 1)

    else:
        axis = "vertical"

        direction = (
            "top_to_bottom" if dy > 0
            else "bottom_to_top"
        )

        lane_position = center[0] / max(width, 1)

    lane_number = min(
        LANE_DIVISIONS - 1,
        max(0, int(lane_position * LANE_DIVISIONS))
    )

    lane_key = (axis, lane_number)

    data["direction"] = direction
    data["lane_key"] = lane_key

    return direction, lane_key


# ==================================================
# 7. AUTOMATIC TRAFFIC LEARNING
# ==================================================

def learn_traffic_direction(track_id, direction, lane_key):

    if direction == "Analyzing" or lane_key is None:
        return "Analyzing"

    # Catat setiap kendaraan satu kali.
    if track_id not in registered_tracks:
        registered_tracks[track_id] = {
            "direction": direction,
            "lane_key": lane_key
        }

        lane_direction_counts[(lane_key, direction)] += 1

    # Ambil jumlah kendaraan berdasarkan jalur.
    counts = {
        candidate: count
        for (lane, candidate), count in lane_direction_counts.items()
        if lane == lane_key
    }

    total = sum(counts.values())

    if total < MIN_LANE_VEHICLES:
        return "Analyzing"

    dominant_direction, dominant_count = max(
        counts.items(),
        key=lambda item: item[1]
    )

    ratio = dominant_count / total

    # Arus belum cukup kuat untuk dijadikan acuan.
    if (
        dominant_count < MIN_DOMINANT_VEHICLES
        or ratio < MIN_DOMINANT_RATIO
    ):
        return "Analyzing"

    # Bandingkan arah kendaraan dengan arah dominan jalur.
    if direction != dominant_direction:
        return "Wrong Way"

    return "Normal"


# ==================================================
# 8. TRACK CLEANUP
# ==================================================

def cleanup_tracks():
    now = datetime.now().timestamp()

    expired = [
        track_id
        for track_id, data in previous_positions.items()
        if now - data["last_seen"] > TRACK_TIMEOUT
    ]

    for track_id in expired:
        previous_positions.pop(track_id, None)


# ==================================================
# 9. DASHBOARD
# ==================================================

@app.route("/")
def index():
    return render_template("index.html")


# ==================================================
# 10. SYSTEM STATUS
# ==================================================

@app.route("/api/status")
def api_status():
    return jsonify({
        "success": True,
        "model_loaded": model is not None,
        "model_error": model_error,
        "total_vehicles": vehicle_total,
        "total_violations": get_violation_count(),
        "traffic_mode": "automatic",
        "barrier": barrier_response()
    })


# ==================================================
# 11. RESET TRACKING
# ==================================================

@app.route("/api/reset-tracking", methods=["POST"])
def reset_tracking():
    global vehicle_total

    with state_lock:
        previous_positions.clear()
        seen_tracks.clear()
        reported_tracks.clear()
        registered_tracks.clear()
        lane_direction_counts.clear()
        vehicle_total = 0

    with model_lock:
        if model is not None:
            try:
                model.predictor = None
            except Exception:
                pass

    set_barrier(False, "Waiting for vehicle")

    return jsonify({
        "success": True,
        "total_vehicles": vehicle_total,
        "total_violations": get_violation_count(),
        "barrier": barrier_response()
    })


# ==================================================
# 12. MANUAL BARRIER
# ==================================================

@app.route("/api/barrier", methods=["POST"])
def manual_barrier():
    data = request.get_json(silent=True) or {}
    action = data.get("action")

    if action == "open":
        set_barrier(True, "Manual operation")
    elif action == "close":
        set_barrier(False, "Manual operation")
    else:
        return jsonify({
            "success": False,
            "message": "Invalid action"
        }), 400

    return jsonify({
        "success": True,
        "barrier": barrier_response(),
        **barrier_response()
    })


# ==================================================
# 13. YOLO VEHICLE DETECTION
# ==================================================

@app.route("/api/detect-frame", methods=["POST"])
def detect_frame():
    global vehicle_total

    if model is None:
        return jsonify({
            "success": False,
            "error": model_error or "YOLO model not ready."
        }), 503

    if "frame" not in request.files:
        return jsonify({
            "success": False,
            "error": "Frame tidak ditemukan."
        }), 400

    file_bytes = request.files["frame"].read()

    if not file_bytes:
        return jsonify({
            "success": False,
            "error": "Frame kosong."
        }), 400

    image_array = np.frombuffer(file_bytes, dtype=np.uint8)
    frame = cv2.imdecode(image_array, cv2.IMREAD_COLOR)

    if frame is None:
        return jsonify({
            "success": False,
            "error": "Frame tidak valid."
        }), 400

    detections = []
    violations = []

    try:
        with model_lock:
            results = model.track(
                frame,
                persist=True,
                tracker="bytetrack.yaml",
                conf=YOLO_CONFIDENCE,
                verbose=False
            )

        with state_lock:
            for result in results:
                if result.boxes is None:
                    continue

                for box in result.boxes:
                    class_id = int(box.cls[0].item())

                    if class_id not in VEHICLE_CLASSES:
                        continue

                    x1, y1, x2, y2 = [
                        int(value)
                        for value in box.xyxy[0].tolist()
                    ]

                    track_id = None

                    if box.id is not None:
                        track_id = int(box.id[0].item())

                    center = (
                        (x1 + x2) // 2,
                        (y1 + y2) // 2
                    )

                    vehicle_type = VEHICLE_CLASSES[class_id]
                    direction = "Analyzing"
                    traffic_result = "Analyzing"
                    wrong_way = False

                    if track_id is not None:
                        if track_id not in seen_tracks:
                            seen_tracks.add(track_id)
                            vehicle_total += 1

                        direction, lane_key = analyze_direction(
                            track_id,
                            center,
                            frame.shape
                        )

                        traffic_result = learn_traffic_direction(
                            track_id,
                            direction,
                            lane_key
                        )

                        wrong_way = traffic_result == "Wrong Way"

                        if (
                            wrong_way
                            and track_id not in reported_tracks
                        ):
                            save_violation(
                                vehicle_type,
                                track_id,
                                direction
                            )

                            reported_tracks.add(track_id)

                            violations.append({
                                "vehicle_type": vehicle_type,
                                "track_id": track_id,
                                "direction": direction,
                                "violation": "Wrong Way"
                            })

                    confidence = float(box.conf[0].item())

                    if wrong_way:
                        status = "Wrong Way"
                    elif traffic_result == "Normal":
                        status = "Normal"
                    else:
                        status = "Analyzing"

                    detections.append({
                        "vehicle_type": vehicle_type,
                        "class": vehicle_type,
                        "name": vehicle_type,
                        "track_id": track_id,
                        "confidence": round(confidence, 4),
                        "direction": direction,
                        "movement": direction,
                        "wrong_way": wrong_way,
                        "status": status,
                        "box": [x1, y1, x2, y2]
                    })

            cleanup_tracks()

        return jsonify({
            "success": True,
            "detections": detections,
            "violations": violations,
            "total_vehicles": vehicle_total,
            "total_violations": get_violation_count(),
            "traffic_mode": "automatic",
            "barrier": barrier_response()
        })

    except Exception as error:
        print("Detection error:", error)

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# ==================================================
# 14. VIOLATION HISTORY
# ==================================================

@app.route("/api/history")
def api_history():
    with get_db() as connection:
        rows = connection.execute("""
            SELECT id, vehicle_type, track_id, direction, timestamp
            FROM violations
            ORDER BY id DESC
            LIMIT 100
        """).fetchall()

    history = []

    for row in rows:
        history.append({
            "id": row["id"],
            "vehicle_type": row["vehicle_type"],
            "vehicle": row["vehicle_type"],
            "track_id": row["track_id"],
            "direction": row["direction"],
            "violation": "Wrong Way",
            "timestamp": row["timestamp"]
        })

    return jsonify(history)


# ==================================================
# 15. CLEAR HISTORY
# ==================================================

@app.route("/api/clear-history", methods=["POST"])
def clear_history():
    with get_db() as connection:
        connection.execute("DELETE FROM violations")

    with state_lock:
        reported_tracks.clear()

    return jsonify({
        "success": True,
        "message": "History cleared."
    })


# ==================================================
# 16. INITIALIZATION
# ==================================================

init_database()
load_model()


# ==================================================
# 17. RUN FLASK
# ==================================================

if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=5000,
        debug=True,
        use_reloader=False
    )
