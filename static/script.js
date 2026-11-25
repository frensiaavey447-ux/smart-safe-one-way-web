
/* ==========================================
   SMART SAFE - MAIN DASHBOARD
   SIMULATION + WEBCAM + DATABASE + HISTORY
========================================== */

const $ = id => document.getElementById(id);

const webcam = $("webcam");
const webcamButton = $("webcamButton");
const webcamPlaceholder = $("webcamPlaceholder");

const mainTraffic = $("mainTraffic");
const miniTraffic = $("miniTraffic");

const barrier = document.querySelector(".barrier-slots");
const miniBarrier = $("miniBarrier");

const startButton = $("startButton");
const wrongWayButton = $("wrongWayButton");
const resetButton = $("resetButton");

let webcamStream = null;
let running = false;
let animationFrame = null;
let vehicles = [];
let lastSpawn = 0;
let audioContext = null;
let lastSoundTime = 0;
let alarmActive = false;
let lastViolationTime = 0;

const vehicleTypes = [
    { icon: "🏍️", name: "Motor" },
    { icon: "🛵", name: "Motor" },
    { icon: "🚗", name: "Mobil" },
    { icon: "🚙", name: "Mobil" },
    { icon: "🚕", name: "Taksi" }
];


/* ==========================================
   SAFE ELEMENT HELPERS
========================================== */

function setText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
}

function setHTML(id, value) {
    const element = $(id);
    if (element) element.innerHTML = value;
}


/* ==========================================
   AUDIO ALARM
========================================== */

function prepareAudio() {
    try {
        if (!audioContext) {
            audioContext = new (
                window.AudioContext ||
                window.webkitAudioContext
            )();
        }

        if (audioContext.state === "suspended") {
            audioContext.resume();
        }
    } catch (error) {
        console.error("Audio error:", error);
    }
}

function playWarningSound() {
    const now = Date.now();

    if (now - lastSoundTime < 2000) return;

    lastSoundTime = now;

    prepareAudio();

    if (!audioContext) return;

    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = "square";
    oscillator.frequency.value = 850;

    gain.gain.setValueAtTime(0.12, audioContext.currentTime);
    gain.gain.exponentialRampToValueAtTime(
        0.001,
        audioContext.currentTime + 0.5
    );

    oscillator.connect(gain);
    gain.connect(audioContext.destination);

    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.5);
}


/* ==========================================
   ALARM
========================================== */

function activateAlarm() {
    setText("alarmStatus", "ALARM AKTIF");

    const popup = $("alarmPopup");

    if (popup) {
        popup.style.display = "flex";
        popup.classList.add("show");
    }

    if (!alarmActive) {
        playWarningSound();
    }

    alarmActive = true;
}

function deactivateAlarm() {
    alarmActive = false;

    setText("alarmStatus", "ALARM NONAKTIF");

    const popup = $("alarmPopup");

    if (popup) {
        popup.classList.remove("show");
        popup.style.display = "none";
    }
}

if ($("closeAlarm")) {
    $("closeAlarm").addEventListener("click", () => {
        const popup = $("alarmPopup");
        popup.classList.remove("show");
        popup.style.display = "none";
    });
}


/* ==========================================
   BARRIER / BOLLARD
========================================== */

function raiseBarrier() {
    if (barrier) barrier.classList.add("raised");
    if (miniBarrier) miniBarrier.classList.add("raised");

    if (miniBarrier) {
        miniBarrier.querySelectorAll("span").forEach(item => {
            item.classList.add("active");
        });
    }

    setText("barrierStatus", "PENGHALANG NAIK");
    setText("barrierLabel", "BOLLARD ACTIVE");

    if ($("barrierLabel")) {
        $("barrierLabel").style.background = "#c52d32";
    }
}

function lowerBarrier() {
    if (barrier) barrier.classList.remove("raised");
    if (miniBarrier) miniBarrier.classList.remove("raised");

    if (miniBarrier) {
        miniBarrier.querySelectorAll("span").forEach(item => {
            item.classList.remove("active");
        });
    }

    setText("barrierStatus", "PENGHALANG TURUN");
    setText("barrierLabel", "AUTOMATIC BOLLARD");

    if ($("barrierLabel")) {
        $("barrierLabel").style.background = "rgba(0,0,0,.55)";
    }
}


/* ==========================================
   DATABASE API
========================================== */

async function saveViolation(vehicleType) {
    try {
        const response = await fetch("/api/violations", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                vehicle: vehicleType,
                camera: "Camera 02",
                status: "Wrong Way"
            })
        });

        if (!response.ok) {
            throw new Error("Gagal menyimpan pelanggaran");
        }

        await loadStats();
        await loadHistory();

    } catch (error) {
        console.error("DATABASE ERROR:", error);
    }
}

async function loadStats() {
    try {
        const response = await fetch("/api/stats");
        if (!response.ok) throw new Error("Stats gagal dimuat");

        const data = await response.json();

        setText(
            "totalViolations",
            data.total_violations ?? data.total ?? 0
        );

        setText(
            "todayViolations",
            data.today_violations ?? data.today ?? 0
        );

    } catch (error) {
        console.error("STATS ERROR:", error);
    }
}

async function loadHistory() {
    try {
        const response = await fetch("/api/violations");
        if (!response.ok) throw new Error("History gagal dimuat");

        const data = await response.json();
        const tbody = $("historyBody");

        if (!tbody) return;

        tbody.innerHTML = "";

        if (data.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-history">
                        Belum ada pelanggaran terdeteksi
                    </td>
                </tr>
            `;
            return;
        }

        data.forEach(item => {
            const row = document.createElement("tr");

            const values = [
                item.time || "-",
                item.camera || "Camera 02",
                item.vehicle || "-",
                "Melawan Arah",
                item.status || "Terdeteksi"
            ];

            values.forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = value;
                row.appendChild(cell);
            });

            tbody.appendChild(row);
        });

    } catch (error) {
        console.error("HISTORY ERROR:", error);
    }
}


/* ==========================================
   CLEAR HISTORY
========================================== */

if ($("clearHistoryButton")) {
    $("clearHistoryButton").addEventListener("click", async () => {
        if (!confirm("Yakin ingin menghapus seluruh riwayat?")) {
            return;
        }

        try {
            const response = await fetch(
                "/api/violations/clear",
                { method: "DELETE" }
            );

            if (!response.ok) {
                throw new Error("Gagal menghapus riwayat");
            }

            await loadStats();
            await loadHistory();

        } catch (error) {
            alert(error.message);
        }
    });
}


/* ==========================================
   WEBCAM
========================================== */

if (webcamButton) {
    webcamButton.addEventListener("click", async () => {

        if (webcamStream) {
            stopWebcam();
            return;
        }

        try {
            prepareAudio();

            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error(
                    "Kamera membutuhkan HTTPS atau localhost."
                );
            }

            webcamButton.disabled = true;
            webcamButton.textContent = "Menghubungkan...";

            webcamStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    width: { ideal: 640 },
                    height: { ideal: 480 }
                },
                audio: false
            });

            webcam.srcObject = webcamStream;

            await webcam.play();

            if (webcamPlaceholder) {
                webcamPlaceholder.style.display = "none";
            }

            webcam.style.display = "block";

            webcamButton.textContent = "Matikan Webcam";

            setText(
                "webcamStatus",
                "● Webcam terhubung - Preview Aktif"
            );

            setText("cameraDetection", "KAMERA AKTIF");

            setText(
                "camera2Status",
                "● Menunggu simulasi deteksi"
            );

        } catch (error) {
            console.error("WEBCAM ERROR:", error);

            alert("Kamera gagal dibuka: " + error.message);

            setText("webcamStatus", "● Kamera gagal terhubung");

            webcamButton.textContent = "Aktifkan Webcam";

        } finally {
            webcamButton.disabled = false;
        }
    });
}

function stopWebcam() {
    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
        webcamStream = null;
    }

    if (webcam) {
        webcam.srcObject = null;
        webcam.style.display = "none";
    }

    if (webcamPlaceholder) {
        webcamPlaceholder.style.display = "flex";
    }

    if (webcamButton) {
        webcamButton.textContent = "Aktifkan Webcam";
    }

    setText("webcamStatus", "● Kamera belum terhubung");
    setText("cameraDetection", "TIDAK ADA PELANGGARAN");
    setText("camera2Status", "● Kamera berhenti");
}


/* ==========================================
   VEHICLE SIMULATION
========================================== */

function createVehicle(wrongWay = false) {
    if (!mainTraffic) return;

    const type = vehicleTypes[
        Math.floor(Math.random() * vehicleTypes.length)
    ];

    const element = document.createElement("div");

    element.className = "vehicle";
    element.textContent = type.icon;

    if (wrongWay) {
        element.classList.add("wrong-way");
    }

    mainTraffic.appendChild(element);

    const vehicle = {
        element: element,
        type: type.name,
        x: wrongWay ? 105 : -5,
        y: wrongWay ? 61 : 39,
        speed: wrongWay ? 0.11 : 0.075,
        direction: wrongWay ? -1 : 1,
        wrongWay: wrongWay,
        detected: false,
        stopped: false
    };

    vehicles.push(vehicle);

    updateVehicleCountSimulation();
}

function updateVehicleCountSimulation() {
    if (!webcamStream) {
        setText("vehicleCount", vehicles.length + " Kendaraan");
    }
}

function updateSimulationVehicle(vehicle) {
    vehicle.element.style.left = vehicle.x + "%";
    vehicle.element.style.top = vehicle.y + "%";

    vehicle.element.style.transform =
        vehicle.direction === -1
            ? "translate(-50%, -50%) scaleX(-1)"
            : "translate(-50%, -50%)";
}


/* ==========================================
   WRONG WAY DETECTION
========================================== */

function detectSimulationWrongWay(vehicle) {
    if (!vehicle.wrongWay || vehicle.detected) return;

    if (vehicle.x <= 58 && vehicle.x >= 42) {

        vehicle.detected = true;
        vehicle.stopped = true;

        raiseBarrier();
        activateAlarm();

        setHTML(
            "roadStatus",
            '<span class="status-dot" style="background:red"></span> PELANGGARAN TERDETEKSI'
        );

        setText(
            "roadMessage",
            "KENDARAAN MELAWAN ARAH TERDETEKSI!"
        );

        setText(
            "cameraDetection",
            "⚠ KENDARAAN MELAWAN ARAH"
        );

        setText(
            "camera2Status",
            "⚠ Pelanggaran terdeteksi"
        );

        // Simpan ke database satu kali per kendaraan.
        saveViolation(vehicle.type);
    }
}


/* ==========================================
   ANIMATION LOOP
========================================== */

function animationLoop(timestamp) {
    if (!running) return;

    if (timestamp - lastSpawn > 1800) {
        createVehicle(false);

        if (Math.random() > 0.6) {
            createVehicle(false);
        }

        lastSpawn = timestamp;
    }

    vehicles.forEach(vehicle => {
        if (!vehicle.stopped) {
            vehicle.x += vehicle.direction * vehicle.speed;
            detectSimulationWrongWay(vehicle);
        }

        updateSimulationVehicle(vehicle);
    });

    vehicles = vehicles.filter(vehicle => {
        const outside = vehicle.x > 110 || vehicle.x < -10;

        if (outside) {
            vehicle.element.remove();
        }

        return !outside;
    });

    updateVehicleCountSimulation();

    animationFrame = requestAnimationFrame(animationLoop);
}


/* ==========================================
   SIMULATION BUTTONS
========================================== */

function startSimulation() {
    if (running) return;

    prepareAudio();

    running = true;
    lastSpawn = 0;

    if ($("roadMessage")) {
        $("roadMessage").classList.remove("hidden");
        setText("roadMessage", "SIMULASI BERJALAN");
    }

    if (startButton) {
        startButton.textContent = "● Simulasi Berjalan";
        startButton.disabled = true;
    }

    animationFrame = requestAnimationFrame(animationLoop);
}

function spawnWrongWay() {
    if (!running) {
        startSimulation();
    }

    createVehicle(true);
}

function resetSimulation() {
    running = false;

    if (animationFrame) {
        cancelAnimationFrame(animationFrame);
        animationFrame = null;
    }

    vehicles.forEach(vehicle => vehicle.element.remove());

    vehicles = [];

    if (mainTraffic) mainTraffic.innerHTML = "";

    if (miniTraffic) miniTraffic.innerHTML = "";

    lowerBarrier();
    deactivateAlarm();

    setHTML(
        "roadStatus",
        '<span class="status-dot"></span> JALUR NORMAL'
    );

    setText("roadMessage", "SIMULASI SIAP DIJALANKAN");

    if (startButton) {
        startButton.textContent = "▶ Mulai Simulasi";
        startButton.disabled = false;
    }

    setText("cameraDetection", "TIDAK ADA PELANGGARAN");
    setText("camera2Status", "● Monitoring siap");

    updateVehicleCountSimulation();
}

if (startButton) {
    startButton.addEventListener("click", startSimulation);
}

if (wrongWayButton) {
    wrongWayButton.addEventListener("click", spawnWrongWay);
}

if (resetButton) {
    resetButton.addEventListener("click", resetSimulation);
}


/* ==========================================
   CLOCK
========================================== */

function updateClock() {
    const time = new Date().toLocaleTimeString("id-ID");

    setText("cameraTime", time);
    setText("simulationTime", time);
}

setInterval(updateClock, 1000);


/* ==========================================
   INITIALIZATION
========================================== */

async function initializeDashboard() {
    resetSimulation();

    await loadStats();
    await loadHistory();

    console.log("SMART SAFE berhasil dijalankan.");
}

initializeDashboard();

// Refresh statistik dan riwayat setiap 5 detik.
setInterval(() => {
    loadStats();
    loadHistory();
}, 5000);
