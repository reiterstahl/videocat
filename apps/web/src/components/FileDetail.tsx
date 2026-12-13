import { type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  Cast,
  ChevronLeft,
  ChevronRight,
  FileVideo,
  FolderOpen,
  Image,
  Maximize,
  Maximize2,
  Minimize,
  MonitorPlay,
  PanelRight,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Ratio,
  Shuffle,
  SkipBack,
  SkipForward,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Dices
} from "lucide-react";
import { formatBytes, formatDuration, isDamagedMediaMessage, isRiskyMediaMessage } from "@videocat/shared";
import { DeleteFileConfirmModal } from "./DeleteFileConfirmModal";
import { canCastHere, listenToNativePlayer, nativePlayer, type NativePlayerEvent } from "../lib/android-app";
import { FullscreenGallery } from "./FullscreenGallery";
import { Info } from "./Info";
import { translateText } from "../i18n";
import { api } from "../lib/api";
import {
  browserPlaybackSupport,
  categoryKeysForFile,
  categoryLabel,
  categoryStyle,
  dateLabel,
  folderPath,
  hasFileCategory,
  isEditableTarget,
  mainThumbnail,
  resolution
} from "../lib/app-helpers";
import type {
  CastAccessResponse,
  CompanionAction,
  CompanionResponse,
  CurationCategory,
  StreamSessionResponse
} from "../lib/app-types";
import { castVideo } from "../lib/chromecast";
import type { VideoFile } from "../types";
import { transferStateLabels } from "../lib/transfers";

// The player's fit, as in the Android app: the whole picture, the screen filled (edges cropped), or stretched.
const remoteFitModes = [
  { fit: "contain", label: "Ajustar a la pantalla" },
  { fit: "cover", label: "Llenar la pantalla" },
  { fit: "fill", label: "Estirar" }
] as const;

// Picture in picture where the browser has it (not in Firefox, nor inside the Android app's WebView).
const remotePictureInPicture = typeof document !== "undefined" && document.pictureInPictureEnabled === true;

export function FileDetail({
  file,
  duplicates,
  locale,
  canOpenPrevious,
  canOpenNext,
  onPrevious,
  onOpenFile,
  onNext,
  onRandom,
  onContinue,
  onClose,
  categories,
  companionOnline,
  companionLocalOnline,
  companionMountedDiskIds,
  chromecastEnabled,
  onToggleCategory,
  onDeleted,
  onChangeView,
  shuffleQueue,
  variant = "modal"
}: {
  file: VideoFile;
  duplicates: VideoFile[];
  locale: string;
  canOpenPrevious: boolean;
  canOpenNext: boolean;
  onPrevious: () => Promise<void> | void;
  // Opens a given video: «Anterior» in the app's player goes back to one played before.
  onOpenFile: (file: Pick<VideoFile, "id">) => Promise<void> | void;
  onNext: () => Promise<void> | void;
  onRandom: (excludeId: string) => Promise<void> | void;
  // Opened from the catalog's grid: the next video of its view (a folder, a search, a filter) that
  // can play now, across its pages; false at the end of the view. Playback keeps going with it.
  onContinue?: (currentId: string) => Promise<boolean>;
  onClose: () => void;
  categories: CurationCategory[];
  companionOnline: boolean;
  companionLocalOnline: boolean;
  companionMountedDiskIds: string[];
  chromecastEnabled: boolean;
  onToggleCategory: (categoryKey: string, enabled: boolean) => Promise<void> | void;
  onDeleted: (fileId: string) => void;
  // The catalog's side panel and its full-screen view switch between each other (button or F).
  onChangeView?: (view: "panel" | "full") => void;
  // «Reproducción aleatoria»: this video is part of the random queue. It starts by itself when
  // [autoPlay], and every end or Next moves to the queue's next video ([onRandom]/[onNext]).
  shuffleQueue?: { label: string; autoPlay: boolean };
  variant?: "modal" | "panel" | "full";
}) {
  const [galleryIndex, setGalleryIndex] = useState<number | null>(null);
  const [companionBusy, setCompanionBusy] = useState<CompanionAction | null>(null);
  const [companionMessage, setCompanionMessage] = useState("");
  const [deletePromptOpen, setDeletePromptOpen] = useState(false);
  // Read problem (file at risk): when this view asked to read it again, and whether it is asking.
  const [readRetryAt, setReadRetryAt] = useState<string | null>(file.readRetryAt ?? null);
  const [readRetryBusy, setReadRetryBusy] = useState(false);
  const [readRetryError, setReadRetryError] = useState("");
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [remoteSessionId, setRemoteSessionId] = useState<string | null>(null);
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null);
  const [remoteMode, setRemoteMode] = useState<"original" | "remux">("original");
  const [remoteState, setRemoteState] = useState<"idle" | "preparing" | "playing" | "paused" | "buffering" | "error">("idle");
  const [remoteMessage, setRemoteMessage] = useState("");
  const [remoteSeekFeedback, setRemoteSeekFeedback] = useState<"back" | "forward" | null>(null);
  const [remoteCurrentTime, setRemoteCurrentTime] = useState(0);
  const [remoteDuration, setRemoteDuration] = useState(0);
  const [remoteControlsVisible, setRemoteControlsVisible] = useState(false);
  // The player as in the Android app: sound, fit (contain, cover, fill), a frame ready to show
  // instead of the poster, the browser's fullscreen, and a short notice in the middle.
  const [remoteMuted, setRemoteMuted] = useState(false);
  const [remoteFit, setRemoteFit] = useState(0);
  const [remoteFrameReady, setRemoteFrameReady] = useState(false);
  const [remoteFullscreen, setRemoteFullscreen] = useState(false);
  const [remoteNotice, setRemoteNotice] = useState("");
  const remoteNoticeTimerRef = useRef<number | null>(null);
  const [remoteShuffleEnabled, setRemoteShuffleEnabled] = useState(
    () => localStorage.getItem("videocat-remote-shuffle") !== "false"
  );
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remotePlayerRef = useRef<HTMLElement | null>(null);
  const remoteSessionIdRef = useRef<string | null>(null);
  const remoteTapRef = useRef<{ side: "back" | "forward"; at: number } | null>(null);
  const remoteSeekFeedbackTimerRef = useRef<number | null>(null);
  const remoteControlsTimerRef = useRef<number | null>(null);
  const remoteSingleTapTimerRef = useRef<number | null>(null);
  const remoteRecoveryTimerRef = useRef<number | null>(null);
  const remoteRecoveryAttemptsRef = useRef(0);
  const remoteResumeTimeRef = useRef(0);
  const remotePlayNextRef = useRef<"original" | "remux" | null>(null);
  const remoteTransitionSessionRef = useRef<string | null>(null);
  const remoteTransitioningRef = useRef(false);
  const remoteFullscreenAttemptedRef = useRef(false);
  // Inside the Android app with its native player, the video plays there instead of in <video>.
  const native = nativePlayer();
  const nativeActiveRef = useRef(false);
  const [nativeRestart, setNativeRestart] = useState(0);
  const json = JSON.stringify(file.ffprobeJson ?? {}, null, 2);
  const localFolder = folderPath(file.absolutePath);
  const galleryThumb = galleryIndex == null ? null : file.thumbnails[galleryIndex];
  const canOpenPreviousImage = galleryIndex != null && galleryIndex > 0;
  const canOpenNextImage = galleryIndex != null && galleryIndex < file.thumbnails.length - 1;
  // A video in an S3 bucket has no file on a PC: the Companion's actions do not apply to it,
  // and the server plays it from the bucket (without the MP4 remux, which needs ffmpeg).
  const objectStorage = file.disk?.kind === "s3";
  const objectStorageReason = "Este video está en un bucket S3: no hay un archivo en una PC para abrirlo o borrarlo desde aquí.";
  const canStreamRemotely = objectStorage || (companionOnline && companionMountedDiskIds.includes(file.diskId));
  const browserSupport = browserPlaybackSupport(file);
  // The app's player reads MKV and whatever the phone decodes: it tries, and the MP4 copy is the
  // fallback when it cannot (an error with "format").
  const playbackSupport = native ? { ...browserSupport, result: "probably" as const } : browserSupport;
  const remoteAvailabilityMessage = objectStorage
    ? playbackSupport.result === "" ? "Este navegador no puede reproducir el formato original de este video." : ""
    : !companionOnline
    ? "La reproducción remota requiere un Companion sincronizado con el servidor. Ábrelo en la PC donde está conectado el disco."
    : !companionMountedDiskIds.includes(file.diskId)
      ? "El Companion está activo, pero este disco no fue reportado como conectado. Conéctalo y actualiza los discos desde el Companion."
      : playbackSupport.result === ""
        ? playbackSupport.remuxUseful
          ? "El formato original no es compatible con este navegador. Usa el botón MP4 para preparar una copia temporal compatible."
          : "Este navegador no puede reproducir el formato original de este video."
        : "";
  const remoteTransitioning = remoteTransitioningRef.current;
  const remoteLoadingLabel = remoteTransitioning ? "" : (remoteMessage || "Cargando video...");

  useEffect(() => {
    remoteSessionIdRef.current = remoteSessionId;
  }, [remoteSessionId]);

  useEffect(() => () => {
    if (nativeActiveRef.current) nativePlayer()?.stop();
    const sessionIds = new Set([remoteSessionIdRef.current, remoteTransitionSessionRef.current]);
    for (const sessionId of sessionIds) {
      if (sessionId) void api(`/api/stream-sessions/${sessionId}`, { method: "DELETE" }).catch(() => undefined);
    }
  }, []);

  useEffect(() => () => {
    if (remoteSeekFeedbackTimerRef.current != null) {
      window.clearTimeout(remoteSeekFeedbackTimerRef.current);
    }
    if (remoteRecoveryTimerRef.current != null) {
      window.clearTimeout(remoteRecoveryTimerRef.current);
    }
    if (remoteControlsTimerRef.current != null) {
      window.clearTimeout(remoteControlsTimerRef.current);
    }
    if (remoteSingleTapTimerRef.current != null) {
      window.clearTimeout(remoteSingleTapTimerRef.current);
    }
  }, []);

  useEffect(() => {
    const nextMode = remotePlayNextRef.current;
    if (!nextMode) return;
    remotePlayNextRef.current = null;
    const timer = window.setTimeout(() => void startRemotePlayback(nextMode, true), 0);
    return () => window.clearTimeout(timer);
  }, [file.id]);

  // A retry asked by the app's player, on the same video.
  useEffect(() => {
    const nextMode = remotePlayNextRef.current;
    if (nativeRestart === 0 || !nextMode) return;
    remotePlayNextRef.current = null;
    void startRemotePlayback(nextMode, true);
  }, [nativeRestart]);

  // The random queue's videos start on their own, once each.
  const autoPlayedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!shuffleQueue?.autoPlay || autoPlayedRef.current === file.id) return;
    autoPlayedRef.current = file.id;
    if (remotePlayNextRef.current || remoteSessionIdRef.current) return;
    const timer = window.setTimeout(() => void startRemotePlayback("original"), 0);
    return () => window.clearTimeout(timer);
    // startRemotePlayback reads the current file; it is not a dependency of when to start.
  }, [shuffleQueue?.autoPlay, file.id]);

  // The videos played since the player opened (this page's or the app's), oldest first, for «Anterior».
  const playedHistoryRef = useRef<string[]>([]);
  const nativeEventRef = useRef(handleNativeEvent);
  nativeEventRef.current = handleNativeEvent;
  useEffect(() => (native ? listenToNativePlayer((event) => nativeEventRef.current(event)) : undefined), [native]);

  useEffect(() => {
    const update = () => setRemoteFullscreen(Boolean(document.fullscreenElement) && document.fullscreenElement === remotePlayerRef.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);

  // A new video (or the same one again) shows its poster until its first frame arrives.
  useEffect(() => {
    setRemoteFrameReady(false);
  }, [remoteUrl]);


  function moveGallery(offset: -1 | 1) {
    setGalleryIndex((current) => {
      if (current == null) return current;
      const next = current + offset;
      if (next < 0 || next >= file.thumbnails.length) return current;
      return next;
    });
  }

  useEffect(() => {
    setReadRetryAt(file.readRetryAt ?? null);
    setReadRetryError("");
  }, [file.id, file.readRetryAt]);

  async function requestReadRetry() {
    setReadRetryBusy(true);
    setReadRetryError("");
    try {
      await api<{ requested: number }>("/api/files/read-retry", { method: "POST", body: JSON.stringify({ fileIds: [file.id] }) });
      setReadRetryAt(new Date().toISOString());
    } catch (error) {
      setReadRetryError(error instanceof Error ? error.message : "No se pudo pedir que se vuelva a leer.");
    } finally {
      setReadRetryBusy(false);
    }
  }

  async function callCompanion(action: CompanionAction) {
    const port = localStorage.getItem("videocat-companion-port") ?? "29429";
    const token = localStorage.getItem("videocat-companion-token") ?? "";
    setCompanionBusy(action);
    setCompanionMessage("");

    try {
      if (!companionLocalOnline) {
        if (action !== "delete-file") {
          setCompanionMessage(
            companionOnline
              ? "El Companion está activo en la PC. Reproducir y abrir carpetas solo funciona desde ese equipo."
              : "Companion no iniciado o no sincronizado con el servidor."
          );
          return;
        }

        await onToggleCategory("delete", true);
        if (companionOnline) {
          try {
            await api("/api/review/deletions/process", { method: "POST" });
            setCompanionMessage("Marcado para borrar. La orden fue enviada al Companion de la PC.");
          } catch {
            setCompanionMessage("Marcado para borrar. El Companion lo procesará en su revisión periódica.");
          }
        } else {
          setCompanionMessage("Marcado para borrar. Se procesará cuando el Companion vuelva a conectarse.");
        }
        return;
      }

      const headers = new Headers({ "Content-Type": "application/json" });
      if (token) headers.set("X-VideoCat-Companion-Token", token);
      const response = await fetch(`http://127.0.0.1:${port}/${action}`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          diskId: file.disk?.volumeId ?? file.diskId,
          absolutePath: file.absolutePath,
          relativePath: file.relativePath
        })
      });
      const result = await response.json().catch(() => ({ ok: false, reason: "open_failed" })) as CompanionResponse;

      if (response.status === 401 || response.status === 403 || result.reason === "forbidden") {
        setCompanionMessage("Falta el token del Companion o no es válido. Pégalo en Perfil › Companion local.");
      } else if (result.ok) {
        if (action === "delete-file") {
          try {
            await api(`/api/files/${file.id}/catalog`, { method: "DELETE" });
            setCompanionMessage("Archivo borrado y quitado del catalogo");
            onDeleted(file.id);
          } catch (error) {
            setCompanionMessage(
              `Archivo borrado localmente, pero no se pudo quitar del catalogo: ${
                error instanceof Error ? error.message : "error desconocido"
              }`
            );
          }
        } else {
          setCompanionMessage(action === "open-file" ? "Abriendo video local" : "Abriendo carpeta local");
        }
      } else if (result.reason === "not_available") {
        setCompanionMessage("Disco no conectado");
      } else {
        setCompanionMessage(result.detail ? `No se pudo abrir localmente: ${result.detail}` : "No se pudo abrir localmente");
      }
    } catch (error) {
      setCompanionMessage(error instanceof Error ? error.message : "No se pudo completar la acción");
    } finally {
      setCompanionBusy(null);
    }
  }

  // closeNative is false when the app's player already closed (it says so with "closed").
  async function stopRemotePlayback(message = "", exitFullscreen = true, closeNative = true) {
    if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      if (closeNative) native?.stop();
    }
    const sessionIds = new Set([remoteSessionId, remoteTransitionSessionRef.current]);
    remoteTransitionSessionRef.current = null;
    remoteTransitioningRef.current = false;
    setRemoteUrl(null);
    setRemoteSessionId(null);
    setRemoteState("idle");
    setRemoteMessage(message);
    setRemoteCurrentTime(0);
    setRemoteDuration(0);
    setRemoteControlsVisible(false);
    if (remoteRecoveryTimerRef.current != null) {
      window.clearTimeout(remoteRecoveryTimerRef.current);
      remoteRecoveryTimerRef.current = null;
    }
    remoteFullscreenAttemptedRef.current = false;
    remoteRecoveryAttemptsRef.current = 0;
    remoteResumeTimeRef.current = 0;
    if (exitFullscreen && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    }
    if (exitFullscreen) window.screen.orientation?.unlock?.();
    for (const sessionId of sessionIds) {
      if (sessionId) {
        try {
          await api(`/api/stream-sessions/${sessionId}`, { method: "DELETE" });
        } catch {
          // The short-lived session will expire even when the Companion went offline.
        }
      }
    }
  }

  async function startRemotePlayback(mode: "original" | "remux" = "original", alreadyPreparing = false) {
    if (remoteState === "preparing" && !alreadyPreparing) return;
    if (remoteSessionId) await stopRemotePlayback();
    if (!alreadyPreparing) remoteFullscreenAttemptedRef.current = false;
    setRemoteControlsVisible(false);
    if (!alreadyPreparing) {
      setRemoteState("preparing");
      setRemoteMode(mode);
      setRemoteMessage(mode === "remux" ? "Preparando una copia MP4 temporal compatible..." : "Preparando reproducción remota segura...");
    }
    try {
      const replaceSessionId = remoteTransitionSessionRef.current;
      const response = await api<StreamSessionResponse>("/api/stream-sessions", {
        method: "POST",
        body: JSON.stringify({ fileId: file.id, mode, ...(replaceSessionId ? { replaceSessionId } : {}) })
      });
      setRemoteSessionId(response.session.id);
      rememberPlayed();
      if (native) {
        playInNativePlayer(response.session.id);
        return;
      }
      setRemoteUrl(`/api/streams/${response.session.id}/content`);
      setRemoteState("buffering");
      setRemoteMessage("Conectado al Companion. Cargando video...");
    } catch (error) {
      const previousSessionId = remoteTransitionSessionRef.current;
      remoteTransitionSessionRef.current = null;
      remoteTransitioningRef.current = false;
      setRemoteUrl(null);
      if (previousSessionId) {
        void api(`/api/stream-sessions/${previousSessionId}`, { method: "DELETE" }).catch(() => undefined);
      }
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo iniciar la reproducción remota.");
    }
  }

  function rememberPlayed() {
    const history = playedHistoryRef.current;
    if (history[history.length - 1] !== file.id) history.push(file.id);
    if (history.length > 200) history.splice(0, history.length - 200);
  }

  // The app's player waits for the page after Next, the end of a video or a failure: when the
  // page cannot go on (no next video, the Companion went away), it closes the player.
  function closeNativePlayerAfterError() {
    if (!nativeActiveRef.current) return;
    nativeActiveRef.current = false;
    playedHistoryRef.current = [];
    native?.stop();
  }

  function playInNativePlayer(sessionId: string) {
    if (!native) return;
    nativeActiveRef.current = true;
    // The app's player stopped the previous video already (Next, or a retry).
    finishRemoteTransition();
    remoteTransitioningRef.current = false;
    setRemoteUrl(null);
    setRemoteState("playing");
    setRemoteMessage("Reproduciendo en el reproductor de la app.");
    const history = playedHistoryRef.current;
    native.play({
      url: new URL(`/api/streams/${sessionId}/content`, window.location.origin).toString(),
      title: file.filename,
      subtitle: file.disk?.name ?? "",
      position: remoteResumeTimeRef.current,
      shuffle: remoteShuffleEnabled,
      canNext: canOpenNext || Boolean(onContinue),
      // What moveToRandomDetail needs to choose another video.
      canRandom: companionOnline && companionMountedDiskIds.length > 0,
      canPrevious: history.length > 1
    });
    remoteResumeTimeRef.current = 0;
  }

  // What the app's player reports. Next and the end of a video go through the same steps as the
  // page's own player; a failure first tries again (from the MP4 copy when the format was the
  // problem and the copy helps) from where it stopped.
  function handleNativeEvent(event: NativePlayerEvent) {
    if (!nativeActiveRef.current) return;
    switch (event.type) {
      case "shuffle":
        setRemoteShuffleEnabled(event.enabled);
        localStorage.setItem("videocat-remote-shuffle", String(event.enabled));
        return;
      case "next":
        advanceRemotePlayback();
        return;
      case "previous":
        void moveToPlayedDetail();
        return;
      case "ended":
        if (remoteShuffleEnabled || shuffleQueue) void moveToRandomDetail(true);
        else if (onContinue) void continueInView();
        else {
          playedHistoryRef.current = [];
          void stopRemotePlayback("Reproducción remota finalizada.");
        }
        return;
      case "closed":
        playedHistoryRef.current = [];
        void stopRemotePlayback("", true, false);
        return;
      case "error": {
        const tryCopy = event.format && browserSupport.remuxUseful && !objectStorage && remoteMode !== "remux";
        if (!tryCopy && (event.format || remoteRecoveryAttemptsRef.current >= 1)) {
          void stopRemotePlayback(event.format
            ? "El teléfono no pudo reproducir este formato de video."
            : "La reproducción remota se interrumpió después del reintento. Verifica el Companion y vuelve a iniciar el video.");
          return;
        }
        if (!tryCopy) remoteRecoveryAttemptsRef.current += 1;
        remoteResumeTimeRef.current = event.position;
        prepareRemoteTransition();
        if (tryCopy) {
          remotePlayNextRef.current = "remux";
          setRemoteMode("remux");
        }
        setNativeRestart((count) => count + 1);
        return;
      }
    }
  }

  function finishRemoteTransition() {
    const previousSessionId = remoteTransitionSessionRef.current;
    remoteTransitionSessionRef.current = null;
    if (previousSessionId) {
      void api(`/api/stream-sessions/${previousSessionId}`, { method: "DELETE" }).catch(() => undefined);
    }
  }

  function requestRemotePlayback(mode: "original" | "remux" = "original") {
    if (remoteState === "preparing") return;
    if (!canStreamRemotely) {
      setRemoteState("idle");
      setRemoteMessage(remoteAvailabilityMessage);
      return;
    }
    if (mode === "original" && playbackSupport.result === "") {
      setRemoteState("idle");
      setRemoteMessage(remoteAvailabilityMessage);
      return;
    }
    flushSync(() => {
      setRemoteState("preparing");
      setRemoteMode(mode);
      setRemoteMessage(mode === "remux" ? "Preparando una copia MP4 temporal compatible..." : "Preparando reproducción remota segura...");
      setRemoteControlsVisible(false);
    });
    if (!native) void requestRemoteFullscreen(true);
    void startRemotePlayback(mode, true);
  }

  async function requestChromecastPlayback() {
    if (remoteState === "preparing") return;
    if (!chromecastEnabled) {
      setRemoteState("idle");
      setRemoteMessage("Activa Chromecast en Perfil antes de compartir un flujo de video.");
      return;
    }
    if (!canStreamRemotely) {
      setRemoteState("idle");
      setRemoteMessage(remoteAvailabilityMessage);
      return;
    }

    const mode = playbackSupport.result === "" && playbackSupport.remuxUseful && !objectStorage ? "remux" : "original";
    if (remoteSessionId) await stopRemotePlayback("", false);
    setRemoteState("preparing");
    setRemoteMode(mode);
    setRemoteMessage("Preparando un enlace temporal para Chromecast...");
    let sessionId: string | null = null;
    try {
      const response = await api<StreamSessionResponse>("/api/stream-sessions", {
        method: "POST",
        body: JSON.stringify({ fileId: file.id, mode })
      });
      sessionId = response.session.id;
      setRemoteSessionId(sessionId);
      const access = await api<CastAccessResponse>(`/api/stream-sessions/${sessionId}/cast-access`, {
        method: "POST",
        body: JSON.stringify({})
      });
      const cast = await castVideo({
        url: new URL(access.path, window.location.origin).toString(),
        contentType: access.mimeType,
        title: file.filename,
        subtitle: file.disk?.name
      });
      setRemoteState("playing");
      setRemoteMessage(`Reproduciendo en ${cast.deviceName}.`);
    } catch (error) {
      if (sessionId) {
        await api(`/api/stream-sessions/${sessionId}`, { method: "DELETE" }).catch(() => undefined);
      }
      setRemoteSessionId(null);
      setRemoteState("error");
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo iniciar Chromecast.");
    }
  }

  async function requestRemoteFullscreen(automatic = false) {
    if (automatic && remoteFullscreenAttemptedRef.current) return;
    // The full-screen view already shows the video large: it never takes the browser's fullscreen on
    // its own, and neither does the panel after switching from it (the button still does).
    if (automatic && variant === "full") {
      remoteFullscreenAttemptedRef.current = true;
      return;
    }
    const video = remoteVideoRef.current;
    const player = remotePlayerRef.current;
    if (!player) return;

    remoteFullscreenAttemptedRef.current = true;
    try {
      if (player.requestFullscreen) {
        await player.requestFullscreen();
      } else if (video) {
        (video as HTMLVideoElement & { webkitEnterFullscreen?: () => void }).webkitEnterFullscreen?.();
      }
    } catch {
      remoteFullscreenAttemptedRef.current = false;
      // Browsers may require a direct gesture. The manual fullscreen control remains available.
    }

    try {
      const orientation = window.screen.orientation as ScreenOrientation & { lock?: (orientation: "landscape") => Promise<void> };
      await orientation?.lock?.("landscape");
    } catch {
      // Orientation lock is optional and unavailable on several mobile browsers.
    }
  }

  function showRemoteSeekFeedback(side: "back" | "forward") {
    setRemoteSeekFeedback(side);
    if (remoteSeekFeedbackTimerRef.current != null) {
      window.clearTimeout(remoteSeekFeedbackTimerRef.current);
    }
    remoteSeekFeedbackTimerRef.current = window.setTimeout(() => setRemoteSeekFeedback(null), 650);
  }

  function scheduleRemoteControlsHide(delay = 3200) {
    if (remoteControlsTimerRef.current != null) window.clearTimeout(remoteControlsTimerRef.current);
    remoteControlsTimerRef.current = window.setTimeout(() => {
      const video = remoteVideoRef.current;
      // The mouse resting on the bars keeps them.
      if (remotePlayerRef.current?.querySelector(".remote-player-top:hover, .remote-player-bottom:hover")) {
        scheduleRemoteControlsHide();
        return;
      }
      if (video && !video.paused) setRemoteControlsVisible(false);
    }, delay);
  }

  function toggleRemoteControls() {
    setRemoteControlsVisible((current) => {
      const next = !current;
      if (next) scheduleRemoteControlsHide();
      return next;
    });
  }

  function revealRemoteControls() {
    setRemoteControlsVisible(true);
    scheduleRemoteControlsHide();
  }

  function seekRemoteBy(seconds: number) {
    const video = remoteVideoRef.current;
    if (!video) return;
    const maxTime = Number.isFinite(video.duration) ? video.duration : Number.MAX_SAFE_INTEGER;
    video.currentTime = Math.max(0, Math.min(maxTime, video.currentTime + seconds));
    showRemoteSeekFeedback(seconds < 0 ? "back" : "forward");
  }

  async function toggleRemotePlayback() {
    const video = remoteVideoRef.current;
    if (!video) return;
    if (video.paused) {
      try {
        await video.play();
      } catch {
        setRemoteState("error");
        setRemoteMessage("El navegador bloqueó la reanudación. Toca nuevamente el botón de reproducir.");
      }
    } else {
      video.pause();
    }
  }

  function showRemoteNotice(text: string) {
    setRemoteNotice(text);
    if (remoteNoticeTimerRef.current != null) window.clearTimeout(remoteNoticeTimerRef.current);
    remoteNoticeTimerRef.current = window.setTimeout(() => setRemoteNotice(""), 900);
  }

  function toggleRemoteMuted() {
    const video = remoteVideoRef.current;
    const next = !remoteMuted;
    if (video) video.muted = next;
    setRemoteMuted(next);
    revealRemoteControls();
  }

  function cycleRemoteFit() {
    const next = (remoteFit + 1) % remoteFitModes.length;
    setRemoteFit(next);
    showRemoteNotice(remoteFitModes[next].label);
    revealRemoteControls();
  }

  async function toggleRemotePictureInPicture() {
    const video = remoteVideoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      // The browser refused (no gesture, or picture in picture turned off): nothing changes.
    }
  }

  async function toggleRemoteFullscreen() {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => undefined);
      return;
    }
    await requestRemoteFullscreen();
  }

  // «Anterior», as in most players: back to the start, or within the first 3 seconds the video
  // played before (when there is one).
  function restartOrPlayPrevious() {
    const video = remoteVideoRef.current;
    if (!video) return;
    if (video.currentTime <= 3 && playedHistoryRef.current.length > 1) {
      void moveToPlayedDetail();
      return;
    }
    video.currentTime = 0;
    revealRemoteControls();
  }

  function prepareRemoteTransition() {
    remoteTransitioningRef.current = true;
    remoteVideoRef.current?.pause();
    remoteTransitionSessionRef.current = remoteSessionId;
    remoteSessionIdRef.current = null;
    setRemoteSessionId(null);
    setRemoteState("preparing");
    setRemoteMessage("");
    setRemoteCurrentTime(0);
    setRemoteDuration(0);
    setRemoteControlsVisible(false);
    remotePlayNextRef.current = remoteMode;
  }

  async function moveDetail(direction: -1 | 1, continueRemotePlayback = false) {
    const move = direction === -1 ? onPrevious : onNext;
    if ((direction === -1 && !canOpenPrevious) || (direction === 1 && !canOpenNext)) return;
    const wasRemote = Boolean(remoteSessionId || remoteUrl);
    if (continueRemotePlayback && wasRemote) {
      prepareRemoteTransition();
    } else if (wasRemote) {
      await stopRemotePlayback();
    }
    try {
      await move();
    } catch (error) {
      remotePlayNextRef.current = null;
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo abrir el siguiente video.");
    }
  }

  async function moveToRandomDetail(continueRemotePlayback = false) {
    if (!shuffleQueue && (!companionOnline || companionMountedDiskIds.length === 0)) {
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage("No hay discos conectados disponibles para elegir otro video al azar.");
      revealRemoteControls();
      return;
    }

    const wasRemote = Boolean(remoteSessionId || remoteUrl);
    if (continueRemotePlayback && wasRemote) {
      prepareRemoteTransition();
    } else if (wasRemote) {
      await stopRemotePlayback();
    }

    try {
      await onRandom(file.id);
    } catch (error) {
      remotePlayNextRef.current = null;
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo elegir otro video al azar.");
      revealRemoteControls();
    }
  }

  // «Anterior» in the app's player: the video played before this one, which plays from the start.
  async function moveToPlayedDetail() {
    const history = playedHistoryRef.current;
    const previousId = history[history.length - 2];
    if (!previousId) return;
    // Both come off: the previous one goes back on when it plays.
    history.splice(-2, 2);
    prepareRemoteTransition();
    try {
      await onOpenFile({ id: previousId });
    } catch (error) {
      remotePlayNextRef.current = null;
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo abrir el video anterior.");
    }
  }

  function toggleRemoteShuffle() {
    setRemoteShuffleEnabled((current) => {
      const next = !current;
      localStorage.setItem("videocat-remote-shuffle", String(next));
      return next;
    });
    revealRemoteControls();
  }

  function advanceRemotePlayback() {
    if (remoteShuffleEnabled) {
      void moveToRandomDetail(true);
      return;
    }
    if (onContinue) {
      void continueInView();
      return;
    }
    void moveDetail(1, true);
  }

  // Playing from the grid: on to the next video of its view that can play, past its page and past
  // drives that are not connected. At the end of the view, playback ends.
  async function continueInView() {
    if (!onContinue) return;
    const wasRemote = Boolean(remoteSessionId || remoteUrl);
    if (wasRemote) prepareRemoteTransition();
    try {
      if (await onContinue(file.id)) return;
      remotePlayNextRef.current = null;
      playedHistoryRef.current = [];
      await stopRemotePlayback("Reproducción remota finalizada.");
    } catch (error) {
      remotePlayNextRef.current = null;
      setRemoteState("error");
      closeNativePlayerAfterError();
      setRemoteMessage(error instanceof Error ? error.message : "No se pudo abrir el siguiente video.");
    }
  }

  function handleRemoteVideoPointerUp(event: ReactPointerEvent<HTMLVideoElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const side = event.clientX - bounds.left < bounds.width / 2 ? "back" : "forward";
    const now = Date.now();
    const previousTap = remoteTapRef.current;
    if (!previousTap || previousTap.side !== side || now - previousTap.at > 320) {
      remoteTapRef.current = { side, at: now };
      if (remoteSingleTapTimerRef.current != null) window.clearTimeout(remoteSingleTapTimerRef.current);
      // With a mouse the controls already show while it moves: a click keeps them, a tap toggles them.
      const mouse = event.pointerType === "mouse";
      remoteSingleTapTimerRef.current = window.setTimeout(() => {
        remoteTapRef.current = null;
        if (mouse) revealRemoteControls();
        else toggleRemoteControls();
      }, 320);
      return;
    }

    event.preventDefault();
    remoteTapRef.current = null;
    if (remoteSingleTapTimerRef.current != null) {
      window.clearTimeout(remoteSingleTapTimerRef.current);
      remoteSingleTapTimerRef.current = null;
    }
    seekRemoteBy(side === "back" ? -10 : 10);
  }

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (deletePromptOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setDeletePromptOpen(false);
          setDeleteConfirmText("");
        }
        return;
      }

      if (galleryIndex != null) return;
      if (isEditableTarget(event.target)) return;

      if (event.key === "Escape") onClose();
      if (event.key === "ArrowLeft" && canOpenPrevious) {
        event.preventDefault();
        void moveDetail(-1);
      }
      if (event.key === "ArrowRight" && canOpenNext) {
        event.preventDefault();
        void moveDetail(1);
      }
      if (onChangeView && (event.key === "f" || event.key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        switchView(variant === "full" ? "panel" : "full");
      }
    }

    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [canOpenNext, canOpenNextImage, canOpenPrevious, canOpenPreviousImage, deletePromptOpen, galleryIndex, onChangeView, onClose, onNext, onPrevious, remoteUrl, variant]);

  function switchView(view: "panel" | "full") {
    if (!onChangeView || view === variant) return;
    const video = remoteVideoRef.current;
    if (video && remoteUrl) remoteResumeTimeRef.current = video.currentTime;
    onChangeView(view);
  }

  function requestDeleteFile() {
    setDeleteConfirmText("");
    setDeletePromptOpen(true);
  }

  function confirmDeleteFile() {
    if (deleteConfirmText !== "BORRAR" || companionBusy === "delete-file") return;
    setDeletePromptOpen(false);
    setDeleteConfirmText("");
    void callCompanion("delete-file");
  }

  const primaryActions = (
    <div className="detail-primary-actions">
      <button
        className="detail-primary-action"
        disabled={objectStorage || companionBusy === "open-file"}
        onClick={() => void callCompanion("open-file")}
        title={objectStorage ? objectStorageReason : "Reproducir video"}
        aria-label="Reproducir video"
        type="button"
      >
        <Play size={20} />
      </button>
      <button
        className={`detail-primary-action is-remote ${canStreamRemotely && playbackSupport.result !== "" ? "" : "is-unavailable"}`}
        disabled={remoteState === "preparing"}
        onClick={() => requestRemotePlayback()}
        title={remoteAvailabilityMessage || "Reproducir remotamente"}
        aria-label="Reproducir remotamente"
        type="button"
      >
        <MonitorPlay size={20} />
      </button>
      {chromecastEnabled && canCastHere() ? (
        <button
          className={`detail-primary-action is-cast ${canStreamRemotely ? "" : "is-unavailable"}`}
          disabled={remoteState === "preparing"}
          onClick={() => void requestChromecastPlayback()}
          title="Reproducir en Chromecast"
          aria-label="Reproducir en Chromecast"
          type="button"
        >
          <Cast size={20} />
        </button>
      ) : null}
      {playbackSupport.result === "" && playbackSupport.remuxUseful && !objectStorage ? (
        <button
          className="detail-primary-action is-remux"
          disabled={remoteState === "preparing"}
          onClick={() => requestRemotePlayback("remux")}
          title="Preparar un MP4 temporal compatible"
          aria-label="Preparar un MP4 temporal compatible"
          type="button"
        >
          <FileVideo size={20} />
        </button>
      ) : null}
      <button
        className="detail-primary-action is-folder"
        disabled={objectStorage || companionBusy === "open-folder"}
        onClick={() => void callCompanion("open-folder")}
        title={objectStorage ? objectStorageReason : "Abrir carpeta local"}
        aria-label="Abrir carpeta local"
        type="button"
      >
        <FolderOpen size={20} />
      </button>
      <button
        className="detail-primary-action is-danger"
        disabled={objectStorage || companionBusy === "delete-file"}
        onClick={requestDeleteFile}
        title={objectStorage ? "Para borrarlo del bucket, márcalo para borrar (J en Review) y procesa los pendientes en Últimos borrados." : "Borrar archivo fisicamente"}
        aria-label="Borrar archivo fisicamente"
        type="button"
      >
        <Trash2 size={20} />
      </button>
    </div>
  );
  const categoryActions = (
    <div className="curation-actions" aria-label="Categoria del video">
      {categories.map((category) => {
        const active = hasFileCategory(file, category.key);
        return (
        <button
          key={category.key}
          className={`curation-action is-${category.key} ${active ? "is-active" : ""}`}
          style={categoryStyle(category.key, categories)}
          onClick={() => onToggleCategory(category.key, !active)}
          type="button"
        >
          {category.label}
        </button>
        );
      })}
    </div>
  );
  const playbackNotices = (
    <>
      {!remoteUrl && remoteState !== "preparing" && remoteAvailabilityMessage ? (
        <div className="remote-playback-hint" role="status">{remoteAvailabilityMessage}</div>
      ) : null}
      {!remoteUrl && remoteState !== "preparing" && remoteMessage ? (
        <div className={`remote-playback-feedback ${remoteState === "error" ? "is-error" : ""}`} role="status" aria-live="polite">
          {remoteMessage}
        </div>
      ) : null}

    </>
  );
  const remotePoster = mainThumbnail(file);
  const remoteLoading = remoteState === "preparing" || remoteState === "buffering";
  const remoteNextDisabled = remoteShuffleEnabled ? !objectStorage && (!companionOnline || companionMountedDiskIds.length === 0) : !canOpenNext && !onContinue;
  const remotePlayer = (
    <>
      {remoteUrl || remoteState === "preparing" ? (
        <section
          className={`remote-player ${remoteControlsVisible || remoteState === "paused" ? "is-controls-visible" : ""}`}
          aria-label="Reproducción remota"
          ref={remotePlayerRef}
          onPointerMove={(event) => {
            if (event.pointerType === "mouse") revealRemoteControls();
          }}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") scheduleRemoteControlsHide(700);
          }}
        >
          {remotePoster && !remoteFrameReady ? <img className="remote-player-poster" src={remotePoster} alt="" /> : null}
          {remoteUrl ? (
            <video
              autoPlay
              playsInline
              preload="metadata"
              ref={remoteVideoRef}
              src={remoteUrl}
              muted={remoteMuted}
              className={`is-fit-${remoteFitModes[remoteFit].fit} ${remoteFrameReady ? "is-ready" : ""}`}
              onLoadedData={() => setRemoteFrameReady(true)}
              onLoadedMetadata={(event) => {
                const video = event.currentTarget;
                finishRemoteTransition();
                setRemoteDuration(Number.isFinite(video.duration) ? video.duration : 0);
                if (remoteResumeTimeRef.current > 0) {
                  video.currentTime = Math.min(remoteResumeTimeRef.current, video.duration || remoteResumeTimeRef.current);
                  remoteResumeTimeRef.current = 0;
                }
                void requestRemoteFullscreen(true);
              }}
              onDurationChange={(event) => setRemoteDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
              onTimeUpdate={(event) => setRemoteCurrentTime(event.currentTarget.currentTime)}
              onPlaying={() => {
                remoteTransitioningRef.current = false;
                setRemoteState("playing");
                setRemoteMessage("");
                scheduleRemoteControlsHide();
              }}
              onPause={(event) => {
                if (!remoteTransitioningRef.current && !event.currentTarget.ended && event.currentTarget.readyState > 0) {
                  setRemoteState("paused");
                }
              }}
              onWaiting={() => {
                setRemoteState("buffering");
              }}
              onSeeking={() => {
                setRemoteState("buffering");
                setRemoteMessage("Buscando la nueva posición...");
              }}
              onSeeked={(event) => {
                setRemoteState(event.currentTarget.paused ? "paused" : "playing");
                setRemoteMessage("");
              }}
              onCanPlay={() => {
                setRemoteState((current) => current === "preparing" ? "buffering" : current);
                void requestRemoteFullscreen(true);
              }}
              onPointerUp={handleRemoteVideoPointerUp}
              onEnded={() => {
                if (remoteShuffleEnabled || shuffleQueue) {
                  void moveToRandomDetail(true);
                } else if (onContinue) {
                  void continueInView();
                } else {
                  playedHistoryRef.current = [];
                  void stopRemotePlayback("Reproducción remota finalizada.");
                }
              }}
              onError={(event) => {
                const video = event.currentTarget;
                if (remoteSessionId && (companionOnline || objectStorage) && remoteRecoveryAttemptsRef.current < 1) {
                  remoteRecoveryAttemptsRef.current += 1;
                  remoteResumeTimeRef.current = video.currentTime;
                  setRemoteState("buffering");
                  setRemoteMessage("Reconectando el segmento de video...");
                  remoteRecoveryTimerRef.current = window.setTimeout(() => {
                    setRemoteUrl(`/api/streams/${remoteSessionId}/content?retry=${Date.now()}`);
                  }, 450);
                  return;
                }
                const sessionId = remoteSessionId;
                const mediaCode = video.error?.code;
                finishRemoteTransition();
                remoteTransitioningRef.current = false;
                setRemoteUrl(null);
                setRemoteSessionId(null);
                setRemoteState("error");
                setRemoteMessage(mediaCode === MediaError.MEDIA_ERR_DECODE
                  ? "El navegador no pudo decodificar este formato de video. Prueba la opción MP4 cuando esté disponible."
                  : "La reproducción remota se interrumpió después del reintento. Verifica el Companion y vuelve a iniciar el video.");
                if (sessionId) {
                  void api(`/api/stream-sessions/${sessionId}`, { method: "DELETE" }).catch(() => undefined);
                }
              }}
            />
          ) : null}
          {remoteLoading ? (
            <div className="remote-loading-overlay" role="status" aria-live="polite">
              <span className="remote-loading-spinner" aria-hidden="true" />
              {remoteTransitioning ? null : (
                <strong>
                  {remoteState === "preparing"
                    ? remoteMode === "remux" ? "Preparando video compatible" : "Conectando con tu Companion"
                    : remoteLoadingLabel}
                </strong>
              )}
            </div>
          ) : null}

          <div className="remote-player-top" onPointerDown={revealRemoteControls}>
            <button
              type="button"
              onClick={() => {
                playedHistoryRef.current = [];
                void stopRemotePlayback("Reproducción remota detenida.");
              }}
              title="Detener"
              aria-label="Detener"
            >
              <ArrowLeft size={22} />
            </button>
            <div className="remote-player-title">
              <strong>{file.filename}</strong>
              {file.disk?.name ? <span>{file.disk.name}</span> : null}
            </div>
            <button
              className={remoteShuffleEnabled ? "is-active" : ""}
              type="button"
              onClick={toggleRemoteShuffle}
              title={remoteShuffleEnabled ? "Desactivar reproducción aleatoria" : "Activar reproducción aleatoria"}
              aria-label={remoteShuffleEnabled ? "Desactivar reproducción aleatoria" : "Activar reproducción aleatoria"}
              aria-pressed={remoteShuffleEnabled}
            >
              <Shuffle size={21} />
            </button>
          </div>

          {remoteUrl ? (
            <div className="remote-player-bottom" aria-label="Controles del reproductor" onPointerDown={revealRemoteControls}>
              <div className="remote-player-timeline">
                <span>{formatDuration(remoteCurrentTime)}</span>
                <input
                  type="range"
                  min="0"
                  max={Math.max(remoteDuration, 0)}
                  step="0.1"
                  value={Math.min(remoteCurrentTime, remoteDuration || 0)}
                  onChange={(event) => {
                    const video = remoteVideoRef.current;
                    if (video) video.currentTime = Number(event.target.value);
                  }}
                  aria-label="Posición del video"
                />
                <span>{formatDuration(remoteDuration)}</span>
              </div>
              <div className="remote-player-buttons">
                <div className="is-start">
                  <button type="button" onClick={toggleRemoteMuted} title={remoteMuted ? "Activar el sonido" : "Silenciar"} aria-label={remoteMuted ? "Activar el sonido" : "Silenciar"}>
                    {remoteMuted ? <VolumeX size={21} /> : <Volume2 size={21} />}
                  </button>
                </div>
                <div className="is-center">
                  <button type="button" onClick={restartOrPlayPrevious} title="Anterior" aria-label="Anterior">
                    <SkipBack size={22} fill="currentColor" />
                  </button>
                  <button className="is-primary" type="button" onClick={() => void toggleRemotePlayback()} title={remoteState === "paused" ? "Reanudar" : "Pausar"} aria-label={remoteState === "paused" ? "Reanudar" : "Pausar"}>
                    {remoteState === "paused" ? <Play size={30} fill="currentColor" /> : <Pause size={30} fill="currentColor" />}
                  </button>
                  <button
                    type="button"
                    disabled={remoteNextDisabled}
                    onClick={advanceRemotePlayback}
                    title={remoteShuffleEnabled ? "Reproducir otro video al azar" : "Reproducir el siguiente video"}
                    aria-label={remoteShuffleEnabled ? "Reproducir otro video al azar" : "Reproducir el siguiente video"}
                  >
                    <SkipForward size={22} fill="currentColor" />
                  </button>
                </div>
                <div className="is-end">
                  <button type="button" onClick={cycleRemoteFit} title={remoteFitModes[remoteFit].label} aria-label={`Ajuste: ${remoteFitModes[remoteFit].label}`}>
                    <Ratio size={21} />
                  </button>
                  {remotePictureInPicture ? (
                    <button className="is-pip" type="button" onClick={() => void toggleRemotePictureInPicture()} title="Imagen en imagen" aria-label="Imagen en imagen">
                      <PictureInPicture2 size={21} />
                    </button>
                  ) : null}
                  <button type="button" onClick={() => void toggleRemoteFullscreen()} title={remoteFullscreen ? "Salir de pantalla completa" : "Pantalla completa"} aria-label={remoteFullscreen ? "Salir de pantalla completa" : "Pantalla completa"}>
                    {remoteFullscreen ? <Minimize size={21} /> : <Maximize size={21} />}
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {remoteSeekFeedback ? (
            <span className={`remote-seek-feedback is-${remoteSeekFeedback}`} aria-live="polite">
              {remoteSeekFeedback === "back" ? "-10 s" : "+10 s"}
            </span>
          ) : null}
          {remoteNotice ? <span className="remote-player-notice" aria-live="polite">{remoteNotice}</span> : null}
        </section>
      ) : null}
    </>
  );
  const hasRemotePlayer = Boolean(remoteUrl) || remoteState === "preparing";
  const readProblemNotice = isRiskyMediaMessage(file.errorMessage) ? (
    <div className="vc-status-banner is-danger vc-detail-read-problem" role="status">
      <AlertTriangle size={18} aria-hidden="true" />
      <div>
        <strong>Problema de lectura</strong>
        <span>El disco no respondió al leer este archivo: puede tener sectores dañados. Los escaneos lo dejan de lado por 30 días. Si lo necesitas, cópialo a otro disco o revisa el disco; si ya no, bórralo a mano.</span>
        {readRetryAt ? (
          <span className="vc-detail-read-retry">{`Se vuelve a leer en el próximo escaneo de ${file.disk?.name ?? "este disco"}.`}</span>
        ) : (
          <button className="vc-button is-small" disabled={readRetryBusy} onClick={() => void requestReadRetry()} type="button">
            <RotateCcw size={14} aria-hidden="true" />
            {readRetryBusy ? "Pidiendo..." : "Volver a leerlo"}
          </button>
        )}
        {readRetryError ? <span className="form-error" role="alert">{readRetryError}</span> : null}
      </div>
    </div>
  ) : null;
  const transitNotice = file.transfer ? (
    <div className="vc-status-banner is-warning vc-detail-transit" role="status">
      <ArrowRightLeft size={18} aria-hidden="true" />
      <div>
        <strong>En tránsito</strong>
        <span>{`${transferStateLabels[file.transfer.state]} · destino: ${file.transfer.targetFolder}`}</span>
      </div>
    </div>
  ) : null;

  const compatibilityNotice = (
    <>
      {playbackSupport.result === "" ? (
        <div className="stream-compatibility-notice">
          <strong>{`Este navegador no declara compatibilidad con ${file.videoCodec ?? file.extension}.`}</strong>
          <span>{playbackSupport.remuxUseful ? "Puedes preparar un MP4 temporal con el botón adicional, si el remux opcional está habilitado en el Companion." : "Ábrelo localmente o usa un navegador con soporte para este codec."}</span>
        </div>
      ) : null}

    </>
  );
  const thumbStrip = (
    <div className="thumb-strip">
      {file.thumbnails.length > 0 ? (
        file.thumbnails.map((thumb, index) => (
          <button
            key={thumb.id}
            className="thumb-button"
            onClick={() => setGalleryIndex(index)}
            type="button"
            title="Ver captura"
          >
            <img src={thumb.url} alt="" />
          </button>
        ))
      ) : (
        <div className="no-thumbs">Sin miniaturas</div>
      )}
    </div>

  );
  const locationInfo = (
    <>
      <Info label="Ruta relativa" value={file.relativePath} copy />
      <Info
        label="Ruta absoluta escaneada"
        value={file.absolutePath}
        copy
        openKind={objectStorage ? undefined : "file"}
        openBusy={companionBusy === "open-file"}
        onOpen={objectStorage ? undefined : () => void callCompanion("open-file")}
      />
      <Info
        label={objectStorage ? "Carpeta en el bucket" : "Carpeta local"}
        value={localFolder}
        copy
        openKind={objectStorage ? undefined : "folder"}
        openBusy={companionBusy === "open-folder"}
        onOpen={objectStorage ? undefined : () => void callCompanion("open-folder")}
      />
    </>
  );
  const technicalInfo = (
    <>
      <Info label="Tamano exacto" value={`${file.sizeBytes} bytes (${formatBytes(file.sizeBytes)})`} />
      <Info label="Tamano del folder" value={file.folderSizeBytes != null ? formatBytes(file.folderSizeBytes) : "-"} />
      <Info label="Duracion" value={formatDuration(file.durationSeconds)} />
      <Info label="Resolucion" value={resolution(file)} />
      <Info label="FPS" value={file.fps?.toFixed(3) ?? "-"} />
      <Info label="Video" value={file.videoCodec ?? "-"} />
      <Info label="Audio" value={file.audioCodec ?? "-"} />
      <Info label="Bitrate" value={file.bitrate ? `${file.bitrate} bps` : "-"} />
      <Info label="Ultima vez indexado" value={dateLabel(file.lastIndexedAt, locale)} />
      <Info
        label="Etiquetas"
        value={categoryKeysForFile(file).map((key) => categoryLabel(key, categories)).join(", ") || "Sin marcar"}
      />
      <Info label="Estado" value={isDamagedMediaMessage(file.errorMessage) || isRiskyMediaMessage(file.errorMessage) ? (file.errorMessage ?? "").split("\n")[0] : file.scanStatus} />
    </>
  );
  const detailGrid = (
    <div className="detail-grid">
      {locationInfo}
      {technicalInfo}
    </div>
  );
  const companionStatus = (
    <>
      {companionMessage ? <div className="companion-status">{companionMessage}</div> : null}

    </>
  );
  const duplicatesSection = (
    <>
      {duplicates.length > 0 ? (
        <section className="duplicates">
          <h3>Posibles duplicados</h3>
          {duplicates.map((duplicate) => (
            <button key={duplicate.id} className="duplicate-row">
              <span>{duplicate.filename}</span>
              <small>
                {duplicate.disk?.name} · {duplicate.relativePath}
                {duplicate.duplicateConfidence != null
                  ? ` · ${duplicate.duplicateConfidence}% ${translateText("de confianza", locale.toLowerCase().startsWith("en") ? "en" : "es")}`
                  : ""}
              </small>
            </button>
          ))}
        </section>
      ) : null}

    </>
  );
  const jsonBlock = (
    <details className="json-block">
      <summary>JSON tecnico</summary>
      <pre>{json}</pre>
    </details>
  );
  const overlays = (
    <>
      {galleryThumb ? (
        <FullscreenGallery
          thumbnail={galleryThumb}
          index={galleryIndex ?? 0}
          total={file.thumbnails.length}
          canOpenPrevious={canOpenPreviousImage}
          canOpenNext={canOpenNextImage}
          onMove={moveGallery}
          onClose={() => setGalleryIndex(null)}
        />
      ) : null}
      {deletePromptOpen ? (
        <DeleteFileConfirmModal
          filename={file.filename}
          relativePath={file.relativePath}
          value={deleteConfirmText}
          submitting={companionBusy === "delete-file"}
          onChange={setDeleteConfirmText}
          onCancel={() => {
            setDeletePromptOpen(false);
            setDeleteConfirmText("");
          }}
          onConfirm={confirmDeleteFile}
        />
      ) : null}
    </>
  );

  const heroThumbnail = mainThumbnail(file);
  const detailHero = (
    <div className="vc-detail-hero">
      {heroThumbnail ? <img src={heroThumbnail} alt="" /> : <Image size={34} aria-hidden="true" />}
      <button
        className={`vc-detail-play ${canStreamRemotely && playbackSupport.result !== "" ? "" : "is-unavailable"}`}
        onClick={() => requestRemotePlayback()}
        title={remoteAvailabilityMessage || "Reproducir remotamente"}
        aria-label="Reproducir remotamente"
        type="button"
      >
        <Play size={26} />
      </button>
      {file.durationSeconds ? <span className="vc-detail-duration">{formatDuration(file.durationSeconds)}</span> : null}
    </div>
  );
  const detailFacts = (
    <dl className="vc-detail-facts">
      <div><dt>Resolución</dt><dd>{resolution(file)}</dd></div>
      <div><dt>Duración</dt><dd>{formatDuration(file.durationSeconds)}</dd></div>
      <div><dt>Tamaño</dt><dd>{formatBytes(file.sizeBytes)}</dd></div>
      <div><dt>Formato</dt><dd>{[file.extension.toUpperCase(), file.videoCodec, file.audioCodec].filter(Boolean).join(" · ")}</dd></div>
      <div><dt>Carpeta</dt><dd>{file.folderSizeBytes != null ? formatBytes(file.folderSizeBytes) : "-"}</dd></div>
      <div><dt>Indexado</dt><dd>{dateLabel(file.lastIndexedAt, locale)}</dd></div>
    </dl>
  );

  if (variant === "full") {
    return (
      <div className="vc-detail-full" role="dialog" aria-modal="true" aria-label="Detalle del video">
        <header className="vc-detail-full-bar">
          <div className="vc-detail-full-nav">
            <button className="vc-icon-button is-small" onClick={() => void moveDetail(-1)} disabled={!canOpenPrevious} type="button" title="Video anterior" aria-label="Video anterior">
              <ChevronLeft size={16} />
            </button>
            <button className="vc-icon-button is-small" onClick={() => void moveDetail(1)} disabled={!canOpenNext} type="button" title="Video siguiente" aria-label="Video siguiente">
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="vc-detail-full-where">
            <strong title={file.filename}>{file.filename}</strong>
            <span>{file.disk?.name}</span>
          </div>
          {onChangeView ? (
            <button className="vc-button is-small" onClick={() => switchView("panel")} type="button" title="Ver en el panel lateral (F)">
              <PanelRight size={15} aria-hidden="true" />
              <span>Ver en panel</span>
            </button>
          ) : null}
          <button className="vc-icon-button is-small is-ghost" onClick={onClose} type="button" title="Cerrar" aria-label="Cerrar detalle">
            <X size={17} />
          </button>
        </header>
        <div className="vc-detail-full-body">
          <div className="vc-detail-full-main">
            {hasRemotePlayer ? remotePlayer : detailHero}
            {playbackNotices}
            {readProblemNotice}
            {transitNotice}
            {compatibilityNotice}
            <section className="vc-detail-section">
              <span className="vc-overline">Capturas{file.thumbnails.length > 0 ? <span className="vc-detail-full-count">{file.thumbnails.length}</span> : null}</span>
              {thumbStrip}
            </section>
            {duplicatesSection}
          </div>
          <aside className="vc-detail-full-side">
            <div className="vc-detail-title">
              <h2>{file.filename}</h2>
              {shuffleQueue ? <span className="vc-shuffle-chip"><Dices size={13} aria-hidden="true" />{shuffleQueue.label}</span> : null}
              <span>{file.relativePath}</span>
            </div>
            {primaryActions}
            <div className="vc-detail-section">
              <span className="vc-overline">Categorías</span>
              {categoryActions}
            </div>
            {detailFacts}
            {companionStatus}
            <section className="vc-detail-section">
              <span className="vc-overline">Ubicación</span>
              <div className="detail-grid">{locationInfo}</div>
            </section>
            <section className="vc-detail-section">
              <span className="vc-overline">Técnico</span>
              <div className="detail-grid">{technicalInfo}</div>
            </section>
            {jsonBlock}
            <p className="vc-detail-keys"><kbd>←</kbd> <kbd>→</kbd> navegar · <kbd>F</kbd> ver en panel · <kbd>Esc</kbd> cerrar</p>
          </aside>
        </div>
        {overlays}
      </div>
    );
  }

  if (variant === "panel") {
    return (
      <aside className="vc-detail" aria-label="Detalle del video">
        <div className="vc-detail-toolbar">
          <button className="vc-icon-button is-small" onClick={() => void moveDetail(-1)} disabled={!canOpenPrevious} type="button" title="Video anterior" aria-label="Video anterior">
            <ChevronLeft size={16} />
          </button>
          <button className="vc-icon-button is-small" onClick={() => void moveDetail(1)} disabled={!canOpenNext} type="button" title="Video siguiente" aria-label="Video siguiente">
            <ChevronRight size={16} />
          </button>
          <span className="vc-detail-disk">{file.disk?.name}</span>
          {onChangeView ? (
            <button className="vc-icon-button is-small" onClick={() => switchView("full")} type="button" title="Ver a pantalla completa (F)" aria-label="Ver a pantalla completa">
              <Maximize2 size={15} />
            </button>
          ) : null}
          <button className="vc-icon-button is-small is-ghost" onClick={onClose} type="button" title="Cerrar" aria-label="Cerrar detalle">
            <X size={17} />
          </button>
        </div>
        {hasRemotePlayer ? remotePlayer : detailHero}
        {playbackNotices}
        {readProblemNotice}
        {transitNotice}
        {compatibilityNotice}
        {thumbStrip}
        <div className="vc-detail-title">
          <h2>{file.filename}</h2>
              {shuffleQueue ? <span className="vc-shuffle-chip"><Dices size={13} aria-hidden="true" />{shuffleQueue.label}</span> : null}
          <span>{file.relativePath}</span>
        </div>
        {primaryActions}
        <div className="vc-detail-section">
          <span className="vc-overline">Categorías</span>
          {categoryActions}
        </div>
        {detailFacts}
        {companionStatus}
        {duplicatesSection}
        <details className="vc-detail-more">
          <summary>Más información</summary>
          {detailGrid}
          {jsonBlock}
        </details>
        <p className="vc-detail-keys">
          <kbd>←</kbd> <kbd>→</kbd> navegar · {onChangeView ? <><kbd>F</kbd> pantalla completa · </> : null}<kbd>Esc</kbd> cerrar
        </p>
        {overlays}
      </aside>
    );
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        className="modal-nav modal-nav-prev"
        onClick={() => void moveDetail(-1)}
        disabled={!canOpenPrevious}
        type="button"
        title="Video anterior"
      >
        <ChevronLeft size={26} />
      </button>
      <section className="detail-panel">
        <header className="detail-header">
          <div className="detail-title-block">
            <span>{file.disk?.name}</span>
            <h2>{file.filename}</h2>
              {shuffleQueue ? <span className="vc-shuffle-chip"><Dices size={13} aria-hidden="true" />{shuffleQueue.label}</span> : null}
            {primaryActions}
          </div>
          <div className="detail-header-actions">
            {categoryActions}
            <button className="icon-button" onClick={onClose} title="Cerrar">
              <X size={20} />
            </button>
          </div>
        </header>

        {playbackNotices}
        {hasRemotePlayer ? remotePlayer : null}
        {readProblemNotice}
        {transitNotice}
        {compatibilityNotice}
        {thumbStrip}
        {detailGrid}
        {companionStatus}
        {duplicatesSection}
        {jsonBlock}
      </section>
      <button
        className="modal-nav modal-nav-next"
        onClick={() => void moveDetail(1)}
        disabled={!canOpenNext}
        type="button"
        title="Video siguiente"
      >
        <ChevronRight size={26} />
      </button>
      {overlays}
    </div>
  );
}
