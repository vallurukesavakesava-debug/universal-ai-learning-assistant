import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

export type YouTubePlaybackState = 'unstarted' | 'ended' | 'playing' | 'paused' | 'buffering';

export interface YouTubePlayerHandle {
  seekTo: (seconds: number, autoPlay?: boolean) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => YouTubePlaybackState;
  play: () => void;
  pause: () => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  setVolume: (percent: number) => void;
  setPlaybackRate: (rate: number) => void;
  getPlaybackRate: () => number;
}

interface YouTubeOfficialPlayerProps {
  videoId: string;
  onTimeUpdate?: (seconds: number) => void;
  onDurationReady?: (durationSeconds: number) => void;
  onStateChange?: (state: YouTubePlaybackState) => void;
  onPlaybackRateChange?: (rate: number) => void;
  onReady?: () => void;
}

interface YTPlayerInstance {
  destroy?: () => void;
  getCurrentTime?: () => number;
  getDuration?: () => number;
  getPlayerState?: () => number;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
  playVideo?: () => void;
  pauseVideo?: () => void;
  mute?: () => void;
  unMute?: () => void;
  isMuted?: () => boolean;
  setVolume?: (volume: number) => void;
  setPlaybackRate?: (suggestedRate: number) => void;
  getPlaybackRate?: () => number;
  loadVideoById?: (videoId: string) => void;
}

interface YTNamespace {
  Player: new (
    element: HTMLElement,
    config: {
      videoId: string;
      width?: string | number;
      height?: string | number;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
        onPlaybackRateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState?: {
    PLAYING: number;
    PAUSED: number;
    ENDED: number;
    BUFFERING?: number;
  };
}

function mapYtStateCode(code: number | undefined): YouTubePlaybackState {
  if (code === 1) return 'playing';
  if (code === 2) return 'paused';
  if (code === 3) return 'buffering';
  if (code === 0) return 'ended';
  return 'unstarted';
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

function loadOfficialYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Window unavailable'));
  }
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    const timeout = window.setTimeout(() => {
      reject(new Error('YouTube IFrame API load timed out'));
    }, 15_000);

    window.onYouTubeIframeAPIReady = () => {
      window.clearTimeout(timeout);
      if (typeof previousReady === 'function') {
        try {
          previousReady();
        } catch {
          // Ignore prior handler errors
        }
      }
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT);
      } else {
        reject(new Error('YouTube IFrame API initialized without Player constructor'));
      }
    };

    const existingScript = document.querySelector(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const tag = document.createElement('script');
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      tag.onerror = () => {
        window.clearTimeout(timeout);
        ytApiPromise = null;
        reject(new Error('Failed to load YouTube IFrame API script'));
      };
      document.head.appendChild(tag);
    }
  });

  return ytApiPromise;
}

/**
 * Official YouTube IFrame Player API wrapper.
 * Preserves 100% original YouTube visuals while exposing standard player controls
 * (mute/unMute/play/pause/seekTo/setPlaybackRate) so a separately synchronized AI-translated
 * voice track can play alongside muted YouTube visuals when Translated Audio Mode is enabled.
 */
export const YouTubeOfficialPlayer = forwardRef<YouTubePlayerHandle, YouTubeOfficialPlayerProps>(
  ({ videoId, onTimeUpdate, onDurationReady, onStateChange, onPlaybackRateChange, onReady }, ref) => {
    const hostRef = useRef<HTMLDivElement>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const onTimeUpdateRef = useRef(onTimeUpdate);
    const onDurationReadyRef = useRef(onDurationReady);
    const onStateChangeRef = useRef(onStateChange);
    const onPlaybackRateChangeRef = useRef(onPlaybackRateChange);
    const onReadyRef = useRef(onReady);
    const [apiFallback, setApiFallback] = useState(false);

    onTimeUpdateRef.current = onTimeUpdate;
    onDurationReadyRef.current = onDurationReady;
    onStateChangeRef.current = onStateChange;
    onPlaybackRateChangeRef.current = onPlaybackRateChange;
    onReadyRef.current = onReady;

    useImperativeHandle(ref, () => ({
      seekTo: (seconds: number, autoPlay = true) => {
        const p = playerRef.current;
        if (p?.seekTo) {
          p.seekTo(Math.max(0, seconds), true);
          if (autoPlay) {
            p.playVideo?.();
          }
          onTimeUpdateRef.current?.(Math.max(0, seconds));
        }
      },
      getCurrentTime: () => {
        return playerRef.current?.getCurrentTime?.() ?? 0;
      },
      getDuration: () => {
        return playerRef.current?.getDuration?.() ?? 0;
      },
      getPlayerState: () => {
        return mapYtStateCode(playerRef.current?.getPlayerState?.());
      },
      play: () => {
        try {
          playerRef.current?.playVideo?.();
        } catch {
          // Ignore if player not yet ready
        }
      },
      pause: () => {
        try {
          playerRef.current?.pauseVideo?.();
        } catch {
          // Ignore if player not yet ready
        }
      },
      mute: () => {
        try {
          playerRef.current?.mute?.();
        } catch {
          // Ignore if player not yet ready
        }
      },
      unMute: () => {
        try {
          playerRef.current?.unMute?.();
        } catch {
          // Ignore if player not yet ready
        }
      },
      isMuted: () => {
        try {
          return Boolean(playerRef.current?.isMuted?.());
        } catch {
          return false;
        }
      },
      setVolume: (percent: number) => {
        try {
          playerRef.current?.setVolume?.(Math.max(0, Math.min(100, Math.round(percent))));
        } catch {
          // Ignore if player not yet ready
        }
      },
      setPlaybackRate: (rate: number) => {
        try {
          playerRef.current?.setPlaybackRate?.(rate);
        } catch {
          // Ignore unsupported playback rates
        }
      },
      getPlaybackRate: () => {
        try {
          const r = playerRef.current?.getPlaybackRate?.();
          return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : 1;
        } catch {
          return 1;
        }
      },
    }));

    useEffect(() => {
      let cancelled = false;
      let pollId: number | null = null;
      const safeId = /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : '';
      if (!safeId) return;

      setApiFallback(false);

      loadOfficialYouTubeIframeApi()
        .then((YT) => {
          if (cancelled || !hostRef.current) return;

          hostRef.current.replaceChildren();
          const mountDiv = document.createElement('div');
          mountDiv.className = 'w-full h-full';
          hostRef.current.appendChild(mountDiv);

          const player = new YT.Player(mountDiv, {
            videoId: safeId,
            width: '100%',
            height: '100%',
            playerVars: {
              rel: 0,
              modestbranding: 1,
              playsinline: 1,
              enablejsapi: 1,
              cc_load_policy: 0,
              origin: window.location.origin,
            },
            events: {
              onReady: (ev) => {
                if (cancelled) return;
                const dur = ev.target.getDuration?.() || 0;
                if (dur > 0) {
                  onDurationReadyRef.current?.(dur);
                }
                onReadyRef.current?.();
              },
              onStateChange: (ev) => {
                if (cancelled) return;
                onStateChangeRef.current?.(mapYtStateCode(ev.data));
                const cur = ev.target.getCurrentTime?.();
                if (typeof cur === 'number' && Number.isFinite(cur)) {
                  onTimeUpdateRef.current?.(cur);
                }
                const dur = ev.target.getDuration?.() || 0;
                if (dur > 0) {
                  onDurationReadyRef.current?.(dur);
                }
              },
              onPlaybackRateChange: (ev) => {
                if (cancelled) return;
                if (typeof ev.data === 'number' && Number.isFinite(ev.data) && ev.data > 0) {
                  onPlaybackRateChangeRef.current?.(ev.data);
                }
              },
            },
          });

          playerRef.current = player;

          // 120ms polling keeps the continuous dubbed audio track and subtitles tightly locked
          pollId = window.setInterval(() => {
            const p = playerRef.current;
            if (!p?.getCurrentTime) return;
            const t = p.getCurrentTime();
            if (typeof t === 'number' && Number.isFinite(t)) {
              onTimeUpdateRef.current?.(t);
            }
          }, 120);
        })
        .catch(() => {
          if (!cancelled) {
            setApiFallback(true);
          }
        });

      return () => {
        cancelled = true;
        if (pollId !== null) window.clearInterval(pollId);
        try {
          playerRef.current?.destroy?.();
        } catch {
          // Ignore destroy errors during rapid unmount
        }
        playerRef.current = null;
      };
    }, [videoId]);

    const safeId = /^[a-zA-Z0-9_-]{11}$/.test(videoId) ? videoId : '';

    return (
      <div className="w-full aspect-video bg-black relative">
        {apiFallback && safeId ? (
          <iframe
            title="Official YouTube Video Player"
            src={`https://www.youtube.com/embed/${safeId}?rel=0&modestbranding=1&enablejsapi=1`}
            className="w-full h-full border-0"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
          />
        ) : (
          <div ref={hostRef} className="w-full h-full" />
        )}
      </div>
    );
  }
);

YouTubeOfficialPlayer.displayName = 'YouTubeOfficialPlayer';
