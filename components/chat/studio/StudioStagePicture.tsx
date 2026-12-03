"use client";
// Shared video compositor used by BOTH the Studio host page (from local tracks, muted)
// and the Studio watch page (from remote tracks, muted video with separate audio elements).
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { resolveStudioComposition, type StudioLayout } from "@/lib/studio";
import styles from "./Studio.module.css";

/** Structural subset of LiveKit LocalVideoTrack / RemoteVideoTrack needed for attaching to <video>. */
export type StudioVideoTrack = {
  attach: (element: HTMLMediaElement) => HTMLMediaElement;
  detach: (element: HTMLMediaElement) => HTMLMediaElement;
};

function VideoSurface({
  track,
  className,
  label,
}: {
  track: StudioVideoTrack;
  className: string;
  label: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);

  return (
    <video
      ref={ref}
      className={className}
      aria-label={label}
      autoPlay
      playsInline
      muted
    />
  );
}

export default function StudioStagePicture({
  cameraTrack,
  screenTrack,
  layout,
  name,
  live,
  areaRef,
  placeholder,
  overlayTop,
}: {
  cameraTrack: StudioVideoTrack | null;
  screenTrack: StudioVideoTrack | null;
  layout: StudioLayout;
  name: string;
  live: boolean;
  areaRef?: RefObject<HTMLDivElement | null>;
  placeholder?: ReactNode;
  overlayTop?: ReactNode;
}) {
  const composition = resolveStudioComposition(layout, {
    hasCamera: Boolean(cameraTrack),
    hasScreen: Boolean(screenTrack),
  });
  const trimmedName = name.trim();

  return (
    <div ref={areaRef} className={styles.videoArea} data-studio-composition={composition} data-studio-live={live || undefined}>
      {composition === "camera-only" && cameraTrack && (
        <VideoSurface track={cameraTrack} className={styles.videoCameraFull} label="Host camera" />
      )}

      {composition === "screen-only" && screenTrack && (
        <VideoSurface track={screenTrack} className={styles.videoFull} label="Shared screen" />
      )}

      {composition === "screen-corner" && screenTrack && cameraTrack && (
        <>
          <VideoSurface track={screenTrack} className={styles.videoFull} label="Shared screen" />
          <div className={styles.pipCamera}>
            <VideoSurface track={cameraTrack} className={styles.sideCameraVideo} label="Host camera" />
          </div>
        </>
      )}

      {composition === "side" && screenTrack && cameraTrack && (
        <div className={styles.sideBySide}>
          <div className={styles.sidePane}>
            <VideoSurface track={screenTrack} className={styles.sideScreenVideo} label="Shared screen" />
          </div>
          <div className={styles.sidePane}>
            <VideoSurface track={cameraTrack} className={styles.sideCameraVideo} label="Host camera" />
          </div>
        </div>
      )}

      {composition === "empty" && placeholder}

      {overlayTop}

      {composition !== "empty" && trimmedName && (
        <div className={styles.nameStrip} data-studio-name-strip>
          {trimmedName}
        </div>
      )}
    </div>
  );
}
