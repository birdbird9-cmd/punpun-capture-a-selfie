import { PalmDetector, drawHandOverlay } from './palm-detector.js';
import { soundEngine } from './audio.js';
import {
  computeFrameBox,
  computeVideoCropForFrame,
  formatRatioLabel
} from './framing.js';
import {
  savePhotoRecord,
  loadAllPhotos,
  deletePhotoRecord,
  clearAllPhotos
} from './storage.js';

const SETTINGS_KEY = 'palmshutter_settings_v1';
const RING_RADIUS = 54;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RELEASE_GRACE_MS = 220;
const AUTO_FLASH_LUMA_THRESHOLD = 88;

const DEFAULT_SETTINGS = {
  palmEnabled: true,
  countdownSec: 3,
  holdDurationSec: 0.7,
  cooldownSec: 2.5,
  sensitivity: 'normal', // 'relaxed' | 'normal' | 'strict'
  flashMode: 'auto',     // 'off' | 'auto' | 'on'
  aspectRatio: 'full',   // 'full' | '4:3' | '1:1' | '16:9'
  frameOrientation: 'auto', // 'auto' | 'portrait' | 'landscape'
  showGrid: false,
  shutterSound: true,
  countdownSound: true,
  showOverlay: true,
  mirrorFront: true,
  startWithFront: true,
  lastFacingMode: 'user'
};

const FLASH_LABELS = {
  off: 'ปิด',
  auto: 'อัตโนมัติ',
  on: 'เปิด'
};

const FLASH_ORDER = ['off', 'auto', 'on'];

// --- DOM Elements ---
const cameraStage = document.querySelector('.camera-stage');
const videoEl = document.getElementById('cameraVideo');
const overlayCanvas = document.getElementById('handOverlay');
const overlayCtx = overlayCanvas.getContext('2d');
const frameBoxEl = document.getElementById('frameBox');
const frameGridEl = document.getElementById('frameGrid');

const gateOverlay = document.getElementById('gateOverlay');
const startCameraBtn = document.getElementById('startCameraBtn');
const gateError = document.getElementById('gateError');

const flashToggleBtn = document.getElementById('flashToggleBtn');
const flashLabel = document.getElementById('flashLabel');
const soundToggleBtn = document.getElementById('soundToggleBtn');
const soundIconOn = document.getElementById('soundIconOn');
const soundIconOff = document.getElementById('soundIconOff');
const palmToggleBtn = document.getElementById('palmToggleBtn');
const palmLabel = document.getElementById('palmLabel');
const settingsOpenBtn = document.getElementById('settingsOpenBtn');

const statusBanner = document.getElementById('statusBanner');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');

const holdIndicator = document.getElementById('holdIndicator');
const holdLabel = document.getElementById('holdLabel');
const holdFill = document.getElementById('holdFill');

const countdownOverlay = document.getElementById('countdownOverlay');
const countdownNumber = document.getElementById('countdownNumber');
const countdownRingProgress = document.getElementById('countdownRingProgress');
const countdownCancelBtn = document.getElementById('countdownCancelBtn');

const ratioChips = Array.from(document.querySelectorAll('.ratio-chip[data-ratio]'));
const timerChips = Array.from(document.querySelectorAll('.timer-chip[data-countdown]'));
const shutterBtn = document.getElementById('shutterBtn');
const flipCameraBtn = document.getElementById('flipCameraBtn');

const galleryOpenBtn = document.getElementById('galleryOpenBtn');
const galleryThumbImg = document.getElementById('galleryThumbImg');
const galleryThumbPlaceholder = document.getElementById('galleryThumbPlaceholder');
const galleryCountBadge = document.getElementById('galleryCountBadge');

const settingsBackdrop = document.getElementById('settingsBackdrop');
const settingsCloseBtn = document.getElementById('settingsCloseBtn');
const settingCountdown = document.getElementById('settingCountdown');
const settingCountdownVal = document.getElementById('settingCountdownVal');
const settingHold = document.getElementById('settingHold');
const settingHoldVal = document.getElementById('settingHoldVal');
const settingCooldown = document.getElementById('settingCooldown');
const settingCooldownVal = document.getElementById('settingCooldownVal');
const sensitivityBtns = Array.from(document.querySelectorAll('#sensitivitySegment .segmented__btn'));
const flashSegmentBtns = Array.from(document.querySelectorAll('#flashSegment .segmented__btn'));
const ratioSegmentBtns = Array.from(document.querySelectorAll('#ratioSegment .segmented__btn'));
const orientationSegmentBtns = Array.from(document.querySelectorAll('#orientationSegment .segmented__btn'));
const settingShowGrid = document.getElementById('settingShowGrid');
const settingShutterSound = document.getElementById('settingShutterSound');
const settingCountdownSound = document.getElementById('settingCountdownSound');
const settingShowOverlay = document.getElementById('settingShowOverlay');
const settingMirrorFront = document.getElementById('settingMirrorFront');
const settingStartFront = document.getElementById('settingStartFront');

const galleryBackdrop = document.getElementById('galleryBackdrop');
const galleryCloseBtn = document.getElementById('galleryCloseBtn');
const galleryToolbar = document.getElementById('galleryToolbar');
const gallerySummaryText = document.getElementById('gallerySummaryText');
const galleryClearBtn = document.getElementById('galleryClearBtn');
const galleryGrid = document.getElementById('galleryGrid');
const galleryEmpty = document.getElementById('galleryEmpty');

const lightbox = document.getElementById('lightbox');
const lightboxCloseBtn = document.getElementById('lightboxCloseBtn');
const lightboxDeleteBtn = document.getElementById('lightboxDeleteBtn');
const lightboxTitle = document.getElementById('lightboxTitle');
const lightboxSub = document.getElementById('lightboxSub');
const lightboxImg = document.getElementById('lightboxImg');
const lightboxPrevBtn = document.getElementById('lightboxPrevBtn');
const lightboxNextBtn = document.getElementById('lightboxNextBtn');
const lightboxShareBtn = document.getElementById('lightboxShareBtn');
const lightboxDownloadBtn = document.getElementById('lightboxDownloadBtn');

const flashOverlay = document.getElementById('flashOverlay');
const toastEl = document.getElementById('toast');

// --- State ---
const settings = loadSettings();
const detector = new PalmDetector();
const captureCanvas = document.createElement('canvas');
const lumaCanvas = document.createElement('canvas');
lumaCanvas.width = 48;
lumaCanvas.height = 48;

let stream = null;
let currentFacingMode = settings.startWithFront ? 'user' : settings.lastFacingMode;
let detectorReady = false;
let detectorFailed = false;
let isRunning = false;
let rafId = null;
let lastVideoTime = -1;

// Hold / Countdown / Cooldown state
let holdStartMs = null;
let lastPalmSeenMs = 0;
let cooldownUntilMs = 0;
let palmLockedPlayed = false;
let countdownTimerId = null;
let countdownEndMs = 0;
let countdownTotalMs = 0;
let lastWholeSecond = null;
let isCapturing = false;

// UI overlays & Gallery state
let activeModal = null; // null | 'settings' | 'gallery' | 'lightbox'
let photos = []; // Array<{ id, blob, url, createdAt, facingMode, width, height, flashUsed }>
let lightboxIndex = 0;
let toastTimerId = null;
let touchStartX = null;

// Init ring stroke
countdownRingProgress.style.strokeDasharray = `${RING_CIRCUMFERENCE}`;
countdownRingProgress.style.strokeDashoffset = '0';

// --- Settings Persistence ---
function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

function syncSettingsUI() {
  // Top bar
  flashLabel.textContent = FLASH_LABELS[settings.flashMode] || 'อัตโนมัติ';
  flashToggleBtn.classList.toggle('is-amber', settings.flashMode === 'on');
  flashToggleBtn.classList.toggle('is-muted', settings.flashMode === 'off');

  const anySound = settings.shutterSound || settings.countdownSound;
  soundIconOn.classList.toggle('is-hidden', !anySound);
  soundIconOff.classList.toggle('is-hidden', anySound);
  soundToggleBtn.classList.toggle('is-muted', !anySound);

  palmToggleBtn.classList.toggle('is-active', settings.palmEnabled);
  palmLabel.textContent = settings.palmEnabled ? 'แบมือ' : 'ปิดมือ';

  // Quick ratio & timer chips
  for (const chip of ratioChips) {
    chip.classList.toggle('is-selected', chip.dataset.ratio === settings.aspectRatio);
  }
  for (const chip of timerChips) {
    const val = Number(chip.dataset.countdown);
    chip.classList.toggle('is-selected', val === settings.countdownSec);
  }

  // Settings sheet
  settingCountdown.value = String(settings.countdownSec);
  settingCountdownVal.textContent = settings.countdownSec === 0 ? 'ถ่ายทันที' : `${settings.countdownSec} วินาที`;

  settingHold.value = String(settings.holdDurationSec);
  settingHoldVal.textContent = `${settings.holdDurationSec.toFixed(1)} วินาที`;

  settingCooldown.value = String(settings.cooldownSec);
  settingCooldownVal.textContent = `${settings.cooldownSec.toFixed(1)} วินาที`;

  for (const btn of sensitivityBtns) {
    btn.classList.toggle('is-selected', btn.dataset.sensitivity === settings.sensitivity);
  }
  for (const btn of flashSegmentBtns) {
    btn.classList.toggle('is-selected', btn.dataset.flash === settings.flashMode);
  }
  for (const btn of ratioSegmentBtns) {
    btn.classList.toggle('is-selected', btn.dataset.ratio === settings.aspectRatio);
  }
  for (const btn of orientationSegmentBtns) {
    btn.classList.toggle('is-selected', btn.dataset.orientation === settings.frameOrientation);
  }

  settingShowGrid.checked = settings.showGrid;
  settingShutterSound.checked = settings.shutterSound;
  settingCountdownSound.checked = settings.countdownSound;
  settingShowOverlay.checked = settings.showOverlay;
  settingMirrorFront.checked = settings.mirrorFront;
  settingStartFront.checked = settings.startWithFront;

  // Video preview mirror
  const isFront = currentFacingMode === 'user';
  videoEl.classList.toggle('is-mirrored', isFront);

  updateFrameOverlay();
}

function getActiveFrameBox() {
  const rect = cameraStage.getBoundingClientRect();
  const stageW = rect.width || window.innerWidth;
  const stageH = rect.height || window.innerHeight;
  const isPortrait = stageH >= stageW;
  const insets = isPortrait
    ? { top: 72, right: 12, bottom: 212, left: 12 }
    : { top: 68, right: 20, bottom: 184, left: 20 };

  return {
    stageW,
    stageH,
    frameBox: computeFrameBox(stageW, stageH, settings.aspectRatio, settings.frameOrientation, insets)
  };
}

function updateFrameOverlay() {
  const { frameBox } = getActiveFrameBox();
  if (frameBox.isFull) {
    frameBoxEl.classList.remove('is-cropped');
    frameBoxEl.style.left = '0px';
    frameBoxEl.style.top = '0px';
    frameBoxEl.style.width = '100%';
    frameBoxEl.style.height = '100%';
  } else {
    frameBoxEl.classList.add('is-cropped');
    frameBoxEl.style.left = `${frameBox.x}px`;
    frameBoxEl.style.top = `${frameBox.y}px`;
    frameBoxEl.style.width = `${frameBox.width}px`;
    frameBoxEl.style.height = `${frameBox.height}px`;
  }
  frameGridEl.classList.toggle('is-visible', settings.showGrid);
}

// --- Toast & Status Helpers ---
function showToast(message, durationMs = 2100) {
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  clearTimeout(toastTimerId);
  toastTimerId = setTimeout(() => {
    toastEl.classList.remove('is-visible');
  }, durationMs);
}

function setStatus(mode, text) {
  if (!text) {
    statusBanner.classList.add('is-hidden');
    return;
  }
  statusBanner.classList.remove('is-hidden', 'is-detecting', 'is-error');
  statusDot.classList.remove('is-ready', 'is-loading', 'is-active');

  if (mode === 'loading') {
    statusDot.classList.add('is-loading');
  } else if (mode === 'ready') {
    statusDot.classList.add('is-ready');
  } else if (mode === 'detecting') {
    statusBanner.classList.add('is-detecting');
    statusDot.classList.add('is-active');
  } else if (mode === 'error') {
    statusBanner.classList.add('is-error');
  }
  statusText.textContent = text;
}

function updateHoldIndicator(progress) {
  if (progress <= 0 || !settings.palmEnabled || countdownTimerId || isCapturing) {
    holdIndicator.classList.remove('is-visible');
    holdFill.style.width = '0%';
    return;
  }
  const pct = Math.min(100, Math.round(progress * 100));
  holdIndicator.classList.add('is-visible');
  holdFill.style.width = `${pct}%`;
  holdLabel.textContent = `แบมือค้างไว้ ${pct}%`;
}

function clearOverlay() {
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
}

function resizeOverlayCanvas() {
  const rect = overlayCanvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(rect.width * dpr));
  const h = Math.max(1, Math.round(rect.height * dpr));
  if (overlayCanvas.width !== w || overlayCanvas.height !== h) {
    overlayCanvas.width = w;
    overlayCanvas.height = h;
  }
  return dpr;
}

// --- Camera Lifecycle ---
function stopCurrentStream() {
  if (stream) {
    for (const track of stream.getTracks()) {
      track.stop();
    }
    stream = null;
  }
  videoEl.srcObject = null;
}

function formatCameraError(err) {
  const isSecure = window.isSecureContext;
  if (!isSecure) {
    return 'iPhone และเบราว์เซอร์ต้องเปิดเว็บผ่าน HTTPS (หรือ localhost) จึงจะใช้งานกล้องได้ครับ';
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return 'เบราว์เซอร์นี้ไม่รองรับการเข้าถึงกล้อง กรุณาลองเปิดผ่าน Safari หรือ Chrome รุ่นล่าสุด';
  }
  if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
    return 'ไม่ได้รับอนุญาตให้ใช้กล้อง กรุณากดอนุญาตสิทธิ์กล้องในการตั้งค่า Safari แล้วลองใหม่อีกครั้ง';
  }
  if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
    return 'ไม่พบกล้องบนอุปกรณ์นี้';
  }
  if (err?.name === 'NotReadableError' || err?.name === 'TrackStartError') {
    return 'กล้องกำลังถูกใช้งานโดยแอปอื่นอยู่ กรุณาปิดแอปนั้นแล้วลองใหม่';
  }
  return `เปิดกล้องไม่สำเร็จ: ${err?.message || 'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ'}`;
}

async function startCamera(facingMode = 'user') {
  stopCurrentStream();

  const constraints = {
    audio: false,
    video: {
      facingMode: { ideal: facingMode },
      width: { ideal: 1920 },
      height: { ideal: 1080 }
    }
  };

  let mediaStream;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    // Fallback to looser constraints if ideal resolution or facingMode fails on desktop
    if (err?.name === 'OverconstrainedError' || err?.name === 'ConstraintNotSatisfiedError') {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
    } else {
      throw err;
    }
  }

  stream = mediaStream;
  const videoTrack = mediaStream.getVideoTracks()[0];
  const actualFacing = videoTrack?.getSettings?.().facingMode;
  currentFacingMode = actualFacing === 'environment' ? 'environment' : actualFacing === 'user' ? 'user' : facingMode;
  settings.lastFacingMode = currentFacingMode;
  saveSettings();

  videoEl.srcObject = mediaStream;
  videoEl.classList.toggle('is-mirrored', currentFacingMode === 'user');
  await videoEl.play();

  // Wait until video dimensions are ready
  if (videoEl.readyState < 2) {
    await new Promise((resolve) => {
      videoEl.addEventListener('loadedmetadata', resolve, { once: true });
      setTimeout(resolve, 1200);
    });
  }

  resetHoldState();
  syncSettingsUI();
}

async function flipCamera() {
  if (!isRunning || isCapturing) return;
  cancelCountdown(true);
  soundEngine.unlock();

  const nextFacing = currentFacingMode === 'user' ? 'environment' : 'user';
  flipCameraBtn.classList.add('is-spinning');
  setTimeout(() => flipCameraBtn.classList.remove('is-spinning'), 380);

  try {
    await startCamera(nextFacing);
    showToast(nextFacing === 'user' ? 'สลับเป็นกล้องหน้า' : 'สลับเป็นกล้องหลัง', 1400);
  } catch (err) {
    showToast('ไม่สามารถสลับกล้องได้บนอุปกรณ์นี้', 2200);
    try {
      await startCamera(currentFacingMode);
    } catch {
      setStatus('error', formatCameraError(err));
    }
  }
}

async function initPalmDetector() {
  if (detectorReady) return;
  setStatus('loading', 'กำลังโหลดตัวตรวจจับฝ่ามือ...');
  try {
    await detector.load();
    detectorReady = true;
    detectorFailed = false;
    updateIdleStatus();
  } catch {
    detectorFailed = true;
    setStatus('error', 'โหลด AI ตรวจจับมือไม่สำเร็จ (ยังกดถ่ายเองได้)');
  }
}

function updateIdleStatus() {
  if (!isRunning) return;
  if (detectorFailed) {
    setStatus('error', 'โหลด AI ตรวจจับมือไม่สำเร็จ (ยังกดถ่ายเองได้)');
    return;
  }
  if (!settings.palmEnabled) {
    setStatus('', 'ปิดตรวจจับแบมือ — กดปุ่มชัตเตอร์ได้');
    return;
  }
  if (!detectorReady) {
    setStatus('loading', 'กำลังโหลดตัวตรวจจับฝ่ามือ...');
    return;
  }
  const now = performance.now();
  if (now < cooldownUntilMs) {
    const remain = ((cooldownUntilMs - now) / 1000).toFixed(1);
    setStatus('ready', `พักกล้องอีก ${remain} วิ`);
    return;
  }
  setStatus('ready', 'แบมือค้างไว้เพื่อถ่ายรูป');
}

// --- Brightness Sampling & Flash ---
function sampleAverageLuminance() {
  if (videoEl.readyState < 2) return 200;
  const ctx = lumaCanvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(videoEl, 0, 0, lumaCanvas.width, lumaCanvas.height);
  const data = ctx.getImageData(0, 0, lumaCanvas.width, lumaCanvas.height).data;
  let sum = 0;
  const pixelCount = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }
  return sum / pixelCount;
}

function shouldUseFlash() {
  if (settings.flashMode === 'on') return true;
  if (settings.flashMode === 'off') return false;
  return sampleAverageLuminance() < AUTO_FLASH_LUMA_THRESHOLD;
}

async function setRearTorch(enabled) {
  if (!stream || currentFacingMode !== 'environment') return false;
  const track = stream.getVideoTracks()[0];
  if (!track || typeof track.getCapabilities !== 'function') return false;
  const caps = track.getCapabilities();
  if (!caps || !caps.torch) return false;
  try {
    await track.applyConstraints({ advanced: [{ torch: enabled }] });
    return true;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Capture & Countdown ---
function resetHoldState() {
  holdStartMs = null;
  lastPalmSeenMs = 0;
  palmLockedPlayed = false;
  updateHoldIndicator(0);
}

function startCountdown(totalSec, triggeredByPalm = false) {
  if (countdownTimerId || isCapturing) return;
  resetHoldState();
  clearOverlay();

  if (triggeredByPalm && settings.countdownSound) {
    soundEngine.playPalmLocked();
  }

  if (totalSec <= 0) {
    capturePhoto();
    return;
  }

  countdownTotalMs = totalSec * 1000;
  countdownEndMs = performance.now() + countdownTotalMs;
  lastWholeSecond = null;

  countdownOverlay.classList.add('is-visible');
  shutterBtn.classList.add('is-counting');
  setStatus('detecting', 'เตรียมพร้อม...');

  const tick = () => {
    const remainingMs = Math.max(0, countdownEndMs - performance.now());
    const wholeSec = Math.ceil(remainingMs / 1000);
    const progress = 1 - remainingMs / countdownTotalMs;
    countdownRingProgress.style.strokeDashoffset = `${RING_CIRCUMFERENCE * progress}`;

    if (wholeSec > 0 && wholeSec !== lastWholeSecond) {
      lastWholeSecond = wholeSec;
      countdownNumber.textContent = String(wholeSec);
      countdownNumber.classList.remove('is-tick');
      // Force reflow so pop animation replays cleanly on every tick
      void countdownNumber.offsetWidth;
      countdownNumber.classList.add('is-tick');

      if (settings.countdownSound) {
        soundEngine.playCountdownBeep(wholeSec === 1);
      }
      navigator.vibrate?.(wholeSec === 1 ? 35 : 18);
    }

    if (remainingMs <= 0) {
      clearCountdownUI();
      capturePhoto();
      return;
    }

    countdownTimerId = requestAnimationFrame(tick);
  };

  countdownTimerId = requestAnimationFrame(tick);
}

function clearCountdownUI() {
  if (countdownTimerId) {
    cancelAnimationFrame(countdownTimerId);
    countdownTimerId = null;
  }
  countdownOverlay.classList.remove('is-visible');
  shutterBtn.classList.remove('is-counting');
  countdownRingProgress.style.strokeDashoffset = '0';
}

function cancelCountdown(silent = false) {
  if (!countdownTimerId) return;
  clearCountdownUI();
  cooldownUntilMs = performance.now() + 900;
  if (!silent) {
    showToast('ยกเลิกการถ่ายแล้ว', 1400);
  }
  updateIdleStatus();
}

async function capturePhoto() {
  if (isCapturing || !stream || videoEl.readyState < 2) return;
  isCapturing = true;
  clearOverlay();
  updateHoldIndicator(0);

  const useFlash = shouldUseFlash();
  let usedTorch = false;
  let usedScreenFlash = false;

  try {
    if (useFlash) {
      if (currentFacingMode === 'environment') {
        usedTorch = await setRearTorch(true);
        if (usedTorch) {
          await sleep(220);
        }
      }
      // Front camera (or rear camera without browser torch support) uses Retina/screen flash
      if (!usedTorch) {
        usedScreenFlash = true;
        flashOverlay.classList.add('is-screen-flash');
        await sleep(260);
      }
    } else {
      flashOverlay.classList.add('is-shutter');
    }

    if (settings.shutterSound) {
      soundEngine.playShutter();
    }
    navigator.vibrate?.(28);

    const vw = videoEl.videoWidth || 1280;
    const vh = videoEl.videoHeight || 720;
    const isPreviewMirrored = currentFacingMode === 'user';
    const shouldMirrorOutput = isPreviewMirrored && settings.mirrorFront;
    const { stageW, stageH, frameBox } = getActiveFrameBox();

    let outW = vw;
    let outH = vh;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;

    if (!frameBox.isFull) {
      const crop = computeVideoCropForFrame(vw, vh, stageW, stageH, frameBox, isPreviewMirrored);
      sx = crop.sx;
      sy = crop.sy;
      sw = crop.sw;
      sh = crop.sh;
      outW = sw;
      outH = sh;
    }

    captureCanvas.width = outW;
    captureCanvas.height = outH;
    const ctx = captureCanvas.getContext('2d');

    ctx.save();
    if (shouldMirrorOutput) {
      ctx.translate(outW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
    ctx.restore();

    const blob = await new Promise((resolve) =>
      captureCanvas.toBlob(resolve, 'image/jpeg', 0.92)
    );

    if (usedTorch) {
      await setRearTorch(false);
    }

    setTimeout(() => {
      flashOverlay.classList.remove('is-shutter', 'is-screen-flash');
    }, usedScreenFlash ? 110 : 90);

    if (!blob) {
      throw new Error('ไม่สามารถสร้างไฟล์รูปภาพได้');
    }

    const record = {
      id: `ps_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      blob,
      createdAt: Date.now(),
      facingMode: currentFacingMode,
      width: outW,
      height: outH,
      aspectRatio: settings.aspectRatio,
      flashUsed: useFlash
    };

    try {
      await savePhotoRecord(record);
    } catch {
      // Keep photo in memory even if IndexedDB is blocked in Private mode
    }

    const url = URL.createObjectURL(blob);
    photos.unshift({ ...record, url });
    renderGalleryState(true);
    showToast('บันทึกรูปในแอปแล้ว — แตะรูปมุมซ้ายเพื่อแชร์ลง Photos', 2400);
  } catch (err) {
    flashOverlay.classList.remove('is-shutter', 'is-screen-flash');
    if (usedTorch) await setRearTorch(false);
    showToast(`ถ่ายรูปไม่สำเร็จ: ${err?.message || 'ลองใหม่อีกครั้ง'}`, 2600);
  } finally {
    isCapturing = false;
    cooldownUntilMs = performance.now() + settings.cooldownSec * 1000;
    resetHoldState();
    updateIdleStatus();
  }
}

// --- Detection Loop ---
function loop(nowMs) {
  if (!isRunning) return;

  const canDetect =
    settings.palmEnabled &&
    detectorReady &&
    !activeModal &&
    !countdownTimerId &&
    !isCapturing &&
    videoEl.readyState >= 2;

  if (canDetect) {
    if (nowMs < cooldownUntilMs) {
      clearOverlay();
      updateHoldIndicator(0);
      const remain = ((cooldownUntilMs - nowMs) / 1000).toFixed(1);
      setStatus('ready', `พักกล้องอีก ${remain} วิ`);
    } else if (videoEl.currentTime !== lastVideoTime) {
      lastVideoTime = videoEl.currentTime;
      const result = detector.detect(videoEl, nowMs, settings.sensitivity);
      const dpr = resizeOverlayCanvas();
      let holdProgress = 0;

      if (result.openPalm) {
        lastPalmSeenMs = nowMs;
        if (holdStartMs === null) {
          holdStartMs = nowMs;
        }
        const elapsed = nowMs - holdStartMs;
        const targetMs = settings.holdDurationSec * 1000;
        holdProgress = Math.min(1, elapsed / targetMs);

        setStatus('detecting', `ตรวจพบฝ่ามือ (${Math.round(holdProgress * 100)}%)`);
        updateHoldIndicator(holdProgress);

        if (elapsed >= targetMs && !palmLockedPlayed) {
          palmLockedPlayed = true;
          updateHoldIndicator(0);
          clearOverlay();
          startCountdown(settings.countdownSec, true);
        }
      } else if (holdStartMs !== null && nowMs - lastPalmSeenMs <= RELEASE_GRACE_MS) {
        // Keep hold progress briefly during momentary single-frame detection drops
        const elapsed = nowMs - holdStartMs;
        holdProgress = Math.min(1, elapsed / (settings.holdDurationSec * 1000));
        updateHoldIndicator(holdProgress);
      } else {
        resetHoldState();
        updateIdleStatus();
      }

      if (!countdownTimerId && !isCapturing) {
        drawHandOverlay(overlayCtx, overlayCanvas, videoEl, {
          hands: result.hands,
          bestHand: result.bestHand,
          holdProgress,
          mirrored: currentFacingMode === 'user',
          showSkeleton: settings.showOverlay,
          dpr
        });
      }
    }
  } else if (!countdownTimerId) {
    clearOverlay();
    updateHoldIndicator(0);
  }

  rafId = requestAnimationFrame(loop);
}

// --- Gallery & Lightbox ---
function formatTimestamp(ms) {
  return new Intl.DateTimeFormat('th-TH', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  }).format(new Date(ms));
}

function makeFilename(photo) {
  const d = new Date(photo.createdAt);
  const pad = (n) => String(n).padStart(2, '0');
  return `Punpun_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.jpg`;
}

function renderGalleryState(animateThumb = false) {
  const count = photos.length;
  if (count > 0) {
    galleryThumbImg.src = photos[0].url;
    galleryThumbImg.classList.remove('is-hidden');
    galleryThumbPlaceholder.classList.add('is-hidden');
    galleryCountBadge.textContent = count > 99 ? '99+' : String(count);
    galleryCountBadge.classList.remove('is-hidden');
    if (animateThumb) {
      galleryOpenBtn.classList.remove('is-pop');
      void galleryOpenBtn.offsetWidth;
      galleryOpenBtn.classList.add('is-pop');
    }
  } else {
    galleryThumbImg.removeAttribute('src');
    galleryThumbImg.classList.add('is-hidden');
    galleryThumbPlaceholder.classList.remove('is-hidden');
    galleryCountBadge.classList.add('is-hidden');
  }

  galleryToolbar.classList.toggle('is-hidden', count === 0);
  galleryEmpty.classList.toggle('is-hidden', count > 0);
  gallerySummaryText.textContent = `${count} รูป (เก็บไว้ในเบราว์เซอร์เครื่องนี้)`;

  galleryGrid.innerHTML = '';
  const frag = document.createDocumentFragment();
  photos.forEach((photo, index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'gallery-item';
    item.setAttribute('aria-label', `เปิดรูปที่ ${index + 1}`);

    const img = document.createElement('img');
    img.src = photo.url;
    img.alt = `รูปถ่าย ${formatTimestamp(photo.createdAt)}`;
    img.loading = 'lazy';

    const meta = document.createElement('div');
    meta.className = 'gallery-item__meta';
    const tag = document.createElement('span');
    tag.className = 'gallery-item__tag';
    tag.textContent = photo.facingMode === 'user' ? 'หน้า' : 'หลัง';
    meta.appendChild(tag);

    if (photo.aspectRatio && photo.aspectRatio !== 'full') {
      const ratioTag = document.createElement('span');
      ratioTag.className = 'gallery-item__tag';
      ratioTag.textContent = formatRatioLabel(photo.aspectRatio);
      meta.appendChild(ratioTag);
    }

    item.appendChild(img);
    item.appendChild(meta);
    item.addEventListener('click', () => openLightbox(index));
    frag.appendChild(item);
  });
  galleryGrid.appendChild(frag);
}

async function hydratePhotosFromDB() {
  try {
    const records = await loadAllPhotos();
    photos = records.map((rec) => ({
      ...rec,
      url: URL.createObjectURL(rec.blob)
    }));
    renderGalleryState(false);
  } catch {
    // IndexedDB unavailable; start with empty gallery
  }
}

function openModal(name) {
  activeModal = name;
  resetHoldState();
  clearOverlay();

  settingsBackdrop.classList.toggle('is-open', name === 'settings');
  settingsBackdrop.setAttribute('aria-hidden', String(name !== 'settings'));

  galleryBackdrop.classList.toggle('is-open', name === 'gallery');
  galleryBackdrop.setAttribute('aria-hidden', String(name !== 'gallery'));

  lightbox.classList.toggle('is-open', name === 'lightbox');
}

function closeModals() {
  openModal(null);
  updateIdleStatus();
}

function openLightbox(index) {
  if (photos.length === 0) return;
  lightboxIndex = Math.max(0, Math.min(index, photos.length - 1));
  renderLightbox();
  openModal('lightbox');
}

function renderLightbox() {
  const photo = photos[lightboxIndex];
  if (!photo) {
    openModal('gallery');
    return;
  }
  lightboxImg.src = photo.url;
  lightboxTitle.textContent = `${lightboxIndex + 1} / ${photos.length}`;
  const camLabel = photo.facingMode === 'user' ? 'กล้องหน้า' : 'กล้องหลัง';
  const ratioTag = photo.aspectRatio && photo.aspectRatio !== 'full' ? ` · ${formatRatioLabel(photo.aspectRatio)}` : '';
  const flashTag = photo.flashUsed ? ' · แฟลช' : '';
  lightboxSub.textContent = `${formatTimestamp(photo.createdAt)} · ${camLabel}${ratioTag}${flashTag}`;

  lightboxPrevBtn.disabled = lightboxIndex <= 0;
  lightboxNextBtn.disabled = lightboxIndex >= photos.length - 1;
}

async function shareCurrentPhoto() {
  const photo = photos[lightboxIndex];
  if (!photo) return;
  const filename = makeFilename(photo);
  const file = new File([photo.blob], filename, { type: 'image/jpeg' });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: 'Punpun capture a selfie'
      });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  downloadCurrentPhoto();
}

function downloadCurrentPhoto() {
  const photo = photos[lightboxIndex];
  if (!photo) return;
  const a = document.createElement('a');
  a.href = photo.url;
  a.download = makeFilename(photo);
  document.body.appendChild(a);
  a.click();
  a.remove();
  showToast('กำลังดาวน์โหลดรูปภาพ', 1600);
}

async function deleteCurrentPhoto() {
  const photo = photos[lightboxIndex];
  if (!photo) return;

  URL.revokeObjectURL(photo.url);
  photos.splice(lightboxIndex, 1);
  try {
    await deletePhotoRecord(photo.id);
  } catch {
    // Ignore DB delete error
  }
  renderGalleryState(false);

  if (photos.length === 0) {
    openModal('gallery');
  } else {
    lightboxIndex = Math.min(lightboxIndex, photos.length - 1);
    renderLightbox();
  }
  showToast('ลบรูปแล้ว', 1400);
}

async function handleClearAllPhotos() {
  if (photos.length === 0) return;
  const ok = window.confirm(`ต้องการลบรูปทั้งหมด ${photos.length} รูปออกจากแอปใช่ไหม?`);
  if (!ok) return;
  for (const photo of photos) {
    URL.revokeObjectURL(photo.url);
  }
  photos = [];
  try {
    await clearAllPhotos();
  } catch {
    // Ignore
  }
  renderGalleryState(false);
  showToast('ล้างรูปทั้งหมดแล้ว', 1600);
}

// --- Event Listeners ---
startCameraBtn.addEventListener('click', async () => {
  soundEngine.unlock();
  startCameraBtn.disabled = true;
  startCameraBtn.querySelector('span').textContent = 'กำลังเปิดกล้อง...';
  gateError.classList.add('is-hidden');

  try {
    await startCamera(currentFacingMode);
    gateOverlay.classList.add('is-hidden');
    isRunning = true;
    rafId = requestAnimationFrame(loop);
    initPalmDetector();
  } catch (err) {
    gateError.textContent = formatCameraError(err);
    gateError.classList.remove('is-hidden');
    startCameraBtn.disabled = false;
    startCameraBtn.querySelector('span').textContent = 'ลองเปิดกล้องอีกครั้ง';
  }
});

flashToggleBtn.addEventListener('click', () => {
  soundEngine.unlock();
  const idx = FLASH_ORDER.indexOf(settings.flashMode);
  settings.flashMode = FLASH_ORDER[(idx + 1) % FLASH_ORDER.length];
  saveSettings();
  syncSettingsUI();
  showToast(`แฟลช: ${FLASH_LABELS[settings.flashMode]}`, 1200);
});

soundToggleBtn.addEventListener('click', () => {
  soundEngine.unlock();
  const currentlyOn = settings.shutterSound || settings.countdownSound;
  settings.shutterSound = !currentlyOn;
  settings.countdownSound = !currentlyOn;
  saveSettings();
  syncSettingsUI();
  showToast(currentlyOn ? 'ปิดเสียงแล้ว' : 'เปิดเสียงชัตเตอร์และนับถอยหลัง', 1300);
});

palmToggleBtn.addEventListener('click', () => {
  soundEngine.unlock();
  settings.palmEnabled = !settings.palmEnabled;
  saveSettings();
  syncSettingsUI();
  resetHoldState();
  clearOverlay();
  updateIdleStatus();
  showToast(settings.palmEnabled ? 'เปิดตรวจจับแบมืออัตโนมัติ' : 'ปิดตรวจจับแบมือแล้ว', 1400);
});

shutterBtn.addEventListener('click', () => {
  soundEngine.unlock();
  if (!isRunning) return;
  if (countdownTimerId) {
    cancelCountdown();
    return;
  }
  capturePhoto();
});

countdownCancelBtn.addEventListener('click', () => cancelCountdown());
flipCameraBtn.addEventListener('click', flipCamera);

for (const chip of ratioChips) {
  chip.addEventListener('click', () => {
    soundEngine.unlock();
    settings.aspectRatio = chip.dataset.ratio;
    saveSettings();
    syncSettingsUI();
    const label = formatRatioLabel(settings.aspectRatio);
    showToast(settings.aspectRatio === 'full' ? 'กรอบภาพเต็มจอ' : `กรอบภาพ ${label}`, 1200);
  });
}

for (const chip of timerChips) {
  chip.addEventListener('click', () => {
    soundEngine.unlock();
    settings.countdownSec = Number(chip.dataset.countdown);
    saveSettings();
    syncSettingsUI();
    showToast(
      settings.countdownSec === 0 ? 'ตั้งเป็นถ่ายทันทีเมื่อแบมือ' : `นับถอยหลัง ${settings.countdownSec} วินาที`,
      1200
    );
  });
}

// Settings sheet bindings
settingsOpenBtn.addEventListener('click', () => openModal('settings'));
settingsCloseBtn.addEventListener('click', closeModals);
settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === settingsBackdrop) closeModals();
});

settingCountdown.addEventListener('input', () => {
  settings.countdownSec = Number(settingCountdown.value);
  saveSettings();
  syncSettingsUI();
});

settingHold.addEventListener('input', () => {
  settings.holdDurationSec = Number(settingHold.value);
  saveSettings();
  syncSettingsUI();
});

settingCooldown.addEventListener('input', () => {
  settings.cooldownSec = Number(settingCooldown.value);
  saveSettings();
  syncSettingsUI();
});

for (const btn of sensitivityBtns) {
  btn.addEventListener('click', () => {
    settings.sensitivity = btn.dataset.sensitivity;
    saveSettings();
    syncSettingsUI();
  });
}

for (const btn of flashSegmentBtns) {
  btn.addEventListener('click', () => {
    settings.flashMode = btn.dataset.flash;
    saveSettings();
    syncSettingsUI();
  });
}

for (const btn of ratioSegmentBtns) {
  btn.addEventListener('click', () => {
    settings.aspectRatio = btn.dataset.ratio;
    saveSettings();
    syncSettingsUI();
  });
}

for (const btn of orientationSegmentBtns) {
  btn.addEventListener('click', () => {
    settings.frameOrientation = btn.dataset.orientation;
    saveSettings();
    syncSettingsUI();
  });
}

settingShowGrid.addEventListener('change', () => {
  settings.showGrid = settingShowGrid.checked;
  saveSettings();
  updateFrameOverlay();
});

window.addEventListener('resize', updateFrameOverlay);
window.addEventListener('orientationchange', () => {
  setTimeout(updateFrameOverlay, 120);
});

settingShutterSound.addEventListener('change', () => {
  soundEngine.unlock();
  settings.shutterSound = settingShutterSound.checked;
  saveSettings();
  syncSettingsUI();
});

settingCountdownSound.addEventListener('change', () => {
  soundEngine.unlock();
  settings.countdownSound = settingCountdownSound.checked;
  saveSettings();
  syncSettingsUI();
});

settingShowOverlay.addEventListener('change', () => {
  settings.showOverlay = settingShowOverlay.checked;
  saveSettings();
  if (!settings.showOverlay) clearOverlay();
});

settingMirrorFront.addEventListener('change', () => {
  settings.mirrorFront = settingMirrorFront.checked;
  saveSettings();
});

settingStartFront.addEventListener('change', () => {
  settings.startWithFront = settingStartFront.checked;
  saveSettings();
});

// Gallery & Lightbox bindings
galleryOpenBtn.addEventListener('click', () => openModal('gallery'));
galleryCloseBtn.addEventListener('click', closeModals);
galleryBackdrop.addEventListener('click', (e) => {
  if (e.target === galleryBackdrop) closeModals();
});
galleryClearBtn.addEventListener('click', handleClearAllPhotos);

lightboxCloseBtn.addEventListener('click', () => openModal('gallery'));
lightboxDeleteBtn.addEventListener('click', deleteCurrentPhoto);
lightboxPrevBtn.addEventListener('click', () => {
  if (lightboxIndex > 0) {
    lightboxIndex -= 1;
    renderLightbox();
  }
});
lightboxNextBtn.addEventListener('click', () => {
  if (lightboxIndex < photos.length - 1) {
    lightboxIndex += 1;
    renderLightbox();
  }
});
lightboxShareBtn.addEventListener('click', shareCurrentPhoto);
lightboxDownloadBtn.addEventListener('click', downloadCurrentPhoto);

// Swipe navigation in Lightbox
lightboxImg.addEventListener('touchstart', (e) => {
  touchStartX = e.changedTouches[0].screenX;
}, { passive: true });
lightboxImg.addEventListener('touchend', (e) => {
  if (touchStartX === null) return;
  const dx = e.changedTouches[0].screenX - touchStartX;
  touchStartX = null;
  if (Math.abs(dx) < 42) return;
  if (dx < 0 && lightboxIndex < photos.length - 1) {
    lightboxIndex += 1;
    renderLightbox();
  } else if (dx > 0 && lightboxIndex > 0) {
    lightboxIndex -= 1;
    renderLightbox();
  }
}, { passive: true });

// Keyboard support
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (activeModal === 'lightbox') {
      openModal('gallery');
    } else if (activeModal) {
      closeModals();
    } else if (countdownTimerId) {
      cancelCountdown();
    }
  } else if (activeModal === 'lightbox') {
    if (e.key === 'ArrowLeft' && lightboxIndex > 0) {
      lightboxIndex -= 1;
      renderLightbox();
    } else if (e.key === 'ArrowRight' && lightboxIndex < photos.length - 1) {
      lightboxIndex += 1;
      renderLightbox();
    }
  } else if (!activeModal && isRunning && (e.code === 'Space' || e.key === 'Enter')) {
    if (document.activeElement?.tagName === 'BUTTON') return;
    e.preventDefault();
    soundEngine.unlock();
    capturePhoto();
  }
});

// Handle tab visibility changes cleanly
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    cancelCountdown(true);
    resetHoldState();
  } else if (isRunning) {
    updateIdleStatus();
  }
});

window.addEventListener('beforeunload', () => {
  if (rafId) cancelAnimationFrame(rafId);
  stopCurrentStream();
  detector.close();
});

// --- Boot ---
syncSettingsUI();
hydratePhotosFromDB();

if ('serviceWorker' in navigator && window.isSecureContext) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}
