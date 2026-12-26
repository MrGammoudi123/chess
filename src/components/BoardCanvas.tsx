"use client";

import { useEffect, useRef, useState } from "react";
import { BoardScene, parseFen, type BoardEvents, type BoardState, type Mood, type SceneOptions } from "@/scene/BoardScene";
import { isCalm, useSettings, type ViewMode } from "@/lib/settings";

export interface BoardCanvasProps {
  state: BoardState;
  fen: string;
  version?: number;
  viewMode: ViewMode;
  legalFor?: (square: string) => string[];
  onMoveRequest?: (from: string, to: string) => void;
  onReady?: () => void;
  onLost?: () => void;
  onCinematic?: (running: boolean) => void;
  attract?: boolean;
  presence?: boolean;
  mood?: Mood;
  /** Increment to skip a running cinematic; increment `recenter` to reframe. */
  skip?: number;
  recenter?: number;
  testId?: string;
  className?: string;
}

/**
 * Owns one BoardScene for the lifetime of a view and pushes props into it. Only
 * a change of graphics preset rebuilds the library.
 */
export default function BoardCanvas(props: BoardCanvasProps) {
  const { state, fen, version = 0, viewMode, attract = false, presence = false, mood = null, skip = 0, recenter = 0 } = props;
  const settings = useSettings();
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<BoardScene | null>(null);
  const [opened, setOpened] = useState(0);
  const options: SceneOptions = {
    quality: settings.quality,
    lowPower: settings.lowPower,
    calm: isCalm(settings),
    speed: settings.speed,
    coordinates: settings.coordinates && !attract,
    markers: settings.markers,
    cinematics: settings.cinematics,
    attract,
  };

  // The scene is created asynchronously and outlives renders, so it reads the latest props from a box.
  const latest = useRef({ props, options });
  useEffect(() => {
    latest.current = { props, options };
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let wanted = true;
    let scene: BoardScene | null = null;
    const events: BoardEvents = {
      onReady: () => latest.current.props.onReady?.(),
      onLost: () => latest.current.props.onLost?.(),
      onMoveRequest: (from, to) => latest.current.props.onMoveRequest?.(from, to),
      onSelect: () => {},
      onCinematic: (running) => latest.current.props.onCinematic?.(running),
    };
    BoardScene.open(host, events, latest.current.options, () => wanted)
      .then((next) => {
        if (!next || !wanted) return next?.dispose();
        scene = sceneRef.current = next;
        next.setHintSource((square) => latest.current.props.legalFor?.(square) ?? []);
        next.setViewMode(latest.current.props.viewMode);
        next.setState(latest.current.props.state);
        if (!latest.current.options.attract) window.__chessProbe = { projectSquare: (square) => next.projectSquare(square) };
        setOpened((n) => n + 1);
      })
      .catch((error: unknown) => {
        console.error(error);
        if (wanted) latest.current.props.onLost?.();
      });
    return () => {
      wanted = false;
      window.__chessProbe = undefined;
      sceneRef.current = null;
      scene?.dispose();
    };
  }, [settings.quality, settings.lowPower]);

  useEffect(() => {
    sceneRef.current?.setOptions(latest.current.options);
  }, [options.calm, options.speed, options.coordinates, options.markers, options.cinematics]);
  useEffect(() => {
    sceneRef.current?.setState(state);
  }, [state]);
  useEffect(() => {
    sceneRef.current?.setViewMode(viewMode);
  }, [viewMode]);
  useEffect(() => {
    sceneRef.current?.setPresence(presence);
    sceneRef.current?.setMood(mood);
  }, [presence, mood, opened]);
  useEffect(() => {
    if (skip) sceneRef.current?.skipCinematic();
  }, [skip]);
  useEffect(() => {
    if (recenter) sceneRef.current?.recenter();
  }, [recenter]);

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label="A moonlit castle library with a chessboard on the table."
      className={props.className ?? "absolute inset-0"}
      data-testid={props.testId ?? "board-canvas"}
      data-ready={opened > 0 ? "true" : "false"}
      data-fen={fen}
      data-pieces={parseFen(fen).length}
      data-my-side={state.mySide}
      data-movable={state.movable ? "true" : "false"}
      data-version={version}
      data-check-square={state.checkSquare ?? ""}
      data-skip-intro={attract ? "" : undefined}
    />
  );
}
