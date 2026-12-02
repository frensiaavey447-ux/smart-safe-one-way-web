
// ==========================================
// SMART SAFE - WEBCAM + YOLO + SIMULATION
// ==========================================

const $ = id => document.getElementById(id);

const webcam = $("webcam");
const webcamButton = $("webcamButton");
const webcamPlaceholder = $("webcamPlaceholder");
const aiCanvas = $("aiCanvas");
const aiCtx = aiCanvas.getContext("2d");

const mainTraffic = $("mainTraffic");
const miniTraffic = $("miniTraffic");
const barrier = document.querySelector(".barrier-slots");
const miniBarrier = $("miniBarrier");

const startButton = $("startButton");
const wrongWayButton = $("wrongWayButton");
const resetButton = $("resetButton");

let webcamStream = null;
let analyzeTimer = null;
let analyzing = false;
let aiAlarmActive = false;
let lastSoundTime = 0;

let audioContext = null;

let running = false;
let animationFrame = null;
let vehicles = [];
let lastSpawn = 0;

const vehicleTypes = [
    { icon: "🏍️", name: "Motor" },
    { icon: "🛵", name: "Motor" },
    { icon: "🚗", name: "Mobil" },
    { icon: "🚙", name: "Mobil" },
    { icon: "🚕", name: "Taksi" }
];


// ==========================================
// AUDIO WARNING
// ==========================================

// AudioContext dibuat saat pengguna menekan tombol webcam
// agar browser mengizinkan pemutaran suara.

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
        console.error("Audio tidak tersedia:", error);
    }
}

function playWarningSound() {
    const now = Date.now();

    // Hindari suara alarm diputar terlalu sering.
    if (now - lastSoundTime < 3500) return;

    lastSoundTime = now;

    try {
        prepareAudio();

        if (!audioContext) return;

        const startTime = audioContext.currentTime;

        // Tiga bunyi peringatan.
        for (let i = 0; i < 3; i++) {
            const oscillator = audioContext.createOscillator();
            const gain = audioContext.createGain();

            const beepStart = startTime + i * 0.35;

            oscillator.type = "square";
            oscillator.frequency.setValueAtTime(
                850,
                beepStart
            );

            gain.gain.setValueAtTime(0, beepStart);
            gain.gain.linearRampToValueAtTime(
                0.12,
                beepStart + 0.03
            );
            gain.gain.setValueAtTime(
                0.12,
                beepStart + 0.18
            );
            gain.gain.linearRampToValueAtTime(
                0,
                beepStart + 0.22
            );

            oscillator.connect(gain);
            gain.connect(audioContext.destination);

            oscillator.start(beepStart);
            oscillator.stop(beepStart + 0.23);
        }
    } catch (error) {
        console.error("Gagal memainkan alarm:", error);
    }
}


// ==========================================
// ALARM STATUS
// ==========================================

function activateAlarm() {
    $("alarmStatus").textContent = "ALARM AKTIF";

    const popup = $("alarmPopup");
    popup.style.display = "flex";
    popup.classList.add("show");

    if (!aiAlarmActive) {
        playWarningSound();
    }

    aiAlarmActive = true;
}

function deactivateAlarm() {
    aiAlarmActive = false;

    $("alarmStatus").textContent = "ALARM NONAKTIF";

    const popup = $("alarmPopup");
    popup.classList.remove("show");
    popup.style.display = "none";
}

$("closeAlarm").addEventListener("click", () => {
    $("alarmPopup").classList.remove("show");
    $("alarmPopup").style.display = "none";
});


// ==========================================
// BARRIER CONTROL
// ==========================================

function raiseBarrier() {
    barrier.classList.add("raised");
    miniBarrier.classList.add("raised");

    $("barrierStatus").textContent = "PENGHALANG NAIK";
    $("barrierLabel").textContent = "BOLLARD ACTIVE";
    $("barrierLabel").style.background = "#c52d32";
}

function lowerBarrier() {
    barrier.classList.remove("raised");
    miniBarrier.classList.remove("raised");

    $("barrierStatus").textContent = "PENGHALANG TURUN";
    $("barrierLabel").textContent = "AUTOMATIC BOLLARD";
    $("barrierLabel").style.background = "rgba(0,0,0,.55)";
}


// ==========================================
// WEBCAM
// ==========================================

webcamButton.addEventListener("click", async () => {

    // Jika kamera sudah aktif, matikan.
    if (webcamStream) {
        stopWebcam();
        return;
    }

    try {
        prepareAudio();

        if (!navigator.mediaDevices ||
            !navigator.mediaDevices.getUserMedia) {
            throw new Error(
                "Browser tidak mendukung akses webcam. Gunakan localhost."
            );
        }

        webcamButton.disabled = true;
        webcamButton.textContent = "Menghubungkan...";

        webcamStream = await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 640 },
                height: { ideal: 480 },
                facingMode: "user"
            },
            audio: false
        });

        webcam.srcObject = webcamStream;

        await new Promise(resolve => {
            webcam.onloadedmetadata = resolve;
        });

        await webcam.play();

        webcamPlaceholder.style.display = "none";
        webcam.style.display = "block";

        webcamButton.textContent = "Matikan Webcam";
        $("webcamStatus").textContent = "● Webcam terhubung - AI aktif";

        // Samakan ukuran canvas dengan gambar webcam.
        aiCanvas.width = webcam.videoWidth;
        aiCanvas.height = webcam.videoHeight;

        $("cameraDetection").textContent =
            "MENUNGGU DETEKSI AI";

        $("camera2Status").textContent =
            "● AI sedang menganalisis";

        // Mulai mengirim gambar webcam ke Flask.
        analyzeWebcamFrame();

    } catch (error) {
        console.error("WEBCAM ERROR:", error);

        alert(
            "Webcam gagal dibuka: " + error.message +
            "\n\nPastikan izin kamera sudah diberikan."
        );

        $("webcamStatus").textContent = "● Webcam gagal terhubung";

        webcamButton.textContent = "Aktifkan Webcam";

    } finally {
        webcamButton.disabled = false;
    }
});


function stopWebcam() {
    if (analyzeTimer) {
        clearTimeout(analyzeTimer);
        analyzeTimer = null;
    }

    if (webcamStream) {
        webcamStream.getTracks().forEach(track => track.stop());
        webcamStream = null;
    }

    webcam.srcObject = null;
    webcam.style.display = "none";

    webcamPlaceholder.style.display = "flex";

    aiCtx.clearRect(0, 0, aiCanvas.width, aiCanvas.height);

    aiCanvas.width = 0;
    aiCanvas.height = 0;

    webcamButton.textContent = "Aktifkan Webcam";

    $("webcamStatus").textContent = "● Kamera belum terhubung";
    $("cameraDetection").textContent = "TIDAK ADA PELANGGARAN";
    $("camera2Status").textContent = "● Kamera berhenti";

    miniTraffic.innerHTML = "";

    lowerBarrier();
    deactivateAlarm();

    $("roadMessage").textContent = "MENUNGGU KAMERA";
    $("roadStatus").innerHTML =
        '<span class="status-dot"></span> JALUR NORMAL';
}


// ==========================================
// SEND WEBCAM FRAME TO YOLO
// ==========================================

async function analyzeWebcamFrame() {

    if (!webcamStream || !webcam.videoWidth) return;

    if (analyzing) return;

    analyzing = true;

    try {
        // Ambil gambar dari webcam.
        const captureCanvas = document.createElement("canvas");

        const width = 640;
        const height = Math.round(
            webcam.videoHeight * width / webcam.videoWidth
        );

        captureCanvas.width = width;
        captureCanvas.height = height;

        const captureContext = captureCanvas.getContext("2d");

        captureContext.drawImage(
            webcam,
            0,
            0,
            width,
            height
        );

        const image = captureCanvas.toDataURL(
            "image/jpeg",
            0.75
        );

        // Kirim gambar ke backend Flask.
        const response = await fetch("/api/analyze", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                image: image,
                expected_direction: $("expectedDirection").value
            })
        });

        if (!response.ok) {
            const errorText = await response.text();
            throw new Error(
                "Server error " + response.status + ": " + errorText
            );
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error(data.error || "Analisis YOLO gagal");
        }

        // Gambar kotak deteksi.
        drawDetections(data.detections, width, height);

        // Update tampilan.
        updateDetectionInformation(data);

        // Update tampilan Camera 02.
        updateMiniCamera(data.detections, width, height);

        // Update penghalang dan alarm.
        updateAIResponse(data);

    } catch (error) {
        console.error("AI ANALYZE ERROR:", error);

        $("webcamStatus").textContent =
            "● Koneksi AI bermasalah";

        $("camera2Status").textContent =
            "● Gagal menerima data AI";

    } finally {
        analyzing = false;

        // Analisis gambar berikutnya.
        if (webcamStream) {
            analyzeTimer = setTimeout(
                analyzeWebcamFrame,
                650
            );
        }
    }
}


// ==========================================
// DRAW YOLO BOUNDING BOX
// ==========================================

function drawDetections(detections, width, height) {

    if (!aiCanvas.width || !aiCanvas.height) {
        aiCanvas.width = width;
        aiCanvas.height = height;
    }

    aiCtx.clearRect(
        0,
        0,
        aiCanvas.width,
        aiCanvas.height
    );

    detections.forEach(item => {

        const wrong = item.wrong_way;

        const color = wrong ? "#ff3030" : "#00e676";

        const x = item.x1;
        const y = item.y1;
        const w = item.x2 - item.x1;
        const h = item.y2 - item.y1;

        // Kotak kendaraan.
        aiCtx.strokeStyle = color;
        aiCtx.lineWidth = 3;

        aiCtx.strokeRect(x, y, w, h);

        // Label kendaraan.
        const label =
            item.vehicle +
            " ID:" + item.id +
            " " + Math.round(item.confidence * 100) + "%";

        aiCtx.font = "bold 15px Arial";

        const labelWidth = aiCtx.measureText(label).width + 12;

        aiCtx.fillStyle = color;

        aiCtx.fillRect(
            x,
            Math.max(0, y - 25),
            labelWidth,
            25
        );

        aiCtx.fillStyle = "#ffffff";

        aiCtx.fillText(
            label,
            x + 6,
            Math.max(17, y - 8)
        );

        // Status arah.
        if (wrong) {
            aiCtx.fillStyle = "#ff3030";
            aiCtx.font = "bold 17px Arial";

            aiCtx.fillText(
                "MELAWAN ARAH!",
                x,
                Math.min(height - 8, y + h + 22)
            );
        }
    });
}


// ==========================================
// UPDATE DETECTION INFORMATION
// ==========================================

function updateDetectionInformation(data) {

    $("vehicleCount").textContent =
        data.vehicle_count + " Kendaraan";

    $("cameraDetection").textContent =
        data.vehicle_count + " Kendaraan Terdeteksi";

    if (data.wrong_way_count > 0) {

        $("roadStatus").innerHTML =
            '<span class="status-dot" style="background:#ff3030"></span> PELANGGARAN TERDETEKSI';

        $("camera2Status").textContent =
            "⚠ Kendaraan melawan arah";

        $("roadMessage").textContent =
            "PERINGATAN! KENDARAAN MELAWAN ARAH TERDETEKSI";

    } else {

        $("roadStatus").innerHTML =
            '<span class="status-dot"></span> JALUR NORMAL';

        $("camera2Status").textContent =
            "● AI monitoring aktif";

        $("roadMessage").textContent =
            "Kondisi jalan normal. Monitoring berlangsung.";
    }

    $("webcamStatus").textContent =
        "● Webcam aktif - YOLO mendeteksi";
}


// ==========================================
// UPDATE CAMERA 02
// ==========================================

function updateMiniCamera(detections, width, height) {

    miniTraffic.innerHTML = "";

    detections.forEach(item => {

        const vehicle = document.createElement("span");

        vehicle.className = "mini-vehicle";

        const icons = {
            "Mobil": "🚗",
            "Motor": "🏍️",
            "Bus": "🚌",
            "Truk": "🚚"
        };

        vehicle.textContent = icons[item.vehicle] || "🚗";

        vehicle.style.left =
            (item.center_x / width * 100) + "%";

        vehicle.style.top =
            (item.center_y / height * 100) + "%";

        if (item.wrong_way) {
            vehicle.style.filter =
                "drop-shadow(0 0 6px red)";
        }

        miniTraffic.appendChild(vehicle);
    });
}


// ==========================================
// AI BARRIER RESPONSE
// ==========================================

function updateAIResponse(data) {

    if (data.wrong_way_count > 0) {

        activateAlarm();

        if (data.safe_to_raise) {

            raiseBarrier();

            $("roadMessage").textContent =
                "BOLLARD NAIK - KENDARAAN MELAWAN ARAH TERDETEKSI";

        } else {

            lowerBarrier();

            $("roadMessage").textContent =
                "PELANGGARAN TERDETEKSI - MENUNGGU AREA PENGHALANG AMAN";
        }

    } else {

        lowerBarrier();
        deactivateAlarm();
    }
}


// ==========================================
// SIMULATION VEHICLES
// ==========================================

function createVehicle(wrongWay = false) {

    const type = vehicleTypes[
        Math.floor(Math.random() * vehicleTypes.length)
    ];

    const lane = Math.random() > 0.5 ? 39 : 61;

    const element = document.createElement("div");

    element.className = "vehicle";
    element.textContent = type.icon;

    if (wrongWay) {
        element.classList.add("wrong-way");
    }

    mainTraffic.appendChild(element);

    vehicles.push({
        element,
        type: type.name,
        x: wrongWay ? 100 : -5,
        y: lane,
        speed: wrongWay ? 0.00024 : 0.00017,
        direction: wrongWay ? -1 : 1,
        wrongWay,
        detected: false,
        stopped: false
    });

    updateVehicleCountSimulation();
}


function updateVehicleCountSimulation() {
    // Jangan menimpa jumlah kendaraan YOLO saat webcam aktif.
    if (!webcamStream) {
        $("vehicleCount").textContent =
            vehicles.length + " Kendaraan";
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


function detectSimulationWrongWay(vehicle) {

    if (!vehicle.wrongWay || vehicle.detected) return;

    if (vehicle.x <= 58 && vehicle.x >= 42) {

        vehicle.detected = true;
        vehicle.stopped = true;

        raiseBarrier();
        activateAlarm();

        $("roadStatus").innerHTML =
            '<span class="status-dot" style="background:red"></span> PELANGGARAN TERDETEKSI';

        $("roadMessage").textContent =
            "KENDARAAN SIMULASI MELAWAN ARAH TERDETEKSI";

        addSimulationHistory(vehicle.type);
    }
}


function addSimulationHistory(vehicleType) {

    const tbody = $("historyBody");

    const empty = tbody.querySelector(".empty-history");

    if (empty) tbody.innerHTML = "";

    const row = document.createElement("tr");

    const values = [
        new Date().toLocaleString("id-ID"),
        "Camera 02",
        vehicleType,
        "Melawan Arah",
        "TERDETEKSI"
    ];

    values.forEach(value => {

        const cell = document.createElement("td");
        cell.textContent = value;

        row.appendChild(cell);
    });

    tbody.prepend(row);
}


// ==========================================
// SIMULATION LOOP
// ==========================================

function animationLoop(timestamp) {

    if (!running) return;

    if (timestamp - lastSpawn > 1300) {

        createVehicle(false);

        if (Math.random() > 0.55) {
            createVehicle(false);
        }

        lastSpawn = timestamp;
    }

    vehicles.forEach(vehicle => {

        if (!vehicle.stopped) {

            vehicle.x += vehicle.direction *
                vehicle.speed * 1000;

            detectSimulationWrongWay(vehicle);
        }

        updateSimulationVehicle(vehicle);
    });

    vehicles = vehicles.filter(vehicle => {

        const outside =
            vehicle.x > 108 || vehicle.x < -8;

        if (outside) {
            vehicle.element.remove();
        }

        return !outside;
    });

    updateVehicleCountSimulation();

    animationFrame = requestAnimationFrame(animationLoop);
}


function startSimulation() {

    if (running) return;

    running = true;
    lastSpawn = 0;

    $("roadMessage").classList.add("hidden");

    startButton.textContent = "● Simulasi Berjalan";
    startButton.disabled = true;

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
    }

    vehicles.forEach(vehicle => vehicle.element.remove());

    vehicles = [];

    mainTraffic.innerHTML = "";

    lowerBarrier();
    deactivateAlarm();

    $("roadStatus").innerHTML =
        '<span class="status-dot"></span> JALUR NORMAL';

    $("roadMessage").textContent =
        "SIMULASI SIAP DIJALANKAN";

    $("roadMessage").classList.remove("hidden");

    startButton.textContent = "▶ Mulai Simulasi";
    startButton.disabled = false;

    updateVehicleCountSimulation();
}


// ==========================================
// BUTTON EVENTS
// ==========================================

startButton.addEventListener("click", startSimulation);

wrongWayButton.addEventListener("click", spawnWrongWay);

resetButton.addEventListener("click", resetSimulation);


// ==========================================
// HISTORY FROM FLASK
// ==========================================

async function loadStats() {

    try {

        const response = await fetch("/api/stats");

        if (!response.ok) return;

        const data = await response.json();

        $("totalViolations").textContent =
            data.total_violations ?? 0;

        $("todayViolations").textContent =
            data.today_violations ?? 0;

    } catch (error) {
        console.error("Gagal mengambil statistik:", error);
    }
}


async function loadHistory() {

    try {

        const response = await fetch("/api/violations");

        if (!response.ok) return;

        const data = await response.json();

        const tbody = $("historyBody");

        tbody.innerHTML = "";

        if (!data.length) {
            tbody.innerHTML =
                '<tr><td colspan="5" class="empty-history">Belum ada pelanggaran terdeteksi</td></tr>';
            return;
        }

        data.forEach(item => {

            const row = document.createElement("tr");

            const values = [
                item.time || "-",
                item.camera || "Camera 01",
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
        console.error("Gagal mengambil riwayat:", error);
    }
}


// ==========================================
// CLEAR HISTORY
// ==========================================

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


// ==========================================
// CLOCK
// ==========================================

function updateClock() {

    const time = new Date().toLocaleTimeString("id-ID");

    $("cameraTime").textContent = time;
    $("simulationTime").textContent = time;
}

setInterval(updateClock, 1000);
updateClock();


// ==========================================
// INITIALIZATION
// ==========================================

loadStats();
loadHistory();
resetSimulation();

console.log("SMART SAFE: JavaScript berhasil dijalankan.");
