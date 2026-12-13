"use client";

import { useCallback, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Camera,
  CameraOff,
  Flashlight,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  SwitchCamera,
  XCircle,
} from "lucide-react";
import { useStaffScanner } from "./use-staff-scanner";
import type { ScannerState } from "./use-staff-scanner";
import { resolveStaffScanTargetAction } from "@/app/(dashboard)/staff/scan/actions";
import { useStaffScanLocation } from "./use-staff-scan-location";

type StaffQrScannerProps = {
  returnHref: string;
  locationRequired?: boolean;
};

function CornerReticle({
  vertical,
  horizontal,
  locked,
  error,
}: {
  vertical: "top" | "bottom";
  horizontal: "left" | "right";
  locked: boolean;
  error: boolean;
}) {
  const v = vertical === "top" ? "top-5" : "bottom-5";
  const h = horizontal === "left" ? "left-5" : "right-5";
  const rounded =
    vertical === "top" && horizontal === "left"
      ? "rounded-tl-2xl border-t-[3px] border-l-[3px]"
      : vertical === "top" && horizontal === "right"
        ? "rounded-tr-2xl border-t-[3px] border-r-[3px]"
        : vertical === "bottom" && horizontal === "left"
          ? "rounded-bl-2xl border-b-[3px] border-l-[3px]"
          : "rounded-br-2xl border-b-[3px] border-r-[3px]";

  const colorClass = error
    ? "border-[#A44B3F]"
    : locked
      ? "border-emerald-400 scale-95"
      : "border-[#C8A96B]";

  return (
    <span
      aria-hidden="true"
      className={`pointer-events-none absolute h-8 w-8 transition-colors duration-200 ${v} ${h} ${rounded} ${colorClass}`}
    />
  );
}

function IdleOverlay({ state }: { state: ScannerState }) {
  if (state === "permission_request") {
    return (
      <div className="flex flex-col items-center gap-3">
        <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[#C8A96B]/40 bg-white/10">
          <Camera size={30} className="text-[#EEE3CA]" aria-hidden="true" />
        </div>
        <span className="px-4 text-center text-xs font-medium text-white/85">Starting camera…</span>
      </div>
    );
  }
  if (state === "permission_denied" || state === "insecure_context") {
    return (
      <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-amber-300/35 bg-amber-500/15">
        <ShieldAlert size={32} className="text-[#EEE3CA]" aria-hidden="true" />
      </span>
    );
  }
  if (state === "camera_unavailable") {
    return (
      <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-amber-300/35 bg-amber-500/15">
        <CameraOff size={32} className="text-[#EEE3CA]" aria-hidden="true" />
      </span>
    );
  }
  if (state === "invalid" || state === "rejected") {
    return (
      <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-red-400/40 bg-red-500/20">
        <XCircle size={34} className="text-red-300" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-[#C8A96B]/40 bg-white/10">
      <QrCode size={32} className="text-[#EEE3CA]" aria-hidden="true" />
    </span>
  );
}

function Viewfinder({
  state,
  videoRef,
  canvasRef,
  torchSupported,
  torchOn,
  onToggleTorch,
  onFlipCamera,
}: {
  state: ScannerState;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  torchSupported: boolean;
  torchOn: boolean;
  onToggleTorch: () => void;
  onFlipCamera: () => void;
}) {
  const liveStates: ScannerState[] = ["scanning", "code_detected", "processing"];
  const isLive = liveStates.includes(state);
  const isLocked = state === "code_detected" || state === "processing";
  const isError = state === "invalid" || state === "rejected";
  const isScanning = state === "scanning";

  const borderColor = isError
    ? "border-[#A44B3F]"
    : isLocked
      ? "border-emerald-400"
      : "border-[#C8A96B]/75";

  return (
    <div
      className={`relative mx-auto flex h-[min(48dvh,360px)] w-full max-w-[340px] items-center justify-center overflow-hidden rounded-[28px] border-2 bg-[#0B1F17] ${borderColor} transition-colors duration-200`}
      role="img"
      aria-label="QR code viewfinder"
    >
      <style>{`
        @keyframes chLaserSweep {
          0% { top: 14%; opacity: 0.45; }
          50% { top: 84%; opacity: 0.95; }
          100% { top: 14%; opacity: 0.45; }
        }
        @media (prefers-reduced-motion: reduce) {
          .ch-scan-laser {
            animation: none !important;
            top: 50% !important;
            opacity: 0.75 !important;
          }
        }
      `}</style>

      <video
        ref={videoRef}
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
          isLive ? "opacity-100" : "opacity-0"
        }`}
        playsInline
        muted
        autoPlay
        aria-hidden="true"
      />
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute opacity-0"
        style={{ left: -9999, top: -9999, width: 1, height: 1 }}
        aria-hidden="true"
      />

      {isLive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_52%,rgba(7,18,14,0.55)_100%)]"
        />
      )}

      {/* Centered Target Reticle */}
      <div
        aria-hidden="true"
        className={`pointer-events-none relative h-[66%] w-[70%] rounded-2xl border transition-colors duration-200 ${
          isLocked ? "border-emerald-400/80 bg-emerald-400/10" : "border-white/15 bg-transparent"
        }`}
      >
        <CornerReticle vertical="top" horizontal="left" locked={isLocked} error={isError} />
        <CornerReticle vertical="top" horizontal="right" locked={isLocked} error={isError} />
        <CornerReticle vertical="bottom" horizontal="left" locked={isLocked} error={isError} />
        <CornerReticle vertical="bottom" horizontal="right" locked={isLocked} error={isError} />

        {isScanning && (
          <div
            aria-hidden="true"
            className="ch-scan-laser pointer-events-none absolute inset-x-4 h-0.5 rounded-full bg-[#C8A96B]"
            style={{ animation: "chLaserSweep 2.4s ease-in-out infinite" }}
          />
        )}
      </div>

      {/* Camera HUD Controls — Accessible & Clear */}
      {isLive && (
        <div className="absolute inset-x-3.5 bottom-3 z-10 flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-full bg-black/55 px-3 py-1 text-[11px] font-semibold text-white backdrop-blur-sm">
            <span
              className={`h-2 w-2 rounded-full ${isLocked ? "bg-emerald-400" : "bg-[#C8A96B]"}`}
            />
            {isLocked ? "QR locked" : "Scanning"}
          </div>
          <div className="flex items-center gap-2">
            {torchSupported && (
              <button
                type="button"
                onClick={onToggleTorch}
                aria-label={torchOn ? "Turn off flashlight" : "Turn on flashlight"}
                className={`flex h-10 w-10 items-center justify-center rounded-full border transition ${
                  torchOn
                    ? "border-[#C8A96B] bg-[#C8A96B] text-[#0E2B20]"
                    : "border-white/25 bg-black/55 text-white hover:bg-black/75"
                }`}
              >
                <Flashlight size={17} />
              </button>
            )}
            <button
              type="button"
              onClick={onFlipCamera}
              aria-label="Switch camera"
              className="flex h-10 w-10 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white transition hover:bg-black/75"
            >
              <SwitchCamera size={17} />
            </button>
          </div>
        </div>
      )}

      {/* Lock-On / Processing Overlay */}
      {isLocked && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-[#0E2B20]/70 backdrop-blur-[2px]">
          <div className="flex h-14 w-14 items-center justify-center rounded-full border border-emerald-300 bg-emerald-500/20">
            {state === "code_detected" ? (
              <QrCode size={30} className="text-emerald-300" aria-hidden="true" />
            ) : (
              <Loader2 size={28} className="animate-spin text-emerald-200" aria-hidden="true" />
            )}
          </div>
          <span className="rounded-full bg-black/55 px-3.5 py-1 text-xs font-semibold text-emerald-100">
            {state === "code_detected" ? "QR detected" : "Verifying…"}
          </span>
        </div>
      )}

      {/* Idle / Error Overlay */}
      {!isLive && (
        <div className="z-10 flex flex-col items-center gap-3">
          <IdleOverlay state={state} />
        </div>
      )}
    </div>
  );
}

function StatusMessage({ state }: { state: ScannerState }) {
  if (state === "permission_request") {
    return (
      <p className="text-center text-sm font-medium text-[#6C746D]">
        Starting camera… If prompted by your phone, tap <strong>Allow</strong>.
      </p>
    );
  }
  if (state === "scanning") {
    return (
      <div className="text-center">
        <h2
          className="text-[22px] font-medium text-[#0E2B20]"
          style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif" }}
        >
          Scan your branch QR
        </h2>
        <p className="mt-1 flex items-center justify-center gap-1.5 text-xs font-medium text-[#6C746D]">
          <Sparkles size={14} className="text-[#C8A96B]" />
          Hold the attendance or room QR inside the frame
        </p>
      </div>
    );
  }
  if (state === "code_detected" || state === "processing") {
    return (
      <p className="text-center text-sm font-semibold text-[#163A2B]">
        QR detected — waiting for authoritative server confirmation…
      </p>
    );
  }
  if (state === "paused") {
    return (
      <p className="text-center text-sm text-[#6C746D]">
        Camera paused. Tap <strong>Resume Camera</strong> below to scan.
      </p>
    );
  }
  if (state === "permission_denied") {
    return (
      <div className="rounded-[17px] bg-[#F1E8D6] p-4" role="alert">
        <div className="flex items-start gap-2.5">
          <ShieldAlert size={18} className="mt-0.5 shrink-0 text-[#785925]" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold text-[#1B2821]">Camera permission needed</p>
            <p className="mt-1 text-xs leading-relaxed text-[#6C746D]">
              Tap the lock or camera icon in your browser address bar, set Camera to{" "}
              <strong>Allow</strong>, then tap <strong>Open Camera</strong> below.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (state === "insecure_context") {
    return (
      <div className="rounded-[17px] bg-[#F1E8D6] p-4" role="alert">
        <div className="flex items-start gap-2.5">
          <ShieldAlert size={18} className="mt-0.5 shrink-0 text-[#785925]" aria-hidden="true" />
          <div>
            <p className="text-sm font-bold text-[#1B2821]">Secure HTTPS connection required</p>
            <p className="mt-1 text-xs leading-relaxed text-[#6C746D]">
              Mobile browsers allow camera scanning only over a verified <strong>https://</strong>{" "}
              address (or localhost). Open CradleHub from your secure app link to scan QR codes.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (state === "camera_unavailable") {
    return (
      <div className="rounded-[17px] bg-[#F1E8D6] p-4" role="alert">
        <p className="text-sm font-bold text-[#1B2821]">Camera didn&apos;t start in time</p>
        <p className="mt-1 text-xs leading-relaxed text-[#6C746D]">
          Make sure no other app is using your camera, then tap <strong>Open Camera</strong> below.
        </p>
      </div>
    );
  }
  if (state === "invalid" || state === "rejected") {
    return (
      <div className="rounded-[17px] bg-[#F6E7E1] p-4 text-[#783E35]" role="alert">
        <p className="text-sm font-bold">
          {state === "invalid" ? "Unrecognized QR code" : "Code not accepted"}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-[#783E35]/85">
          Please scan an official CradleHub Attendance or Room QR poster.
        </p>
      </div>
    );
  }
  if (state === "network_unknown") {
    return (
      <div className="rounded-[17px] bg-[#F1E8D6] p-4 text-[#785925]" role="alert">
        <p className="text-sm font-bold">Connection interrupted</p>
        <p className="mt-1 text-xs leading-relaxed">
          The network outcome is uncertain. Refresh your attendance record or check Wi-Fi before
          tapping <strong>Scan again</strong>.
        </p>
      </div>
    );
  }
  return (
    <p className="text-center text-sm text-[#6C746D]">Point your camera at a CradleHub QR code</p>
  );
}

function Actions({
  state,
  onScanAgain,
  returnHref,
}: {
  state: ScannerState;
  onScanAgain: () => void;
  returnHref: string;
}) {
  const inProgress = state === "scanning" || state === "code_detected" || state === "processing";

  if (inProgress) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex justify-center">
          <div className="inline-flex items-center gap-2 rounded-full bg-[#E0EADF] px-4 py-2 text-xs font-bold text-[#2F5C43]">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {state === "scanning" ? "Ready — waiting for QR code" : "Confirming with server…"}
          </div>
        </div>
        <a
          id="staff-scanner-return"
          href={returnHref}
          className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[15px] border border-[#CBD2C7] bg-[#FFFDF8] text-sm font-bold text-[#163A2B] transition hover:bg-[#F7F3EB] active:scale-[0.98]"
        >
          Return to Workspace
        </a>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <button
        id="staff-scanner-start"
        type="button"
        onClick={onScanAgain}
        className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[15px] bg-[#163A2B] text-sm font-bold text-[#FFFDF8] transition hover:bg-[#0E2B20] active:scale-[0.98]"
      >
        <RefreshCw size={16} aria-hidden="true" />
        {state === "permission_denied" ||
        state === "camera_unavailable" ||
        state === "insecure_context" ||
        state === "permission_request"
          ? "Open Camera"
          : state === "paused"
            ? "Resume Camera"
            : "Scan again"}
      </button>

      <a
        id="staff-scanner-return"
        href={returnHref}
        className="flex min-h-[50px] w-full items-center justify-center gap-2 rounded-[15px] border border-[#CBD2C7] bg-[#FFFDF8] text-sm font-bold text-[#163A2B] transition hover:bg-[#F7F3EB] active:scale-[0.98]"
      >
        Return to Workspace
      </a>
    </div>
  );
}

export function StaffQrScanner({ returnHref, locationRequired = false }: StaffQrScannerProps) {
  useStaffScanLocation(locationRequired);
  const router = useRouter();

  const setStateRef = useRef<((s: ScannerState) => void) | null>(null);
  const requestRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const cancelPendingNavigation = () => {
      if (document.hidden || document.visibilityState !== "visible") requestRef.current = null;
    };
    document.addEventListener("visibilitychange", cancelPendingNavigation);
    return () => {
      document.removeEventListener("visibilitychange", cancelPendingNavigation);
      mountedRef.current = false;
      requestRef.current = null;
    };
  }, []);

  const handleDecode = useCallback(
    async (raw: string, attemptId: string) => {
      const setState = setStateRef.current;
      if (!setState) return;
      requestRef.current = attemptId;
      setState("processing");
      try {
        const result = await resolveStaffScanTargetAction(raw);
        if (!mountedRef.current || requestRef.current !== attemptId || document.hidden) return;
        if (!result.ok) {
          setState("invalid");
          return;
        }
        if (result.target === "public_scan") {
          router.push(`/staff/scan/process/${encodeURIComponent(result.publicCode)}`);
        } else {
          router.push(`/staff/scan/activate/${encodeURIComponent(result.token)}`);
        }
      } catch {
        if (mountedRef.current && requestRef.current !== attemptId) return;
        if (mountedRef.current) setState("network_unknown");
      }
    },
    [router]
  );

  const {
    state,
    videoRef,
    canvasRef,
    scanAgain,
    setState,
    torchSupported,
    torchOn,
    toggleTorch,
    flipCamera,
  } = useStaffScanner({
    onDecode: handleDecode,
    autoStart: true,
  });

  useEffect(() => {
    setStateRef.current = setState;
  }, [setState]);

  return (
    <div
      className="flex flex-col gap-4 py-2"
      style={{ paddingBottom: "max(16px, env(safe-area-inset-bottom, 0px))" }}
    >
      <Viewfinder
        state={state}
        videoRef={videoRef}
        canvasRef={canvasRef}
        torchSupported={torchSupported}
        torchOn={torchOn}
        onToggleTorch={() => void toggleTorch()}
        onFlipCamera={flipCamera}
      />
      <StatusMessage state={state} />
      <Actions state={state} onScanAgain={scanAgain} returnHref={returnHref} />
      <p className="mt-auto text-center text-[11px] text-[#6B766E]">
        Camera active only while scanning · Images are never stored
      </p>
    </div>
  );
}
