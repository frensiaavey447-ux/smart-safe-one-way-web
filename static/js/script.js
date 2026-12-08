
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

    const wrongWayAlert = document.getElementById("wrong-way-alert");
    const alertMessage = document.getElementById("alert-message");
    const alertTime = document.getElementById("alert-time");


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

    let historyLoading = false;
    let lastHistoryRefresh = 0;

    // Alarm
    let alarmAudioContext = null;
    let alarmUnlocked = false;
    let previousWrongTracks = new Set();

    // Prevent overlapping reset requests
    let resettingTracking = false;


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

        const width = video.videoWidth || 640;
        const height = video.videoHeight || 480;

        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
    }

    function clearCanvas() {
        if (!ctx || !canvas) return;

        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }


    // ==========================================
    // WRONG WAY DETECTION
    // ==========================================

    function isWrongWay(item) {
        const status = String(item.status || "").toLowerCase();
        const wrongWay = item.wrong_way;

        return (
            wrongWay === true ||
            wrongWay === 1 ||
            wrongWay === "true" ||
            wrongWay === "1" ||
            status === "wrong way" ||
            status === "wrong_way"
        );
    }

    function getDetectionColor(item) {
        if (isWrongWay(item)) return "#ef4444";

        const status = String(item.status || "").toLowerCase();

        if (status === "normal") return "#22c55e";

        return "#eab308";
    }


    // ==========================================
    // ALARM AUDIO
    // ==========================================

    function unlockAlarm() {
        try {
            const AudioContext =
                window.AudioContext || window.webkitAudioContext;

            if (!AudioContext) return;

            if (!alarmAudioContext) {
                alarmAudioContext = new AudioContext();
            }

            if (alarmAudioContext.state === "suspended") {
                alarmAudioContext.resume();
            }

            alarmUnlocked = true;

        } catch (error) {
            console.error("Audio initialization error:", error);
        }
    }

    function playWarningAlarm() {
        if (!alarmUnlocked || !alarmAudioContext) return;

        try {
            const audio = alarmAudioContext;

            if (audio.state === "suspended") {
                audio.resume();
            }

            [0, 0.35].forEach(delay => {
                const oscillator = audio.createOscillator();
                const gain = audio.createGain();

                oscillator.type = "square";
                oscillator.frequency.value = 850;

                const startTime = audio.currentTime + delay;

                gain.gain.setValueAtTime(0.001, startTime);
                gain.gain.linearRampToValueAtTime(0.20, startTime + 0.03);
                gain.gain.setValueAtTime(0.20, startTime + 0.18);
                gain.gain.exponentialRampToValueAtTime(
                    0.001,
                    startTime + 0.28
                );

                oscillator.connect(gain);
                gain.connect(audio.destination);

                oscillator.start(startTime);
                oscillator.stop(startTime + 0.30);
            });

        } catch (error) {
            console.error("Alarm playback error:", error);
        }
    }


    // ==========================================
    // WRONG WAY ALERT
    // ==========================================

    function updateWrongWayAlert(detections) {
        if (!wrongWayAlert) return;

        const wrongVehicles = (detections || []).filter(isWrongWay);

        if (wrongVehicles.length === 0) {
            wrongWayAlert.classList.remove("active");
            previousWrongTracks.clear();
            return;
        }

        wrongWayAlert.classList.add("active");

        const vehicleNames = wrongVehicles.map((item, index) => {
            const vehicle =
                item.vehicle_type || item.vehicle || "Vehicle";

            const trackID =
                item.track_id ?? `Unknown-${index + 1}`;

            return `${vehicle} (ID: ${trackID})`;
        });

        if (alertMessage) {
            alertMessage.textContent =
                "WARNING! Wrong-way vehicle detected: " +
                vehicleNames.join(", ");
        }

        if (alertTime) {
            alertTime.textContent =
                "Detection time: " +
                new Date().toLocaleTimeString("id-ID");
        }

        const currentWrongTracks = new Set(
            wrongVehicles.map((item, index) =>
                String(item.track_id ?? `unknown-${index}`)
            )
        );

        const newWrongTrack = [...currentWrongTracks].some(
            id => !previousWrongTracks.has(id)
        );

        if (newWrongTrack) {
            playWarningAlarm();
        }

        previousWrongTracks = currentWrongTracks;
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

        const keyword = searchDetection
            ? searchDetection.value
            : "";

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
            const vehicle = escapeHTML(
                item.vehicle_type || item.vehicle || "Vehicle"
            );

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
                : String(status).toLowerCase() === "normal"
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

        const keyword = searchHistory
            ? searchHistory.value
            : "";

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
                <td>${escapeHTML(item.violation || item.direction || "Wrong Way")}</td>
                <td>${escapeHTML(item.timestamp || item.time)}</td>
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
    // BARRIER STATUS
    // ==========================================

    function updateBarrier(barrier) {
        if (!barrier) return;

        const isOpen = Boolean(barrier.raised);
        const phase = barrier.phase || (isOpen ? "OPEN" : "CLOSED");

        if (barrierStatus) {
            barrierStatus.textContent = phase;
        }

        if (barrierDescription) {
            barrierDescription.textContent =
                barrier.reason || "System monitoring traffic.";
        }

        if (barrierPanelStatus) {
            barrierPanelStatus.textContent =
                phase === "WARNING"
                    ? "WARNING ACTIVE"
                    : isOpen
                        ? "BARRIER RAISED"
                        : "BARRIER LOWERED";
        }

        if (barrierBadge) {
            barrierBadge.textContent =
                phase === "WARNING"
                    ? "WARNING"
                    : isOpen
                        ? "ACTIVE"
                        : "NORMAL";

            barrierBadge.className =
                phase === "WARNING" || isOpen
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
    // SYSTEM STATUS
    // ==========================================

    async function loadSystemStatus() {
        try {
            const response = await fetch("/api/status", {
                cache: "no-store"
            });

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

            if (modelStatus) {
                modelStatus.textContent = "OFFLINE";
            }

            if (deviceAIStatus) {
                deviceAIStatus.textContent = "Server disconnected";
            }
        }
    }


    // ==========================================
    // LOAD HISTORY
    // ==========================================

    async function loadHistory() {
        if (!historyResults || historyLoading) return;

        historyLoading = true;

        try {
            const response = await fetch("/api/history", {
                cache: "no-store"
            });

            if (!response.ok) {
                throw new Error("Failed to load history.");
            }

            const result = await response.json();

            const history = Array.isArray(result)
                ? result
                : (result.history || result.violations || []);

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
        } finally {
            historyLoading = false;
        }
    }


    // ==========================================
    // CLEAR HISTORY
    // ==========================================

    async function clearHistory() {
        if (historyLoading) return;

        if (!confirm("Are you sure you want to delete all violation history?")) {
            return;
        }

        historyLoading = true;

        try {
            if (refreshHistory) {
                refreshHistory.disabled = true;
                refreshHistory.textContent = "Clearing...";
            }

            const response = await fetch("/api/clear-history", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                }
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || data.message || "Failed to clear history.");
            }

            currentHistory = [];

            if (searchHistory) {
                searchHistory.value = "";
            }

            renderHistoryTable();

            alert("Violation history has been cleared.");

        } catch (error) {
            console.error("Clear History Error:", error);
            alert("Failed to clear history: " + error.message);
        } finally {
            historyLoading = false;

            if (refreshHistory) {
                refreshHistory.disabled = false;
                refreshHistory.textContent = "Clear History";
            }
        }
    }


    // ==========================================
    // RESET TRACKING
    // ==========================================

    async function resetBackendTracking() {
        if (resettingTracking) return;

        resettingTracking = true;

        try {
            const response = await fetch("/api/reset-tracking", {
                method: "POST"
            });

            const data = await response.json();

            if (!response.ok || !data.success) {
                throw new Error(data.error || "Failed to reset tracking.");
            }

            if (data.barrier) {
                updateBarrier(data.barrier);
            }

            updateCounters(data);

            await loadHistory();

        } finally {
            resettingTracking = false;
        }
    }


    // ==========================================
    // START CAMERA
    // ==========================================

    async function startCamera() {
        unlockAlarm();

        if (!navigator.mediaDevices ||
            !navigator.mediaDevices.getUserMedia) {
            showMessage("Camera unavailable. Please use HTTPS.");
            return;
        }

        try {
            showMessage("Requesting camera permission...");

            if (cameraButton) {
                cameraButton.disabled = true;
            }

            stopCamera();

            cameraStream = await navigator.mediaDevices.getUserMedia({
                video: true,
                audio: false
            });

            video.srcObject = cameraStream;
            video.src = "";

            await video.play();

            if (placeholder) {
                placeholder.style.display = "none";
            }

            resizeCanvas();

            if (cameraButton) {
                cameraButton.textContent = "● Camera Active";
                cameraButton.disabled = false;
            }

            if (cameraStatus) {
                cameraStatus.textContent = "● CONNECTED";
            }

            showMessage("Camera connected. Click Start AI.");

        } catch (error) {
            console.error("Camera Error:", error);

            if (cameraButton) {
                cameraButton.disabled = false;
            }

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

        if (cameraStatus) {
            cameraStatus.textContent = "● READY";
        }

        if (placeholder) {
            placeholder.style.display = "flex";
        }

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

                    if (placeholder) {
                        placeholder.style.display = "none";
                    }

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
        unlockAlarm();

        if (!video || (!video.srcObject && !video.src)) {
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
        previousWrongTracks.clear();

        resizeCanvas();

        if (startButton) {
            startButton.disabled = true;
            startButton.textContent = "AI RUNNING...";
        }

        if (stopButton) {
            stopButton.disabled = false;
        }

        if (modelStatus) {
            modelStatus.textContent = "ACTIVE";
        }

        showMessage("Resetting tracking...");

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

        if (stopButton) {
            stopButton.disabled = true;
        }

        if (modelStatus) {
            modelStatus.textContent = "STANDBY";
        }

        if (wrongWayAlert) {
            wrongWayAlert.classList.remove("active");
        }

        previousWrongTracks.clear();

        clearCanvas();

        showMessage("AI monitoring stopped.");

        // Reset tracking and lower simulated barrier.
        resetBackendTracking().catch(error => {
            console.error("Stop reset error:", error);
        });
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

            // Draw detection boxes.
            drawDetections(detections);

            // Update alert and sound.
            updateWrongWayAlert(detections);

            // Update detection table.
            currentDetections = detections;
            renderDetectionTable();

            // Update dashboard.
            updateCounters(data);

            // Update automatic barrier animation.
            if (data.barrier) {
                updateBarrier(data.barrier);
            }

            // Refresh history periodically.
            const wrongWayCount = detections.filter(isWrongWay).length;

            if (
                wrongWayCount > 0 &&
                Date.now() - lastHistoryRefresh > 3000
            ) {
                lastHistoryRefresh = Date.now();
                loadHistory();
            }

            showMessage(
                `${detections.length} vehicle(s) detected. ` +
                `${wrongWayCount} Wrong Way detected.`
            );

        } catch (error) {
            console.error("Detection Error:", error);

            showMessage("Detection error: " + error.message);

            if (modelStatus) {
                modelStatus.textContent = "ERROR";
            }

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
        if (!ctx || !canvas || !video) return;

        resizeCanvas();
        clearCanvas();

        detections.forEach(item => {
            const box = item.bbox || item.box;

            if (!box || box.length !== 4) return;

            const [x1, y1, x2, y2] = box;

            const width = x2 - x1;
            const height = y2 - y1;

            if (width <= 0 || height <= 0) return;

            const vehicle =
                item.vehicle_type || item.vehicle || "Vehicle";

            const rawConfidence = Number(item.confidence) || 0;

            const confidence = Math.round(
                rawConfidence <= 1
                    ? rawConfidence * 100
                    : rawConfidence
            );

            const wrongWay = isWrongWay(item);
            const color = getDetectionColor(item);

            const status = wrongWay
                ? "WRONG WAY"
                : String(item.status || "Analyzing").toUpperCase();

            const label = `${vehicle} ${confidence}% - ${status}`;

            ctx.strokeStyle = color;
            ctx.lineWidth = 4;

            ctx.strokeRect(x1, y1, width, height);

            ctx.font = "bold 16px Arial";

            const textWidth = ctx.measureText(label).width;
            const labelWidth = textWidth + 16;
            const labelHeight = 28;

            const labelX = Math.max(
                0,
                Math.min(x1, canvas.width - labelWidth)
            );

            const labelY = Math.max(0, y1 - labelHeight);

            ctx.fillStyle = color;
            ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

            ctx.fillStyle = "#ffffff";
            ctx.fillText(label, labelX + 8, labelY + 19);

            ctx.beginPath();

            ctx.arc(
                x1 + width / 2,
                y1 + height / 2,
                4,
                0,
                Math.PI * 2
            );

            ctx.fillStyle = color;
            ctx.fill();
        });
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
                throw new Error(
                    data.message || "Unable to control barrier."
                );
            }

            updateBarrier(data.barrier);

            showMessage(
                action === "open"
                    ? "Barrier simulation raised."
                    : "Barrier simulation lowered."
            );

        } catch (error) {
            console.error("Barrier Error:", error);
            showMessage(error.message);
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
        refreshHistory.addEventListener("click", clearHistory);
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