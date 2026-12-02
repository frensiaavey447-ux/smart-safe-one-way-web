
/* =========================================================
   SMART SAFE - AI TRAFFIC MONITORING
   Webcam + Upload Video + YOLO + Alarm + Bollard Simulation
   Sesuai dengan index.html dan app.py
   ========================================================= */

const API = {
    analyze: "/api/analyze",
    health: "/api/health",
    stats: "/api/stats",
    violations: "/api/violations",
    clearViolations: "/api/violations/clear",
    resetTracking: "/api/reset-tracking"
};

// =========================================================
// GLOBAL VARIABLES
// =========================================================

let webcamStream = null;
let videoObjectURL = null;
let analysisTimer = null;
let statsTimer = null;

let isAnalyzing = false;
let isProcessing = false;

let audioContext = null;
let alarmOscillator = null;
let alarmInterval = null;

let barrierIsRaised = false;
let barrierClearTimer = null;

let currentSource = null;
let latestZoneOccupied = false;
let latestWrongWay = false;

let manualSimulationTimer = null;

// =========================================================
// DOM HELPERS
// =========================================================

function getElement(id) {
    return document.getElementById(id);
}

function setCameraText(value) {
    setText("cameraText", value);
    setText("cameraOverviewText", value);
}

function setCameraText(value) {
    // HTML kamu saat ini memiliki cameraText dua kali.
    document.querySelectorAll('[id="cameraText"]').forEach(element => {
        element.textContent = value;
    });
}

function setCameraStatus(status, connected) {
    setText("cameraMetric", status);
    setText("camState", status);
    setCameraText(connected ? "Kamera terhubung" : "Menunggu kamera");

    const dot = getElement("cameraDot");
    if (dot) {
        dot.style.background = connected ? "#00d084" : "#888";
    }
}

function setAIStatus(status, active) {
    setText("sensorText", status);
    setText("sensorState", status);

    const dot = getElement("sensorDot");
    if (dot) {
        dot.style.background = active ? "#00d084" : "#888";
    }
}

function setOverlay(message, visible = true) {
    const overlay = getElement("cameraOverlay");
    if (!overlay) return;

    overlay.textContent = message;
    overlay.style.display = visible ? "flex" : "none";
}

// =========================================================
// INITIALIZATION
// =========================================================

document.addEventListener("DOMContentLoaded", () => {
    initializeDashboard();
});

function initializeDashboard() {
    console.log("SMART SAFE initialized.");

    setupNavigation();
    setupVideoInput();

    loadStats();
    loadHistory();
    checkBackend();

    statsTimer = setInterval(() => {
        loadStats();
        checkBackend();
    }, 5000);

    setCameraStatus("OFFLINE", false);
    setAIStatus("CHECKING", false);
    setBarrier(false);

    setText("directionSummary", "Waiting");
    setText("vehicleStatus", "Waiting");
    setText("directionStatus", "Waiting");
    setText("warningStatus", "Safe");
    setText("cameraMessage", "Menunggu proses deteksi.");
}

// =========================================================
// PAGE NAVIGATION
// =========================================================

function setupNavigation() {
    const navButtons = document.querySelectorAll(".nav button");

    navButtons.forEach(button => {
        button.addEventListener("click", () => {
            const pageName = button.dataset.page;

            document.querySelectorAll(".nav button").forEach(item => {
                item.classList.remove("active");
            });

            button.classList.add("active");

            document.querySelectorAll(".page").forEach(page => {
                page.classList.remove("active");
            });

            const selectedPage = getElement(`page-${pageName}`);
            if (selectedPage) selectedPage.classList.add("active");

            const titles = {
                dashboard: "Dashboard",
                camera: "Camera Monitoring",
                alerts: "Alert & Riwayat",
                status: "Status Sistem"
            };

            setText("pageTitle", titles[pageName] || "SMART SAFE");
        });
    });
}

// =========================================================
// VIDEO INPUT
// =========================================================

function setupVideoInput() {
    const input = getElement("videoInput");

    if (!input) return;

    input.addEventListener("change", event => {
        const file = event.target.files[0];

        if (file) {
            startUploadedVideo(file);
        }

        // Memungkinkan memilih file yang sama lagi.
        input.value = "";
    });
}

// =========================================================
// START WEBCAM
// =========================================================

async function startCamera() {
    try {
        if (!navigator.mediaDevices?.getUserMedia) {
            alert("Browser tidak mendukung akses webcam.");
            return;
        }

        stopVideoSource();

        const video = getElement("cameraVideo");
        if (!video) {
            alert("Elemen cameraVideo tidak ditemukan.");
            return;
        }

        webcamStream = await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        });

        video.srcObject = webcamStream;
        video.removeAttribute("src");
        video.loop = false;
        video.muted = true;
        video.playsInline = true;

        await video.play();

        currentSource = "webcam";

        setCameraStatus("ONLINE", true);
        setOverlay("", false);

        setText("cameraMessage", "Webcam aktif. Tekan Start AI Detection.");

        console.log("Webcam connected.");

    } catch (error) {
        console.error("Webcam error:", error);

        setCameraStatus("OFFLINE", false);

        alert(
            "Webcam tidak dapat diakses. Pastikan izin kamera diberikan " +
            "dan halaman dibuka melalui HTTPS atau localhost."
        );
    }
}

// =========================================================
// UPLOAD VIDEO
// =========================================================

async function startUploadedVideo(file) {
    try {
        if (!file.type.startsWith("video/")) {
            alert("File yang dipilih bukan video.");
            return;
        }

        stopVideoSource();

        const video = getElement("cameraVideo");
        if (!video) return;

        videoObjectURL = URL.createObjectURL(file);

        video.srcObject = null;
        video.src = videoObjectURL;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;

        await video.play();

        currentSource = "upload";

        setCameraStatus("VIDEO READY", true);
        setOverlay("", false);

        setText(
            "cameraMessage",
            `Video ${file.name} berhasil dimuat. Tekan Start AI Detection.`
        );

        console.log("Video loaded:", file.name);

    } catch (error) {
        console.error("Upload video error:", error);
        alert("Video tidak dapat diputar. Coba format MP4.");
    }
}

// =========================================================
// STOP VIDEO SOURCE
// =========================================================

function stopVideoSource() {
    stopAI();

    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
        webcamStream = null;
    }

    const video = getElement("cameraVideo");

    if (video) {
        video.pause();
        video.srcObject = null;
        video.removeAttribute("src");
        video.load();
    }

    if (videoObjectURL) {
        URL.revokeObjectURL(videoObjectURL);
        videoObjectURL = null;
    }

    currentSource = null;

    deactivateAlarm();
    clearBarrierTimer();
    setBarrier(false);

    setCameraStatus("OFFLINE", false);
    setOverlay("Menunggu kamera atau video...", true);
}

// =========================================================
// START AI DETECTION
// =========================================================

async function startAI() {
    const video = getElement("cameraVideo");

    if (!video || !currentSource) {
        alert("Aktifkan webcam atau upload video terlebih dahulu.");
        return;
    }

    if (video.readyState < 2 || !video.videoWidth) {
        alert("Video belum siap. Tunggu beberapa saat lalu coba lagi.");
        return;
    }

    if (isAnalyzing) return;

    try {
        // Membuka izin audio setelah interaksi pengguna.
        const AudioContextClass =
            window.AudioContext || window.webkitAudioContext;

        if (AudioContextClass && !audioContext) {
            audioContext = new AudioContextClass();
        }

        if (audioContext?.state === "suspended") {
            await audioContext.resume();
        }

        await resetBackendTracking();

        isAnalyzing = true;

        setAIStatus("ACTIVE", true);
        setText("cameraMessage", "AI sedang menganalisis video...");
        setOverlay("", false);

        // Analisis langsung, lalu setiap 400 ms.
        analyzeCurrentFrame();

        analysisTimer = setInterval(() => {
            analyzeCurrentFrame();
        }, 400);

        console.log("AI detection started.");

    } catch (error) {
        console.error("Start AI error:", error);
        alert("AI gagal dimulai. Periksa koneksi backend.");
    }
}

// =========================================================
// STOP AI DETECTION
// =========================================================

function stopAI() {
    isAnalyzing = false;

    if (analysisTimer) {
        clearInterval(analysisTimer);
        analysisTimer = null;
    }

    isProcessing = false;

    setAIStatus("INACTIVE", false);

    deactivateAlarm();
    clearBarrierTimer();
    setBarrier(false);

    latestWrongWay = false;
    latestZoneOccupied = false;

    setText("warningStatus", "Safe");
    setText("directionStatus", "Stopped");
    setText("barrierStatus", "STANDBY");
    setText("cameraMessage", "AI Detection dihentikan.");

    const canvas = getElement("aiCanvas");
    if (canvas) {
        const context = canvas.getContext("2d");
        context.clearRect(0, 0, canvas.width, canvas.height);
    }

    console.log("AI detection stopped.");
}

// =========================================================
// RESET BACKEND TRACKING
// =========================================================

async function resetBackendTracking() {
    try {
        await fetch(API.resetTracking, {
            method: "POST"
        });
    } catch (error) {
        console.warn("Tracking reset failed:", error);
    }
}

// =========================================================
// SEND VIDEO FRAME TO FLASK
// =========================================================

async function analyzeCurrentFrame() {
    if (!isAnalyzing || isProcessing) return;

    const video = getElement("cameraVideo");
    const canvas = getElement("aiCanvas");

    if (!video || !canvas) return;

    if (video.readyState < 2 ||
        video.videoWidth === 0 ||
        video.videoHeight === 0) {
        return;
    }

    isProcessing = true;

    try {
        const context = canvas.getContext("2d");

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        context.drawImage(
            video,
            0,
            0,
            canvas.width,
            canvas.height
        );

        const imageData = canvas.toDataURL("image/jpeg", 0.75);

        const response = await fetch(API.analyze, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                image: imageData
            })
        });

        if (!response.ok) {
            throw new Error(`Server error: ${response.status}`);
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error(data.error || "Analisis gagal.");
        }

        updateDetectionInformation(data);
        drawDetectionBoxes(data.detections || []);
        handleWrongWayState(data);

    } catch (error) {
        console.error("AI analysis error:", error);
        setText("cameraMessage", `AI Error: ${error.message}`);

    } finally {
        isProcessing = false;
    }
}

// =========================================================
// UPDATE DETECTION INFORMATION
// =========================================================

function updateDetectionInformation(data) {
    const detections = data.detections || [];
    const vehicleCount = data.vehicle_count ?? detections.length;

    const wrongWayCount = detections.filter(
        item => item.wrong_way
    ).length;

    setText("countVehicle", vehicleCount);
    setText("vehicleStatus", `${vehicleCount} kendaraan`);

    setText(
        "directionStatus",
        wrongWayCount > 0 ? "Wrong Way" : "Normal / Analyzing"
    );

    setText(
        "warningStatus",
        wrongWayCount > 0 ? "DANGER" : "SAFE"
    );

    setText(
        "directionSummary",
        wrongWayCount > 0
            ? `${wrongWayCount} Wrong Way`
            : "Normal / Analyzing"
    );

    setText(
        "cameraMessage",
        vehicleCount > 0
            ? `${vehicleCount} kendaraan sedang dipantau oleh AI.`
            : "Belum ada kendaraan terdeteksi."
    );

    setText("systemPill", "AI MONITORING");

    if (wrongWayCount > 0) {
        setText(
            "quickMessage",
            `${wrongWayCount} kendaraan terdeteksi melawan arah!`
        );
    } else {
        setText(
            "quickMessage",
            "Monitoring berjalan. Belum ada pelanggaran terdeteksi."
        );
    }
}

// =========================================================
// DRAW YOLO BOUNDING BOXES
// Backend mengirim box sebagai objek, bukan array.
// =========================================================

function drawDetectionBoxes(detections) {
    const video = getElement("cameraVideo");
    const canvas = getElement("aiCanvas");

    if (!video || !canvas) return;

    const context = canvas.getContext("2d");

    if (
        canvas.width !== video.videoWidth ||
        canvas.height !== video.videoHeight
    ) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
    }

    context.clearRect(0, 0, canvas.width, canvas.height);

    detections.forEach(item => {
        const box = item.box || item.bbox;
        if (!box) return;

        let x1, y1, x2, y2;

        if (Array.isArray(box)) {
            [x1, y1, x2, y2] = box;
        } else {
            ({ x1, y1, x2, y2 } = box);
        }

        if (![x1, y1, x2, y2].every(Number.isFinite)) return;

        const wrongWay = Boolean(item.wrong_way);

        context.strokeStyle = wrongWay ? "#ff3333" : "#00e676";
        context.lineWidth = 3;

        context.strokeRect(
            x1,
            y1,
            x2 - x1,
            y2 - y1
        );

        const label =
            `${item.vehicle || "Vehicle"} ` +
            `${item.confidence ?? 0}% ` +
            `ID:${item.track_id ?? "-"} ` +
            `${item.direction || ""}`;

        context.font = "bold 14px Arial";

        const textWidth = context.measureText(label).width;
        const labelY = Math.max(0, y1 - 26);

        context.fillStyle = wrongWay ? "#d71920" : "#008f50";

        context.fillRect(
            x1,
            labelY,
            textWidth + 12,
            25
        );

        context.fillStyle = "#ffffff";
        context.fillText(
            label,
            x1 + 6,
            labelY + 17
        );
    });
}

// =========================================================
// WRONG-WAY + BARRIER LOGIC
// =========================================================

function handleWrongWayState(data) {
    const wrongWay = Boolean(data.wrong_way);
    const zoneOccupied = Boolean(data.zone_occupied);

    latestWrongWay = wrongWay;
    latestZoneOccupied = zoneOccupied;

    // 1. Kendaraan melawan arah:
    // Naikkan bollard dan aktifkan alarm.
    if (wrongWay) {
        clearBarrierTimer();

        setBarrier(true);
        activateAlarm();

        setText("safeMetric", "BAHAYA");
        setText("barrierStatus", "RAISED");
        setText("warningStatus", "WRONG WAY");

        return;
    }

    // Tidak ada kendaraan melawan arah.
    deactivateAlarm();

    // 2. Area bollard masih ditempati kendaraan:
    // Bollard tetap naik, tidak boleh diturunkan.
    if (zoneOccupied && barrierIsRaised) {
        clearBarrierTimer();

        setText("safeMetric", "MENUNGGU");
        setText("barrierStatus", "AREA OCCUPIED");

        return;
    }

    // 3. Area kosong:
    // Tunggu 3,5 detik sebelum bollard diturunkan.
    if (barrierIsRaised && !zoneOccupied && !barrierClearTimer) {
        barrierClearTimer = setTimeout(() => {
            barrierClearTimer = null;

            // Periksa kembali status terbaru sebelum menurunkan.
            if (!latestWrongWay && !latestZoneOccupied) {
                setBarrier(false);
                setText("safeMetric", "AMAN");
                setText("warningStatus", "SAFE");
                setText("quickMessage", "Lalu lintas kembali normal.");
            }
        }, 3500);
    }

    if (!barrierIsRaised) {
        setText("safeMetric", "AMAN");
        setText("barrierStatus", "LOWERED");
    }
}

// =========================================================
// BOLLARD ANIMATION
// =========================================================

function setBarrier(raised) {
    barrierIsRaised = raised;

    const arm = getElement("barrierArm");
    const lamp = getElement("barrierLamp");

    if (arm) {
        arm.classList.toggle("closed", raised);
        arm.classList.toggle("raised", raised);
    }

    if (lamp) {
        lamp.classList.toggle("danger", raised);
        lamp.classList.toggle("safe", !raised);
    }

    setText(
        "barrierStatus",
        raised ? "RAISED" : "LOWERED"
    );

    setText(
        "safeMetric",
        raised ? "AKTIF" : "AMAN"
    );

    console.log(
        raised
            ? "SIMULATION: Bollard raised."
            : "SIMULATION: Bollard lowered."
    );
}

function clearBarrierTimer() {
    if (barrierClearTimer) {
        clearTimeout(barrierClearTimer);
        barrierClearTimer = null;
    }
}

// =========================================================
// ALARM SOUND
// =========================================================

function activateAlarm() {
    setText("warningStatus", "DANGER");
    setText("quickMessage", "PERINGATAN! Kendaraan melawan arah terdeteksi.");

    if (alarmOscillator) return;

    try {
        const AudioContextClass =
            window.AudioContext || window.webkitAudioContext;

        if (!AudioContextClass) return;

        if (!audioContext) {
            audioContext = new AudioContextClass();
        }

        if (audioContext.state === "suspended") {
            audioContext.resume();
        }

        alarmOscillator = audioContext.createOscillator();

        const gain = audioContext.createGain();

        alarmOscillator.type = "square";
        alarmOscillator.frequency.value = 880;
        gain.gain.value = 0.045;

        alarmOscillator.connect(gain);
        gain.connect(audioContext.destination);

        alarmOscillator.start();

        let highTone = true;

        alarmInterval = setInterval(() => {
            if (!alarmOscillator || !audioContext) return;

            highTone = !highTone;

            alarmOscillator.frequency.setValueAtTime(
                highTone ? 880 : 620,
                audioContext.currentTime
            );
        }, 350);

        // Simpan gain agar bisa dilepas saat alarm berhenti.
        alarmOscillator._gain = gain;

    } catch (error) {
        console.error("Alarm error:", error);
    }
}

function deactivateAlarm() {
    if (alarmInterval) {
        clearInterval(alarmInterval);
        alarmInterval = null;
    }

    if (alarmOscillator) {
        try {
            alarmOscillator.stop();
            alarmOscillator.disconnect();

            if (alarmOscillator._gain) {
                alarmOscillator._gain.disconnect();
            }
        } catch (error) {
            console.warn("Alarm stop:", error);
        }

        alarmOscillator = null;
    }
}

// =========================================================
// MANUAL SIMULATION BUTTONS
// =========================================================

function simulate(type) {
    clearTimeout(manualSimulationTimer);
    clearBarrierTimer();

    if (type === "normal") {
        deactivateAlarm();
        latestWrongWay = false;
        latestZoneOccupied = false;

        setBarrier(false);

        setText("vehicleStatus", "1 kendaraan");
        setText("directionStatus", "Normal");
        setText("warningStatus", "SAFE");
        setText("cameraMessage", "Simulasi kendaraan berjalan normal.");
        setText("quickMessage", "Kendaraan berjalan sesuai arah.");

        animateCar("normal-vehicle");

        return;
    }

    if (type === "wrong") {
        latestWrongWay = true;
        latestZoneOccupied = true;

        setBarrier(true);
        activateAlarm();

        setText("vehicleStatus", "1 kendaraan");
        setText("directionStatus", "Wrong Way");
        setText("warningStatus", "DANGER");
        setText("cameraMessage", "Simulasi kendaraan melawan arah.");
        setText("quickMessage", "PERINGATAN! Wrong-way terdeteksi.");

        animateCar("wrong-way");

        // Setelah beberapa detik, simulasi kendaraan meninggalkan zona.
        manualSimulationTimer = setTimeout(() => {
            latestWrongWay = false;
            latestZoneOccupied = false;

            deactivateAlarm();

            handleWrongWayState({
                wrong_way: false,
                zone_occupied: false
            });
        }, 5000);

        return;
    }

    if (type === "near") {
        latestWrongWay = false;
        latestZoneOccupied = true;

        clearBarrierTimer();
        setBarrier(true);
        deactivateAlarm();

        setText("vehicleStatus", "1 kendaraan");
        setText("directionStatus", "Area bollard");
        setText("warningStatus", "WAIT");
        setText("cameraMessage", "Kendaraan masih berada di area penghalang.");
        setText("quickMessage", "Bollard tetap naik sampai area kosong.");

        manualSimulationTimer = setTimeout(() => {
            latestZoneOccupied = false;

            handleWrongWayState({
                wrong_way: false,
                zone_occupied: false
            });
        }, 5000);
    }
}

function animateCar(className) {
    const car = getElement("car");
    if (!car) return;

    car.classList.remove("normal-vehicle", "wrong-way");
    void car.offsetWidth;
    car.classList.add(className);

    setTimeout(() => {
        car.classList.remove(className);
    }, 3000);
}

// =========================================================
// BACKEND HEALTH
// =========================================================

async function checkBackend() {
    try {
        const response = await fetch(API.health);

        if (!response.ok) {
            throw new Error("Backend tidak tersedia.");
        }

        const data = await response.json();

        if (data.ai_status === "active") {
            setAIStatus(
                isAnalyzing ? "ACTIVE" : "READY",
                isAnalyzing
            );

            setText("faultMessage", "Backend dan model YOLO11n siap digunakan.");
        } else {
            setAIStatus("OFFLINE", false);
            setText("faultMessage", "Model YOLO belum berhasil dimuat.");
        }

        setText("systemPill", "SYSTEM ONLINE");

    } catch (error) {
        console.error("Backend health error:", error);

        setText("systemPill", "BACKEND OFFLINE");
        setText("faultMessage", "Tidak dapat terhubung ke Flask backend.");
        setAIStatus("OFFLINE", false);
    }

    setText(
        "failSafeMessage",
        "SMART SAFE adalah prototipe akademik. Bollard hanya simulasi website."
    );
}

// =========================================================
// DASHBOARD STATISTICS
// =========================================================

async function loadStats() {
    try {
        const response = await fetch(API.stats);
        if (!response.ok) return;

        const data = await response.json();

        setText("countViolation", data.total_violations ?? 0);

    } catch (error) {
        console.error("Load stats error:", error);
    }
}

// =========================================================
// VIOLATION HISTORY
// =========================================================

async function loadHistory() {
    try {
        const response = await fetch(API.violations);
        if (!response.ok) return;

        const data = await response.json();
        const violations = data.violations || [];

        renderHistory(violations);

    } catch (error) {
        console.error("Load history error:", error);
    }
}

function renderHistory(violations) {
    const historyBody = getElement("history");
    if (!historyBody) return;

    historyBody.innerHTML = "";

    if (!violations.length) {
        const row = document.createElement("tr");
        const cell = document.createElement("td");

        cell.colSpan = 4;
        cell.textContent = "Belum ada riwayat pelanggaran.";

        row.appendChild(cell);
        historyBody.appendChild(row);

        return;
    }

    violations.forEach(item => {
        const row = document.createElement("tr");

        const values = [
            item.timestamp || "-",
            item.vehicle || "-",
            item.direction || "Wrong Way",
            item.confidence != null
                ? `${Number(item.confidence).toFixed(1)}%`
                : "-"
        ];

        values.forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
        });

        historyBody.appendChild(row);
    });
}

// =========================================================
// CLEAR HISTORY
// =========================================================

async function clearHistory() {
    const confirmed = confirm(
        "Yakin ingin menghapus seluruh riwayat pelanggaran?"
    );

    if (!confirmed) return;

    try {
        const response = await fetch(API.clearViolations, {
            method: "DELETE"
        });

        if (!response.ok) {
            throw new Error("Gagal menghapus riwayat.");
        }

        await loadHistory();
        await loadStats();

        alert("Riwayat pelanggaran berhasil dihapus.");

    } catch (error) {
        console.error("Clear history error:", error);
        alert("Riwayat gagal dihapus.");
    }
}

// =========================================================
// CLEANUP
// =========================================================

window.addEventListener("beforeunload", () => {
    stopAI();

    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
    }

    if (videoObjectURL) {
        URL.revokeObjectURL(videoObjectURL);
    }

    if (statsTimer) {
        clearInterval(statsTimer);
    }

    if (manualSimulationTimer) {
        clearTimeout(manualSimulationTimer);
    }

    deactivateAlarm();
});

console.log("SMART SAFE script loaded successfully.");
