
import cv2
import base64
import sqlite3
import threading
import time
import numpy as np

from collections import deque
from datetime import datetime
from pathlib import Path
from flask import Flask, render_template, jsonify, request
from ultralytics import YOLO


# =========================================================
# 1. APPLICATION CONFIGURATION
# =========================================================

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 20 * 1024 * 1024

BASE_DIR = Path(__file__).resolve().parent
DATABASE_DIR = BASE_DIR / "database"
DATABASE_DIR.mkdir(exist_ok=True)

DATABASE_PATH = DATABASE_DIR / "smart_safe.db"
MODEL_PATH = BASE_DIR / "yolo11n.pt"

VEHICLE_CLASSES = [2, 3, 5, 7]

CONFIDENCE_THRESHOLD = 0.35

# Minimum horizontal movement in pixels.
MIN_MOVEMENT_PIXELS = 12

# Minimum consecutive wrong-way readings.
MIN_WRONG_WAY_FRAMES = 3

# Tracking configuration.
HISTORY_LENGTH = 8
TRACK_TIMEOUT = 8

# Two-lane direction configuration.
# Lane 1: normal right to left.
# Lane 2: normal left to right.
LANES = [
    {
        "id": "lane_1",
        "name": "Lane 1",
        "x_min": 0.0,
        "x_max": 0.5,
        "normal_direction": "right_to_left"
    },
    {
        "id": "lane_2",
        "name": "Lane 2",
        "x_min": 0.5,
        "x_max": 1.0,
        "normal_direction": "left_to_right"
    }
]

# Simulated bollard monitoring area.
# These values are normalized to the video dimensions.
BARRIER_ZONE = {
    "x_min": 0.20,
    "x_max": 0.80,
    "y_min": 0.65,
    "y_max": 1.00
}


# =========================================================
# 2. GLOBAL VARIABLES
# =========================================================

model = None

model_lock = threading.Lock()
db_lock = threading.Lock()

vehicle_positions = {}
logged_ids = set()

last_analysis_time = time.time()


# =========================================================
# 3. JSON CONVERSION
# =========================================================

def to_json_safe(value):
    """
    Convert NumPy values into standard Python values
    so Flask can serialize the response.
    """

    if isinstance(value, dict):
        return {
            str(key): to_json_safe(item)
            for key, item in value.items()
        }

    if isinstance(value, (list, tuple)):
        return [to_json_safe(item) for item in value]

    if isinstance(value, np.ndarray):
        return value.tolist()

    if isinstance(value, np.generic):
        return value.item()

    if isinstance(value, bool):
        return bool(value)

    return value


# =========================================================
# 4. DATABASE
# =========================================================

def get_db_connection():
    connection = sqlite3.connect(
        str(DATABASE_PATH),
        timeout=10
    )

    connection.row_factory = sqlite3.Row

    return connection


def init_database():

    with db_lock:
        connection = get_db_connection()

        cursor = connection.cursor()

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS violations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                vehicle TEXT NOT NULL,
                direction TEXT NOT NULL,
                confidence REAL DEFAULT 0,
                track_id INTEGER,
                timestamp TEXT NOT NULL
            )
        """)

        cursor.execute("""
            CREATE TABLE IF NOT EXISTS system_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event TEXT NOT NULL,
                description TEXT,
                timestamp TEXT NOT NULL
            )
        """)

        connection.commit()
        connection.close()

    print("[DATABASE] Database siap digunakan.")
    print(f"[DATABASE] Lokasi: {DATABASE_PATH}")


def save_violation(vehicle, direction, confidence, track_id):

    timestamp = datetime.now().strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    with db_lock:
        connection = get_db_connection()

        cursor = connection.cursor()

        cursor.execute("""
            INSERT INTO violations
            (vehicle, direction, confidence, track_id, timestamp)
            VALUES (?, ?, ?, ?, ?)
        """, (
            str(vehicle),
            str(direction),
            float(confidence),
            int(track_id),
            timestamp
        ))

        violation_id = cursor.lastrowid

        connection.commit()
        connection.close()

    print(
        f"[VIOLATION SAVED] ID={violation_id} | "
        f"Vehicle={vehicle} | Track={track_id}"
    )

    save_event(
        "WRONG_WAY",
        f"{vehicle} detected travelling against traffic."
    )

    return violation_id


def save_event(event, description):

    timestamp = datetime.now().strftime(
        "%Y-%m-%d %H:%M:%S"
    )

    with db_lock:
        connection = get_db_connection()

        cursor = connection.cursor()

        cursor.execute("""
            INSERT INTO system_events
            (event, description, timestamp)
            VALUES (?, ?, ?)
        """, (
            str(event),
            str(description),
            timestamp
        ))

        connection.commit()
        connection.close()


# =========================================================
# 5. LOAD YOLO MODEL
# =========================================================

def load_model():

    global model

    try:
        if not MODEL_PATH.exists():
            print("[AI ERROR] Model yolo11n.pt tidak ditemukan.")
            model = None
            return

        print("[AI] Loading YOLO11n...")

        model = YOLO(str(MODEL_PATH))

        print("[AI] YOLO11n berhasil dimuat.")

    except Exception as error:
        model = None
        print(f"[AI ERROR] Gagal memuat model: {error}")


# =========================================================
# 6. IMAGE PROCESSING
# =========================================================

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

        frame = cv2.imdecode(
            image_array,
            cv2.IMREAD_COLOR
        )

        return frame

    except Exception as error:
        print(f"[IMAGE ERROR] {error}")
        return None


# =========================================================
# 7. LANE DETECTION
# =========================================================

def get_lane(center_x, frame_width):

    if frame_width <= 0:
        return LANES[0]

    normalized_x = center_x / frame_width

    for lane in LANES:

        if (
            lane["x_min"]
            <= normalized_x
            < lane["x_max"]
        ):
            return lane

    return LANES[-1]


# =========================================================
# 8. VEHICLE DIRECTION ANALYSIS
# =========================================================

def analyze_vehicle_direction(
    track_id,
    center_x,
    frame_width
):

    track_id = int(track_id)

    # Create tracking history for a new vehicle.
    if track_id not in vehicle_positions:

        lane = get_lane(
            center_x,
            frame_width
        )

        vehicle_positions[track_id] = {
            "lane_id": lane["id"],
            "positions": deque(maxlen=HISTORY_LENGTH),
            "wrong_frames": 0,
            "last_seen": time.time(),
            "last_direction": "Analyzing",
            "violation_logged": False
        }

    state = vehicle_positions[track_id]

    state["last_seen"] = time.time()

    # Keep the original lane assignment for this track.
    lane = next(
        (
            item for item in LANES
            if item["id"] == state["lane_id"]
        ),
        LANES[0]
    )

    positions = state["positions"]

    positions.append(float(center_x))

    # Not enough tracking history yet.
    if len(positions) < 4:

        state["wrong_frames"] = 0
        state["last_direction"] = "Analyzing"

        return lane, "Analyzing"

    movement = positions[-1] - positions[0]

    # Movement is too small to determine direction.
    if abs(movement) < MIN_MOVEMENT_PIXELS:

        state["wrong_frames"] = 0
        state["last_direction"] = "Analyzing"

        return lane, "Analyzing"

    # Determine actual movement direction.
    if movement > 0:
        observed_direction = "left_to_right"
    else:
        observed_direction = "right_to_left"

    # Compare actual movement with the lane's normal direction.
    is_wrong_way = (
        observed_direction != lane["normal_direction"]
    )

    if is_wrong_way:

        state["wrong_frames"] += 1

        if state["wrong_frames"] >= MIN_WRONG_WAY_FRAMES:

            state["last_direction"] = "Wrong Way"

            return lane, "Wrong Way"

        state["last_direction"] = "Analyzing"

        return lane, "Analyzing"

    # Vehicle is travelling in the correct direction.
    state["wrong_frames"] = 0
    state["last_direction"] = "Normal"

    return lane, "Normal"


# =========================================================
# 9. BARRIER ZONE DETECTION
# =========================================================

def is_inside_barrier_zone(
    x1,
    y1,
    x2,
    y2,
    frame_width,
    frame_height
):

    if frame_width <= 0 or frame_height <= 0:
        return False

    zone_x1 = BARRIER_ZONE["x_min"] * frame_width
    zone_x2 = BARRIER_ZONE["x_max"] * frame_width

    zone_y1 = BARRIER_ZONE["y_min"] * frame_height
    zone_y2 = BARRIER_ZONE["y_max"] * frame_height

    overlap_x = (
        x1 <= zone_x2 and x2 >= zone_x1
    )

    overlap_y = (
        y1 <= zone_y2 and y2 >= zone_y1
    )

    return bool(overlap_x and overlap_y)


# =========================================================
# 10. CLEAN OLD TRACKS
# =========================================================

def clean_old_tracks():

    current_time = time.time()

    expired_tracks = []

    for track_id, state in vehicle_positions.items():

        elapsed = (
            current_time - state["last_seen"]
        )

        if elapsed > TRACK_TIMEOUT:
            expired_tracks.append(track_id)

    for track_id in expired_tracks:

        vehicle_positions.pop(
            track_id,
            None
        )

        logged_ids.discard(track_id)


# =========================================================
# 11. MAIN AI ANALYSIS
# =========================================================

def analyze_frame(frame):

    global last_analysis_time

    if model is None:

        return {
            "success": False,
            "error": "YOLO model is not available.",
            "detections": [],
            "vehicle_count": 0,
            "wrong_way": False,
            "wrong_way_tracks": [],
            "zone_occupied": False,
            "zone_vehicle_ids": [],
            "safe_to_lower": True,
            "lane_count": len(LANES)
        }

    frame_height, frame_width = frame.shape[:2]

    detections = []

    wrong_way_tracks = []
    zone_vehicle_ids = []

    zone_occupied = False

    try:

        with model_lock:

            results = model.track(
                frame,
                persist=True,
                tracker="bytetrack.yaml",
                classes=VEHICLE_CLASSES,
                conf=CONFIDENCE_THRESHOLD,
                verbose=False
            )

        for result in results:

            boxes = result.boxes

            if boxes is None or len(boxes) == 0:
                continue

            coordinates = boxes.xyxy.cpu().numpy()

            classes = boxes.cls.cpu().numpy()

            confidences = boxes.conf.cpu().numpy()

            if boxes.id is not None:
                track_ids = boxes.id.cpu().numpy()
            else:
                track_ids = [None] * len(coordinates)

            for index, box in enumerate(coordinates):

                x1, y1, x2, y2 = map(
                    int,
                    box
                )

                class_id = int(classes[index])

                confidence = float(
                    confidences[index]
                )

                track_id = track_ids[index]

                vehicle_name = result.names.get(
                    class_id,
                    "vehicle"
                )

                center_x = (x1 + x2) / 2

                # Track direction only when a track ID exists.
                if track_id is not None:

                    track_id = int(track_id)

                    lane, direction = analyze_vehicle_direction(
                        track_id,
                        center_x,
                        frame_width
                    )

                else:

                    lane = get_lane(
                        center_x,
                        frame_width
                    )

                    direction = "Analyzing"

                wrong_way = bool(
                    direction == "Wrong Way"
                )

                inside_zone = is_inside_barrier_zone(
                    x1,
                    y1,
                    x2,
                    y2,
                    frame_width,
                    frame_height
                )

                if inside_zone:

                    zone_occupied = True

                    if track_id is not None:
                        zone_vehicle_ids.append(
                            int(track_id)
                        )

                if wrong_way and track_id is not None:

                    wrong_way_tracks.append(
                        int(track_id)
                    )

                    # Save each track only once.
                    if track_id not in logged_ids:

                        save_violation(
                            vehicle_name,
                            direction,
                            confidence,
                            track_id
                        )

                        logged_ids.add(track_id)

                        vehicle_positions[
                            track_id
                        ]["violation_logged"] = True

                detection = {
                    "vehicle": str(vehicle_name),
                    "class_id": int(class_id),
                    "track_id": (
                        int(track_id)
                        if track_id is not None
                        else None
                    ),
                    "confidence": float(confidence),
                    "lane": str(lane["name"]),
                    "lane_id": str(lane["id"]),
                    "direction": str(direction),
                    "wrong_way": bool(wrong_way),
                    "inside_zone": bool(inside_zone),
                    "box": {
                        "x1": int(x1),
                        "y1": int(y1),
                        "x2": int(x2),
                        "y2": int(y2)
                    }
                }

                detections.append(detection)

                print(
                    f"[DETECTION] {vehicle_name} | "
                    f"ID={track_id} | "
                    f"Lane={lane['name']} | "
                    f"Direction={direction} | "
                    f"Zone={inside_zone}"
                )

        clean_old_tracks()

        wrong_way_tracks = list(
            set(wrong_way_tracks)
        )

        zone_vehicle_ids = list(
            set(zone_vehicle_ids)
        )

        last_analysis_time = time.time()

        result_data = {
            "success": True,
            "detections": detections,
            "vehicle_count": int(len(detections)),
            "wrong_way": bool(len(wrong_way_tracks) > 0),
            "wrong_way_tracks": wrong_way_tracks,
            "zone_occupied": bool(zone_occupied),
            "zone_vehicle_ids": zone_vehicle_ids,
            "safe_to_lower": bool(not zone_occupied),
            "lane_count": int(len(LANES))
        }

        return to_json_safe(result_data)

    except Exception as error:

        print(f"[ANALYSIS ERROR] {error}")

        return {
            "success": False,
            "error": str(error),
            "detections": [],
            "vehicle_count": 0,
            "wrong_way": False,
            "wrong_way_tracks": [],
            "zone_occupied": False,
            "zone_vehicle_ids": [],
            "safe_to_lower": True,
            "lane_count": len(LANES)
        }


# =========================================================
# 12. RESET TRACKING
# =========================================================

def clear_tracking():

    global vehicle_positions
    global logged_ids

    vehicle_positions.clear()
    logged_ids.clear()

    # Reset the internal tracker where supported.
    try:

        if model is not None and model.predictor is not None:

            trackers = getattr(
                model.predictor,
                "trackers",
                []
            )

            for tracker in trackers:

                if hasattr(tracker, "reset"):
                    tracker.reset()

    except Exception as error:

        print(f"[TRACK RESET WARNING] {error}")

    print("[TRACKING] Tracking berhasil direset.")


# =========================================================
# 13. DASHBOARD
# =========================================================

@app.route("/")
def index():

    return render_template("index.html")


# =========================================================
# 14. HEALTH CHECK
# =========================================================

@app.route("/api/health", methods=["GET"])
def api_health():

    ai_status = (
        "active"
        if model is not None
        else "offline"
    )

    return jsonify({
        "success": True,
        "status": "online",
        "ai_status": ai_status,
        "model": "YOLO11n",
        "camera_mode": "simulation/webcam",
        "lanes_monitored": len(LANES)
    })


# =========================================================
# 15. AI ANALYSIS API
# =========================================================

@app.route("/api/analyze", methods=["POST"])
def api_analyze():

    try:

        data = request.get_json(silent=True) or {}

        image_data = data.get("image")

        if not image_data:

            return jsonify({
                "success": False,
                "error": "Image data is missing."
            }), 400

        frame = decode_image(image_data)

        if frame is None:

            return jsonify({
                "success": False,
                "error": "Unable to decode image."
            }), 400

        result = analyze_frame(frame)

        return jsonify(
            to_json_safe(result)
        )

    except Exception as error:

        print(f"[API ANALYZE ERROR] {error}")

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 16. STATISTICS API
# =========================================================

@app.route("/api/stats", methods=["GET"])
def api_stats():

    try:

        today = datetime.now().strftime(
            "%Y-%m-%d"
        )

        with db_lock:

            connection = get_db_connection()

            cursor = connection.cursor()

            cursor.execute("""
                SELECT COUNT(*) AS total
                FROM violations
            """)

            total = cursor.fetchone()["total"]

            cursor.execute("""
                SELECT COUNT(*) AS total
                FROM violations
                WHERE timestamp LIKE ?
            """, (today + "%",))

            today_total = cursor.fetchone()["total"]

            connection.close()

        return jsonify({
            "success": True,
            "total_violations": int(total),
            "today_violations": int(today_total),
            "vehicle_count": len(vehicle_positions),
            "ai_status": (
                "active"
                if model is not None
                else "offline"
            )
        })

    except Exception as error:

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 17. VIOLATION HISTORY API
# =========================================================

@app.route("/api/violations", methods=["GET", "POST"])
def api_violations():

    if request.method == "POST":

        try:

            data = request.get_json(silent=True) or {}

            vehicle = data.get(
                "vehicle",
                "Unknown"
            )

            direction = data.get(
                "direction",
                "Wrong Way"
            )

            confidence = float(
                data.get("confidence", 0)
            )

            track_id = int(
                data.get("track_id", -1)
            )

            timestamp = datetime.now().strftime(
                "%Y-%m-%d %H:%M:%S"
            )

            with db_lock:

                connection = get_db_connection()

                cursor = connection.cursor()

                cursor.execute("""
                    INSERT INTO violations
                    (vehicle, direction, confidence, track_id, timestamp)
                    VALUES (?, ?, ?, ?, ?)
                """, (
                    vehicle,
                    direction,
                    confidence,
                    track_id,
                    timestamp
                ))

                connection.commit()

                violation_id = cursor.lastrowid

                connection.close()

            save_event(
                "MANUAL_SIMULATION",
                f"Manual wrong-way simulation: {vehicle}"
            )

            return jsonify({
                "success": True,
                "id": violation_id
            })

        except Exception as error:

            return jsonify({
                "success": False,
                "error": str(error)
            }), 500

    try:

        with db_lock:

            connection = get_db_connection()

            cursor = connection.cursor()

            cursor.execute("""
                SELECT *
                FROM violations
                ORDER BY id DESC
                LIMIT 100
            """)

            rows = cursor.fetchall()

            connection.close()

        violations = [
            dict(row)
            for row in rows
        ]

        return jsonify({
            "success": True,
            "violations": violations
        })

    except Exception as error:

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 18. CLEAR VIOLATION HISTORY
# =========================================================

@app.route("/api/violations/clear", methods=["DELETE"])
def api_clear_violations():

    try:

        with db_lock:

            connection = get_db_connection()

            cursor = connection.cursor()

            cursor.execute("""
                DELETE FROM violations
            """)

            connection.commit()

            connection.close()

        save_event(
            "HISTORY_CLEARED",
            "Violation history was cleared."
        )

        return jsonify({
            "success": True,
            "message": "Violation history cleared."
        })

    except Exception as error:

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 19. SYSTEM EVENTS API
# =========================================================

@app.route("/api/events", methods=["GET"])
def api_events():

    try:

        with db_lock:

            connection = get_db_connection()

            cursor = connection.cursor()

            cursor.execute("""
                SELECT *
                FROM system_events
                ORDER BY id DESC
                LIMIT 100
            """)

            rows = cursor.fetchall()

            connection.close()

        events = [
            dict(row)
            for row in rows
        ]

        return jsonify({
            "success": True,
            "events": events
        })

    except Exception as error:

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 20. DEVICE MONITORING API
# =========================================================

@app.route("/api/devices", methods=["GET"])
def api_devices():

    return jsonify({
        "success": True,
        "devices": [
            {
                "id": "camera_01",
                "name": "Camera 01",
                "role": "AI Vehicle Detection",
                "status": (
                    "active"
                    if model is not None
                    else "offline"
                )
            },
            {
                "id": "camera_02",
                "name": "Camera 02",
                "role": "Barrier Zone Monitoring",
                "status": "simulation"
            },
            {
                "id": "bollard_01",
                "name": "Smart Bollard",
                "role": "Visual Barrier Simulation",
                "status": "simulation"
            }
        ]
    })


# =========================================================
# 21. RESET TRACKING API
# =========================================================

@app.route("/api/reset-tracking", methods=["POST"])
def api_reset_tracking():

    try:

        clear_tracking()

        save_event(
            "TRACKING_RESET",
            "Vehicle tracking has been reset."
        )

        return jsonify({
            "success": True,
            "message": "Tracking reset successfully."
        })

    except Exception as error:

        return jsonify({
            "success": False,
            "error": str(error)
        }), 500


# =========================================================
# 22. START APPLICATION
# =========================================================

if __name__ == "__main__":

    print("=" * 55)
    print("       SMART SAFE TRAFFIC MONITORING")
    print("       One-Way Prevention System")
    print("=" * 55)

    init_database()

    load_model()

    print("[SYSTEM] Lane 1: Normal direction RIGHT TO LEFT")
    print("[SYSTEM] Lane 2: Normal direction LEFT TO RIGHT")
    print("[SYSTEM] Both lanes are monitored.")
    print("[SYSTEM] Bollard is simulation only.")

    app.run(
        host="0.0.0.0",
        port=5000,
        debug=False,
        threaded=True
    )
