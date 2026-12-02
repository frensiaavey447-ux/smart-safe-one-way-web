
document.addEventListener("DOMContentLoaded", () => {

    // ==========================================
    // HTML ELEMENTS
    // ==========================================

    const video = document.getElementById("camera-video");
    const canvas = document.getElementById("detection-canvas");
    const ctx = canvas ? canvas.getContext("2d") : null;

    const placeholder = document.getElementById("video-placeholder");

    const cameraButton = document.getElementById("start-camera");
    const uploadInput = document.getElementById("video-upload");

    const startButton = document.getElementById("start-monitoring");
    const stopButton = document.getElementById("stop-monitoring");

    const cameraStatus = document.getElementById("camera-status");
    const detectionMessage = document.getElementById("detection-message");

    const totalVehicles = document.getElementById("total-vehicles");
    const totalViolations = document.getElementById("total-violations");

    const barrierStatus = document.getElementById("barrier-status");
    const barrierDescription = document.getElementById("barrier-description");

    const modelStatus = document.getElementById("model-status");

    const barrierPanelStatus = document.getElementById("barrier-panel-status");
    const barrierArm = document.getElementById("barrier-arm");
    const barrierBadge = document.getElementById("barrier-badge");
    const barrierReason = document.getElementById("barrier-reason");

    const manualOpen = document.getElementById("manual-open");
    const manualClose = document.getElementById("manual-close");

    const detectionResults = document.getElementById("detection-results");
    const historyResults = document.getElementById("history-results");
    const refreshHistory = document.getElementById("refresh-history");

    const deviceAIStatus = document.getElementById("device-ai-status");
    const currentTime = document.getElementById("current-time");

    const searchDetection = document.getElementById("search-detection");
    const searchHistory = document.getElementById("search-history");


    // ==========================================
    // VARIABLES
    // ==========================================

    let cameraStream = null;
    let monitoring = false;
    let processing = false;

    let animationFrame = null;
    let uploadedVideoURL = null;

    let lastDetectionTime = 0;

    const DETECTION_INTERVAL = 150;

    let vehicleCount = 0;
    let violationCount = 0;

    let currentDetections = [];
    let currentHistory = [];


    // ==========================================
    // HELPERS
    // ==========================================

    function showMessage(message) {
        if (detectionMessage) {
            detectionMessage.textContent = message;
        }
    }

    function escapeHTML(value) {
        const element = document.createElement("div");
        element.textContent = String(value ?? "-");
        return element.innerHTML;
    }

    function updateClock() {
        if (!currentTime) return;

        currentTime.textContent = new Date().toLocaleString("id-ID", {
            dateStyle: "medium",
            timeStyle: "medium"
        });
    }

    function updateCounters(data) {
        if (typeof data.total_vehicles === "number") {
            vehicleCount = data.total_vehicles;
        }

        if (typeof data.total_violations === "number") {
            violationCount = data.total_violations;
        }

        if (totalVehicles) {
            totalVehicles.textContent = vehicleCount;
        }

        if (totalViolations) {
            totalViolations.textContent = violationCount;
        }
    }

    function videoReady() {
        return video &&
            video.readyState >= 2 &&
            video.videoWidth > 0 &&
            video.videoHeight > 0;
    }

    function resizeCanvas() {
        if (!video || !canvas) return;

        canvas.width = video.videoWidth || 640;
        canvas.height = video.videoHeight || 480;
    }

    function clearCanvas() {
        if (!ctx || !canvas) return;

        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }

    function isWrongWay(item) {
        return item.wrong_way === true ||
            String(item.status || "").toLowerCase() === "wrong way";
    }


    // ==========================================
    // SEARCH
    // ==========================================

    function filterTable(data, keyword, type) {
        if (!keyword) return data;

        keyword = keyword.toLowerCase().trim();

        return data.filter(item => {
            let searchableText = "";

            if (type === "detection") {
                searchableText = [
                    item.vehicle_type,
                    item.track_id,
                    item.confidence,
                    item.direction || item.movement,
                    item.status,
                    isWrongWay(item) ? "violation wrong way" : "normal"
                ].join(" ");
            } else {
                searchableText = [
                    item.vehicle_type || item.vehicle,
                    item.track_id,
                    item.violation,
                    item.timestamp,
                    item.direction
                ].join(" ");
            }

            return searchableText.toLowerCase().includes(keyword);
        });
    }


    // ==========================================
    // DETECTION TABLE
    // ==========================================

    function renderDetectionTable() {
        if (!detectionResults) return;

        const keyword = searchDetection ? searchDetection.value : "";

        const filteredData = filterTable(
            currentDetections,
            keyword,
            "detection"
        );

        if (filteredData.length === 0) {
            detectionResults.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-state">
                        ${currentDetections.length === 0
                            ? "No vehicle detected"
                            : "No matching results found"}
                    </td>
                </tr>
            `;
            return;
        }

        detectionResults.innerHTML = filteredData.map(item => {
            const vehicle = escapeHTML(item.vehicle_type || "Vehicle");
            const trackID = escapeHTML(item.track_id);

            const rawConfidence = Number(item.confidence) || 0;

            const confidence = Math.round(
                rawConfidence <= 1
                    ? rawConfidence * 100
                    : rawConfidence
            );

            const movement = escapeHTML(
                item.direction || item.movement || "Analyzing"
            );

            const wrongWay = isWrongWay(item);

            const status = wrongWay
                ? "Wrong Way"
                : escapeHTML(item.status || "Analyzing");

            const statusClass = wrongWay
                ? "violation"
                : status.toLowerCase() === "normal"
                    ? "normal"
                    : "analyzing";

            return `
                <tr>
                    <td>${vehicle}</td>
                    <td>${trackID}</td>
                    <td>${confidence}%</td>
                    <td>${movement}</td>
                    <td>
                        <span class="status-${statusClass}">
                            ${status}
                        </span>
                    </td>
                </tr>
            `;
        }).join("");
    }


    // ==========================================
    // HISTORY TABLE
    // ==========================================

    function renderHistoryTable() {
        if (!historyResults) return;

        const keyword = searchHistory ? searchHistory.value : "";

        const filteredData = filterTable(
            currentHistory,
            keyword,
            "history"
        );

        if (filteredData.length === 0) {
            historyResults.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-state">
                        ${currentHistory.length === 0
                            ? "No violation recorded"
                            : "No matching results found"}
                    </td>
                </tr>
            `;
            return;
        }

        historyResults.innerHTML = filteredData.map((item, index) => `
            <tr>
                <td>${index + 1}</td>
                <td>${escapeHTML(item.vehicle_type || item.vehicle)}</td>
                <td>${escapeHTML(item.track_id)}</td>
                <td>${escapeHTML(item.violation)}</td>
                <td>${escapeHTML(item.timestamp)}</td>
            </tr>
        `).join("");
    }


    if (searchDetection) {
        searchDetection.addEventListener("input", renderDetectionTable);
    }

    if (searchHistory) {
        searchHistory.addEventListener("input", renderHistoryTable);
    }


    // ==========================================
    // SYSTEM STATUS
    // ==========================================

    async function loadSystemStatus() {
        try {
            const response = await fetch("/api/status");

            if (!response.ok) {
                throw new Error("Cannot connect to server.");
            }

            const data = await response.json();

            if (modelStatus) {
                modelStatus.textContent = data.model_loaded
                    ? "READY"
                    : "ERROR";
            }

            if (deviceAIStatus) {
                deviceAIStatus.textContent = data.model_loaded
                    ? "YOLO11 Connected"
                    : (data.model_error || "Model unavailable");
            }

            if (data.barrier) {
                updateBarrier(data.barrier);
            }

            updateCounters(data);

        } catch (error) {
            console.error("System Status Error:", error);

            if (modelStatus) modelStatus.textContent = "OFFLINE";
            if (deviceAIStatus) deviceAIStatus.textContent = "Server disconnected";
        }
    }


    // ==========================================
    // RESET BACKEND TRACKING
    // ==========================================

    async function resetBackendTracking() {
        const response = await fetch("/api/reset-tracking", {
            method: "POST"
        });

        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || "Failed to reset tracking.");
        }

        updateCounters(data);
        await loadHistory();
    }


    // ==========================================
    // START CAMERA
    // ==========================================

    async function startCamera() {
        if (!navigator.mediaDevices ||
            !navigator.mediaDevices.getUserMedia) {
            showMessage("Camera tidak tersedia. Gunakan browser HTTPS.");
            return;
        }

        try {
            showMessage("Requesting camera permission...");

            if (cameraButton) cameraButton.disabled = true;

            stopCamera();

            cameraStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: false
            });

            video.srcObject = cameraStream;
            await video.play();

            if (placeholder) placeholder.style.display = "none";

            resizeCanvas();

            if (cameraButton) {
                cameraButton.textContent = "● Camera Active";
                cameraButton.disabled = false;
            }

            if (cameraStatus) cameraStatus.textContent = "● CONNECTED";

            showMessage("Camera connected. Click Start AI.");

        } catch (error) {
            console.error("Camera Error:", error);

            if (cameraButton) cameraButton.disabled = false;

            showMessage("Unable to open camera: " + error.message);
        }
    }


    // ==========================================
    // STOP CAMERA
    // ==========================================

    function stopCamera() {
        if (cameraStream) {
            cameraStream.getTracks().forEach(track => track.stop());
            cameraStream = null;
        }

        if (video && video.srcObject) {
            video.pause();
            video.srcObject = null;
        }

        if (cameraButton) {
            cameraButton.textContent = "◉ Start Camera";
            cameraButton.disabled = false;
        }

        if (cameraStatus) cameraStatus.textContent = "● READY";

        if (placeholder) placeholder.style.display = "flex";

        clearCanvas();
    }


    // ==========================================
    // UPLOAD VIDEO
    // ==========================================

    if (uploadInput) {
        uploadInput.addEventListener("change", event => {
            const file = event.target.files[0];

            if (!file) return;

            if (!file.type.startsWith("video/")) {
                showMessage("Please select a valid video file.");
                uploadInput.value = "";
                return;
            }

            stopMonitoring();
            stopCamera();

            if (uploadedVideoURL) {
                URL.revokeObjectURL(uploadedVideoURL);
            }

            uploadedVideoURL = URL.createObjectURL(file);

            video.srcObject = null;
            video.src = uploadedVideoURL;
            video.load();

            video.onloadeddata = async () => {
                try {
                    await video.play();

                    if (placeholder) placeholder.style.display = "none";

                    resizeCanvas();

                    if (cameraStatus) {
                        cameraStatus.textContent = "● VIDEO LOADED";
                    }

                    showMessage("Video uploaded. Click Start AI.");

                } catch (error) {
                    console.error(error);
                    showMessage("Unable to play uploaded video.");
                }
            };
        });
    }


    // ==========================================
    // START AI MONITORING
    // ==========================================

    async function startMonitoring() {
        if (!video.srcObject && !video.src) {
            showMessage("Please start camera or upload a video first.");
            return;
        }

        if (!videoReady()) {
            showMessage("Waiting for video to become ready...");
            return;
        }

        if (monitoring) return;

        monitoring = true;
        processing = false;
        lastDetectionTime = 0;

        resizeCanvas();

        if (startButton) {
            startButton.disabled = true;
            startButton.textContent = "AI RUNNING...";
        }

        if (stopButton) stopButton.disabled = false;

        if (modelStatus) modelStatus.textContent = "ACTIVE";

        showMessage("Resetting tracking and learning traffic flow...");

        try {
            await resetBackendTracking();

            if (!monitoring) return;

            showMessage("AI vehicle detection is running.");
            processVideoFrame();

        } catch (error) {
            console.error("Reset Tracking Error:", error);
            showMessage("Unable to reset tracking: " + error.message);
            stopMonitoring();
        }
    }


    // ==========================================
    // STOP AI MONITORING
    // ==========================================

    function stopMonitoring() {
        monitoring = false;
        processing = false;

        if (animationFrame) {
            cancelAnimationFrame(animationFrame);
            animationFrame = null;
        }

        if (startButton) {
            startButton.disabled = false;
            startButton.textContent = "Start AI";
        }

        if (stopButton) stopButton.disabled = true;

        if (modelStatus) modelStatus.textContent = "STANDBY";

        clearCanvas();

        showMessage("AI monitoring stopped.");
    }


    // ==========================================
    // PROCESS VIDEO FRAME
    // ==========================================

    async function processVideoFrame() {
        if (!monitoring) return;

        if (!videoReady()) {
            animationFrame = requestAnimationFrame(processVideoFrame);
            return;
        }

        if (video.ended) {
            stopMonitoring();
            showMessage("Video finished. Upload another video to continue.");
            return;
        }

        const now = Date.now();

        if (processing || now - lastDetectionTime < DETECTION_INTERVAL) {
            animationFrame = requestAnimationFrame(processVideoFrame);
            return;
        }

        processing = true;
        lastDetectionTime = now;

        try {
            const frameCanvas = document.createElement("canvas");
            const frameContext = frameCanvas.getContext("2d");

            frameCanvas.width = video.videoWidth;
            frameCanvas.height = video.videoHeight;

            frameContext.drawImage(
                video,
                0,
                0,
                frameCanvas.width,
                frameCanvas.height
            );

            const blob = await new Promise(resolve => {
                frameCanvas.toBlob(resolve, "image/jpeg", 0.8);
            });

            if (!blob) {
                throw new Error("Unable to capture video frame.");
            }

            const formData = new FormData();
            formData.append("frame", blob, "frame.jpg");

            const response = await fetch("/api/detect-frame", {
                method: "POST",
                body: formData
            });

            const data = await response.json();

            if (!response.ok || data.success === false) {
                throw new Error(data.error || "AI detection failed.");
            }

            const detections = data.detections || [];

            // Debug: periksa status asli dari backend.
            console.log("API DETECTIONS:", detections.map(item => ({
                track_id: item.track_id,
                direction: item.direction,
                status: item.status,
                wrong_way: item.wrong_way
            })));

            drawDetections(detections);

            currentDetections = detections;
            renderDetectionTable();

            updateCounters(data);

            if (data.barrier) updateBarrier(data.barrier);

            if (data.violations && data.violations.length > 0) {
                await loadHistory();
            }

            const wrongWayCount = detections.filter(isWrongWay).length;

            showMessage(
                `${detections.length} vehicle(s) detected. ` +
                `${wrongWayCount} Wrong Way detected.`
            );

        } catch (error) {
            console.error("Detection Error:", error);

            showMessage("Detection error: " + error.message);

            if (modelStatus) modelStatus.textContent = "ERROR";

        } finally {
            processing = false;

            if (monitoring) {
                animationFrame = requestAnimationFrame(processVideoFrame);
            }
        }
    }


    // ==========================================
    // DRAW YOLO DETECTION
    // ==========================================

    function drawDetections(detections) {
        if (!ctx || !canvas) return;

        clearCanvas();

        detections.forEach(item => {
            const box = item.box;

            if (!box || box.length !== 4) return;

            const [x1, y1, x2, y2] = box;

            const width = x2 - x1;
            const height = y2 - y1;

            const vehicle = item.vehicle_type || "Vehicle";

            const rawConfidence = Number(item.confidence) || 0;

            const confidence = Math.round(
                rawConfidence <= 1
                    ? rawConfidence * 100
                    : rawConfidence
            );

            const wrongWay = isWrongWay(item);

            const label = wrongWay
                ? `${vehicle} ${confidence}% - WRONG WAY`
                : `${vehicle} ${confidence}%`;

            ctx.strokeStyle = wrongWay ? "#ff4444" : "#35e68a";
            ctx.lineWidth = 3;
            ctx.strokeRect(x1, y1, width, height);

            ctx.font = "bold 14px Arial";

            const textWidth = ctx.measureText(label).width;
            const labelY = Math.max(0, y1 - 26);

            ctx.fillStyle = wrongWay ? "#ff4444" : "#35e68a";

            ctx.fillRect(
                x1,
                labelY,
                textWidth + 12,
                26
            );

            ctx.fillStyle = "#07130d";

            ctx.fillText(
                label,
                x1 + 6,
                labelY + 18
            );
        });
    }


    // ==========================================
    // BARRIER STATUS
    // ==========================================

    function updateBarrier(barrier) {
        const isOpen = barrier.status
            ? barrier.status.toLowerCase() === "open"
            : Boolean(barrier.raised);

        if (barrierStatus) {
            barrierStatus.textContent = isOpen ? "OPEN" : "CLOSED";
        }

        if (barrierDescription) {
            barrierDescription.textContent =
                barrier.reason || "System monitoring traffic.";
        }

        if (barrierPanelStatus) {
            barrierPanelStatus.textContent =
                isOpen ? "BARRIER OPEN" : "BARRIER CLOSED";
        }

        if (barrierBadge) {
            barrierBadge.textContent = isOpen ? "OPEN" : "SECURE";
            barrierBadge.className = isOpen
                ? "badge badge-red"
                : "badge badge-green";
        }

        if (barrierArm) {
            barrierArm.classList.toggle("raised", isOpen);
        }

        if (barrierReason) {
            barrierReason.textContent =
                barrier.reason || "System is monitoring traffic.";
        }
    }


    // ==========================================
    // MANUAL BARRIER CONTROL
    // ==========================================

    async function setBarrier(action) {
        try {
            const response = await fetch("/api/barrier", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ action })
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.message || "Unable to control barrier.");
            }

            updateBarrier(data.barrier || data);

            showMessage(
                action === "open"
                    ? "Barrier simulation opened."
                    : "Barrier simulation closed."
            );

        } catch (error) {
            console.error("Barrier Error:", error);
            showMessage(error.message);
        }
    }


    // ==========================================
    // VIOLATION HISTORY
    // ==========================================

    async function loadHistory() {
        if (!historyResults) return;

        try {
            const response = await fetch("/api/history");

            if (!response.ok) {
                throw new Error("Failed to load history.");
            }

            const history = await response.json();

            if (!Array.isArray(history)) {
                throw new Error("Invalid history response.");
            }

            currentHistory = history;
            renderHistoryTable();

        } catch (error) {
            console.error("History Error:", error);

            historyResults.innerHTML = `
                <tr>
                    <td colspan="5" class="empty-state">
                        Unable to load history
                    </td>
                </tr>
            `;
        }
    }


    // ==========================================
    // EVENT LISTENERS
    // ==========================================

    if (cameraButton) {
        cameraButton.addEventListener("click", startCamera);
    }

    if (startButton) {
        startButton.addEventListener("click", startMonitoring);
    }

    if (stopButton) {
        stopButton.addEventListener("click", stopMonitoring);
        stopButton.disabled = true;
    }

    if (manualOpen) {
        manualOpen.addEventListener("click", () => setBarrier("open"));
    }

    if (manualClose) {
        manualClose.addEventListener("click", () => setBarrier("close"));
    }

    if (refreshHistory) {
        refreshHistory.addEventListener("click", loadHistory);
    }


    // ==========================================
    // NAVIGATION
    // ==========================================

    document.querySelectorAll(".nav-link").forEach(link => {
        link.addEventListener("click", () => {
            document.querySelectorAll(".nav-link").forEach(item => {
                item.classList.remove("active");
            });

            link.classList.add("active");
        });
    });


    // ==========================================
    // INITIALIZATION
    // ==========================================

    updateClock();
    setInterval(updateClock, 1000);

    loadSystemStatus();
    loadHistory();

    console.log("SMART SAFE JavaScript loaded successfully.");
});
