
// ==========================================
// SMART SAFE - TRAFFIC MONITORING
// VIDEO UPLOAD + YOLO AI + BOLLARD SIMULATION
// ==========================================

const $ = (id) => document.getElementById(id);

const video = $("cameraFeed1");
const canvas = $("aiCanvas");
const ctx = canvas ? canvas.getContext("2d") : null;

let cameraStream = null;
let videoObjectURL = null;
let analysisTimer = null;

let processing = false;
let simulationRunning = false;
let wrongWayLatched = false;
let barrierRaised = false;
let alarmCooldown = false;

let cleanFrameCount = 0;
let simulationToken = 0;

const REQUIRED_CLEAR_FRAMES = 5;

// ==========================================
// SYSTEM LOG
// ==========================================

function log(message) {
    const area = $("systemLog");
    if (!area) return;

    const item = document.createElement("div");
    item.className = "log-entry";

    const time = new Date().toLocaleTimeString("id-ID");
    item.textContent = `[${time}] ${message}`;

    area.prepend(item);
}

function setText(id, value) {
    const element = $(id);
    if (element) element.textContent = value;
}

// ==========================================
// CAMERA DISPLAY
// ==========================================

function showVideo() {
    const placeholder = $("camera1Placeholder");

    if (placeholder) {
        placeholder.style.display = "none";
    }
}

function showPlaceholder() {
    const placeholder = $("camera1Placeholder");

    if (placeholder) {
        placeholder.style.display = "flex";
    }
}

// ==========================================
// VIDEO UPLOAD BUTTON
// ==========================================

function createVideoUploadButton() {
    const startButton = $("startCamera1");

    if (!startButton || $("uploadVideoButton")) return;

    const container = document.createElement("div");

    container.style.display = "inline-flex";
    container.style.alignItems = "center";
    container.style.gap = "8px";
    container.style.margin = "8px 0";

    const button = document.createElement("button");

    button.id = "uploadVideoButton";
    button.type = "button";
    button.textContent = "Upload Video";
    button.style.padding = "10px 15px";
    button.style.borderRadius = "8px";
    button.style.border = "1px solid #16bce5";
    button.style.background = "#12334a";
    button.style.color = "#ffffff";
    button.style.cursor = "pointer";

    const input = document.createElement("input");

    input.id = "videoFileInput";
    input.type = "file";
    input.accept = "video/*";
    input.style.display = "none";

    button.addEventListener("click", () => input.click());

    input.addEventListener("change", (event) => {
        const file = event.target.files[0];

        if (file) uploadVideo(file);

        input.value = "";
    });

    container.appendChild(button);
    container.appendChild(input);

    startButton.insertAdjacentElement("afterend", container);
}

// ==========================================
// START AI ANALYSIS
// ==========================================

function startAnalysis() {
    if (analysisTimer) {
        clearInterval(analysisTimer);
    }

    analysisTimer = setInterval(analyzeFrame, 1000);

    setTimeout(analyzeFrame, 500);

    setText("aiStatus", "ACTIVE");

    log("AI YOLO mulai menganalisis video.");
}

// ==========================================
// UPLOAD VIDEO
// ==========================================

async function uploadVideo(file) {
    if (!video) return;

    if (!file.type.startsWith("video/")) {
        alert("Silakan pilih file video.");
        return;
    }

    stopCamera1(false);

    if (videoObjectURL) {
        URL.revokeObjectURL(videoObjectURL);
        videoObjectURL = null;
    }

    videoObjectURL = URL.createObjectURL(file);

    video.srcObject = null;
    video.src = videoObjectURL;
    video.controls = true;
    video.loop = true;
    video.muted = true;
    video.playsInline = true;

    try {
        await video.play();

        showVideo();

        setText("camera1Status", "VIDEO ONLINE");
        setText("aiStatus", "ACTIVE");

        log("Video berhasil dimuat: " + file.name);

        startAnalysis();

    } catch (error) {
        console.error(error);

        log("Video gagal diputar: " + error.message);

        alert("Video gagal diputar. Coba gunakan file MP4.");
    }
}

// ==========================================
// START WEBCAM
// ==========================================

async function startCamera1() {
    try {
        if (!video) return;

        stopCamera1(false);

        if (videoObjectURL) {
            URL.revokeObjectURL(videoObjectURL);
            videoObjectURL = null;
        }

        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 1280 },
                height: { ideal: 720 }
            },
            audio: false
        });

        video.srcObject = cameraStream;
        video.removeAttribute("src");
        video.controls = false;

        await video.play();

        showVideo();

        setText("camera1Status", "ONLINE");
        setText("aiStatus", "ACTIVE");

        log("Camera 01 berhasil diaktifkan.");

        startAnalysis();

    } catch (error) {
        console.error(error);

        setText("camera1Status", "ERROR");

        log("Kamera gagal dibuka: " + error.message);

        alert("Kamera tidak dapat dibuka. Periksa izin browser.");
    }
}

// ==========================================
// STOP CAMERA / VIDEO
// ==========================================

function stopCamera1(showLog = true) {
    if (analysisTimer) {
        clearInterval(analysisTimer);
        analysisTimer = null;
    }

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    if (video) {
        video.pause();
        video.srcObject = null;
        video.removeAttribute("src");
        video.load();
    }

    if (ctx && canvas) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    setText("camera1Status", "OFFLINE");
    setText("aiStatus", "STANDBY");

    showPlaceholder();

    if (showLog) {
        log("Camera 01 / video dihentikan.");
    }
}

// ==========================================
// ANALYZE VIDEO FRAME
// ==========================================

async function analyzeFrame() {
    if (
        !video ||
        !video.videoWidth ||
        !video.videoHeight ||
        processing ||
        video.paused ||
        video.ended
    ) {
        return;
    }

    processing = true;

    try {
        const capture = document.createElement("canvas");

        capture.width = video.videoWidth;
        capture.height = video.videoHeight;

        const captureContext = capture.getContext("2d");

        captureContext.drawImage(
            video,
            0,
            0,
            capture.width,
            capture.height
        );

        const image = capture.toDataURL("image/jpeg", 0.75);

        const response = await fetch("/api/analyze", {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({ image })
        });

        if (!response.ok) {
            throw new Error(
                "Server AI memberikan status " + response.status
            );
        }

        const data = await response.json();

        if (!data.success) {
            throw new Error(data.error || "Analisis AI gagal.");
        }

        const detections = data.detections || [];

        drawDetections(detections);

        const vehicleCount =
            data.vehicle_count ?? detections.length;

        setText("vehicleCount", vehicleCount);
        setText("cameraVehicleCount", vehicleCount);

        const confidence = detections.length
            ? Math.round(
                detections.reduce(
                    (sum, item) => sum + Number(item.confidence || 0),
                    0
                ) / detections.length
            )
            : 0;

        setText("cameraConfidence", confidence + "%");

        setText(
            "camera1Time",
            new Date().toLocaleTimeString("id-ID")
        );

        const wrongWay =
            data.wrong_way === true ||
            detections.some(item => item.wrong_way === true);

        handleDetectionState(wrongWay);

    } catch (error) {
        console.error("AI error:", error);
        log("Analisis AI: " + error.message);

    } finally {
        processing = false;
    }
}

// ==========================================
// HANDLE WRONG-WAY STATE
// ==========================================

function handleDetectionState(wrongWay) {
    if (wrongWay) {
        cleanFrameCount = 0;

        if (!wrongWayLatched) {
            activateWrongWay();
        }

    } else {
        cleanFrameCount++;

        if (cleanFrameCount >= REQUIRED_CLEAR_FRAMES) {
            if (wrongWayLatched) {
                wrongWayLatched = false;

                log(
                    "Kondisi kembali normal. " +
                    "Deteksi kendaraan berikutnya siap."
                );
            }

            if (barrierRaised && !simulationRunning) {
                setBarrier(false);

                setText("stepSafety", "CLEAR");
                setText("stepBarrier", "LOWERED");

                setText("alertTitle", "SYSTEM NORMAL");

                setText(
                    "alertDescription",
                    "Tidak ada indikasi kendaraan melawan arah."
                );

                setText("alertStatus", "NORMAL");

                if ($("alertBanner")) {
                    $("alertBanner").classList.remove("warning");
                }

                log("Bollard simulasi diturunkan kembali.");
            }
        }
    }
}

// ==========================================
// DRAW YOLO DETECTION BOXES
// ==========================================

function drawDetections(detections) {
    if (!ctx || !canvas || !video) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    detections.forEach(detection => {
        if (!detection.box) return;

        // Backend mengirim box sebagai OBJECT,
        // bukan array.
        const x1 = Number(detection.box.x1);
        const y1 = Number(detection.box.y1);
        const x2 = Number(detection.box.x2);
        const y2 = Number(detection.box.y2);

        if (![x1, y1, x2, y2].every(Number.isFinite)) {
            return;
        }

        const wrong = detection.wrong_way === true;
        const color = wrong ? "#ff3b55" : "#00e0b8";

        ctx.strokeStyle = color;
        ctx.lineWidth = 3;

        ctx.strokeRect(
            x1,
            y1,
            x2 - x1,
            y2 - y1
        );

        const label =
            `${detection.vehicle || "Vehicle"} ` +
            `${detection.confidence ?? 0}%`;

        ctx.font = "bold 16px Arial";

        const textWidth = ctx.measureText(label).width + 12;
        const labelY = Math.max(0, y1 - 26);

        ctx.fillStyle = color;

        ctx.fillRect(
            x1,
            labelY,
            textWidth,
            26
        );

        ctx.fillStyle = "#ffffff";

        ctx.fillText(
            label,
            x1 + 6,
            labelY + 18
        );
    });
}

// ==========================================
// BOLLARD SIMULATION
// ==========================================

function setBarrier(raised) {
    barrierRaised = raised;

    const mainBollard = $("bollardUnit");

    if (mainBollard) {
        mainBollard.classList.toggle("raised", raised);
    }

    const cameraBollard = $("camera2Bollard");

    if (cameraBollard) {
        cameraBollard.classList.toggle("raised", raised);
    }

    const road = $("roadScene");

    if (road) {
        road.querySelectorAll(".bollard-unit").forEach(item => {
            item.classList.toggle("raised", raised);
        });
    }

    const lamp = $("barrierLamp");

    if (lamp) {
        lamp.classList.toggle("warning", raised);
    }

    const cameraLight = $("camera2Light");

    if (cameraLight) {
        cameraLight.classList.toggle("warning", raised);
    }

    setText("barrierStatus", raised ? "RAISED" : "LOWERED");

    setText(
        "barrierStatusText",
        raised ? "BOLLARDS ACTIVE" : "BOLLARDS LOWERED"
    );

    setText(
        "camera2Position",
        raised ? "RAISED" : "LOWERED"
    );

    setText(
        "barrierModeText",
        raised ? "WARNING MODE" : "NORMAL MODE"
    );

    const dot = $("barrierStatusDot");

    if (dot) {
        dot.classList.toggle("active", raised);
    }

    log(
        raised
            ? "SIMULASI: bollard dinaikkan."
            : "SIMULASI: bollard diturunkan."
    );
}

// ==========================================
// ALARM
// ==========================================

function playAlarm() {
    if (alarmCooldown) return;

    alarmCooldown = true;

    const audio = $("alarmAudio");

    if (audio) {
        audio.currentTime = 0;

        audio.play().catch(() => {
            log(
                "Browser tidak mengizinkan alarm otomatis. " +
                "Periksa izin audio browser."
            );
        });
    }

    setTimeout(() => {
        alarmCooldown = false;
    }, 5000);
}

// ==========================================
// WRONG WAY SEQUENCE
// ==========================================

function activateWrongWay() {
    if (simulationRunning || wrongWayLatched) return;

    simulationRunning = true;
    wrongWayLatched = true;

    const currentToken = ++simulationToken;

    setText(
        "alertTitle",
        "PERINGATAN! KENDARAAN MELAWAN ARAH"
    );

    setText(
        "alertDescription",
        "AI mendeteksi indikasi kendaraan bergerak melawan arah."
    );

    setText("alertStatus", "WARNING");

    if ($("alertBanner")) {
        $("alertBanner").classList.add("warning");
    }

    setText("stepDetection", "DETECTED");
    setText("stepAnalysis", "WRONG WAY");
    setText("stepWarning", "ALARM ACTIVE");
    setText("stepSafety", "CHECKING");

    playAlarm();

    log("Kendaraan terindikasi melawan arah.");
    log("Alarm peringatan diaktifkan.");

    // Hanya simulasi visual, bukan sensor keselamatan fisik.
    setTimeout(() => {
        if (currentToken !== simulationToken) return;

        setText("stepSafety", "SIMULATED CLEAR");

        log("Pemeriksaan zona aman simulasi selesai.");

        setTimeout(() => {
            if (currentToken !== simulationToken) return;

            setBarrier(true);

            setText("stepBarrier", "RAISED");

            log("Bollard simulasi bergerak naik.");

            simulationRunning = false;

        }, 1500);

    }, 2500);
}

// ==========================================
// RESET SIMULATION
// ==========================================

function resetSimulation() {
    simulationToken++;

    simulationRunning = false;
    wrongWayLatched = false;
    cleanFrameCount = 0;

    setBarrier(false);

    setText("alertTitle", "SYSTEM NORMAL");
    setText(
        "alertDescription",
        "Tidak ada indikasi pelanggaran."
    );
    setText("alertStatus", "NORMAL");

    if ($("alertBanner")) {
        $("alertBanner").classList.remove("warning");
    }

    [
        "stepDetection",
        "stepAnalysis",
        "stepWarning",
        "stepSafety",
        "stepBarrier"
    ].forEach(id => setText(id, "STANDBY"));

    log("Simulasi berhasil direset.");
}

// ==========================================
// TEST NORMAL
// ==========================================

function testNormal() {
    resetSimulation();

    setText("alertTitle", "ARAH KENDARAAN NORMAL");

    setText(
        "alertDescription",
        "Kendaraan bergerak normal. Bollard tetap berada di bawah."
    );

    setText("alertStatus", "NORMAL");

    log("Pengujian kendaraan normal berhasil.");
}

// ==========================================
// TEST WRONG WAY
// ==========================================

function testWrongWay() {
    activateWrongWay();
}

// ==========================================
// MANUAL BOLLARD TEST
// ==========================================

function testBarrierUp() {
    setBarrier(true);
}

function testBarrierDown() {
    setBarrier(false);

    simulationToken++;
    simulationRunning = false;
    wrongWayLatched = false;
    cleanFrameCount = REQUIRED_CLEAR_FRAMES;
}

// ==========================================
// STATISTICS
// ==========================================

async function loadStats() {
    try {
        const response = await fetch("/api/stats");
        const data = await response.json();

        if (!response.ok) {
            throw new Error("Gagal mengambil statistik.");
        }

        setText(
            "totalViolations",
            data.total_violations ?? 0
        );

    } catch (error) {
        console.error("Stats:", error);
    }
}

// ==========================================
// VIOLATION HISTORY
// ==========================================

async function loadHistory() {
    try {
        const response = await fetch("/api/violations?limit=500");
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error("Gagal mengambil data riwayat.");
        }

        const table = $("violationTable");
        if (!table) return;

        const records = data.violations || [];

        table.replaceChildren();

        if (records.length === 0) {
            const row = document.createElement("tr");
            const cell = document.createElement("td");

            cell.colSpan = 7;
            cell.className = "empty-state";
            cell.textContent = "Belum ada riwayat pelanggaran.";

            row.appendChild(cell);
            table.appendChild(row);

            return;
        }

        records.forEach(item => {
            const row = document.createElement("tr");

            const confidence = Number(item.confidence);

            const confidencePercent = Number.isFinite(confidence)
                ? (confidence * 100).toFixed(1) + "%"
                : "-";

            const values = [
                item.id,
                item.vehicle,
                item.direction,
                confidencePercent,
                item.track_id ?? "-",
                item.timestamp,
                "WRONG WAY"
            ];

            values.forEach(value => {
                const cell = document.createElement("td");
                cell.textContent = value ?? "-";
                row.appendChild(cell);
            });

            table.appendChild(row);
        });

        // Terapkan kembali pencarian jika sedang digunakan.
        applyHistorySearch();

    } catch (error) {
        console.error("History Error:", error);
        log("Gagal memuat riwayat: " + error.message);
    }
}

// ==========================================
// HISTORY SEARCH
// ==========================================

function applyHistorySearch() {
    const searchInput = $("historySearch");
    const table = $("violationTable");

    if (!searchInput || !table) return;

    const keyword = searchInput.value.toLowerCase();

    Array.from(table.querySelectorAll("tr")).forEach(row => {
        const text = row.innerText.toLowerCase();

        row.style.display = text.includes(keyword) ? "" : "none";
    });
}

// ==========================================
// HISTORY TOOLBAR
// ==========================================

function createHistoryToolbar() {
    const tableBody = $("violationTable");

    if (!tableBody || $("historyToolbar")) return;

    const table = tableBody.closest("table");
    if (!table) return;

    const wrapper = table.closest(".table-responsive");

    const toolbar = document.createElement("div");
    toolbar.id = "historyToolbar";
    toolbar.className = "history-toolbar";

    const search = document.createElement("input");
    search.type = "text";
    search.id = "historySearch";
    search.placeholder = "Cari kendaraan, arah, atau waktu...";

    const excelButton = document.createElement("button");
    excelButton.type = "button";
    excelButton.id = "exportExcel";
    excelButton.textContent = "Export Excel";

    const pdfButton = document.createElement("button");
    pdfButton.type = "button";
    pdfButton.id = "exportPDF";
    pdfButton.textContent = "Export PDF";

    toolbar.appendChild(search);
    toolbar.appendChild(excelButton);
    toolbar.appendChild(pdfButton);

    if (wrapper) {
        wrapper.parentNode.insertBefore(toolbar, wrapper);
    } else {
        table.parentNode.insertBefore(toolbar, table);
    }

    search.addEventListener("input", applyHistorySearch);
    excelButton.addEventListener("click", exportHistoryCSV);
    pdfButton.addEventListener("click", exportHistoryPDF);
}

// ==========================================
// GET HISTORY DATA FOR EXPORT
// ==========================================

function getHistoryExportData() {
    const table = $("violationTable");
    if (!table) return null;

    const headers = [
        "ID",
        "VEHICLE",
        "DIRECTION",
        "CONFIDENCE",
        "TRACK ID",
        "TIMESTAMP",
        "STATUS"
    ];

    const rows = Array.from(table.querySelectorAll("tr"))
        .filter(row => row.style.display !== "none")
        .filter(row => !row.querySelector(".empty-state"))
        .map(row =>
            Array.from(row.querySelectorAll("td"))
                .map(cell => cell.innerText.trim())
        )
        .filter(row => row.length === 7);

    return { headers, rows };
}

// ==========================================
// EXPORT EXCEL (CSV)
// ==========================================

function exportHistoryCSV() {
    const data = getHistoryExportData();

    if (!data || data.rows.length === 0) {
        alert("Tidak ada data untuk diekspor.");
        return;
    }

    const csvRows = [
        data.headers,
        ...data.rows
    ];

    const csv = "\uFEFF" + csvRows.map(row =>
        row.map(value =>
            '"' + String(value).replace(/"/g, '""') + '"'
        ).join(",")
    ).join("\r\n");

    const blob = new Blob([csv], {
        type: "text/csv;charset=utf-8;"
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "SMART_SAFE_Violation_History.csv";

    document.body.appendChild(link);
    link.click();
    link.remove();

    URL.revokeObjectURL(url);

    log("Riwayat berhasil diekspor ke CSV.");
}

// ==========================================
// ESCAPE HTML FOR PDF
// ==========================================

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

// ==========================================
// EXPORT PDF
// ==========================================

function exportHistoryPDF() {
    const data = getHistoryExportData();

    if (!data || data.rows.length === 0) {
        alert("Tidak ada data untuk dicetak.");
        return;
    }

    const printWindow = window.open("", "_blank");

    if (!printWindow) {
        alert("Izinkan pop-up browser untuk mencetak PDF.");
        return;
    }

    const headerHTML = data.headers
        .map(item => `<th>${escapeHTML(item)}</th>`)
        .join("");

    const bodyHTML = data.rows.map(row =>
        `<tr>${row.map(item =>
            `<td>${escapeHTML(item)}</td>`
        ).join("")}</tr>`
    ).join("");

    printWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>SMART SAFE - Violation History</title>

            <style>
                body {
                    font-family: Arial, sans-serif;
                    padding: 25px;
                    color: #222;
                }

                h2 {
                    text-align: center;
                }

                p {
                    text-align: center;
                    color: #666;
                }

                table {
                    width: 100%;
                    border-collapse: collapse;
                    margin-top: 25px;
                }

                th, td {
                    border: 1px solid #ccc;
                    padding: 10px;
                    text-align: left;
                    font-size: 12px;
                }

                th {
                    background: #e8eef7;
                }

                @media print {
                    button {
                        display: none;
                    }
                }
            </style>
        </head>

        <body>
            <h2>SMART SAFE</h2>
            <p>Violation History Report</p>

            <table>
                <thead>
                    <tr>${headerHTML}</tr>
                </thead>

                <tbody>
                    ${bodyHTML}
                </tbody>
            </table>

            <script>
                window.onload = function () {
                    window.print();
                };
            <\/script>
        </body>
        </html>
    `);

    printWindow.document.close();

    log("Laporan riwayat siap dicetak sebagai PDF.");
}

// ==========================================
// BUTTON EVENTS
// ==========================================

function bindButtons() {
    $("startCamera1")?.addEventListener("click", startCamera1);

    $("stopCamera1")?.addEventListener("click", () => {
        stopCamera1();
    });

    $("testNormal")?.addEventListener("click", testNormal);

    $("testWrongWay")?.addEventListener("click", testWrongWay);

    $("resetSimulation")?.addEventListener("click", resetSimulation);

    $("testBarrierUp")?.addEventListener("click", testBarrierUp);

    $("testBarrierDown")?.addEventListener("click", testBarrierDown);

    $("refreshHistory")?.addEventListener("click", loadHistory);
}

// ==========================================
// INITIALIZE
// ==========================================

function initialize() {
    createVideoUploadButton();
    createHistoryToolbar();

    bindButtons();

    setBarrier(false);

    loadStats();
    loadHistory();

    setInterval(loadStats, 5000);

    log("SMART SAFE dashboard berhasil dimuat.");
    log("YOLO11n siap menerima frame video.");
}

// ==========================================
// PAGE EVENTS
// ==========================================

document.addEventListener("DOMContentLoaded", initialize);

window.addEventListener("beforeunload", () => {
    stopCamera1(false);

    if (videoObjectURL) {
        URL.revokeObjectURL(videoObjectURL);
    }
});
