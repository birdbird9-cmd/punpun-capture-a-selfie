/**
 * Open-palm detection using MediaPipe Hand Landmarker + rotation-invariant geometry.
 * Pure `evaluateOpenPalm` is exported separately so it can be unit-tested in Node.
 */

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],       // Thumb
  [0, 5], [5, 6], [6, 7], [7, 8],       // Index
  [5, 9], [9, 10], [10, 11], [11, 12],  // Middle
  [9, 13], [13, 14], [14, 15], [15, 16],// Ring
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20] // Pinky
];

const SENSITIVITY_PRESETS = {
  relaxed: {
    minPalmSize: 0.065,
    fingerTipRatio: 1.07,
    fingerExtendRatio: 1.32,
    thumbRatio: 0.92,
    minSpreadRatio: 0.2,
    minExtendedFingers: 4,
    requireThumb: false,
    minScore: 0.72
  },
  normal: {
    minPalmSize: 0.08,
    fingerTipRatio: 1.12,
    fingerExtendRatio: 1.45,
    thumbRatio: 1.05,
    minSpreadRatio: 0.24,
    minExtendedFingers: 4,
    requireThumb: true,
    minScore: 0.8
  },
  strict: {
    minPalmSize: 0.1,
    fingerTipRatio: 1.18,
    fingerExtendRatio: 1.58,
    thumbRatio: 1.16,
    minSpreadRatio: 0.3,
    minExtendedFingers: 4,
    requireThumb: true,
    minScore: 0.9
  }
};

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz * 0.25);
}

function dist2D(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function averagePoint(points) {
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const n = points.length || 1;
  return { x: sx / n, y: sy / n };
}

/**
 * Evaluates whether 21 MediaPipe hand landmarks represent an open palm.
 * Works regardless of hand rotation (upright, tilted, sideways, or flipped).
 *
 * @param {Array<{x:number,y:number,z?:number}>} landmarks
 * @param {'relaxed'|'normal'|'strict'} sensitivity
 * @returns {{isOpenPalm: boolean, confidence: number, palmSize: number, extendedCount: number, thumbExtended: boolean, center: {x:number,y:number}}}
 */
export function evaluateOpenPalm(landmarks, sensitivity = 'normal') {
  if (!Array.isArray(landmarks) || landmarks.length < 21) {
    return {
      isOpenPalm: false,
      confidence: 0,
      palmSize: 0,
      extendedCount: 0,
      thumbExtended: false,
      center: { x: 0.5, y: 0.5 }
    };
  }

  const preset = SENSITIVITY_PRESETS[sensitivity] ?? SENSITIVITY_PRESETS.normal;
  const wrist = landmarks[0];
  const indexMcp = landmarks[5];
  const middleMcp = landmarks[9];
  const ringMcp = landmarks[13];
  const pinkyMcp = landmarks[17];

  const palmSize = dist2D(wrist, middleMcp);
  const center = averagePoint([wrist, indexMcp, middleMcp, ringMcp, pinkyMcp]);

  if (palmSize < preset.minPalmSize) {
    return {
      isOpenPalm: false,
      confidence: 0,
      palmSize,
      extendedCount: 0,
      thumbExtended: false,
      center
    };
  }

  // Four main fingers: [mcp, pip, dip, tip]
  const fingerDefs = [
    [5, 6, 7, 8],     // Index
    [9, 10, 11, 12],  // Middle
    [13, 14, 15, 16], // Ring
    [17, 18, 19, 20]  // Pinky
  ];

  let extendedCount = 0;
  for (const [, pipIdx, dipIdx, tipIdx] of fingerDefs) {
    const tipDist = dist(wrist, landmarks[tipIdx]);
    const dipDist = dist(wrist, landmarks[dipIdx]);
    const pipDist = dist(wrist, landmarks[pipIdx]);

    const strictlyOutward = tipDist > pipDist * preset.fingerTipRatio && tipDist > dipDist * 0.99;
    const farEnough = tipDist / palmSize >= preset.fingerExtendRatio;

    if (strictlyOutward && farEnough) {
      extendedCount += 1;
    }
  }

  // Thumb check: compare distance from thumb tip (4) to pinky MCP (17) vs thumb IP (3) to pinky MCP
  // Also ensure thumb tip is meaningfully separated from index MCP (5)
  const thumbTip = landmarks[4];
  const thumbIp = landmarks[3];
  const thumbTipToPinky = dist2D(thumbTip, pinkyMcp);
  const thumbIpToPinky = dist2D(thumbIp, pinkyMcp);
  const thumbTipToIndex = dist2D(thumbTip, indexMcp);
  const thumbExtended =
    thumbTipToPinky > thumbIpToPinky * 1.08 &&
    thumbTipToPinky / palmSize >= preset.thumbRatio &&
    thumbTipToIndex / palmSize >= 0.48;

  // Finger spread check (index tip to pinky tip) prevents closed-hand false positives
  const tipSpan = dist2D(landmarks[8], landmarks[20]) / palmSize;
  const spreadEnough = tipSpan >= preset.minSpreadRatio * 2.2;

  const fingerScore = extendedCount / 4;
  const thumbScore = thumbExtended ? 1 : 0;
  const spreadScore = spreadEnough ? 1 : 0.45;
  const confidence = Math.min(1, fingerScore * 0.65 + thumbScore * 0.25 + spreadScore * 0.1);

  const isOpenPalm =
    extendedCount >= preset.minExtendedFingers &&
    (!preset.requireThumb || thumbExtended) &&
    spreadEnough &&
    confidence >= preset.minScore;

  return {
    isOpenPalm,
    confidence,
    palmSize,
    extendedCount,
    thumbExtended,
    center
  };
}

/**
 * Loads MediaPipe Tasks Vision HandLandmarker dynamically from CDN.
 * Attempts GPU delegate first and gracefully falls back to CPU.
 */
export class PalmDetector {
  constructor() {
    this.landmarker = null;
    this.delegate = null;
    this.loading = false;
  }

  async load() {
    if (this.landmarker) return this.landmarker;
    if (this.loading) return null;
    this.loading = true;

    try {
      const vision = await import(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs'
      );
      const { FilesetResolver, HandLandmarker } = vision;
      const filesetResolver = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm'
      );

      const modelAssetPath =
        'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

      try {
        this.landmarker = await HandLandmarker.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.5
        });
        this.delegate = 'GPU';
      } catch {
        this.landmarker = await HandLandmarker.createFromOptions(filesetResolver, {
          baseOptions: { modelAssetPath, delegate: 'CPU' },
          runningMode: 'VIDEO',
          numHands: 2,
          minHandDetectionConfidence: 0.55,
          minHandPresenceConfidence: 0.55,
          minTrackingConfidence: 0.5
        });
        this.delegate = 'CPU';
      }

      return this.landmarker;
    } finally {
      this.loading = false;
    }
  }

  detect(videoEl, timestampMs, sensitivity = 'normal') {
    if (!this.landmarker || !videoEl || videoEl.readyState < 2) {
      return { openPalm: false, bestHand: null, hands: [] };
    }

    const result = this.landmarker.detectForVideo(videoEl, timestampMs);
    const allHands = result?.landmarks || [];
    let bestHand = null;
    let bestEval = null;

    for (const landmarks of allHands) {
      const evaluation = evaluateOpenPalm(landmarks, sensitivity);
      if (
        !bestEval ||
        (evaluation.isOpenPalm && !bestEval.isOpenPalm) ||
        (evaluation.isOpenPalm === bestEval.isOpenPalm && evaluation.confidence > bestEval.confidence)
      ) {
        bestEval = evaluation;
        bestHand = { landmarks, evaluation };
      }
    }

    return {
      openPalm: Boolean(bestEval?.isOpenPalm),
      bestHand,
      hands: allHands
    };
  }

  close() {
    if (this.landmarker) {
      this.landmarker.close();
      this.landmarker = null;
    }
  }
}

/**
 * Projects normalized video coordinates (0..1) into canvas pixels
 * accounting for `object-fit: cover` and optional horizontal mirroring.
 */
export function mapLandmarkToCanvas(point, videoEl, canvasWidth, canvasHeight, mirrored) {
  const vw = videoEl.videoWidth || canvasWidth;
  const vh = videoEl.videoHeight || canvasHeight;
  const scale = Math.max(canvasWidth / vw, canvasHeight / vh);
  const displayW = vw * scale;
  const displayH = vh * scale;
  const offsetX = (canvasWidth - displayW) / 2;
  const offsetY = (canvasHeight - displayH) / 2;

  const nx = mirrored ? 1 - point.x : point.x;
  return {
    x: offsetX + nx * displayW,
    y: offsetY + point.y * displayH
  };
}

/**
 * Draws a subtle, modern hand skeleton and hold progress ring around the palm center.
 */
export function drawHandOverlay(ctx, canvas, videoEl, payload) {
  const { hands, bestHand, holdProgress, mirrored, showSkeleton, dpr } = payload;
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  if (!hands || hands.length === 0) return;

  const width = canvas.width / dpr;
  const height = canvas.height / dpr;
  ctx.save();
  ctx.scale(dpr, dpr);

  if (showSkeleton) {
    for (const landmarks of hands) {
      const isBestOpen = bestHand && bestHand.landmarks === landmarks && bestHand.evaluation.isOpenPalm;
      const strokeColor = isBestOpen ? 'rgba(52, 211, 153, 0.85)' : 'rgba(255, 255, 255, 0.45)';
      const nodeColor = isBestOpen ? '#34d399' : 'rgba(255, 255, 255, 0.72)';

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = isBestOpen ? 2.2 : 1.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (const [startIdx, endIdx] of HAND_CONNECTIONS) {
        const a = mapLandmarkToCanvas(landmarks[startIdx], videoEl, width, height, mirrored);
        const b = mapLandmarkToCanvas(landmarks[endIdx], videoEl, width, height, mirrored);
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
      ctx.stroke();

      ctx.fillStyle = nodeColor;
      for (let i = 0; i < landmarks.length; i += 1) {
        const pt = mapLandmarkToCanvas(landmarks[i], videoEl, width, height, mirrored);
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, isTip ? (isBestOpen ? 4.2 : 3.1) : 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Draw crisp circular hold-progress ring right over the detected open palm
  if (bestHand && bestHand.evaluation.isOpenPalm && holdProgress > 0) {
    const center = mapLandmarkToCanvas(bestHand.evaluation.center, videoEl, width, height, mirrored);
    const radius = Math.max(30, Math.min(62, bestHand.evaluation.palmSize * Math.min(width, height) * 0.44));

    ctx.beginPath();
    ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.beginPath();
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + Math.PI * 2 * Math.min(1, holdProgress);
    ctx.arc(center.x, center.y, radius, startAngle, endAngle);
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 4.5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.restore();
}
