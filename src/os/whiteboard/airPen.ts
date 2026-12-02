// Air pen: write on the Whiteboard with a bare hand in front of the camera. MediaPipe's hand
// tracker finds the hand in each video frame; the point between the thumb and index fingertips
// is the pen, and touching them together (a pinch) puts it down on the board.
//
// The tracker's code (WebAssembly) and model live in public/mediapipe, so it works offline and
// nothing from the camera leaves the computer.

import type { HandLandmarker } from "@mediapipe/tasks-vision";
import { useEffect, useRef, useState, type RefObject } from "react";

const ASSETS = "/mediapipe";

/** Where the hand is: 0–1 across and down the board (mirrored, like a mirror), and whether it's pinching. */
export interface AirHand {
  x: number;
  y: number;
  pinched: boolean;
}

export type AirStatus = "starting" | "ready" | "no-hand" | { error: string };

// Landmarks (MediaPipe's numbering).
const WRIST = 0, THUMB_TIP = 4, INDEX_TIP = 8, MIDDLE_BASE = 9;

/** Pinch distance (thumb tip to index tip) as a share of the hand's size: closer than DOWN puts the
 *  pen down, further than UP lifts it. The gap between them stops it flickering at the edge. */
const PINCH_DOWN = 0.28;
const PINCH_UP = 0.42;
/** Frames the pinch must hold before it counts, so a passing touch doesn't leave a dot. */
const PINCH_FRAMES = 2;
/** The camera's edges are hard to reach, so the middle part of its picture covers the whole board. */
const REACH = 0.12;

/**
 * Smooths a shaky signal without lagging behind fast moves (the "1€ filter", Casiez et al. 2012):
 * heavy smoothing when the hand is nearly still, light smoothing when it moves quickly.
 */
class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private t = 0;
  constructor(private minCutoff = 1.2, private beta = 0.02, private dCutoff = 1) {}
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  reset() {
    this.x = null;
  }
  filter(value: number, time: number): number {
    if (this.x === null) {
      this.x = value;
      this.t = time;
      return value;
    }
    const dt = Math.max(1e-3, (time - this.t) / 1000);
    this.t = time;
    const ad = OneEuro.alpha(this.dCutoff, dt);
    this.dx = ad * ((value - this.x) / dt) + (1 - ad) * this.dx;
    const a = OneEuro.alpha(this.minCutoff + this.beta * Math.abs(this.dx), dt);
    this.x = a * value + (1 - a) * this.x;
    return this.x;
  }
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function cameraError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "Camera access was refused. Allow the camera for Dementa OS and try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No camera was found.";
  if (name === "NotReadableError") return "The camera is busy in another app.";
  return "The air pen couldn't start. Please try again.";
}

/**
 * While `on`, shows the camera in `video` and calls `onHand` for every frame with where the hand
 * is (or null when there's no hand). Turning it off stops the camera.
 */
export function useAirPen(on: boolean, video: RefObject<HTMLVideoElement | null>, onHand: (hand: AirHand | null) => void, landmarks?: RefObject<HTMLCanvasElement | null>) {
  const [status, setStatus] = useState<AirStatus>("starting");
  const handler = useRef(onHand);
  handler.current = onHand;

  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let tracker: HandLandmarker | null = null;
    let frame = 0;
    let lastVideoTime = -1;
    let pinched = false;
    let pinchVotes = 0;
    let seen: boolean | null = null;
    const fx = new OneEuro(), fy = new OneEuro();
    setStatus("starting");

    const finish = () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
      tracker?.close();
      if (video.current) video.current.srcObject = null;
    };

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: "NotFoundError" });
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (stopped) return finish();
        const el = video.current;
        if (!el) return finish();
        el.srcObject = stream;
        await el.play().catch(() => {});

        const { FilesetResolver, HandLandmarker } = await import("@mediapipe/tasks-vision");
        const files = await FilesetResolver.forVisionTasks(ASSETS);
        const make = (delegate: "GPU" | "CPU") =>
          HandLandmarker.createFromOptions(files, {
            baseOptions: { modelAssetPath: `${ASSETS}/hand_landmarker.task`, delegate },
            runningMode: "VIDEO",
            numHands: 1,
            minHandDetectionConfidence: 0.6,
            minHandPresenceConfidence: 0.6,
            minTrackingConfidence: 0.5,
          });
        // The graphics card is much faster, but not every computer lets the browser use it.
        tracker = await make("GPU").catch(() => make("CPU"));
        if (stopped) return finish();
        setStatus("no-hand");

        const tick = () => {
          if (stopped) return;
          frame = requestAnimationFrame(tick);
          const v = video.current;
          if (!v || !tracker || v.readyState < 2 || v.currentTime === lastVideoTime) return;
          lastVideoTime = v.currentTime;
          const now = performance.now();
          const hand = tracker.detectForVideo(v, now).landmarks[0];
          drawLandmarks(landmarks?.current ?? null, hand, pinched);

          if (!hand) {
            if (seen !== false) setStatus("no-hand");
            seen = false;
            pinched = false;
            pinchVotes = 0;
            fx.reset();
            fy.reset();
            handler.current(null);
            return;
          }
          if (seen !== true) setStatus("ready");
          seen = true;

          const thumb = hand[THUMB_TIP], index = hand[INDEX_TIP];
          const size = Math.hypot(hand[MIDDLE_BASE].x - hand[WRIST].x, hand[MIDDLE_BASE].y - hand[WRIST].y) || 1;
          const gap = Math.hypot(thumb.x - index.x, thumb.y - index.y) / size;
          const wants = pinched ? gap < PINCH_UP : gap < PINCH_DOWN;
          pinchVotes = wants === pinched ? 0 : pinchVotes + 1;
          if (pinchVotes >= PINCH_FRAMES) {
            pinched = wants;
            pinchVotes = 0;
          }

          // The pen is between the two fingertips, mirrored so moving right goes right.
          const rx = 1 - (thumb.x + index.x) / 2;
          const ry = (thumb.y + index.y) / 2;
          const x = clamp01((rx - REACH) / (1 - REACH * 2));
          const y = clamp01((ry - REACH) / (1 - REACH * 2));
          handler.current({ x: fx.filter(x, now), y: fy.filter(y, now), pinched });
        };
        tick();
      } catch (err) {
        if (!stopped) setStatus({ error: cameraError(err) });
        finish();
      }
    })();

    return () => {
      finish();
      handler.current(null);
    };
  }, [on, video, landmarks]);

  return status;
}

const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

/** The tracked hand over the camera preview, so people can see what the board sees. */
function drawLandmarks(canvas: HTMLCanvasElement | null, hand: { x: number; y: number }[] | undefined, pinched: boolean) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  if (!hand) return;
  // The preview is mirrored with CSS, and this canvas sits inside the same mirrored box.
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const [a, b] of BONES) {
    ctx.moveTo(hand[a].x * w, hand[a].y * h);
    ctx.lineTo(hand[b].x * w, hand[b].y * h);
  }
  ctx.stroke();
  const px = ((hand[THUMB_TIP].x + hand[INDEX_TIP].x) / 2) * w;
  const py = ((hand[THUMB_TIP].y + hand[INDEX_TIP].y) / 2) * h;
  ctx.fillStyle = pinched ? "#14b8a6" : "rgba(255,255,255,0.9)";
  ctx.beginPath();
  ctx.arc(px, py, pinched ? 5 : 4, 0, Math.PI * 2);
  ctx.fill();
}
