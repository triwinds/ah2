async function request(url, options = {}) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.message || `请求失败（HTTP ${response.status}）`);
    }
    return response;
}

function showMessage(text, type = 'success') {
    const container = document.getElementById('message-container');
    while (container.children.length >= 3) container.firstElementChild.remove();
    const message = document.createElement('div');
    message.className = `message ${type}`;
    const copy = document.createElement('span');
    copy.textContent = text.replace(/^[✓✗]\s*/, '');
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', '关闭提示');
    close.textContent = '×';
    close.addEventListener('click', () => message.remove());
    message.append(copy, close);
    container.appendChild(message);
    setTimeout(() => message.remove(), type === 'error' ? 10000 : 5000);
}

const dateOptions = { timeZone: 'Asia/Shanghai' };
const jobNames = { do_works: '日常自动任务', close_emulator: '关闭模拟器' };
let nextRunAt = null;
let lastJobsSignature = null;
let statusPending = false;
let statusPollTimer = null;
let clockTimer = null;

function validRunDate(job) {
    const date = job.next_run ? new Date(job.next_run) : null;
    return date && Number.isFinite(date.getTime()) ? date : null;
}

function formatRunDate(date) {
    return date.toLocaleString('zh-CN', { ...dateOptions, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

function updateClock() {
    document.getElementById('current-date').textContent = new Date().toLocaleDateString('zh-CN', { ...dateOptions, year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
    if (!nextRunAt) return;
    const seconds = Math.ceil((nextRunAt.getTime() - Date.now()) / 1000);
    let text = '等待调度执行';
    if (seconds > 0) {
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        text = hours >= 24 ? `${Math.floor(hours / 24)} 天后执行` : hours > 0 ? `${hours} 小时 ${minutes} 分钟后` : minutes > 0 ? `${minutes} 分 ${seconds % 60} 秒后` : `${seconds} 秒后执行`;
    }
    document.getElementById('next-job-countdown').textContent = text;
}

function renderJobs(jobs) {
    const sorted = (Array.isArray(jobs) ? jobs : []).slice().sort((a, b) => (validRunDate(a)?.getTime() ?? Infinity) - (validRunDate(b)?.getTime() ?? Infinity));
    document.getElementById('job-count').textContent = `${sorted.length} 个计划任务`;
    const next = sorted.find(job => validRunDate(job));
    nextRunAt = next ? validRunDate(next) : null;
    document.getElementById('next-job-name').textContent = next ? (jobNames[next.id] || next.name || next.id) : '暂无待执行任务';
    document.getElementById('next-job-date').textContent = nextRunAt ? formatRunDate(nextRunAt) + ' / 上海时间' : '任务由调度服务配置，连接后自动显示。';
    const time = document.getElementById('next-job-time');
    time.textContent = nextRunAt ? nextRunAt.toLocaleTimeString('zh-CN', { ...dateOptions, hour: '2-digit', minute: '2-digit', hour12: false }) : '--:--';
    if (nextRunAt) time.dateTime = nextRunAt.toISOString();
    else time.removeAttribute('datetime');
    document.getElementById('next-job-countdown').textContent = nextRunAt ? '' : '暂无执行计划';
    updateClock();
    const signature = JSON.stringify(sorted);
    if (signature === lastJobsSignature) return;
    lastJobsSignature = signature;
    const list = document.getElementById('jobs-list');
    list.classList.remove('empty-state');
    list.replaceChildren();
    if (!sorted.length) {
        const empty = document.createElement('li');
        empty.className = 'empty-state';
        empty.textContent = '暂无计划任务，请检查调度服务中的任务配置。';
        list.appendChild(empty);
    }
    for (const job of sorted) {
        const row = document.createElement('li');
        row.className = 'job-item';
        const identity = document.createElement('div');
        identity.className = 'job-identity';
        const symbol = document.createElement('span');
        symbol.className = 'job-symbol';
        symbol.setAttribute('aria-hidden', 'true');
        symbol.textContent = job.id === 'close_emulator' ? '⏻' : '↻';
        const description = document.createElement('div');
        const name = document.createElement('div');
        name.className = 'job-name';
        name.textContent = jobNames[job.id] || job.name || job.id;
        const date = document.createElement('div');
        date.className = 'job-next-run';
        date.textContent = validRunDate(job) ? formatRunDate(validRunDate(job)) + ' / 上海时间' : '未设置执行时间';
        description.append(name, date);
        identity.append(symbol, description);
        row.appendChild(identity);
        if (validRunDate(job)) {
            const skip = document.createElement('button');
            skip.className = 'btn btn-small';
            skip.textContent = '跳过下次';
            skip.setAttribute('aria-label', `跳过下次${name.textContent}`);
            skip.addEventListener('click', async () => {
                skip.disabled = true;
                try { await cancelNextRun(job.id); } finally { skip.disabled = false; }
            });
            row.appendChild(skip);
        }
        list.appendChild(row);
    }
}

function renderDeviceInfo(data) {
    const currentElement = document.getElementById('device-current');
    const preferredElement = document.getElementById('device-preferred');
    const inputElement = document.getElementById('device-input');

    const configuredDevice = data && data.configured_device ? data.configured_device : '127.0.0.1:5555';
    const currentText = data && data.connected && data.device
        ? `当前设备：${data.device}`
        : `当前设备：${(data && data.message) || '未连接'}`;

    if (currentElement) {
        currentElement.textContent = currentText;
    }

    if (preferredElement) {
        preferredElement.textContent = `默认设备：${configuredDevice}`;
    }

    renderDetectedDevices(data && data.detected_devices, configuredDevice);

    if (inputElement && !inputElement.value.trim()) {
        inputElement.value = configuredDevice;
    }
}

function renderDetectedDevices(devices, configuredDevice) {
    const selectElement = document.getElementById('device-select');
    if (!selectElement) {
        return;
    }

    const options = Array.isArray(devices) ? devices : [];
    selectElement.innerHTML = '<option value="">选择已检测设备…</option>';

    for (const item of options) {
        if (!item || !item.value) {
            continue;
        }
        const option = document.createElement('option');
        option.value = item.value;
        option.textContent = item.label || item.value;
        if (configuredDevice && item.value === configuredDevice) {
            option.selected = true;
        }
        selectElement.appendChild(option);
    }
}

async function loadDeviceInfo() {
    try {
        const response = await request('/api/device');
        const data = await response.json();
        renderDeviceInfo(data);
    } catch (error) {
        renderDeviceInfo({
            connected: false,
            message: '获取设备信息失败: ' + error.message,
            configured_device: '127.0.0.1:5555'
        });
    }
}

async function updateStatus() {
    if (statusPending || pageTeardownRequested) return;
    statusPending = true;
    const sync = document.getElementById('sync-status');
    try {
        const response = await request('/api/status');
        const data = await response.json();
        for (const [id, value, online, offline] of [
            ['scheduler-status', data.scheduler_running, '运行中', '已停止'],
            ['emulator-status', data.emulator_alive, '在线', '离线'],
            ['device-status', data.device_connected, '已连接', '未连接']
        ]) {
            const element = document.getElementById(id);
            element.className = `status-value ${value ? 'status-online' : 'status-offline'}`;
            element.textContent = value ? online : offline;
        }
        renderJobs(data.jobs);
        sync.classList.remove('is-error');
        sync.textContent = '已同步 ' + new Date().toLocaleTimeString('zh-CN', { ...dateOptions, hour12: false });
    } catch (error) {
        sync.classList.add('is-error');
        sync.textContent = '状态获取失败，5 秒后重试';
        for (const id of ['scheduler-status', 'emulator-status', 'device-status']) {
            const element = document.getElementById(id);
            element.className = 'status-value status-unknown';
            element.textContent = '状态未知';
        }
        if (lastJobsSignature === null) {
            document.getElementById('next-job-name').textContent = '暂时无法读取计划';
            document.getElementById('job-count').textContent = '暂时无法读取';
            const empty = document.createElement('li');
            empty.className = 'empty-state';
            empty.textContent = '连接恢复后将自动重新加载。';
            document.getElementById('jobs-list').replaceChildren(empty);
        }
    } finally { statusPending = false; }
}

async function triggerTask() {
    if (window.__triggerTaskPending) {
        showMessage('✓ 任务已在触发中，请勿重复点击', 'success');
        return;
    }

    const triggerBtn = document.getElementById('trigger-task-btn');
    window.__triggerTaskPending = true;
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.textContent = '正在触发…';
    }

    try {
        const response = await request('/api/trigger', { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            showMessage('✓ ' + (data.message || '任务已触发'), 'success');
            updateStatus();
        } else {
            showMessage('✗ 触发失败: ' + data.message, 'error');
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
    } finally {
        window.__triggerTaskPending = false;
        if (triggerBtn) {
            triggerBtn.disabled = false;
            triggerBtn.textContent = '立即执行任务';
        }
    }
}

async function cancelNextRun(jobId) {
    try {
        const response = await request(`/api/cancel/${encodeURIComponent(jobId)}`, { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            showMessage('已跳过下次运行，后续计划不变', 'success');
            updateStatus();
        } else {
            showMessage('✗ 取消失败: ' + data.message, 'error');
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
    }
}

let emulatorActionPending = false;

async function startEmulator() {
    return changeEmulatorState('start');
}

async function stopEmulator() {
    return changeEmulatorState('stop');
}

async function changeEmulatorState(action) {
    if (emulatorActionPending) return;
    emulatorActionPending = true;
    const buttons = ['start-emulator-btn', 'stop-emulator-btn'].map(id => document.getElementById(id));
    buttons.forEach(button => button.disabled = true);
    try {
        const response = await request(`/api/emulator/${action}`, { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            showMessage(action === 'start' ? '模拟器启动中…' : '模拟器已关闭');
            if (action === 'start') setTimeout(updateStatus, 3000);
            else updateStatus();
        } else {
            showMessage('模拟器操作失败：' + data.message, 'error');
        }
    } catch (error) {
        showMessage('请求失败：' + error.message, 'error');
    } finally {
        emulatorActionPending = false;
        buttons.forEach(button => button.disabled = false);
    }
}

function waitForServerRestart(initialDelay = 3500) {
    let attempts = 0;
    const maxAttempts = 80;

    const finishWithError = (message) => {
        showMessage(message, 'error');
        const restartButton = document.getElementById('restart-server-btn');
        if (restartButton) {
            restartButton.disabled = false;
            restartButton.textContent = '重启服务';
        }
        window.__restartServerPending = false;
    };

    const probeServer = async () => {
        attempts += 1;
        try {
            const response = await request('/api/status', { cache: 'no-store' });
            if (response.ok) {
                const status = await response.json();
                if (status.restart_error) {
                    finishWithError('✗ 重启失败: ' + status.restart_error);
                    return;
                }
                if (status.restart_pending === false) {
                    window.location.reload();
                    return;
                }
            }
        } catch (error) {
            // Ignore probe errors while the service is restarting.
        }

        if (attempts < maxAttempts) {
            setTimeout(probeServer, 1500);
        } else {
            finishWithError('✗ 服务重启超时，请手动刷新页面或检查服务状态');
        }
    };

    setTimeout(probeServer, initialDelay);
}

async function restartServer() {
    if (window.__restartServerPending) {
        showMessage('✓ 服务重启中，请稍候', 'success');
        return;
    }

    const confirmed = window.confirm('确认重启当前调度服务吗？正在运行的任务会被中断。');
    if (!confirmed) {
        return;
    }

    const restartButton = document.getElementById('restart-server-btn');
    window.__restartServerPending = true;
    if (restartButton) {
        restartButton.disabled = true;
        restartButton.textContent = '重启中…';
    }

    try {
        const response = await request('/api/server/restart', { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            showMessage('✓ ' + (data.message || '服务正在重启'), 'success');
            waitForServerRestart();
        } else {
            showMessage('✗ 重启失败: ' + data.message, 'error');
            window.__restartServerPending = false;
            if (restartButton) {
                restartButton.disabled = false;
                restartButton.textContent = '重启服务';
            }
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
        window.__restartServerPending = false;
        if (restartButton) {
            restartButton.disabled = false;
            restartButton.textContent = '重启服务';
        }
    }
}

let deviceSwitchPending = false;

async function switchDevice() {
    if (deviceSwitchPending) return;
    const inputElement = document.getElementById('device-input');
    const buttonElement = document.getElementById('switch-device-btn');
    const device = inputElement ? inputElement.value.trim() : '';

    if (!device) {
        showMessage('✗ 请输入设备地址', 'error');
        return;
    }

    deviceSwitchPending = true;
    if (buttonElement) {
        buttonElement.disabled = true;
        buttonElement.textContent = '连接中…';
    }

    try {
        const response = await request('/api/device', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ device })
        });
        const data = await response.json();

        if (data.success) {
            if (inputElement) {
                inputElement.value = data.configured_device || device;
            }
            renderDeviceInfo(data);
            await updateStatus();
            showMessage('✓ ' + (data.message || `已切换到 ${device}`), 'success');
        } else {
            renderDeviceInfo({
                connected: false,
                message: data.message || '切换设备失败',
                configured_device: data.configured_device
            });
            showMessage('✗ 切换失败: ' + data.message, 'error');
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
    } finally {
        deviceSwitchPending = false;
        if (buttonElement) {
            buttonElement.disabled = false;
            buttonElement.textContent = '连接设备';
        }
    }
}

let currentScreenMode = 'screenshot';
let autoRefreshInterval = null;
let streamSupported = false;
let streamSocket = null;
let streamDecoder = null;
let streamReconnectTimer = null;
let streamReconnectDelay = 1000;
let streamShutdownRequested = false;
const MAX_STREAM_RECONNECT_DELAY = 30000;
const DEFAULT_STREAM_FPS = 30;
const STREAM_FPS_STORAGE_KEY = 'ah2_stream_fps';
const STREAM_FPS_OPTIONS = new Set(['15', '20', '30', '45', '60']);
let streamTimestampUs = 0;
let pendingBuffer = new Uint8Array(0);
let cachedSps = null;
let cachedPps = null;
let streamFirstFrameRendered = false;
let gestureStart = null;
let pageTeardownRequested = false;
let controlSocket = null;
let controlSocketReady = false;
let controlReconnectTimer = null;
let controlReconnectDelay = 500;
let controlWsShutdownRequested = false;
let controlRequestSequence = 0;
const pendingControlRequests = new Map();
const CONTROL_ACK_TIMEOUT = 3000;
const MAX_CONTROL_RECONNECT_DELAY = 5000;
const GESTURE_CLICK_THRESHOLD_PX = 10;
const GESTURE_MOVE_SAMPLE_DISTANCE_PX = 2;
const GESTURE_MOVE_SAMPLE_INTERVAL_MS = 16;

function setStreamOverlay(text, visible) {
    const overlay = document.getElementById('stream-overlay');
    if (!overlay) {
        return;
    }

    if (text) {
        overlay.textContent = text;
    }
    overlay.style.display = visible ? 'block' : 'none';
}

function resetStreamDecodeState() {
    closeStreamDecoder();
    pendingBuffer = new Uint8Array(0);
    cachedSps = null;
    cachedPps = null;
    streamTimestampUs = 0;
    streamFirstFrameRendered = false;
}

function normalizeStreamFps(value) {
    const normalized = String(value || DEFAULT_STREAM_FPS);
    return STREAM_FPS_OPTIONS.has(normalized) ? normalized : String(DEFAULT_STREAM_FPS);
}

function getStreamFpsSelect() {
    return document.getElementById('stream-fps-select');
}

function loadStreamFpsPreference() {
    const select = getStreamFpsSelect();
    if (!select) {
        return;
    }

    let stored = null;
    try {
        stored = window.localStorage.getItem(STREAM_FPS_STORAGE_KEY);
    } catch (error) {
        console.warn('Failed to load stream fps preference:', error);
    }
    select.value = normalizeStreamFps(stored);
}

function getSelectedStreamFps() {
    const select = getStreamFpsSelect();
    return parseInt(normalizeStreamFps(select ? select.value : DEFAULT_STREAM_FPS), 10);
}

function persistSelectedStreamFps() {
    const normalized = String(getSelectedStreamFps());
    try {
        window.localStorage.setItem(STREAM_FPS_STORAGE_KEY, normalized);
    } catch (error) {
        console.warn('Failed to save stream fps preference:', error);
    }
    return parseInt(normalized, 10);
}

function getStreamWaitingText() {
    return `正在连接实时画面（${getSelectedStreamFps()} FPS）…`;
}

function handleStreamFpsChange() {
    const fps = persistSelectedStreamFps();
    if (currentScreenMode === 'stream') {
        showMessage(`✓ 已切换实时流帧率为 ${fps} FPS，正在重连`, 'success');
        connectStream();
    }
}

function stopAutoRefreshTimer() {
    if (autoRefreshInterval) {
        clearInterval(autoRefreshInterval);
        autoRefreshInterval = null;
    }
}

async function checkWebCodecsSupport() {
    if (!window.VideoDecoder) {
        return false;
    }

    try {
        const support = await VideoDecoder.isConfigSupported({
            codec: 'avc1.42001f',
            optimizeForLatency: true
        });
        return support && support.supported === true;
    } catch (error) {
        console.warn('VideoDecoder.isConfigSupported failed:', error);
        return false;
    }
}

function getPointFromEvent(event) {
    if (event.changedTouches && event.changedTouches.length > 0) {
        return {
            x: event.changedTouches[0].clientX,
            y: event.changedTouches[0].clientY
        };
    }
    if (event.touches && event.touches.length > 0) {
        return {
            x: event.touches[0].clientX,
            y: event.touches[0].clientY
        };
    }
    return {
        x: event.clientX,
        y: event.clientY
    };
}

function getTargetInfo(source) {
    if (source === 'stream') {
        const canvas = document.getElementById('stream-canvas');
        const width = canvas.width;
        const height = canvas.height;
        return { element: canvas, width, height };
    }

    const img = document.getElementById('screenshot');
    const width = parseInt(img.dataset.actualWidth || '0', 10);
    const height = parseInt(img.dataset.actualHeight || '0', 10);
    return { element: img, width, height };
}

function mapClientToDevice(clientX, clientY, source, clampToBounds = false) {
    const target = getTargetInfo(source);
    if (!target.element || target.width <= 0 || target.height <= 0) {
        return null;
    }

    const rect = target.element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
        return null;
    }

    const contentAspect = target.width / target.height;
    const rectAspect = rect.width / rect.height;
    let contentWidth = rect.width;
    let contentHeight = rect.height;
    let offsetX = 0;
    let offsetY = 0;

    if (rectAspect > contentAspect) {
        contentWidth = rect.height * contentAspect;
        offsetX = (rect.width - contentWidth) / 2;
    } else if (rectAspect < contentAspect) {
        contentHeight = rect.width / contentAspect;
        offsetY = (rect.height - contentHeight) / 2;
    }

    let localX = clientX - rect.left - offsetX;
    let localY = clientY - rect.top - offsetY;
    if (clampToBounds) {
        localX = Math.min(contentWidth, Math.max(0, localX));
        localY = Math.min(contentHeight, Math.max(0, localY));
    } else if (localX < 0 || localY < 0 || localX > contentWidth || localY > contentHeight) {
        return null;
    }

    const normalizedX = Math.min(1, Math.max(0, localX / contentWidth));
    const normalizedY = Math.min(1, Math.max(0, localY / contentHeight));
    const x = Math.round(normalizedX * (target.width - 1));
    const y = Math.round(normalizedY * (target.height - 1));
    return {
        x,
        y,
        screenWidth: target.width,
        screenHeight: target.height
    };
}

function showClickIndicator(clientX, clientY) {
    const screenshotContainer = document.querySelector('.screenshot-container');
    if (!screenshotContainer) {
        return;
    }

    const indicator = document.createElement('div');
    const containerRect = screenshotContainer.getBoundingClientRect();
    indicator.className = 'click-indicator';
    indicator.style.left = `${clientX - containerRect.left}px`;
    indicator.style.top = `${clientY - containerRect.top}px`;
    screenshotContainer.appendChild(indicator);
    setTimeout(() => indicator.remove(), 600);
}

function clearPendingControlRequests(message) {
    pendingControlRequests.forEach(({ reject, timeoutId }) => {
        clearTimeout(timeoutId);
        reject(new Error(message));
    });
    pendingControlRequests.clear();
}

function closeControlWebSocket(clearPending = false) {
    if (controlReconnectTimer) {
        clearTimeout(controlReconnectTimer);
        controlReconnectTimer = null;
    }

    controlSocketReady = false;

    if (controlSocket) {
        try {
            controlSocket.onopen = null;
            controlSocket.onmessage = null;
            controlSocket.onclose = null;
            controlSocket.onerror = null;
            controlSocket.close();
        } catch (error) {
            console.warn('Failed to close control websocket:', error);
        }
    }

    controlSocket = null;

    if (clearPending) {
        clearPendingControlRequests('控制通道已关闭');
    }
}

function scheduleControlReconnect() {
    if (controlWsShutdownRequested || pageTeardownRequested) {
        return;
    }

    if (controlReconnectTimer) {
        clearTimeout(controlReconnectTimer);
    }

    const delay = controlReconnectDelay;
    controlReconnectTimer = setTimeout(() => {
        controlReconnectTimer = null;
        connectControlWebSocket();
    }, delay);
    controlReconnectDelay = Math.min(controlReconnectDelay * 2, MAX_CONTROL_RECONNECT_DELAY);
}

function handleControlMessage(event) {
    let payload;

    try {
        payload = JSON.parse(event.data);
    } catch (error) {
        console.warn('Failed to parse control websocket message:', error);
        return;
    }

    if (!payload || typeof payload !== 'object') {
        return;
    }

    if (payload.type === 'control_status') {
        return;
    }

    if (payload.type !== 'action_result' || !payload.requestId) {
        return;
    }

    const pending = pendingControlRequests.get(payload.requestId);
    if (!pending) {
        return;
    }

    clearTimeout(pending.timeoutId);
    pendingControlRequests.delete(payload.requestId);

    if (payload.success) {
        pending.resolve(payload);
        return;
    }

    pending.reject(new Error(payload.message || '操作失败'));
}

function connectControlWebSocket() {
    if (controlWsShutdownRequested || pageTeardownRequested) {
        return;
    }

    if (controlSocket && (
        controlSocket.readyState === WebSocket.OPEN ||
        controlSocket.readyState === WebSocket.CONNECTING
    )) {
        return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/control/ws`;

    controlSocket = new WebSocket(wsUrl);

    controlSocket.onopen = function () {
        controlSocketReady = true;
        controlReconnectDelay = 500;
        if (controlReconnectTimer) {
            clearTimeout(controlReconnectTimer);
            controlReconnectTimer = null;
        }
    };

    controlSocket.onmessage = handleControlMessage;

    controlSocket.onclose = function () {
        controlSocketReady = false;
        controlSocket = null;
        clearPendingControlRequests('控制通道已断开');

        if (gestureStart && gestureStart.liveStarted) {
            gestureStart.liveMode = false;
            gestureStart.liveInterrupted = true;
        }

        if (controlWsShutdownRequested || pageTeardownRequested) {
            return;
        }

        scheduleControlReconnect();
    };

    controlSocket.onerror = function (error) {
        console.error('Control websocket error:', error);
        if (controlSocket) {
            controlSocket.close();
        }
    };
}

function sendControlCommand(command, timeoutMs = CONTROL_ACK_TIMEOUT) {
    if (!controlSocketReady || !controlSocket || controlSocket.readyState !== WebSocket.OPEN) {
        throw new Error('控制通道未连接');
    }

    const requestId = `control-${Date.now()}-${++controlRequestSequence}`;

    return new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => {
            pendingControlRequests.delete(requestId);
            reject(new Error('控制通道响应超时'));
        }, timeoutMs);

        pendingControlRequests.set(requestId, { resolve, reject, timeoutId });

        try {
            controlSocket.send(JSON.stringify({
                ...command,
                requestId
            }));
        } catch (error) {
            clearTimeout(timeoutId);
            pendingControlRequests.delete(requestId);
            reject(error);
        }
    });
}

function sendControlEvent(command) {
    if (!controlSocketReady || !controlSocket || controlSocket.readyState !== WebSocket.OPEN) {
        throw new Error('控制通道未连接');
    }

    controlSocket.send(JSON.stringify(command));
}

async function sendClickViaHttp(x, y, screenWidth, screenHeight) {
    const response = await request('/api/click', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ x, y, screenWidth, screenHeight })
    });
    return response.json();
}

async function sendSwipeViaHttp(x1, y1, x2, y2, duration, screenWidth, screenHeight) {
    const response = await request('/api/swipe', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ x1, y1, x2, y2, duration, screenWidth, screenHeight })
    });
    return response.json();
}

async function sendClick(x, y, clientX, clientY, screenWidth, screenHeight) {
    showClickIndicator(clientX, clientY);

    try {
        let data;
        if (controlSocketReady && controlSocket && controlSocket.readyState === WebSocket.OPEN) {
            data = await sendControlCommand({ action: 'click', x, y, screenWidth, screenHeight });
        } else {
            connectControlWebSocket();
            data = await sendClickViaHttp(x, y, screenWidth, screenHeight);
        }

        if (data.success) {
            showMessage(`✓ 已点击 (${x}, ${y})`, 'success');
        } else {
            showMessage('✗ 点击失败: ' + data.message, 'error');
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
    }
}

async function sendSwipe(x1, y1, x2, y2, duration, screenWidth, screenHeight) {
    try {
        let data;
        if (controlSocketReady && controlSocket && controlSocket.readyState === WebSocket.OPEN) {
            const timeoutMs = Math.max(CONTROL_ACK_TIMEOUT, duration + 1500);
            data = await sendControlCommand({ action: 'swipe', x1, y1, x2, y2, duration, screenWidth, screenHeight }, timeoutMs);
        } else {
            connectControlWebSocket();
            data = await sendSwipeViaHttp(x1, y1, x2, y2, duration, screenWidth, screenHeight);
        }

        if (data.success) {
            showMessage(`✓ 已滑动 (${x1}, ${y1}) → (${x2}, ${y2})`, 'success');
        } else {
            showMessage('✗ 滑动失败: ' + data.message, 'error');
        }
    } catch (error) {
        showMessage('✗ 请求失败: ' + error.message, 'error');
    }
}

function updateCoordinateDisplay(clientX, clientY, source) {
    const coordDisplay = document.getElementById('coordinate-display');
    if (!coordDisplay) {
        return;
    }

    const mapped = mapClientToDevice(clientX, clientY, source);
    if (!mapped) {
        return;
    }
    coordDisplay.textContent = `X: ${mapped.x}, Y: ${mapped.y}`;
}

function getGestureTravelDistance(start, point) {
    const dx = point.x - start.lastClientX;
    const dy = point.y - start.lastClientY;
    return Math.sqrt(dx * dx + dy * dy);
}

function handleGestureStart(event, source) {
    if (currentScreenMode !== source) {
        return;
    }
    if (event.type.startsWith('touch')) {
        event.preventDefault();
    }

    const point = getPointFromEvent(event);
    const mapped = mapClientToDevice(point.x, point.y, source);
    if (!mapped) {
        gestureStart = null;
        return;
    }

    gestureStart = {
        source,
        clientX: point.x,
        clientY: point.y,
        lastClientX: point.x,
        lastClientY: point.y,
        deviceX: mapped.x,
        deviceY: mapped.y,
        lastDeviceX: mapped.x,
        lastDeviceY: mapped.y,
        screenWidth: mapped.screenWidth,
        screenHeight: mapped.screenHeight,
        timestamp: Date.now(),
        travelDistance: 0,
        liveStarted: false,
        liveMode: false,
        liveInterrupted: false,
        liveLastSentX: mapped.x,
        liveLastSentY: mapped.y,
        liveLastSentAt: Date.now()
    };

    if (controlSocketReady && controlSocket && controlSocket.readyState === WebSocket.OPEN) {
        try {
            sendControlEvent({
                action: 'touch_start',
                x: mapped.x,
                y: mapped.y,
                screenWidth: mapped.screenWidth,
                screenHeight: mapped.screenHeight
            });
            gestureStart.liveStarted = true;
            gestureStart.liveMode = true;
        } catch (error) {
            console.warn('Failed to send realtime touch start:', error);
            connectControlWebSocket();
        }
    } else {
        connectControlWebSocket();
    }
}

function handleGestureMove(event, source) {
    if (!gestureStart || gestureStart.source !== source || currentScreenMode !== source) {
        return;
    }
    if (event.type.startsWith('touch')) {
        event.preventDefault();
    }

    const point = getPointFromEvent(event);
    updateCoordinateDisplay(point.x, point.y, source);

    const mapped = mapClientToDevice(point.x, point.y, source, true);
    if (!mapped) {
        return;
    }

    gestureStart.travelDistance += getGestureTravelDistance(gestureStart, point);
    gestureStart.lastClientX = point.x;
    gestureStart.lastClientY = point.y;
    gestureStart.lastDeviceX = mapped.x;
    gestureStart.lastDeviceY = mapped.y;

    if (!gestureStart.liveMode) {
        return;
    }

    const now = Date.now();
    const dx = mapped.x - gestureStart.liveLastSentX;
    const dy = mapped.y - gestureStart.liveLastSentY;
    const movedDistance = Math.sqrt(dx * dx + dy * dy);
    const elapsedSinceLastSend = now - gestureStart.liveLastSentAt;
    if (movedDistance < GESTURE_MOVE_SAMPLE_DISTANCE_PX && elapsedSinceLastSend < GESTURE_MOVE_SAMPLE_INTERVAL_MS) {
        return;
    }

    try {
        sendControlEvent({
            action: 'touch_move',
            x: mapped.x,
            y: mapped.y,
            screenWidth: mapped.screenWidth,
            screenHeight: mapped.screenHeight
        });
        gestureStart.liveLastSentX = mapped.x;
        gestureStart.liveLastSentY = mapped.y;
        gestureStart.liveLastSentAt = now;
    } catch (error) {
        console.warn('Failed to send realtime touch move:', error);
        gestureStart.liveMode = false;
        gestureStart.liveInterrupted = true;
        showMessage('✗ 控制通道已断开，本次拖动已取消', 'error');
    }
}

async function handleGestureEnd(event, source) {
    if (!gestureStart || gestureStart.source !== source || currentScreenMode !== source) {
        return;
    }
    if (event.type.startsWith('touch')) {
        event.preventDefault();
    }

    const start = gestureStart;
    const point = getPointFromEvent(event);
    const mapped = mapClientToDevice(point.x, point.y, source, true);
    if (!mapped) {
        gestureStart = null;
        return;
    }

    const dx = point.x - start.clientX;
    const dy = point.y - start.clientY;
    const distance = Math.sqrt(dx * dx + dy * dy);
    const tailDx = point.x - start.lastClientX;
    const tailDy = point.y - start.lastClientY;
    const totalTravelDistance = start.travelDistance + Math.sqrt(tailDx * tailDx + tailDy * tailDy);
    const elapsed = Date.now() - start.timestamp;
    gestureStart = null;

    if (start.liveStarted) {
        if (start.liveInterrupted || !controlSocketReady || !controlSocket || controlSocket.readyState !== WebSocket.OPEN) {
            return;
        }

        try {
            const data = await sendControlCommand({
                action: 'touch_end',
                x: mapped.x,
                y: mapped.y,
                screenWidth: mapped.screenWidth,
                screenHeight: mapped.screenHeight
            });

            if (!data.success) {
                showMessage('✗ 拖动失败: ' + data.message, 'error');
                return;
            }

            if (distance < GESTURE_CLICK_THRESHOLD_PX && totalTravelDistance < GESTURE_CLICK_THRESHOLD_PX) {
                showClickIndicator(point.x, point.y);
                showMessage(`✓ 已点击 (${mapped.x}, ${mapped.y})`, 'success');
            } else {
                showMessage(`✓ 已实时滑动 (${start.deviceX}, ${start.deviceY}) → (${mapped.x}, ${mapped.y})`, 'success');
            }
        } catch (error) {
            showMessage('✗ 实时拖动失败: ' + error.message, 'error');
        }
        return;
    }

    if (distance < GESTURE_CLICK_THRESHOLD_PX && totalTravelDistance < GESTURE_CLICK_THRESHOLD_PX) {
        await sendClick(mapped.x, mapped.y, point.x, point.y, mapped.screenWidth, mapped.screenHeight);
        return;
    }

    const duration = Math.min(5000, Math.max(100, elapsed));
    await sendSwipe(
        start.deviceX,
        start.deviceY,
        mapped.x,
        mapped.y,
        duration,
        start.screenWidth,
        start.screenHeight
    );
}

function handleGestureCancel() {
    if (!gestureStart) {
        return;
    }

    const start = gestureStart;
    gestureStart = null;

    if (!start.liveStarted || !controlSocketReady || !controlSocket || controlSocket.readyState !== WebSocket.OPEN) {
        return;
    }

    try {
        sendControlEvent({
            action: 'touch_end',
            x: start.lastDeviceX,
            y: start.lastDeviceY,
            screenWidth: start.screenWidth,
            screenHeight: start.screenHeight
        });
    } catch (error) {
        console.warn('Failed to cancel active realtime touch:', error);
    }
}

function handleGlobalGestureMove(event) {
    if (!gestureStart) {
        return;
    }
    handleGestureMove(event, gestureStart.source);
}

function handleGlobalGestureEnd(event) {
    if (!gestureStart) {
        return;
    }
    void handleGestureEnd(event, gestureStart.source);
}

async function refreshScreenshot(notify = true) {
    if (currentScreenMode === 'stream') {
        return;
    }

    const img = document.getElementById('screenshot');
    const loading = document.getElementById('screenshot-loading');
    const loadingIndicator = document.getElementById('loading-indicator');

    loadingIndicator.style.display = 'block';

    try {
        const response = await request('/api/screenshot');
        const data = await response.json();

        if (data.success) {
            img.src = data.image;
            img.style.display = 'block';
            loading.style.display = 'none';
            loadingIndicator.style.display = 'none';

            if (data.size) {
                img.dataset.actualWidth = data.size[0];
                img.dataset.actualHeight = data.size[1];
            }

            if (notify) {
                showMessage('✓ 截图已刷新', 'success');
            }
        } else {
            loadingIndicator.style.display = 'none';
            if (img.style.display === 'none') {
                loading.textContent = '获取截图失败: ' + data.message;
                loading.style.display = 'block';
            }
            showMessage('✗ ' + data.message, 'error');
        }
    } catch (error) {
        loadingIndicator.style.display = 'none';
        if (img.style.display === 'none') {
            loading.textContent = '请求失败: ' + error.message;
            loading.style.display = 'block';
        }
        showMessage('✗ 请求失败: ' + error.message, 'error');
    }
}

function concatUint8Array(first, second) {
    const merged = new Uint8Array(first.length + second.length);
    merged.set(first, 0);
    merged.set(second, first.length);
    return merged;
}

function packAnnexBNal(payload) {
    const result = new Uint8Array(payload.length + 4);
    result[0] = 0;
    result[1] = 0;
    result[2] = 0;
    result[3] = 1;
    result.set(payload, 4);
    return result;
}

function findStartCodePositions(buffer) {
    const positions = [];
    for (let i = 0; i < buffer.length - 2; i++) {
        if (buffer[i] !== 0 || buffer[i + 1] !== 0) {
            continue;
        }

        if (buffer[i + 2] === 1) {
            if (i === 0 || buffer[i - 1] !== 0) {
                positions.push(i);
            }
            continue;
        }

        if (i + 3 < buffer.length && buffer[i + 2] === 0 && buffer[i + 3] === 1) {
            positions.push(i);
            i += 1;
        }
    }
    return positions;
}

function extractNalUnits(chunk) {
    pendingBuffer = concatUint8Array(pendingBuffer, chunk);
    const starts = findStartCodePositions(pendingBuffer);
    if (starts.length < 2) {
        if (pendingBuffer.length > 4 * 1024 * 1024) {
            pendingBuffer = pendingBuffer.slice(-1024 * 1024);
        }
        return [];
    }

    const units = [];
    for (let i = 0; i < starts.length - 1; i++) {
        units.push(pendingBuffer.slice(starts[i], starts[i + 1]));
    }
    pendingBuffer = pendingBuffer.slice(starts[starts.length - 1]);
    return units;
}

function getNalStartCodeLength(nal) {
    if (nal.length >= 4 && nal[0] === 0 && nal[1] === 0 && nal[2] === 0 && nal[3] === 1) {
        return 4;
    }
    if (nal.length >= 3 && nal[0] === 0 && nal[1] === 0 && nal[2] === 1) {
        return 3;
    }
    return 0;
}

function stripEmulationPreventionBytes(data) {
    const out = [];
    for (let i = 0; i < data.length; i++) {
        if (i >= 2 && data[i] === 0x03 && data[i - 1] === 0x00 && data[i - 2] === 0x00) {
            continue;
        }
        out.push(data[i]);
    }
    return new Uint8Array(out);
}

class BitReader {
    constructor(data) {
        this.data = data;
        this.byteOffset = 0;
        this.bitOffset = 0;
    }

    readBit() {
        if (this.byteOffset >= this.data.length) {
            throw new Error('Unexpected end of SPS');
        }
        const value = (this.data[this.byteOffset] >> (7 - this.bitOffset)) & 0x01;
        this.bitOffset += 1;
        if (this.bitOffset === 8) {
            this.bitOffset = 0;
            this.byteOffset += 1;
        }
        return value;
    }

    readBits(count) {
        let value = 0;
        for (let i = 0; i < count; i++) {
            value = (value << 1) | this.readBit();
        }
        return value;
    }

    readUE() {
        let zeroCount = 0;
        while (this.readBit() === 0) {
            zeroCount += 1;
        }
        let value = 1;
        for (let i = 0; i < zeroCount; i++) {
            value = (value << 1) | this.readBit();
        }
        return value - 1;
    }

    readSE() {
        const ueValue = this.readUE();
        if ((ueValue & 1) === 0) {
            return -(ueValue / 2);
        }
        return (ueValue + 1) / 2;
    }
}

function parseSpsResolution(spsNalPayload) {
    if (!spsNalPayload || spsNalPayload.length < 4) {
        throw new Error('Invalid SPS payload');
    }

    const rbsp = stripEmulationPreventionBytes(spsNalPayload.slice(1));
    const reader = new BitReader(rbsp);

    const profileIdc = reader.readBits(8);
    reader.readBits(8);
    reader.readBits(8);
    reader.readUE();

    let chromaFormatIdc = 1;
    if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
        chromaFormatIdc = reader.readUE();
        if (chromaFormatIdc === 3) {
            reader.readBit();
        }
        reader.readUE();
        reader.readUE();
        reader.readBit();
        const seqScalingMatrixPresentFlag = reader.readBit();
        if (seqScalingMatrixPresentFlag) {
            const scalingListCount = chromaFormatIdc !== 3 ? 8 : 12;
            for (let i = 0; i < scalingListCount; i++) {
                const scalingListPresentFlag = reader.readBit();
                if (!scalingListPresentFlag) {
                    continue;
                }
                const sizeOfScalingList = i < 6 ? 16 : 64;
                let lastScale = 8;
                let nextScale = 8;
                for (let j = 0; j < sizeOfScalingList; j++) {
                    if (nextScale !== 0) {
                        const deltaScale = reader.readSE();
                        nextScale = (lastScale + deltaScale + 256) % 256;
                    }
                    lastScale = nextScale === 0 ? lastScale : nextScale;
                }
            }
        }
    }

    reader.readUE();
    const picOrderCntType = reader.readUE();
    if (picOrderCntType === 0) {
        reader.readUE();
    } else if (picOrderCntType === 1) {
        reader.readBit();
        reader.readSE();
        reader.readSE();
        const cycleCount = reader.readUE();
        for (let i = 0; i < cycleCount; i++) {
            reader.readSE();
        }
    }

    reader.readUE();
    reader.readBit();
    const picWidthInMbsMinus1 = reader.readUE();
    const picHeightInMapUnitsMinus1 = reader.readUE();
    const frameMbsOnlyFlag = reader.readBit();
    if (frameMbsOnlyFlag === 0) {
        reader.readBit();
    }

    reader.readBit();
    const frameCroppingFlag = reader.readBit();
    let frameCropLeft = 0;
    let frameCropRight = 0;
    let frameCropTop = 0;
    let frameCropBottom = 0;

    if (frameCroppingFlag) {
        frameCropLeft = reader.readUE();
        frameCropRight = reader.readUE();
        frameCropTop = reader.readUE();
        frameCropBottom = reader.readUE();
    }

    let width = (picWidthInMbsMinus1 + 1) * 16;
    let height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16;

    let cropUnitX = 1;
    let cropUnitY = 2 - frameMbsOnlyFlag;
    if (chromaFormatIdc === 1) {
        cropUnitX = 2;
        cropUnitY = 2 * (2 - frameMbsOnlyFlag);
    } else if (chromaFormatIdc === 2) {
        cropUnitX = 2;
        cropUnitY = 2 - frameMbsOnlyFlag;
    }

    width -= (frameCropLeft + frameCropRight) * cropUnitX;
    height -= (frameCropTop + frameCropBottom) * cropUnitY;
    return { width, height };
}

function createDecoderIfNeeded() {
    if (streamDecoder && streamDecoder.state !== 'closed') {
        return;
    }

    const canvas = document.getElementById('stream-canvas');
    const ctx = canvas.getContext('2d');
    streamDecoder = new VideoDecoder({
        output: frame => {
            ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
            if (!streamFirstFrameRendered) {
                streamFirstFrameRendered = true;
                setStreamOverlay('', false);
            }
            frame.close();
        },
        error: error => {
            console.error('VideoDecoder error:', error);
        }
    });
}

function configureFromSps(spsData) {
    if (!spsData || spsData.length < 4) {
        return;
    }

    const profileIdc = spsData[1];
    const constraintFlags = spsData[2];
    const levelIdc = spsData[3];
    const codec = `avc1.${profileIdc.toString(16).padStart(2, '0')}${constraintFlags.toString(16).padStart(2, '0')}${levelIdc.toString(16).padStart(2, '0')}`;
    const resolution = parseSpsResolution(spsData);

    const canvas = document.getElementById('stream-canvas');
    canvas.width = resolution.width;
    canvas.height = resolution.height;
    canvas.dataset.actualWidth = String(resolution.width);
    canvas.dataset.actualHeight = String(resolution.height);

    createDecoderIfNeeded();
    const baseConfig = {
        codec: codec,
        codedWidth: resolution.width,
        codedHeight: resolution.height,
        optimizeForLatency: true
    };

    try {
        streamDecoder.configure({
            ...baseConfig,
            avc: { format: 'annexb' }
        });
    } catch (error) {
        console.warn('Decoder configure with annexb failed, retrying without avc hint:', error);
        streamDecoder.configure(baseConfig);
    }
}

function closeStreamDecoder() {
    if (streamDecoder && streamDecoder.state !== 'closed') {
        try {
            streamDecoder.close();
        } catch (error) {
            console.warn('Failed to close decoder:', error);
        }
    }
    streamDecoder = null;
}

function closeStreamSocket() {
    if (streamSocket) {
        try {
            streamSocket.onopen = null;
            streamSocket.onmessage = null;
            streamSocket.onclose = null;
            streamSocket.onerror = null;
            streamSocket.close();
        } catch (error) {
            console.warn('Failed to close stream socket:', error);
        }
    }
    streamSocket = null;
}

function handleStreamStatusMessage(messageText) {
    try {
        const payload = JSON.parse(messageText);
        if (payload.type === 'stream_status' && payload.status === 'fallback') {
            showMessage(`✗ 实时流不可用，已降级到截图模式: ${payload.message}`, 'error');
            stopStreamMode(true);
            refreshScreenshot(false);
        } else if (payload.type === 'stream_status' && payload.status === 'error') {
            showMessage('✗ ' + payload.message, 'error');
        }
    } catch (error) {
        console.warn('Failed to parse stream status message:', error);
    }
}

function processNalUnit(nal) {
    const startCodeLength = getNalStartCodeLength(nal);
    if (startCodeLength === 0 || nal.length <= startCodeLength) {
        return;
    }

    const payload = nal.slice(startCodeLength);
    const nalType = payload[0] & 0x1f;

    if (nalType === 7) {
        cachedSps = payload;
        try {
            configureFromSps(payload);
        } catch (error) {
            console.error('Failed to configure decoder from SPS:', error);
        }
        return;
    }

    if (nalType === 8) {
        cachedPps = payload;
        return;
    }

    if (nalType !== 1 && nalType !== 5) {
        return;
    }

    if (!streamDecoder || streamDecoder.state !== 'configured') {
        if (cachedSps) {
            try {
                configureFromSps(cachedSps);
            } catch (error) {
                console.error('Failed to lazily configure decoder:', error);
            }
        }
        if (!streamDecoder || streamDecoder.state !== 'configured') {
            return;
        }
    }

    streamTimestampUs += 33333;
    try {
        let chunkData = nal;
        if (nalType === 5 && cachedSps && cachedPps) {
            chunkData = concatUint8Array(
                concatUint8Array(packAnnexBNal(cachedSps), packAnnexBNal(cachedPps)),
                nal
            );
        }
        const chunk = new EncodedVideoChunk({
            type: nalType === 5 ? 'key' : 'delta',
            timestamp: streamTimestampUs,
            data: chunkData
        });
        streamDecoder.decode(chunk);
    } catch (error) {
        console.error('Failed to decode NAL unit:', error);
    }
}

function parseAndDecode(arrayBuffer) {
    const chunk = new Uint8Array(arrayBuffer);
    const units = extractNalUnits(chunk);
    units.forEach(processNalUnit);
}

function scheduleStreamReconnect() {
    if (currentScreenMode !== 'stream' || streamShutdownRequested) {
        return;
    }
    if (streamReconnectTimer) {
        clearTimeout(streamReconnectTimer);
    }
    setStreamOverlay('🔄 连接中断，正在重连...', true);
    const delay = streamReconnectDelay;
    streamReconnectTimer = setTimeout(connectStream, delay);
    streamReconnectDelay = Math.min(streamReconnectDelay * 2, MAX_STREAM_RECONNECT_DELAY);
}

function connectStream() {
    if (currentScreenMode !== 'stream' || streamShutdownRequested) {
        return;
    }

    const wsProtocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const wsUrl = `${wsProtocol}://${window.location.host}/api/screen/ws?fps=${getSelectedStreamFps()}`;
    closeStreamSocket();
    resetStreamDecodeState();
    setStreamOverlay(getStreamWaitingText(), true);

    streamSocket = new WebSocket(wsUrl);
    streamSocket.binaryType = 'arraybuffer';

    streamSocket.onopen = function () {
        streamReconnectDelay = 1000;
        if (streamReconnectTimer) {
            clearTimeout(streamReconnectTimer);
            streamReconnectTimer = null;
        }
        setStreamOverlay(getStreamWaitingText(), true);
    };

    streamSocket.onmessage = function (event) {
        if (typeof event.data === 'string') {
            handleStreamStatusMessage(event.data);
            return;
        }
        parseAndDecode(event.data);
    };

    streamSocket.onclose = function () {
        if (streamShutdownRequested) {
            return;
        }
        scheduleStreamReconnect();
    };

    streamSocket.onerror = function (error) {
        console.error('Stream websocket error:', error);
        if (streamSocket) {
            streamSocket.close();
        }
    };
}

function startStreamMode() {
    if (!streamSupported) {
        showMessage('✗ 当前浏览器不支持 WebCodecs H.264 解码', 'error');
        return;
    }

    handleGestureCancel();
    streamShutdownRequested = false;
    currentScreenMode = 'stream';
    resetStreamDecodeState();

    stopAutoRefreshTimer();
    const autoRefreshToggle = document.getElementById('auto-refresh-toggle');
    if (autoRefreshToggle) {
        autoRefreshToggle.checked = false;
    }

    document.getElementById('stream-view').style.display = 'block';
    document.getElementById('screenshot').style.display = 'none';
    document.getElementById('screenshot-loading').style.display = 'none';
    document.getElementById('stream-mode-btn').textContent = '返回截图';
    document.getElementById('stream-mode-btn').setAttribute('aria-pressed', 'true');

    connectStream();
}

function stopStreamMode(silent = false) {
    handleGestureCancel();
    streamShutdownRequested = true;
    if (streamReconnectTimer) {
        clearTimeout(streamReconnectTimer);
        streamReconnectTimer = null;
    }

    closeStreamSocket();
    closeStreamDecoder();
    resetStreamDecodeState();
    currentScreenMode = 'screenshot';
    setStreamOverlay('', false);

    document.getElementById('stream-view').style.display = 'none';
    document.getElementById('stream-mode-btn').textContent = '实时画面';
    document.getElementById('stream-mode-btn').setAttribute('aria-pressed', 'false');

    const screenshotImg = document.getElementById('screenshot');
    if (screenshotImg.getAttribute('src')) {
        screenshotImg.style.display = 'block';
    } else {
        document.getElementById('screenshot-loading').style.display = 'block';
    }

    if (!silent) {
        showMessage('✓ 已切换到截图模式', 'success');
    }
}

function toggleStreamMode() {
    if (currentScreenMode === 'stream') {
        stopStreamMode();
        return;
    }
    startStreamMode();
}

function toggleAutoRefresh() {
    const toggle = document.getElementById('auto-refresh-toggle');
    if (!toggle) {
        return;
    }

    if (currentScreenMode === 'stream') {
        toggle.checked = false;
        showMessage('✗ 实时流模式下不能启用截图自动刷新', 'error');
        return;
    }

    if (toggle.checked) {
        refreshScreenshot(false);
        autoRefreshInterval = setInterval(() => refreshScreenshot(false), 3000);
        showMessage('✓ 自动刷新已启用 (每3秒)', 'success');
    } else {
        stopAutoRefreshTimer();
        showMessage('✓ 自动刷新已关闭', 'success');
    }
}

function bindInteraction(targetElement, source) {
    if (!targetElement) {
        return;
    }

    targetElement.addEventListener('mousemove', event => {
        if (currentScreenMode !== source) {
            return;
        }
        const point = getPointFromEvent(event);
        updateCoordinateDisplay(point.x, point.y, source);
    });

    targetElement.addEventListener('mousedown', event => handleGestureStart(event, source));
    targetElement.addEventListener('touchstart', event => handleGestureStart(event, source), { passive: false });
    targetElement.addEventListener('dragstart', event => event.preventDefault());
}

document.addEventListener('DOMContentLoaded', async function () {
    const screenshotImg = document.getElementById('screenshot');
    const streamCanvas = document.getElementById('stream-canvas');
    const streamButton = document.getElementById('stream-mode-btn');
    const streamFpsContainer = document.getElementById('stream-fps-container');
    const deviceSelect = document.getElementById('device-select');
    const deviceInput = document.getElementById('device-input');

    bindInteraction(screenshotImg, 'screenshot');
    bindInteraction(streamCanvas, 'stream');
    window.addEventListener('mousemove', handleGlobalGestureMove);
    window.addEventListener('mouseup', handleGlobalGestureEnd);
    window.addEventListener('touchmove', handleGlobalGestureMove, { passive: false });
    window.addEventListener('touchend', handleGlobalGestureEnd, { passive: false });
    window.addEventListener('touchcancel', handleGestureCancel, { passive: false });
    window.addEventListener('blur', handleGestureCancel);
    loadStreamFpsPreference();

    streamSupported = await checkWebCodecsSupport();
    if (!streamSupported) {
        if (streamButton) {
            streamButton.style.display = 'none';
        }
        if (streamFpsContainer) {
            streamFpsContainer.style.display = 'none';
        }
    }

    const sanityModeSelect = document.getElementById('sanity-mode-select');
    const customStageInput = document.getElementById('custom-stage-input');

    if (sanityModeSelect && customStageInput) {
        sanityModeSelect.addEventListener('change', function () {
            if (this.value === 'custom') {
                customStageInput.style.display = 'block';
            } else {
                customStageInput.style.display = 'none';
            }
        });
    }

    if (deviceInput) {
        deviceInput.addEventListener('keydown', function (event) {
            if (event.key === 'Enter') {
                event.preventDefault();
                switchDevice();
            }
        });
    }

    if (deviceSelect && deviceInput) {
        deviceSelect.addEventListener('change', function () {
            if (this.value) {
                deviceInput.value = this.value;
            }
        });
    }

    loadDeviceInfo();
    loadConfig();
    if (streamSupported) {
        startStreamMode();
    } else {
        refreshScreenshot(false);
    }
});

// Configuration stays locked until the server has supplied real values.
let configReady = false;
let configSaving = false;
let configLoading = false;
let configBaseline = '';

function readConfigForm() {
    const mode = document.getElementById('sanity-mode-select').value;
    return {
        sanity_mode: mode === 'custom' ? document.getElementById('custom-stage-input').value.trim() : mode,
        rouge_like: document.getElementById('rouge-like-toggle').checked,
        grab_red_ticket: document.getElementById('grab-red-ticket-toggle').checked,
        auto_chips: document.getElementById('auto-chips-toggle').checked
    };
}

function setConfigEnabled(enabled) {
    document.querySelectorAll('#config-form input, #config-form select').forEach(input => input.disabled = !enabled);
    document.getElementById('save-config-btn').disabled = !enabled || configSaving;
}

function updateConfigState() {
    if (!configReady || configSaving || configLoading) return;
    const state = document.getElementById('config-state');
    state.classList.remove('is-error');
    state.textContent = JSON.stringify(readConfigForm()) === configBaseline ? '当前配置已保存' : '有未保存的修改';
}

document.getElementById('config-form').addEventListener('input', updateConfigState);
document.getElementById('config-form').addEventListener('change', updateConfigState);

async function loadConfig() {
    if (configLoading || configSaving) return;
    configLoading = true;
    setConfigEnabled(false);
    const state = document.getElementById('config-state');
    state.textContent = '正在读取配置…';
    state.classList.remove('is-error');
    try {
        const response = await request('/api/config');
        const data = await response.json();
        if (!data.success || !data.config) throw new Error(data.message || '未返回配置');
        const config = data.config;
        const select = document.getElementById('sanity-mode-select');
        const custom = document.getElementById('custom-stage-input');
        const predefined = ['grass', '1-7', 'latest'].includes(config.sanity_mode);
        select.value = predefined ? config.sanity_mode : 'custom';
        custom.value = predefined ? '' : (config.sanity_mode || '');
        custom.style.display = predefined ? 'none' : 'block';
        document.getElementById('rouge-like-toggle').checked = Boolean(config.rouge_like);
        document.getElementById('grab-red-ticket-toggle').checked = Boolean(config.grab_red_ticket);
        document.getElementById('auto-chips-toggle').checked = Boolean(config.auto_chips);
        configReady = true;
        configBaseline = JSON.stringify(readConfigForm());
        state.textContent = '当前配置已保存';
    } catch (error) {
        state.textContent = '读取失败，请点击「重新读取」重试';
        state.classList.add('is-error');
        showMessage('加载配置失败：' + error.message, 'error');
    } finally {
        configLoading = false;
        setConfigEnabled(configReady);
    }
}

async function saveConfig() {
    if (!configReady || configSaving || configLoading) return;
    const config = readConfigForm();
    if (!config.sanity_mode) {
        showMessage('请输入自定义关卡代码', 'error');
        document.getElementById('custom-stage-input').focus();
        return;
    }
    configSaving = true;
    const button = document.getElementById('save-config-btn');
    const state = document.getElementById('config-state');
    button.disabled = true;
    button.textContent = '保存中…';
    state.classList.remove('is-error');
    state.textContent = '正在保存配置…';
    try {
        const response = await request('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(config) });
        const data = await response.json();
        if (!data.success) throw new Error(data.message || '保存失败');
        configBaseline = JSON.stringify(config);
        configSaving = false;
        updateConfigState();
        showMessage('配置已保存');
    } catch (error) {
        state.textContent = '保存失败，修改仍保留，可再次保存';
        state.classList.add('is-error');
        showMessage('保存配置失败：' + error.message, 'error');
    } finally {
        configSaving = false;
        button.disabled = false;
        button.textContent = '保存配置';
    }
}

function toggleMaaConfig() {
    const panel = document.getElementById('maa-config-card');
    const opening = panel.style.display === 'none';
    panel.style.display = opening ? 'block' : 'none';
    document.getElementById('maa-config-toggle').setAttribute('aria-expanded', String(opening));
    if (opening) {
        if (!maaReady) loadMaaTasks();
        panel.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
    }
}

// WebSocket Logging
let ws = null;
const logTerminal = document.getElementById('log-terminal');
const wsStatus = document.getElementById('ws-status');
let reconnectTimer = null;
let logWsShutdownRequested = false;
let lastLogCursor = '0';
let currentLogType = 'system'; // 'system' or 'maa'
let allLogs = []; // Store all logs to filter on client side

const logsPanel = document.getElementById('logs-panel');
const logViewer = document.getElementById('log-viewer');
const logsDialog = document.getElementById('logs-dialog');

function restoreLogScroll(scrollTop) {
    logTerminal.scrollTop = document.getElementById('log-follow-toggle').checked
        ? logTerminal.scrollHeight : scrollTop;
}

function openLogsDialog() {
    if (logsDialog.open) return;
    const scrollTop = logTerminal.scrollTop;
    // Reuse the live viewer so tabs, log history and the socket stay in sync.
    logsPanel.style.minHeight = `${logsPanel.getBoundingClientRect().height}px`;
    logsDialog.appendChild(logViewer);
    document.documentElement.classList.add('logs-modal-open');
    logsDialog.showModal();
    document.getElementById('close-logs-btn').focus({ preventScroll: true });
    restoreLogScroll(scrollTop);
}

function closeLogsDialog() {
    logsDialog.close();
}

logsDialog.addEventListener('close', () => {
    const scrollTop = logTerminal.scrollTop;
    logsPanel.appendChild(logViewer);
    logsPanel.style.minHeight = '';
    document.documentElement.classList.remove('logs-modal-open');
    restoreLogScroll(scrollTop);
    document.getElementById('expand-logs-btn').focus({ preventScroll: true });
});

logsDialog.addEventListener('click', event => {
    if (event.target !== logsDialog) return;
    const rect = logsDialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
        closeLogsDialog();
    }
});

function switchLogTab(type) {
    currentLogType = type;
    for (const kind of ['system', 'maa']) {
        const tab = document.getElementById(`${kind}-log-tab`);
        tab.setAttribute('aria-selected', String(type === kind));
        tab.tabIndex = type === kind ? 0 : -1;
    }
    document.getElementById('log-terminal').setAttribute('aria-labelledby', `${type}-log-tab`);
    displayFilteredLogs();
}

document.querySelector('.log-tabs').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const type = event.key === 'Home' ? 'system' : event.key === 'End' ? 'maa' : currentLogType === 'system' ? 'maa' : 'system';
    switchLogTab(type);
    document.getElementById(`${type}-log-tab`).focus();
});

function closeLogWebSocket() {
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    if (ws) {
        try {
            ws.onopen = null;
            ws.onmessage = null;
            ws.onclose = null;
            ws.onerror = null;
            ws.close();
        } catch (error) {
            console.warn('Failed to close log websocket:', error);
        }
    }
    ws = null;
}

function connectWebSocket() {
    if (logWsShutdownRequested || ws) {
        return;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/logs/ws?after=${encodeURIComponent(lastLogCursor)}`;

    ws = new WebSocket(wsUrl);

    ws.onopen = function () {
        if (wsStatus) wsStatus.innerHTML = '<span class="status-online">实时连接</span>';
    };

    ws.onmessage = function (event) {
        if (!logTerminal) return;
        // Static files may update before the running scheduler restarts.
        if (!event.data.startsWith('{')) {
            receiveLog(event.data);
            return;
        }
        const { cursor, message } = JSON.parse(event.data);
        lastLogCursor = cursor;
        receiveLog(message);
    };

    ws.onclose = function () {
        ws = null;
        if (wsStatus) wsStatus.innerHTML = '<span class="status-offline">已断开，正在重连</span>';
        if (logWsShutdownRequested || pageTeardownRequested) {
            return;
        }
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connectWebSocket();
        }, 3000);
    };

    ws.onerror = function (error) {
        console.error('WebSocket error:', error);
        if (ws) {
            ws.close();
        }
    };
}

function receiveLog(message) {
    const type = (message.includes('MAA.output') || message.includes('[MAA]')) ? 'maa' : 'system';
    allLogs.push({ message, type });

    const removed = allLogs.length > 5000 ? allLogs.shift() : null;
    if (removed?.type === currentLogType) {
        logTerminal.firstElementChild.remove();
    }
    if (type === currentLogType) {
        if (logTerminal.firstElementChild?.classList.contains('log-empty')) {
            logTerminal.replaceChildren();
        }
        appendLogMessage(message, type);
        if (document.getElementById('log-follow-toggle').checked) {
            logTerminal.scrollTop = logTerminal.scrollHeight;
        }
    } else if (removed?.type !== currentLogType) {
        return;
    }
    if (!logTerminal.childElementCount) {
        displayFilteredLogs();
    } else {
        document.getElementById('log-count').textContent = `${logTerminal.childElementCount} 条日志`;
    }
}

function displayFilteredLogs() {
    if (!logTerminal) return;
    const scrollTop = logTerminal.scrollTop;
    logTerminal.replaceChildren();
    const filteredLogs = allLogs.filter(log => log.type === currentLogType);
    document.getElementById('log-count').textContent = `${filteredLogs.length} 条日志`;
    if (!filteredLogs.length) {
        const empty = document.createElement('div');
        empty.className = 'log-empty';
        empty.textContent = currentLogType === 'maa' ? '暂无 MAA 日志，MAA 任务启动后将显示输出。' : '等待日志。任务运行后，输出会显示在这里。';
        logTerminal.appendChild(empty);
    }
    filteredLogs.forEach(log => appendLogMessage(log.message, log.type));
    logTerminal.scrollTop = document.getElementById('log-follow-toggle').checked ? logTerminal.scrollHeight : scrollTop;
}

document.getElementById('log-follow-toggle').addEventListener('change', event => {
    if (event.target.checked) logTerminal.scrollTop = logTerminal.scrollHeight;
});

function appendLogMessage(msg, type) {
    const span = document.createElement('span');
    span.textContent = msg + '\n';

    // Colorize based on log level and type
    if (msg.includes('ERROR')) {
        span.style.color = '#f87171';
    } else if (msg.includes('WARNING')) {
        span.style.color = '#facc15';
    } else if (msg.includes('INFO')) {
        span.style.color = type === 'maa' ? '#10b981' : '#60a5fa';  // Green for MAA, blue for system
    } else if (msg.includes('DEBUG') || msg.includes('TRC')) {
        span.style.color = '#9ca3af';  // Gray for debug/trace
    }

    logTerminal.appendChild(span);
}

function clearLogs() {
    // Keep the cursor so a reconnect cannot restore cleared history.
    allLogs = [];
    displayFilteredLogs();
}

function handlePageTeardown() {
    if (pageTeardownRequested) {
        return;
    }
    pageTeardownRequested = true;
    stopAutoRefreshTimer();
    clearInterval(statusPollTimer);
    clearInterval(clockTimer);
    streamShutdownRequested = true;
    controlWsShutdownRequested = true;
    logWsShutdownRequested = true;

    if (currentScreenMode === 'stream') {
        stopStreamMode(true);
    } else {
        closeStreamSocket();
        closeStreamDecoder();
    }

    handleGestureCancel();
    closeControlWebSocket(true);
    closeLogWebSocket();
}

window.addEventListener('beforeunload', handlePageTeardown);
window.addEventListener('pagehide', handlePageTeardown);

// Initialize WebSocket
if (document.getElementById('log-terminal')) {
    connectWebSocket();
}

connectControlWebSocket();


// The TOML editor is loaded on demand and never saves an unloaded file.
let maaReady = false;
let maaPending = false;
let maaBaseline = '';
const maaEditor = document.getElementById('maa-tasks-content');
maaEditor.addEventListener('input', () => {
    if (maaPending) return;
    document.getElementById('maa-state').textContent = maaEditor.value === maaBaseline ? '当前 MAA 配置已保存' : '有未保存的修改';
});

async function loadMaaTasks() {
    if (maaPending) return;
    maaPending = true;
    const state = document.getElementById('maa-state');
    state.textContent = '正在读取 MAA 配置…';
    state.classList.remove('is-error');
    maaEditor.disabled = true;
    document.getElementById('save-maa-btn').disabled = true;
    try {
        const response = await request('/api/maa/tasks?t=' + Date.now());
        const data = await response.json();
        if (!data.success || typeof data.content !== 'string') throw new Error(data.message || '未返回文件内容');
        maaEditor.value = data.content;
        maaBaseline = data.content;
        maaReady = true;
        state.textContent = '当前 MAA 配置已保存';
    } catch (error) {
        state.textContent = '读取失败，请重新读取';
        state.classList.add('is-error');
        showMessage('加载 MAA 配置失败：' + error.message, 'error');
    } finally {
        maaPending = false;
        maaEditor.disabled = !maaReady;
        document.getElementById('save-maa-btn').disabled = !maaReady;
    }
}

async function saveMaaTasks() {
    if (!maaReady || maaPending) return;
    maaPending = true;
    const button = document.getElementById('save-maa-btn');
    const state = document.getElementById('maa-state');
    const content = maaEditor.value;
    button.disabled = true;
    button.textContent = '保存中…';
    state.classList.remove('is-error');
    try {
        const response = await request('/api/maa/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content }) });
        const data = await response.json();
        if (!data.success) throw new Error(data.message || '保存失败');
        maaBaseline = content;
        state.textContent = maaEditor.value === maaBaseline ? '当前 MAA 配置已保存' : '有未保存的修改';
        showMessage('MAA 配置已保存');
    } catch (error) {
        state.textContent = '保存失败，修改仍保留，可再次保存';
        state.classList.add('is-error');
        showMessage('保存 MAA 配置失败：' + error.message, 'error');
    } finally {
        maaPending = false;
        button.disabled = false;
        button.textContent = '保存 MAA 配置';
    }
}

const navigation = document.querySelectorAll('.nav-link');
const sections = ['overview', 'screen-panel', 'logs-panel', 'config-panel'].map(id => document.getElementById(id));
function updateNavigation() {
    let active = 'overview';
    for (const section of sections) {
        if (section.id !== 'config-panel' && section.getBoundingClientRect().top <= 150) active = section.id;
    }
    const configTop = document.getElementById('config-panel').getBoundingClientRect().top;
    if (window.location.hash === '#config-panel' && configTop >= -100 && configTop <= 150) active = 'config-panel';
    navigation.forEach(link => {
        const selected = link.getAttribute('href') === '#' + active;
        link.classList.toggle('active', selected);
        if (selected) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
    });
}
window.addEventListener('scroll', updateNavigation, { passive: true });
window.addEventListener('hashchange', updateNavigation);
window.addEventListener('pageshow', event => { if (event.persisted) window.location.reload(); });
updateNavigation();
updateClock();
clockTimer = setInterval(updateClock, 1000);
statusPollTimer = setInterval(updateStatus, 5000);
updateStatus();
