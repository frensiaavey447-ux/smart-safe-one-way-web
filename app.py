
import os
import cv2
import sqlite3
import threading
import numpy as np
import time

from datetime import datetime
from pathlib import Path
from collections import deque
from flask import Flask, render_template, request, jsonify

# =========================================================
# FLASK CONFIGURATION
# =========================================================

BASE_DIR = Path(__file__).resolve().parent
DATABASE_DIR = BASE_DIR / "database"
DATABASE_PATH = DATABASE_DIR / "smart_safe_traffic.db"
MODEL_PATH = BASE_DIR / "yolo11n.pt"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 30 * 1024 * 1024

DATABASE_DIR.mkdir(parents=True, exist_ok=True)

# =========================================================
# YOLO CONFIGURATION
# =========================================================

try:
    from ultralytics import YOLO
except ImportError:
    YOLO = None

model = None
model_error = None

model_lock = threading.Lock()
state_lock = threading.Lock()
db_lock = threading.Lock()

VEHICLE_CLASSES = {
    2: "Car",
    3: "Motorcycle",
    5: "Bus",
    7: "Truck"
}

YOLO_CONFIDENCE = 0.35

# =========================================================
# TRAFFIC DIRECTION
# =========================================================

# Camera 01: permitted direction is top to bottom.
NORMAL_DIRECTION = "top_to_bottom"

MIN_MOVEMENT_PIXELS = 10
MIN_DIRECTION_SAMPLES = 5
MAX_POSITION_HISTORY = 15
TRACK_TIMEOUT = 5

# =========================================================
# TRACKING DATA
# =========================================================

previous_positions = {}
last_seen = {}

reported_tracks = set()
seen_tracks = set()

# =========================================================
# BARRIER SIMULATION
# =========================================================

WARNING_DELAY = 3
CLEAR_DELAY = 5

wrong_way_started_at = None
no_wrong_way_since = None

barrier_state = {
    "raised": False,
    "status": "closed",
    "phase": "CLOSED",
    "reason": "System ready"
}


def set_barrier(raised, reason="Manual control"):
    global wrong_way_started_at, no_wrong_way_since

    with state_lock:
        barrier_state["raised"] = bool(raised)
        barrier_state["status"] = "open" if raised else "closed"
        barrier_state["phase"] = "OPEN" if raised else "CLOSED"
        barrier_state["reason"] = reason

        wrong_way_started_at = None
        no_wrong_way_since = None

        return barrier_state.copy()


def update_auto_barrier(wrong_way_detected):
    global wrong_way_started_at, no_wrong_way_since

    current_time = time.time()

    with state_lock:

        if wrong_way_detected:
            wrong_way_started_at = (
                wrong_way_started_at or current_time
            )
            no_wrong_way_since = None

            if not barrier_state["raised"]:
                elapsed = current_time - wrong_way_started_at

                if elapsed < WARNING_DELAY:
                    barrier_state["raised"] = False
                    barrier_state["status"] = "closed"
                    barrier_state["phase"] = "WARNING"
                    barrier_state["reason"] = (
                        "Wrong-way vehicle detected. Warning active."
                    )
                else:
                    barrier_state["raised"] = True
                    barrier_state["status"] = "open"
                    barrier_state["phase"] = "OPEN"
                    barrier_state["reason"] = (
                        "Simulation: barrier raised after warning."
                    )

        else:
            wrong_way_started_at = None

            if barrier_state["raised"]:
                no_wrong_way_since = (
                    no_wrong_way_since or current_time
                )

                elapsed = current_time - no_wrong_way_since

                if elapsed >= CLEAR_DELAY:
                    barrier_state["raised"] = False
                    barrier_state["status"] = "closed"
                    barrier_state["phase"] = "CLOSED"
                    barrier_state["reason"] = (
                        "Simulation: no wrong-way detection. "
                        "Barrier lowered."
                    )
                    no_wrong_way_since = None

            else:
                no_wrong_way_since = None

                if barrier_state["phase"] == "WARNING":
                    barrier_state["phase"] = "CLOSED"
                    barrier_state["status"] = "closed"
                    barrier_state["reason"] = (
                        "Warning cleared. Barrier remains lowered."
                    )

        return barrier_state.copy()


# =========================================================
# DATABASE
# =========================================================

def get_db():
    connection = sqlite3.connect(DATABASE_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    return connection


def init_database():
    with db_lock:
        connection = get_db()
        cursor = connection.cursor()

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS violations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vehicle_type TEXT,
                track_id TEXT,
                direction TEXT,
                timestamp TEXT
            )
        """)

        connection.commit()
        connection.close()


def save_violation(vehicle_type, track_id, direction):
    with db_lock:
        connection = get_db()
        cursor = connection.cursor()

        cursor.execute("""
            INSERT INTO violations (
                vehicle_type,
                track_id,
                direction,
                timestamp
            )
            VALUES (?, ?, ?, ?)
        """, (
            vehicle_type,
            str(track_id),
            direction,
            datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        ))

        connection.commit()
        connection.close()


# =========================================================
# LOAD YOLO MODEL
# =========================================================

def load_model():
    global model, model_error

    if YOLO is None:
        model_error = "Ultralytics is not installed."
        print(model_error)
        return

    if not MODEL_PATH.exists():
        model_error = f"Model file not found: {MODEL_PATH}"
        print(model_error)
        return

    try:
        print("Loading YOLO model...")

        with model_lock:
            model = YOLO(str(MODEL_PATH))

        model_error = None
        print("YOLO model loaded successfully.")

    except Exception as error:
        model = None
        model_error = str(error)
        print("YOLO loading error:", error)


# =========================================================
# TRACKING CLEANUP
# =========================================================

def cleanup_tracks():
    current_time = time.time()

    with state_lock:
        expired_tracks = [
            track_id
            for track_id, last_time in last_seen.items()
            if current_time - last_time > TRACK_TIMEOUT
        ]

        for track_id in expired_tracks:
            previous_positions.pop(track_id, None)
            last_seen.pop(track_id, None)
            reported_tracks.discard(track_id)
            seen_tracks.discard(track_id)


# =========================================================
# ANALYZE VEHICLE DIRECTION
# =========================================================

def analyze_direction(track_id, center):
    current_time = time.time()

    with state_lock:
        if track_id not in previous_positions:
            previous_positions[track_id] = deque(
                maxlen=MAX_POSITION_HISTORY
            )

        previous_positions[track_id].append(center)
        last_seen[track_id] = current_time

        positions = list(previous_positions[track_id])

    if len(positions) < MIN_DIRECTION_SAMPLES:
        return "Analyzing"

    first_x, first_y = positions[0]
    last_x, last_y = positions[-1]

    dx = last_x - first_x
    dy = last_y - first_y

    if (
        abs(dx) < MIN_MOVEMENT_PIXELS
        and abs(dy) < MIN_MOVEMENT_PIXELS
    ):
        return "Analyzing"

    # Camera 01 uses vertical traffic movement.
    if abs(dy) >= abs(dx) * 0.75:

        if dy > MIN_MOVEMENT_PIXELS:
            return "top_to_bottom"

        if dy < -MIN_MOVEMENT_PIXELS:
            return "bottom_to_top"

    if dx > MIN_MOVEMENT_PIXELS:
        return "left_to_right"

    if dx < -MIN_MOVEMENT_PIXELS:
        return "right_to_left"

    return "Analyzing"


# =========================================================
# WRONG WAY CLASSIFICATION
# =========================================================

def classify_vehicle(direction):
    if direction == "Analyzing":
        return "Analyzing", False

    if direction == NORMAL_DIRECTION:
        return "Normal", False

    return "Wrong Way", True


# =========================================================
# MAIN PAGE
# =========================================================

@app.route("/")
def index():
    return render_template("index.html")


# =========================================================
# SYSTEM STATUS API
# =========================================================

@app.route("/api/status", methods=["GET"])
def system_status():

    with db_lock:
        connection = get_db()
        cursor = connection.cursor()
        cursor.execute("SELECT COUNT(*) FROM violations")
        total_violations = cursor.fetchone()[0]
        connection.close()

    with state_lock:
        current_barrier = barrier_state.copy()

    return jsonify({
        "status": "online",
        "model": "YOLO11n" if model is not None else "Unavailable",
        "model_loaded": model is not None,
        "model_error": model_error,
        "total_violations": total_violations,
        "traffic_mode": "fixed_direction",
        "normal_direction": NORMAL_DIRECTION,
        "barrier": current_barrier
    })


# =========================================================
# RESET TRACKING API
# =========================================================

@app.route("/api/reset-tracking", methods=["POST"])
def reset_tracking():

    global wrong_way_started_at, no_wrong_way_since

    with state_lock:
        previous_positions.clear()
        last_seen.clear()
        reported_tracks.clear()
        seen_tracks.clear()

        wrong_way_started_at = None
        no_wrong_way_since = None

        barrier_state["raised"] = False
        barrier_state["status"] = "closed"
        barrier_state["phase"] = "CLOSED"
        barrier_state["reason"] = "Tracking reset. Barrier lowered."

    if model is not None:
        try:
            with model_lock:
                if hasattr(model, "predictor"):
                    model.predictor = None
        except Exception as error:
            print("Tracking reset warning:", error)

    return jsonify({
        "success": True,
        "message": "Vehicle tracking has been reset.",
        "barrier": barrier_state.copy()
    })


# =========================================================
# MANUAL BARRIER API
# =========================================================

@app.route("/api/barrier", methods=["POST"])
def control_barrier():

    data = request.get_json(silent=True) or {}
    action = str(data.get("action", "")).lower()

    if action in ["open", "raise", "up"]:
        result = set_barrier(
            True,
            "Manual simulation: barrier raised."
        )

    elif action in ["close", "lower", "down"]:
        result = set_barrier(
            False,
            "Manual simulation: barrier lowered."
        )

    else:
        return jsonify({
            "success": False,
            "message": "Invalid barrier action."
        }), 400

    return jsonify({
        "success": True,
        "barrier": result
    })


# =========================================================
# VEHICLE DETECTION API
# =========================================================

@app.route("/api/detect-frame", methods=["POST"])
def detect_frame():

    if model is None:
        return jsonify({
            "success": False,
            "error": "YOLO model is not available.",
            "details": model_error
        }), 503

    if "frame" not in request.files:
        return jsonify({
            "success": False,
            "error": "No camera frame received."
        }), 400

    try:
        image_bytes = request.files["frame"].read()

        if not image_bytes:
            return jsonify({
                "success": False,
                "error": "Empty image."
            }), 400

        image_array = np.frombuffer(image_bytes, np.uint8)
        frame = cv2.imdecode(image_array, cv2.IMREAD_COLOR)

        if frame is None:
            return jsonify({
                "success": False,
                "error": "Unable to decode camera frame."
            }), 400

        cleanup_tracks()

        detections = []
        wrong_way_count = 0

        with model_lock:
            results = model.track(
                frame,
                persist=True,
                tracker="bytetrack.yaml",
                classes=list(VEHICLE_CLASSES.keys()),
                conf=YOLO_CONFIDENCE,
                verbose=False
            )

        for result in results:

            boxes = result.boxes

            if boxes is None or boxes.id is None:
                continue

            track_ids = boxes.id.int().cpu().tolist()
            classes = boxes.cls.int().cpu().tolist()
            confidences = boxes.conf.cpu().tolist()
            coordinates = boxes.xyxy.cpu().tolist()

            for track_id, class_id, confidence, bbox in zip(
                track_ids,
                classes,
                confidences,
                coordinates
            ):

                if class_id not in VEHICLE_CLASSES:
                    continue

                x1, y1, x2, y2 = map(int, bbox)

                center_x = int((x1 + x2) / 2)
                center_y = int((y1 + y2) / 2)

                direction = analyze_direction(
                    track_id,
                    (center_x, center_y)
                )

                status, is_wrong_way = classify_vehicle(direction)

                if is_wrong_way:
                    wrong_way_count += 1

                    with state_lock:
                        should_save = track_id not in reported_tracks

                        if should_save:
                            reported_tracks.add(track_id)

                    if should_save:
                        save_violation(
                            VEHICLE_CLASSES[class_id],
                            track_id,
                            direction
                        )

                with state_lock:
                    seen_tracks.add(track_id)

                detections.append({
                    "track_id": int(track_id),
                    "vehicle": VEHICLE_CLASSES[class_id],
                    "vehicle_type": VEHICLE_CLASSES[class_id],
                    "confidence": round(float(confidence), 3),
                    "direction": direction,
                    "status": status,
                    "wrong_way": is_wrong_way,
                    "bbox": [x1, y1, x2, y2],
                    "center": [center_x, center_y]
                })

        # Update automatic barrier simulation.
        current_barrier = update_auto_barrier(
            wrong_way_count > 0
        )

        return jsonify({
            "success": True,
            "detections": detections,
            "total_vehicles": len(detections),
            "wrong_way": wrong_way_count > 0,
            "wrong_way_count": wrong_way_count,
            "normal_direction": NORMAL_DIRECTION,
            "barrier": current_barrier
        })

    except Exception as error:
        print("Detection error:", error)

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# VIOLATION HISTORY API
# =========================================================

@app.route("/api/history", methods=["GET"])
def get_history():

    with db_lock:
        connection = get_db()
        cursor = connection.cursor()

        cursor.execute("""
            SELECT
                id,
                vehicle_type,
                track_id,
                direction,
                timestamp
            FROM violations
            ORDER BY id DESC
        """)

        rows = cursor.fetchall()
        connection.close()

    history = []

    for row in rows:
        history.append({
            "id": row["id"],
            "vehicle": row["vehicle_type"],
            "vehicle_type": row["vehicle_type"],
            "track_id": row["track_id"],
            "direction": row["direction"],
            "status": "Wrong Way",
            "timestamp": row["timestamp"],
            "time": row["timestamp"]
        })

    return jsonify({
        "success": True,
        "history": history,
        "violations": history,
        "total": len(history)
    })


# =========================================================
# CLEAR HISTORY API
# =========================================================

@app.route("/api/clear-history", methods=["POST", "DELETE"])
def clear_history():

    with db_lock:
        connection = get_db()
        cursor = connection.cursor()

        cursor.execute("DELETE FROM violations")

        connection.commit()
        connection.close()

    with state_lock:
        reported_tracks.clear()

    return jsonify({
        "success": True,
        "message": "Violation history cleared."
    })


# =========================================================
# START APPLICATION
# =========================================================

if __name__ == "__main__":

    init_database()
    load_model()

    print("--------------------------------------")
    print(" SMART SAFE TRAFFIC MONITORING SYSTEM ")
    print("--------------------------------------")
    print("Camera 01 normal direction: TOP TO BOTTOM")
    print("Wrong Way Detection: FIXED DIRECTION")
    print("Barrier: WEBSITE SIMULATION ONLY")
    print("Warning delay:", WARNING_DELAY, "seconds")
    print("Barrier clear delay:", CLEAR_DELAY, "seconds")
    print("--------------------------------------")

    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", 5000)),
        debug=False
    )
