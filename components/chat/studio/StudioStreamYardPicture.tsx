"use client";
// The StreamYard broadcast on the Studio viewing page (a fill-in host using the room's stream key).
// The connection is today's, unchanged: useStageLink (the existing viewer pass, seat rule, reconnects
// and access check). Only the picture is drawn here, so the sound is the viewing page's own single
// mute and volume from the first moment: whatever the viewer chose while watching a Studio broadcast
// still holds when the page switches to StreamYard, and the other way round.
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import type { StageState } from "@/lib/chatStageMode";
import { useStageLink } from "../stage/useStageLink";
import styles from "./Studio.module.css";

export default function StudioStreamYardPicture({
  room,
  video,
  stageState,
  onStageRefresh,
  volume,
  listening,
  areaRef,
  onFeed,
  onSoundWanted,
}: {
  room: ChatRoom;
  /** Live video is set up on the server. */
  video: boolean;
  stageState: StageState;
  onStageRefresh: () => void;
  /** The sound to play now, 0 to 1 (0 while muted). */
  volume: number;
  /** The viewer has the sound on. */
  listening: boolean;
  areaRef?: RefObject<HTMLDivElement | null>;
  /** Whether the broadcast is playing here, and how many are watching (null when not known). */
  onFeed: (feed: { live: boolean; viewers: number | null }) => void;
  /** The viewer tapped "Turn sound on": the page un-mutes its own sound state. */
  onSoundWanted: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const { wanted, link, picture, viewers, audioBlocked, gone, startAudio, retry } = useStageLink({
    roomId: room,
    video,
    admin: false,
    stageState,
    onStageRefresh,
    videoRef,
    audioRef,
    volume,
    listening,
    pip: false,
    resume: true,
    seat: 1,
  });
  // The sound element is held at the viewer's own mute and volume whatever the connection does to
  // it: set as it mounts, again whenever the viewer changes them, and put back at once if anything
  // else changes it (the video library un-mutes an element, at full volume, when a track attaches,
  // which can be before the connection has been told the volume).
  const sound = useRef({ muted: !listening || volume === 0, volume });
  sound.current = { muted: !listening || volume === 0, volume };
  const holdSound = useCallback((el: HTMLAudioElement) => {
    if (el.muted !== sound.current.muted) el.muted = sound.current.muted;
    if (el.volume !== sound.current.volume) el.volume = sound.current.volume;
  }, []);
  const setAudio = useCallback(
    (el: HTMLAudioElement | null) => {
      audioRef.current = el;
      if (el) holdSound(el);
    },
    [holdSound],
  );
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    holdSound(el);
    const keep = () => holdSound(el);
    el.addEventListener("volumechange", keep);
    return () => el.removeEventListener("volumechange", keep);
  }, [holdSound, wanted, volume, listening]);

  const report = useRef(onFeed);
  report.current = onFeed;
  useEffect(() => report.current({ live: picture, viewers: picture ? viewers : null }), [picture, viewers]);
  useEffect(() => () => report.current({ live: false, viewers: null }), []);

  const failed = link === "failed" || link === "replaced";
  return (
    <div ref={areaRef} className={styles.videoArea} data-studio-streamyard-picture data-studio-live={picture || undefined}>
      {wanted && (
        <>
          {/* The picture. Its own sound is off: the sound plays through the audio element. */}
          <video ref={videoRef} className={styles.videoFull} aria-label="Live broadcast" autoPlay playsInline muted hidden={!picture} />
          <audio ref={setAudio} autoPlay hidden muted={!listening || volume === 0} />
        </>
      )}
      {picture && audioBlocked && (
        <button
          type="button"
          className={styles.soundPrompt}
          data-studio-turn-sound-on
          onClick={() => {
            onSoundWanted();
            void startAudio();
          }}
        >
          Turn sound on
        </button>
      )}
      {!picture && (
        <div className={styles.videoPlaceholder} role="status">
          <span className={styles.videoTitle}>
            {gone
              ? "The broadcast has ended or been interrupted. It will start again here if it comes back."
              : link === "replaced"
                ? "The live video is playing on two of your other screens"
                : failed
                  ? "Couldn’t connect to the live video"
                  : link === "reconnecting"
                    ? "Reconnecting…"
                    : "Connecting to the live video…"}
          </span>
          {failed && (
            <button type="button" className={styles.primaryAction} onClick={retry}>
              Try again
            </button>
          )}
        </div>
      )}
    </div>
  );
}
